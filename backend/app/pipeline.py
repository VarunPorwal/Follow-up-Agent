"""One inbound email, start to finish: save, match, read, check, act."""
import hashlib
from datetime import date

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from .ai.client import AIUnavailable, QuotaSpent, reader
from .ai.guard import OpenInvoice, check, injection_flags
from .ai.prompt import PROMPT_VERSION, build_input
from .clock import IST, real_now, sim_now, system
from .config import get_settings
from .db import retry_deadlock, tx
from .engine import (FINISHED, CHASING, INTENT_LABEL, ON_HOLD, WITH_PERSON, CheckedReading, active_promises, add_case,
                     apply_reading, hold_siblings, lock_invoice, log, transition)
from .mail.match import Match, match
from .mail.parse import clean, parse
from .models import Invoice, Lesson, Message, Reading
from .text import rs, short_date


def store(raw: str, uid: str) -> int | None:
    """Save the raw email before doing anything else. The same email twice is saved once."""
    m = parse(raw)
    header_id = m.header_id or f"<none.{hashlib.sha256(raw.encode()).hexdigest()[:32]}>"
    with tx() as s:
        found = match(s, m)
        return s.scalar(insert(Message).values(
            mailbox_uid=uid, header_id=header_id[:500], raw=raw, from_email=m.from_email, subject=m.subject, text=m.text, clean_text=m.clean_text,
            truncated=m.truncated, hidden_text=m.hidden_text, attachments=m.attachments, kind=m.kind, received_real=real_now(), received_sim=sim_now(s),
            status="NEW", customer_id=found.customer.id if found.customer else None, invoice_nos=[]).on_conflict_do_nothing().returning(Message.id))


def store_unreadable(raw: str, uid: str):
    """The raw email is kept as it came. Processing it fails, which hands it to a person."""
    digest = hashlib.sha256(raw.encode("utf-8", "replace")).hexdigest()[:32]
    with tx() as s:
        s.execute(insert(Message).values(mailbox_uid=uid, header_id=f"<unreadable.{digest}>", raw=clean(raw), from_email="unknown", subject="(unreadable email)",
                                         kind="unreadable", attachments=[], invoice_nos=[], received_real=real_now(), received_sim=sim_now(s), status="NEW").on_conflict_do_nothing())


CHOSEN = "chosen by a person"


class AIWait(Exception):
    """Gemini isn't answering. The reply stays unread for now, instead of going to a person at once."""


def _lessons(s: Session, customer_id: int, text: str) -> list[Lesson]:
    """At most five: this customer's first, then general ones that share words with the reply."""
    words = set(text.lower().split())
    rows = s.scalars(select(Lesson).where(Lesson.active, (Lesson.customer_id == customer_id) | (Lesson.scope == "everyone")).order_by(Lesson.id.desc()).limit(200)).all()
    score = lambda l: (l.customer_id == customer_id, len(words & set(l.phrase.lower().split())))
    return sorted((l for l in rows if score(l)[1]), key=score, reverse=True)[:5]


def _history(s: Session, customer_id: int, before_id: int) -> list[str]:
    rows = s.execute(select(Message, Reading).join(Reading, Reading.message_id == Message.id).where(
        Message.customer_id == customer_id, Message.id < before_id, Reading.accepted).order_by(Reading.id.desc()).limit(6)).all()
    out, seen = [], set()
    for m, r in rows:
        if m.id in seen or r.result.get("suspicious"):
            continue
        seen.add(m.id)
        d = r.result
        dates = ", ".join(short_date(date.fromisoformat(i["due"])) for i in d["instalments"])
        out.append(f"{', '.join(d['invoice_nos'])}: {INTENT_LABEL[d['intent']]}" + (f" ({dates})" if dates else ""))
    return out[::-1]


def hold(s: Session, inv: Invoice, code: str, text: str, rule: str, msg: Message, **data):
    """Give an invoice to a person without acting on the message."""
    inv = lock_invoice(s, inv.id)
    add_case(s, inv, code, text, message=msg, **data)
    if inv.status in WITH_PERSON or inv.status in FINISHED:
        log(s, "reply_acted", text, inv=inv, before=inv.status, after=inv.status, rule=rule, message=msg)
    else:
        transition(s, inv, ON_HOLD, actor="agent", type="reply_acted", reason=text, rule=rule, message=msg, skip_reason=text.rstrip(".").lower())


@retry_deadlock
def process(message_id: int, ai=None) -> None:
    # 1. Match, and deal with everything that needs no AI.
    with tx() as s:
        msg = s.execute(select(Message).where(Message.id == message_id).with_for_update()).scalar_one()
        if msg.status != "NEW":
            return
        if msg.kind == "unreadable":
            raise ValueError("unreadable email")
        mail = parse(msg.raw)
        found = match(s, mail)
        if msg.match_method == CHOSEN:  # a person picked the invoice for an unmatched reply
            inv = s.scalar(select(Invoice).where(Invoice.invoice_no == msg.invoice_nos[0]))
            found = Match(inv.customer, [inv], None, CHOSEN)
        if not found.customer:
            msg.status, msg.outcome = "PROCESSED", "No matching email or invoice. Sent to a person."
            if mail.kind != "reply":
                msg.status, msg.outcome = "IGNORED", "Automatic email that matches nothing we sent."
                log(s, "email_ignored", f"Ignored an automatic email from {msg.from_email}. It matches nothing we sent.", actor="system", message=msg)
                return
            log(s, "reply_received", f"Email from {msg.from_email} matches nothing we sent.", message=msg, rule="Never guess which invoice a reply belongs to")
            add_case(s, None, "unmatched", "This email doesn't match anything we sent, so the agent hasn't acted on it.", message=msg)
            return
        msg.customer_id, msg.outbox_id, msg.match_method = found.customer.id, found.outbox.id if found.outbox else None, found.method
        msg.invoice_nos = [i.invoice_no for i in found.invoices]

        if mail.kind == "delay":
            msg.status, msg.outcome = "PROCESSED", "Delivery is delayed. The mail server is still trying."
            log(s, "delivery_delayed", msg.outcome, inv=found.invoices[0], message=msg)
            return
        if mail.kind == "bounce":
            out = found.outbox
            inv = found.invoices[0]
            hold(s, inv, "delivery", f"The email to {mail.failed_recipient or (out.to_email if out else 'this customer')} could not be delivered.",
                 "Delivery failures go to a person", msg, step=out.step if out else None)
            hold_siblings(s, inv, "delivery", f"Email to {inv.customer.email} is failing for {inv.invoice_no}, so nothing more is sent to that address.", msg,
                          step=None)
            msg.status, msg.outcome = "PROCESSED", "Delivery failure. Sent to a person."
            return
        for inv in found.invoices:
            log(s, "reply_received", f"Reply from {found.customer.name}, matched by {found.method}.", inv=inv, message=msg,
                rule="A reply must match an email we sent, or name an invoice from a known address")
        if not found.sender_known:
            for inv in found.invoices:
                hold(s, inv, "unknown_sender", f"This reply says it is from {msg.from_email}, but Gmail couldn't confirm that. It was not read or acted on." if mail.forged else
                     f"This reply came from {msg.from_email}, which is not this customer's address. It was not read or acted on.",
                     "Unknown senders go to a person", msg)
            msg.status, msg.outcome = "PROCESSED", "Unknown sender. Sent to a person."
            return
        if mail.kind == "auto":
            for inv in found.invoices:
                apply_reading(s, inv, CheckedReading("OTHER", "auto_reply", msg.invoice_nos), msg)
            msg.status, msg.outcome = "PROCESSED", "Automatic reply, found from its headers. Chasing continues."
            return

        received = msg.received_sim.astimezone(IST).date()
        everything = s.scalars(select(Invoice).where(Invoice.customer_id == found.customer.id).order_by(Invoice.invoice_no)).all()
        about = [i.invoice_no for i in found.invoices]
        # Finished invoices are offered only when the conversation is about them.
        visible = [i for i in everything if i.status not in FINISHED or i.invoice_no in about]
        open_invoices = [OpenInvoice(i.invoice_no, max(i.balance, 1) if i.status not in FINISHED else i.amount, i.due_date,
                                     next((p.due_date for p in active_promises(s, i)), None)) for i in visible]
        lessons = _lessons(s, found.customer.id, mail.clean_text)
        ctx = dict(received=received, invoices=[dict(number=i.number, balance=i.balance, due=i.due) for i in open_invoices], about=about,
                   history=_history(s, found.customer.id, msg.id), lessons=[dict(phrase=l.phrase, intent=l.intent) for l in lessons])
        lesson_ids = [l.id for l in lessons]
        foreign = found.foreign_invoices

    # 2. Read, with no database lock held.
    flags = injection_flags(mail.full_clean_text, mail.hidden_text)
    checked, rows, failure, last = None, [], None, None
    if not mail.clean_text:
        failure = "The reply has no text of its own" + (f", only attachments ({', '.join(mail.attachments)}), which are not opened." if mail.attachments else ".")
    elif foreign:
        checked = CheckedReading("UNCLEAR", invoice_nos=about, other_customer=True, evidence=foreign[0], flags=flags)
    else:
        try:
            ai = ai or reader()
            problem = None
            for attempt in (1, 2):
                last = ai.read(build_input(ctx, mail.clean_text, problem), reply=mail.clean_text, received=received, about=about,
                               open_numbers=[i.number for i in open_invoices])
                checks, checked = (check(last.out, mail.clean_text, received, open_invoices, about, len(everything)) if last.out else ([], None))
                bad = [c.detail for c in checks if not c.ok]
                rows.append(dict(attempt=attempt, model=last.model, prompt_version=last.prompt_version, raw_output=last.raw, parsed=last.out.model_dump() if last.out else None,
                                 checks=[c.json() for c in checks], accepted=checked is not None, result=checked.to_json() if checked else None,
                                 error=last.error, tokens_in=last.tokens_in, tokens_out=last.tokens_out, latency_ms=last.latency_ms, lesson_ids=lesson_ids))
                if checked:
                    break
                problem = last.error or " ".join(bad)
            if not checked:
                suspicious = bool(last.out and last.out.suspicious)
                checked = CheckedReading("UNCLEAR", invoice_nos=about, suspicious=suspicious,
                                         unclear_because=f"The agent's reading didn't pass its checks, so it wasn't used. {problem}")
        except AIUnavailable as e:
            waited = (real_now() - msg.received_real).total_seconds() / 60
            if waited < get_settings().ai_wait_minutes and not isinstance(e, QuotaSpent):
                with tx() as s:
                    system(s, lock=True).ai_error = f"{e} New replies are waiting and will be read shortly."
                raise AIWait from e
            failure = "The AI service didn't answer, so nobody has read this reply yet."
            rows.append(dict(attempt=len(rows) + 1, model="unavailable", prompt_version=PROMPT_VERSION, parsed=None, accepted=False, result=None, error=str(e)))
    if checked and last and last.out and last.out.suspicious:
        flags.append("the AI flagged it")
    if checked:
        checked.flags, checked.suspicious = flags, checked.suspicious or bool(flags)
        if rows and rows[-1]["accepted"]:
            rows[-1]["result"] = checked.to_json()  # so the log, the dashboard and later prompts know about the warning too
    if failure:
        checked = CheckedReading("UNCLEAR", invoice_nos=about, unclear_because=failure, suspicious=bool(flags), flags=flags)
    if mail.truncated and checked.intent == "UNCLEAR" and checked.unclear_because:
        checked.unclear_because += " The message was long, so only the first 6,000 characters were read."

    # 3. Act, in one transaction.
    with tx() as s:
        msg = s.execute(select(Message).where(Message.id == message_id).with_for_update()).scalar_one()
        if msg.status != "NEW":
            return
        s.add_all(Reading(message_id=msg.id, **r) for r in rows)
        s.flush()
        notes = []
        targets = checked.invoice_nos or about
        for inv in s.scalars(select(Invoice).where(Invoice.invoice_no.in_(targets)).order_by(Invoice.id)).all():
            text = apply_reading(s, inv, checked, msg, model=last.model if last else None, prompt_version=last.prompt_version if last else None, lessons=lesson_ids)
            notes.append(f"{inv.invoice_no}: {text}")
        msg.invoice_nos = targets
        msg.status, msg.outcome = "PROCESSED", " ".join(notes)
        if rows:
            sys = system(s, lock=True)
            if failure and rows[-1]["model"] == "unavailable":
                sys.ai_error = rows[-1]["error"]
            else:
                sys.ai_error, sys.ai_last_ok = None, real_now()


def hints(s: Session, inv: Invoice, reason: dict) -> list[str]:
    """Arithmetic that helps a person check a payment claim. Worked out in code, and never acted on."""
    d, out = reason.get("data", {}), []
    paid = d.get("paid_amount")
    group = d.get("invoices") or []
    if paid and len(group) > 1:
        rows = s.scalars(select(Invoice).where(Invoice.invoice_no.in_(group)).order_by(Invoice.invoice_no)).all()
        for mask in range(1, 2 ** min(len(rows), 10)):
            pick = [r for k, r in enumerate(rows) if mask >> k & 1]
            if sum(r.amount for r in pick) == paid and len(pick) < len(rows):
                out.append(f"{rs(paid)} is exactly {' + '.join(r.invoice_no for r in pick)}. The customer didn't say this, so check the remittance.")
                break
    elif paid and d.get("deduction") == "tds":
        gap = inv.balance - paid
        if gap > 0:
            out.append(f"The gap is {rs(gap)}, which is {gap / inv.amount * 100:.3g}% of the invoice. Ask for the TDS certificate.")
    elif paid and paid < inv.balance:
        out.append(f"That leaves {rs(inv.balance - paid)} unpaid.")
    if d.get("attachments"):
        out.append(f"Attachment not read: {', '.join(d['attachments'])}.")
    return out




def give_up(message_id: int):
    """Something unexpected broke. The reply goes to a person instead of blocking the ones behind it."""
    with tx() as s:
        msg = s.execute(select(Message).where(Message.id == message_id).with_for_update()).scalar_one_or_none()
        if not msg or msg.status != "NEW":
            return
        text = "The agent hit an error on this reply, so it wasn't acted on. Please read it yourself."
        rows = s.scalars(select(Invoice).where(Invoice.invoice_no.in_(msg.invoice_nos))).all() if msg.invoice_nos else []
        for inv in rows:
            hold(s, inv, "unclear", text, "When unsure, stop and ask", msg)
        if not rows:
            add_case(s, None, "unmatched", text, message=msg)
        msg.status, msg.outcome = "PROCESSED", text
