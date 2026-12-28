"""Read models for the workspace."""
import secrets
import threading
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .clock import IST, real_now, sim_at, sim_now
from .config import get_settings
from .db import changes, read
from .engine import (CHASING, FINISHED, INTENT_LABEL, NOT_STARTED, PROMISED, STATUS_LABEL, SUBTYPE_LABEL, actions_for, coming,
                     gap_before, last_step, preview, primary_reason, step_time, suggested_action)
from .models import Case, Customer, Event, Invoice, Message, Outbox, Promise, Reading, System, WorkerLease
from .pipeline import hints
from .text import long_date, playbook, rs, short_date


# ---- speed. A hosted database is far away, so what matters is how many times we ask it something, one after another.

_queries, _pages = ThreadPoolExecutor(10, "query"), ThreadPoolExecutor(8, "page")  # two pools, so a page never waits for itself
_kept: dict[str, tuple[int, float, object]] = {}
_guards: dict[str, threading.Lock] = defaultdict(threading.Lock)
BOOT = secrets.token_hex(3)


def together(*queries) -> list[list]:
    """Ask several questions at once, each on its own connection."""
    def ask(q):
        with read() as s:
            return list(s.scalars(q))
    return list(_queries.map(ask, queries))


def side_by_side(*parts) -> list:
    """Build the parts of one page at once. Each part gets its own session."""
    def build(part):
        with read() as s:
            return part(s)
    return list(_pages.map(build, parts))


def remembered(name: str, make, kind: str = "content", keep: float = 3):
    """The last answer, unless something was saved since. Only when the worker is in this process, because then every change is counted here."""
    if get_settings().worker_mode != "embedded":
        return make()
    with _guards[name]:  # several people asking at once share one answer
        at, now = changes(kind), time.monotonic()
        old = _kept.get(name)
        if old and old[0] == at and now - old[1] < keep:
            return old[2]
        if len(_kept) > 300:
            _kept.clear()
        value = make()
        _kept[name] = (at, now, value)
        return value


def iso(d: datetime | None) -> str | None:
    return d.astimezone(IST).isoformat() if d else None


def _state_rows(s: Session):
    found = s.execute(select(
        System, select(WorkerLease.expires_real).where(WorkerLease.id == 1).scalar_subquery(),
        select(func.count()).select_from(Case).where(Case.status == "OPEN").scalar_subquery()).where(System.id == 1)).one()
    rows = s.execute(select(Invoice.status, func.count(), func.sum(Invoice.amount - Invoice.received)).group_by(Invoice.status)).all()
    return found, rows


def _state_now():
    with read() as s:
        return _state_rows(s)


def state(s: Session | None = None) -> dict:
    """Without a session it may answer from memory. The clock is always worked out fresh."""
    cfg = get_settings()
    version = f"{BOOT}-{changes()}" if cfg.worker_mode == "embedded" else None
    (sys, expires, attention), rows = _state_rows(s) if s else remembered("state", _state_now, "all")
    counts, due = {st: n for st, n, _ in rows}, sum(total for st, _, total in rows if st not in FINISHED)
    return dict(
        version=version, sim_now=iso(sim_at(sys, real_now())), day_seconds=sys.day_seconds, paused=sys.clock_paused, sending_paused=sys.sending_paused,
        mail_mode=cfg.mail_mode, ai_mode=cfg.ai_mode, model=cfg.gemini_model if cfg.ai_mode == "gemini" else "keyword reader",
        last_inbox_check=iso(sys.last_inbox_check), mail_error=sys.mail_error, ai_error=sys.ai_error, ai_last_ok=iso(sys.ai_last_ok),
        worker_alive=bool(expires and expires > real_now()), emails_this_run=sys.emails_this_run, max_emails=cfg.max_emails_per_run,
        counts={k: counts.get(k, 0) for k in STATUS_LABEL}, attention=attention,
        outstanding=int(due), can_simulate=cfg.mail_mode == "fake" or bool(cfg.customer_app_password), can_reset=cfg.allow_reset,
        undo_seconds=cfg.undo_seconds, customer_inbox=cfg.customer_email, has_evals=(cfg.evals_dir / "report.json").exists())


def _next(inv: Invoice, promises: list[Promise]) -> dict:
    if inv.status == CHASING and inv.next_action_at:
        name = playbook()[inv.next_step]["name"] if inv.next_step else "Hand to a person"
        return dict(text=name, at=iso(inv.next_action_at))
    if inv.status == PROMISED and promises:
        p = promises[0]
        return dict(text="Payment promised", at=iso(datetime.combine(p.due_date, datetime.min.time(), IST) + timedelta(hours=23, minutes=59)))
    return dict(text={NOT_STARTED: "Waiting to start", "PAID": "Finished", "CLOSED": "Finished"}.get(inv.status, "Needs a person"), at=None)


def summaries(s: Session, invoices: list[Invoice]) -> list[dict]:
    ids = [i.id for i in invoices]
    now = sim_now(s)
    sent, promises, cases = defaultdict(list), defaultdict(list), {}
    emails, promised, opened, events_ = together(
        select(Outbox).where(Outbox.invoice_id.in_(ids)).order_by(Outbox.id),
        select(Promise).where(Promise.invoice_id.in_(ids), Promise.status != "REPLACED").order_by(Promise.due_date),
        select(Case).where(Case.invoice_id.in_(ids), Case.status == "OPEN"),
        select(Event).where(Event.invoice_id.in_(ids), Event.type.in_(
            ["reply_acted", "person_action", "playbook_finished", "promise_missed", "email_unknown", "email_failed"])).order_by(Event.id))
    for o in emails:
        sent[o.invoice_id].append(o)
    for p in promised:
        promises[p.invoice_id].append(p)
    for c in opened:
        cases[c.invoice_id] = c
    marks = defaultdict(list)
    for e in events_:
        marks[e.invoice_id].append(e)
    out = []
    for i in invoices:
        track = [dict(kind="sent", at=iso(o.sent_sim), label=f"{playbook()[o.step]['name']} sent") for o in sent[i.id] if o.status == "SENT"]
        for e in marks[i.id]:
            kind = {"reply_acted": "reply", "person_action": "person"}.get(e.type, "flag")
            label = f"Reply: {e.details.get('understood', 'sent to a person')}" if kind == "reply" else e.reason
            track.append(dict(kind=kind, at=iso(e.sim_time), label=label))
        for p in promises[i.id]:
            when = datetime.combine(p.due_date, datetime.min.time(), IST) + timedelta(hours=12)
            track.append(dict(kind="promise", at=iso(when), state=p.status, label=f"Promised {rs(p.amount or p.group_amount or i.balance)} by {short_date(p.due_date)}"))
        if i.status == CHASING and i.next_action_at:
            at, step = i.next_action_at, i.next_step
            while step:
                track.append(dict(kind="planned", at=iso(at), label=f"{playbook()[step]['name']} planned"))
                step, at = (step + 1, step_time(i, i.round, step + 1, at)) if step < last_step() else (None, at + timedelta(days=gap_before(last_step())))
            track.append(dict(kind="end", at=iso(at), label="Goes to a person if nothing changes"))
        active = [p for p in promises[i.id] if p.status == "ACTIVE"]
        c = cases.get(i.id)
        out.append(dict(
            invoice_no=i.invoice_no, customer=i.customer.name, contact_name=i.customer.contact_name, email=i.customer.email, amount=i.amount, received=i.received,
            balance=i.balance, due_date=i.due_date.isoformat(), days_overdue=(now.date() - i.due_date).days, status=i.status, status_label=STATUS_LABEL[i.status],
            next=_next(i, active), round=i.round, replied=i.replied, track=sorted(track, key=lambda t: t["at"]), closing_note=i.closing_note,
            case=dict(id=c.id, code=primary_reason(c)["code"], label=primary_reason(c)["label"], priority=c.priority) if c else None,
            promises=[dict(due=p.due_date.isoformat(), amount=p.amount, group_amount=p.group_amount, group_invoices=p.group_invoices, precision=p.precision,
                           status=p.status) for p in promises[i.id]]))
    return out


def reading_view(r: Reading | None) -> dict | None:
    if not r:
        return None
    d = r.result or {}
    p = r.parsed or {}
    intent = d.get("intent")
    return dict(accepted=r.accepted, attempts=r.attempt, model=r.model, prompt_version=r.prompt_version, latency_ms=r.latency_ms, tokens_in=r.tokens_in,
                tokens_out=r.tokens_out, checks=r.checks, error=r.error, intent=intent, proposed=p.get("intent"),
                label=INTENT_LABEL.get(intent) if intent else None, sub_type=SUBTYPE_LABEL.get(d.get("sub_type", "none")) if intent == "OTHER" else None,
                evidence=d.get("evidence"), instalments=d.get("instalments", []), paid_amount=d.get("paid_amount"), reference=d.get("payment_reference"),
                deduction=d.get("deduction"), invoice_nos=d.get("invoice_nos", []), flags=d.get("flags", []), lessons=r.lesson_ids)


def message_view(m: Message, reading: Reading | None) -> dict:
    return dict(kind="reply", id=m.id, at=iso(m.received_sim), sender=m.from_email, subject=m.subject, text=m.text, clean_text=m.clean_text, mail_kind=m.kind,
                match_method=m.match_method, invoice_nos=m.invoice_nos, attachments=m.attachments, truncated=m.truncated, hidden_text=m.hidden_text,
                status=m.status, outcome=m.outcome, reading=reading_view(reading))


def replies(s: Session, limit: int = 40) -> list[dict]:
    """Every reply the agent has had, newest first, with what it understood and where the invoice stands now."""
    msgs, customers, invoices, cases_ = together(
        select(Message).where(Message.status != "IGNORED").order_by(Message.id.desc()).limit(limit), select(Customer), select(Invoice), select(Case).where(Case.status == "OPEN"))
    readings = _latest_readings(s, [m.id for m in msgs])
    names, by_no, open_by, open_msg = {c.id: c.name for c in customers}, {i.invoice_no: i for i in invoices}, {c.invoice_id: c.id for c in cases_ if c.invoice_id}, {c.message_id: c.id for c in cases_ if c.message_id}
    out = []
    for m in msgs:
        r = readings.get(m.id)
        d = (r.result or {}) if r else {}
        about = [by_no[n] for n in m.invoice_nos if n in by_no]
        case = next((open_by[i.id] for i in about if i.id in open_by), None) or open_msg.get(m.id)
        special = {"auto": "Automatic reply", "bounce": "Not delivered", "delay": "Delivery delayed", "unreadable": "Couldn't be opened"}.get(m.kind) or ("Looks suspicious" if d.get("suspicious") else None)
        said = d.get("intent")
        label = "Reading now" if m.status == "NEW" else special or (SUBTYPE_LABEL.get(d.get("sub_type"), "other").capitalize() if said == "OTHER" else INTENT_LABEL.get(said) or "Needs a look")
        out.append(dict(id=m.id, at=iso(m.received_sim), customer=names.get(m.customer_id) or m.from_email, invoice_nos=m.invoice_nos, kind="NEW" if m.status == "NEW" else "suspicious" if d.get("suspicious") else m.kind if special else said or "UNCLEAR",
                        label=label, text=(m.clean_text or m.subject or "")[:240], instalments=d.get("instalments", []) if said in ("PROMISE", "PAID") and not special else [], paid_amount=None if special else d.get("paid_amount"),
                        case_id=case, status=about[0].status if about else None))
    return out


def _latest_readings(s: Session, ids: list[int]) -> dict[int, Reading]:
    return {r.message_id: r for r in s.scalars(select(Reading).where(Reading.message_id.in_(ids)).order_by(Reading.id))}


def conversation(s: Session, inv: Invoice) -> list[dict]:
    emails, msgs = together(select(Outbox).where(Outbox.invoice_id == inv.id).order_by(Outbox.id),
                            select(Message).where(Message.invoice_nos.contains([inv.invoice_no])).order_by(Message.id))
    items = [dict(kind="email", id=o.id, at=iso(o.sent_sim), step=playbook()[o.step]["name"], round=o.round, to=o.to_email, subject=o.subject, body=o.body, status=o.status)
             for o in emails]
    readings = _latest_readings(s, [m.id for m in msgs])
    items += [message_view(m, readings.get(m.id)) for m in msgs]
    return sorted(items, key=lambda i: i["at"] or "9999")


def event_view(e: Event, invoice_no: str | None, customer: str | None) -> dict:
    return dict(id=e.id, real_time=iso(e.real_time), sim_time=iso(e.sim_time), invoice_no=invoice_no, customer=customer, actor=e.actor, type=e.type,
                before=STATUS_LABEL.get(e.status_before), after=STATUS_LABEL.get(e.status_after), before_code=e.status_before, after_code=e.status_after,
                reason=e.reason, rule=e.rule, evidence=e.evidence, model=e.model, prompt_version=e.prompt_version, understood=e.details.get("understood"),
                details={k: v for k, v in e.details.items() if k != "understood"})


def events(s: Session, *, invoice_no=None, customer=None, type=None, actor=None, before_id=None, limit=100) -> list[dict]:
    q = select(Event, Invoice.invoice_no, Customer.name).outerjoin(Invoice, Event.invoice_id == Invoice.id).outerjoin(
        Customer, Event.customer_id == Customer.id).order_by(Event.id.desc()).limit(min(limit, 500))
    if invoice_no:
        q = q.where(Invoice.invoice_no == invoice_no)
    if customer:
        q = q.where(Customer.name == customer)
    if type:
        q = q.where(Event.type.in_(type.split(",")))
    if actor:
        q = q.where(Event.actor == actor)
    if before_id:
        q = q.where(Event.id < before_id)
    return [event_view(*row) for row in s.execute(q)]


def _reasons(s: Session, c: Case) -> list[dict]:
    return [{**{k: v for k, v in r.items() if k != "data"}, "hints": hints(s, c.invoice, r) if c.invoice else [], "flags": r["data"].get("flags", []),
             "claim": {k: r["data"].get(k) for k in ("paid_amount", "deduction", "promise_date", "promise_amount") if r["data"].get(k)}} for r in c.reasons]


def cases(s: Session) -> list[dict]:
    rows = s.scalars(select(Case).where(Case.status == "OPEN")).all()
    summary = {x["invoice_no"]: x for x in summaries(s, [c.invoice for c in rows if c.invoice])}
    now = real_now()
    active = defaultdict(list)
    for p in s.scalars(select(Promise).where(Promise.invoice_id.in_([c.invoice_id for c in rows if c.invoice_id]), Promise.status == "ACTIVE").order_by(Promise.due_date, Promise.id)):
        active[p.invoice_id].append(p)
    out = []
    for c in rows:
        top = primary_reason(c)
        quote = next((r["evidence"] for r in reversed(c.reasons) if r["evidence"]), None)
        orphan = s.get(Message, c.message_id) if c.message_id and not c.invoice else None
        out.append(dict(id=c.id, version=c.version, actions=actions_for(s, c, active[c.invoice_id]), priority=c.priority, code=top["code"], label=top["label"], text=top["text"],
                        quote=quote or (orphan.clean_text[:160] if orphan else None), extra=len({r["label"] for r in c.reasons}) - 1,
                        opened_real=iso(c.opened_real), opened_sim=iso(c.opened_sim), waiting_seconds=(now - c.opened_real).total_seconds(),
                        invoice=summary.get(c.invoice.invoice_no) if c.invoice else None, sender=orphan.from_email if orphan else None))
    return sorted(out, key=lambda c: (c["priority"], -(c["invoice"]["balance"] if c["invoice"] else 0), c["opened_real"]))


def case_detail(s: Session, c: Case) -> dict:
    orphan = s.get(Message, c.message_id) if c.message_id and not c.invoice else None
    top = primary_reason(c)
    latest = next((r["message_id"] for r in reversed(c.reasons) if r["message_id"]), None)
    reasons, actions, invoice, talk = side_by_side(
        lambda s: _reasons(s, c), lambda s: actions_for(s, c) if c.status == "OPEN" else [],
        lambda s: summaries(s, [c.invoice])[0] if c.invoice else None, lambda s: conversation(s, c.invoice) if c.invoice else [])
    return dict(id=c.id, version=c.version, status=c.status, priority=c.priority, code=top["code"], label=top["label"], text=top["text"],
                reasons=reasons, suggestion=suggested_action(c), actions=actions,
                opened_real=iso(c.opened_real), opened_sim=iso(c.opened_sim), message_id=latest,
                invoice=invoice, conversation=talk if c.invoice else [message_view(orphan, None)] if orphan else [])


def invoice_detail(s: Session, inv: Invoice) -> dict:
    invoice, talk, history, siblings = side_by_side(
        lambda s: summaries(s, [inv])[0], lambda s: conversation(s, inv), lambda s: events(s, invoice_no=inv.invoice_no, limit=200),
        lambda s: s.scalars(select(Invoice).where(Invoice.customer_id == inv.customer_id, Invoice.id != inv.id).order_by(Invoice.invoice_no)).all())
    return dict(invoice=invoice, conversation=talk, events=history,
                siblings=[dict(invoice_no=x.invoice_no, status=x.status, status_label=STATUS_LABEL[x.status], balance=x.balance) for x in siblings],
                invoice_date=long_date(inv.invoice_date),
                plan=coming(s, inv),
                next_email=preview(inv, (inv.round, inv.next_step or 1, inv.next_action_at or sim_now(s))) if inv.status == NOT_STARTED or (inv.status == CHASING and inv.next_step) else None)


