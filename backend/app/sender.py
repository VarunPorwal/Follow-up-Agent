"""Sends exactly what is due. The order is: claim and save, send, record. After a crash we look before we act."""
import secrets
import string
from datetime import timedelta

from sqlalchemy import func, select, update
from sqlalchemy.exc import NoResultFound

from .clock import sim_now, system, real_now
from .config import get_settings
from .db import read, retry_deadlock, tx
from .engine import CHASING, ON_HOLD, add_case, allowed_address, choose, chosen, gap_before, last_step, lock_invoice, log, next_email, step_time, transition
from .mail.transport import Ambiguous, NotSent, Refused, build_email
from .models import Invoice, Message, Outbox, System, WorkerLease
from .text import playbook

ALPHABET = string.ascii_lowercase + string.digits


def new_token() -> str:
    return "".join(secrets.choice(ALPHABET) for _ in range(8))


def due_invoices() -> list[int]:
    with read() as s:
        if system(s).sending_paused:
            return []
        unread = select(Message.customer_id).where(Message.status == "NEW", Message.customer_id.is_not(None))
        return list(s.scalars(select(Invoice.id).where(Invoice.status == CHASING, Invoice.next_step.is_not(None), Invoice.customer_id.not_in(unread),
                                                       Invoice.next_action_at <= sim_now(s)).order_by(Invoice.next_action_at, Invoice.id)))


class LimitReached(Exception):
    pass


def _claim_with_raw(invoice_id: int, worker: str) -> tuple[int, str] | None:
    try:
        return _claim(invoice_id, worker)
    except LimitReached:
        limit = get_settings().max_emails_per_run
        with tx() as s:
            sys = system(s, lock=True)
            if not sys.sending_paused and sys.emails_this_run >= limit:
                sys.sending_paused = True
                log(s, "sending_paused", f"Sending paused: the limit of {limit} emails for this run is reached.", actor="system", rule="MAX_EMAILS_PER_RUN")
        return None


@retry_deadlock
def _claim(invoice_id: int, worker: str) -> tuple[int, str] | None:
    """Check everything again under a lock, mark SENDING, and build the raw email in one transaction."""
    cfg = get_settings()
    with tx() as s:
        try:
            inv = lock_invoice(s, invoice_id)
        except NoResultFound:
            return None  # reset deleted the invoice mid-pass
        # One trip for all of it. The system row comes with it, and sim_now() uses that copy.
        unread = select(func.count()).select_from(Message).where(Message.status == "NEW", Message.customer_id == inv.customer_id).scalar_subquery()
        sys, waiting = s.execute(select(System, unread).where(System.id == 1)).one()
        s.info["system"] = sys
        if (inv.status != CHASING or not inv.next_step or not inv.next_action_at or inv.next_action_at > sim_now(s) or sys.sending_paused
                or waiting):
            return None
        row = s.scalar(select(Outbox).where(Outbox.invoice_id == inv.id, Outbox.round == inv.round, Outbox.step == inv.next_step).with_for_update())
        if row and row.status != "PENDING":
            return None
        if sys.emails_this_run >= cfg.max_emails_per_run:
            raise LimitReached
        to = inv.customer.email
        if not allowed_address(to):
            text = f"{to} is not on the allow-list, so the email was not sent."
            add_case(s, inv, "delivery", text, step=inv.next_step)
            transition(s, inv, ON_HOLD, actor="agent", type="email_refused", reason=text, rule="Only the test inbox can be emailed", skip_reason="the address is not allowed")
            return None
        words = next_email(inv, inv.round, inv.next_step)
        subject, body = words["subject"], words["body"]
        if not row:
            token = new_token()
            row = Outbox(invoice_id=inv.id, round=inv.round, step=inv.next_step, token=token, message_id=f"<fu.{token}@{cfg.agent_email.partition('@')[2]}>")
            s.add(row)
        row.to_email, row.subject, row.body, row.status, row.claimed_by = to, subject, body, "SENDING", worker
        s.flush()
        # Shared by every sender, so they are locked last and only for a moment. Leaving here undoes everything above.
        holder = s.scalar(select(WorkerLease.holder).where(WorkerLease.id == 1).with_for_update(read=True))
        if holder and holder != worker:
            s.rollback()
            return None  # another worker has taken over
        counted = s.execute(update(System).where(System.id == 1, System.emails_this_run < cfg.max_emails_per_run, System.sending_paused.is_(False))
                            .values(emails_this_run=System.emails_this_run + 1).returning(System.id).execution_options(synchronize_session=False)).scalar()
        if not counted:
            raise LimitReached
        local, _, domain = cfg.agent_email.partition("@")
        raw = build_email(to=row.to_email, subject=row.subject, body=row.body, message_id=row.message_id, reply_to=f"{local}+{row.token}@{domain}")
        return row.id, raw


def claim(invoice_id: int, worker: str) -> int | None:
    """Check everything again under a lock, then mark the email SENDING. Returns None if it should not go out."""
    got = _claim_with_raw(invoice_id, worker)
    return got[0] if got else None


@retry_deadlock
def record_sent(outbox_id: int, found_after_crash: bool = False):
    with tx() as s:
        invoice_id = select(Outbox.invoice_id).where(Outbox.id == outbox_id).scalar_subquery()
        inv = s.scalar(select(Invoice).where(Invoice.id == invoice_id).with_for_update(of=Invoice))
        if not inv:
            return  # a reset removed it
        s.info.setdefault("locked", {})[inv.id] = inv
        row = s.get(Outbox, outbox_id, with_for_update=True)
        if row.status == "SENT":
            return
        now = sim_now(s)
        row.status, row.sent_real, row.sent_sim, row.error = "SENT", real_now(), now, None
        step = playbook()[row.step]
        reason = f"{step['name']} sent to {inv.customer.contact_name}."
        if found_after_crash:
            reason += " The agent restarted while sending. It found this email in the Sent folder, so it did not send it again."
        custom = bool(chosen(inv, row.round, row.step).get("body"))
        choose(inv, row.round, row.step, subject=None, body=None, at=None)  # used once
        variant = row.step == 2 and "Thank you for your earlier reply" in row.body
        log(s, "email_sent", reason, inv=inv, before=inv.status, after=inv.status, step=row.step, round=row.round, subject=row.subject,
            rule="The words were written by a person" if custom else "Step 2 uses different words once the customer has replied" if variant else f"Playbook step {row.step}, day {step['day']}")
        if inv.next_step == row.step and inv.round == row.round:
            following = row.step + 1 if row.step < last_step() else None
            planned = inv.next_action_at
            base = planned if planned and now - planned < timedelta(days=1) else now
            inv.next_step = following
            if inv.status == CHASING:
                inv.next_action_at = step_time(inv, row.round, following, base) if following else base + timedelta(days=gap_before(last_step()))


@retry_deadlock
def give_to_person(outbox_id: int, status: str, code: str, text: str, error: str | None):
    with tx() as s:
        row = s.get(Outbox, outbox_id)
        if not row:
            return
        inv = lock_invoice(s, row.invoice_id)
        row.status, row.error = status, error
        add_case(s, inv, code, text, step=row.step)
        if inv.status == CHASING:
            transition(s, inv, ON_HOLD, actor="agent", type="email_unknown" if status == "UNKNOWN" else "email_failed", reason=text,
                       rule="Never send again without checking" if status == "UNKNOWN" else "Delivery failures go to a person", skip_reason="the email needs checking")
        else:
            log(s, "email_unknown" if status == "UNKNOWN" else "email_failed", text, inv=inv, before=inv.status, after=inv.status)


@retry_deadlock
def release(outbox_id: int, error: str):
    """Definitely not sent, so it can be tried again."""
    with tx() as s:
        row = s.get(Outbox, outbox_id, with_for_update=True)
        if not row:
            return
        row.status, row.error = "PENDING", error
        sys = system(s, lock=True)
        sys.mail_error = error
        sys.emails_this_run -= 1


def settle(outbox_id: int, mailbox):
    """We don't know whether this went out. Look in the Sent folder. If it isn't there, ask a person."""
    with tx() as s:
        row = s.get(Outbox, outbox_id)
        if not row:
            return
        message_id = row.message_id
    if mailbox.was_sent(message_id):  # raises if the mailbox can't be reached; the row stays SENDING and we look again later
        record_sent(outbox_id, found_after_crash=True)
    else:
        give_to_person(outbox_id, "UNKNOWN", "send_unknown", "The agent stopped while sending this email, and it isn't in the Sent folder. "
                       "It may still have gone out, so it was not sent again.", "not found in Sent")


def recover(mailbox):
    """Finish anything a crashed worker left half done. Only the lease holder runs this, before it sends."""
    with read() as s:
        stuck = list(s.scalars(select(Outbox.id).where(Outbox.status == "SENDING").order_by(Outbox.id)))
    for oid in stuck:
        settle(oid, mailbox)


def send_one(invoice_id: int, mailbox, worker: str) -> bool:
    got = _claim_with_raw(invoice_id, worker)
    if not got:
        return False
    oid, raw = got
    try:
        mailbox.send(raw)
    except NotSent as e:
        release(oid, str(e))
        raise
    except Refused as e:
        give_to_person(oid, "FAILED", "delivery", str(e), str(e))
        return False
    except Ambiguous:
        settle(oid, mailbox)
        return False
    record_sent(oid)
    return True
