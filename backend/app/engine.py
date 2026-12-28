"""The rules. AI output never reaches this file unchecked, and only this file changes an invoice's status."""
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from .clock import IST, real_now, sim_now
from .config import get_settings
from .models import Case, Customer, Event, Invoice, Message, Outbox, Promise, UndoEntry
from .text import playbook, render_email, rs, short_date

NOT_STARTED, CHASING, PROMISED, DISPUTED, AWAITING, ON_HOLD, NO_RESPONSE, PAID, CLOSED = (
    "NOT_STARTED", "CHASING", "PROMISED", "DISPUTED", "AWAITING_CONFIRMATION", "ON_HOLD", "NO_RESPONSE", "PAID", "CLOSED")
STATUS_LABEL = {
    NOT_STARTED: "Not started", CHASING: "Chasing", PROMISED: "Promised", DISPUTED: "Disputed",
    AWAITING: "Awaiting confirmation", ON_HOLD: "On hold", NO_RESPONSE: "No response", PAID: "Paid", CLOSED: "Closed"}
FINISHED = {PAID, CLOSED}
WITH_PERSON = {DISPUTED, AWAITING, ON_HOLD, NO_RESPONSE}

# What the agent may do on its own. PAID and CLOSED are missing on purpose.
AGENT_MOVES = {
    NOT_STARTED: {PROMISED, DISPUTED, AWAITING, ON_HOLD},
    CHASING: {PROMISED, DISPUTED, AWAITING, ON_HOLD, NO_RESPONSE},
    PROMISED: {PROMISED, DISPUTED, AWAITING, ON_HOLD},
    DISPUTED: {AWAITING},
    AWAITING: set(),
    ON_HOLD: {DISPUTED, AWAITING},
    NO_RESPONSE: {DISPUTED, AWAITING},
    PAID: set(),
    CLOSED: set(),
}
PERSON_MOVES = {
    NOT_STARTED: {CHASING, PROMISED, DISPUTED, AWAITING, PAID, CLOSED},
    **{st: {CHASING, PROMISED, DISPUTED, AWAITING, PAID, CLOSED} for st in (CHASING, PROMISED, *WITH_PERSON)},
    PAID: set(),
    CLOSED: set(),
}

HIGH, MEDIUM, LOW = 1, 2, 3
REASONS = {  # code: (label, priority)
    "suspicious": ("Suspicious message", HIGH),
    "unknown_sender": ("Unknown sender", HIGH),
    "other_customer": ("Names another customer's invoice", HIGH),
    "conflict": ("Replies don't agree", HIGH),
    "dispute": ("Dispute", HIGH),
    "paid": ("Says paid", HIGH),
    "stop_request": ("Asked us to stop", HIGH),
    "promise_moves": ("Date keeps moving", MEDIUM),
    "promise_missed": ("Promise missed", HIGH),
    "unclear": ("Unclear reply", MEDIUM),
    "delivery": ("Email not delivered", MEDIUM),
    "send_unknown": ("Email may not have gone out", MEDIUM),
    "no_reply": ("No reply", MEDIUM),
    "no_commitment": ("No commitment", MEDIUM),
    "late_reply": ("Reply after closing", MEDIUM),
    "follow_up": ("New reply while waiting", MEDIUM),
    "unmatched": ("Unmatched reply", MEDIUM),
    "new_contact": ("New contact", LOW),
    "more_time": ("Wants more time", LOW),
    "invoice_copy": ("Wants an invoice copy", LOW),
    "question": ("Asked a question", LOW),
}
INTENT_LABEL = {"PROMISE": "Promise to pay", "DISPUTE": "Dispute", "PAID": "Says paid", "OTHER": "Something else",
                "UNCLEAR": "Unclear"}
SUBTYPE_LABEL = {"auto_reply": "automatic reply", "acknowledgement": "acknowledgement", "document_request": "asks for a document",
                 "contact_change": "new contact", "extension_request": "asks for more time", "stop_request": "asks us to stop",
                 "forwarded": "forwarded internally", "other": "no action needed", "none": "no action needed"}


class RuleError(Exception):
    """A change the rules don't allow. Shown to the person as is."""


class Conflict(RuleError):
    """The case changed while someone was looking at it."""


# ---------------------------------------------------------------- log and state

def log(s: Session, type: str, reason: str, *, inv: Invoice | None = None, customer_id: int | None = None,
        actor: str = "agent", before: str | None = None, after: str | None = None, rule: str | None = None,
        evidence: str | None = None, message: Message | None = None, model: str | None = None,
        prompt_version: str | None = None, **details) -> Event:
    e = Event(real_time=real_now(), sim_time=sim_now(s), invoice_id=inv.id if inv else None,
              customer_id=inv.customer_id if inv else customer_id, actor=actor, type=type, status_before=before,
              status_after=after, reason=reason, rule=rule, evidence=evidence, message_id=message.id if message else None,
              model=model, prompt_version=prompt_version, details=details)
    s.add(e)
    return e


def lock_invoice(s: Session, invoice_id: int) -> Invoice:
    """Lock order everywhere: message, invoices, then the system row last. Asking again in the same transaction costs nothing."""
    held = s.info.setdefault("locked", {})
    if invoice_id not in held:
        held[invoice_id] = s.execute(select(Invoice).where(Invoice.id == invoice_id).with_for_update(of=Invoice)
                                     .execution_options(populate_existing=True)).scalar_one()
    return held[invoice_id]


def transition(s: Session, inv: Invoice, to: str, *, actor: str, reason: str, type: str = "status_changed",
               skip_reason: str | None = None, **log_fields) -> Event:
    """The only function that changes an invoice's status: lock, check, update and log in one transaction."""
    inv = lock_invoice(s, inv.id)
    before = inv.status
    allowed = PERSON_MOVES if actor == "person" else AGENT_MOVES
    if to not in allowed[before] and not (actor == "person" and to == before and before not in FINISHED):
        raise RuleError(f"{inv.invoice_no} can't go from {STATUS_LABEL[before]} to {STATUS_LABEL[to]}.")
    inv.status = to
    event = log(s, type, reason, inv=inv, actor=actor, before=before, after=to, **log_fields)
    if to != CHASING:
        if before == CHASING and inv.next_step and inv.next_action_at:
            step = playbook()[inv.next_step]
            log(s, "email_skipped", f"{step['name']} due {short_date(inv.next_action_at.astimezone(IST))} skipped: "
                f"{skip_reason or 'chasing has stopped'}.", inv=inv, actor="system", rule="Nothing is sent once chasing stops")
        inv.next_action_at = None
    return event


# ---------------------------------------------------------------- playbook timing

def gap_before(step: int) -> int:
    """Days between a step and the one before it."""
    days = playbook()
    return days[step]["day"] - days[step - 1]["day"] if step - 1 in days else 0


def last_step() -> int:
    return max(playbook())


def start_chasing(s: Session, inv: Invoice, actor: str = "person", at: datetime | None = None):
    now = sim_now(s)
    at = at or now
    when = "is due now" if at <= now else f"goes out {short_date(at.date())}"
    transition(s, inv, CHASING, actor=actor, type="chase_started", reason=f"Chasing started. The first reminder {when}.",
               rule="The playbook counts from the day chasing starts")
    inv.round, inv.next_step, inv.next_action_at, inv.chase_started_at, inv.replied = 1, 1, at, at, False


def schedule(s: Session, inv: Invoice, on: date | None):
    """A person picks the day the next email goes out. The later playbook steps keep their spacing from it."""
    now, at = sim_now(s), send_day(s, on)
    inv = lock_invoice(s, inv.id)
    if inv.status not in (NOT_STARTED, CHASING):
        raise RuleError(f"{inv.invoice_no} is {STATUS_LABEL[inv.status].lower()}, so no follow-up can be scheduled.")
    if s.scalar(select(Outbox.id).where(Outbox.invoice_id == inv.id, Outbox.status == "SENDING")):
        raise RuleError("An email for this invoice is going out right now. Try again in a moment.")
    if inv.status == NOT_STARTED:
        start_chasing(s, inv, at=at)
        return
    if not inv.next_step:
        inv.round, inv.next_step, _ = resume_plan(s, inv)
    inv.next_action_at = at
    log(s, "person_action", f"{playbook()[inv.next_step]['name']} {'moved to ' + short_date(at.date()) if at > now else 'is going out now'}.", inv=inv, actor="person",
        before=inv.status, after=inv.status, rule="A person can move the next email. Later ones keep their spacing")


def send_day(s: Session, on: date | None) -> datetime:
    """The moment a chosen day stands for. Today, or no day at all, means now."""
    now = sim_now(s)
    today = now.astimezone(IST).date()
    if on and not today <= on <= today + timedelta(days=60):
        raise RuleError("Choose a day from today to 60 days from now.")
    return now if on is None or on == today else datetime.combine(on, time(10), IST)


# ---------------------------------------------------------------- the words of the next email

def chosen(inv: Invoice, rnd: int, step: int) -> dict:
    """What a person chose for one step: its words, its day, both or neither."""
    d = inv.draft
    if not d or d["round"] != rnd:
        return {}
    if "steps" not in d:  # saved before several steps could be planned
        return dict(subject=d["subject"], body=d["body"]) if d["step"] == step else {}
    return d["steps"].get(str(step), {})


def choose(inv: Invoice, rnd: int, step: int, **values):
    """Save or, with None, forget. Choices for an earlier round are dropped."""
    steps = {str(n): c for n in playbook() if (c := chosen(inv, rnd, n))}
    steps[str(step)] = {k: v for k, v in {**steps.get(str(step), {}), **values}.items() if v is not None}
    steps = {k: v for k, v in steps.items() if v}
    inv.draft = dict(round=rnd, steps=steps) if steps else None


def forget_words(inv: Invoice):
    for step in playbook():
        choose(inv, inv.round, step, subject=None, body=None)


def step_time(inv: Invoice, rnd: int, step: int, before: datetime) -> datetime:
    """The day a person picked for this step, or the playbook's gap after the step before it."""
    at = chosen(inv, rnd, step).get("at")
    if at and (at := datetime.fromisoformat(at)) > before:
        return at
    return before + timedelta(days=gap_before(step))


def coming(s: Session, inv: Invoice) -> list[dict]:
    """Every email still to go in this round, with its day and words."""
    if not (inv.status == NOT_STARTED or (inv.status == CHASING and inv.next_step)):
        return []
    step, at = inv.next_step or 1, inv.next_action_at or sim_now(s)
    out = [dict(number=step, **preview(inv, (inv.round, step, at)))]
    while step < last_step():
        step, at = step + 1, step_time(inv, inv.round, step + 1, at)
        out.append(dict(number=step, **preview(inv, (inv.round, step, at))))
    return out


def plan_steps(s: Session, inv: Invoice, wanted: list[dict]):
    """A person sets the day and the words of every email still to go, in one go."""
    inv = lock_invoice(s, inv.id)
    left = [p["number"] for p in coming(s, inv)]
    if not left:
        raise RuleError(f"{inv.invoice_no} has no follow-ups left to schedule.")
    if [w["step"] for w in wanted] != left:
        raise RuleError("One of these emails has gone out since. Look at the plan again.")
    at = send_day(s, wanted[0]["on"])
    days = [at]
    for w in wanted[1:]:
        if not w["on"]:
            raise RuleError("Choose a day for every follow-up.")
        day = send_day(s, w["on"])
        if day.astimezone(IST).date() <= days[-1].astimezone(IST).date():
            raise RuleError("Each follow-up needs a later day than the one before it.")
        days.append(day)
    schedule(s, inv, wanted[0]["on"])
    for w, day in zip(wanted, days):
        write_email(s, inv, inv.round, w["step"], w["subject"], w["body"])
        choose(inv, inv.round, w["step"], at=day.isoformat() if day != at else None)
    if len(wanted) > 1:
        log(s, "person_action", f"{len(wanted)} follow-ups planned: {', '.join(short_date(d.astimezone(IST)) for d in days)}.", inv=inv, actor="person",
            before=inv.status, after=inv.status, rule="Any reply still stops the ones that are left")


def usual_email(inv: Invoice, step: int) -> tuple[str, str]:
    return render_email(step, contact_name=inv.customer.contact_name, invoice_no=inv.invoice_no, amount=inv.balance, due_date=inv.due_date, replied=inv.replied)


def next_email(inv: Invoice, rnd: int, step: int) -> dict:
    """What will be sent for this step: a person's version if there is one, otherwise the playbook's."""
    d = chosen(inv, rnd, step)
    if d.get("body"):
        return dict(subject=d["subject"], body=d["body"], custom=True)
    subject, body = usual_email(inv, step)
    return dict(subject=subject, body=body, custom=False)


def preview(inv: Invoice, plan) -> dict:
    rnd, step, at = plan
    usual = usual_email(inv, step)
    return dict(step=playbook()[step]["name"], to=inv.customer.email, usual=dict(subject=usual[0], body=usual[1]), at=at.astimezone(IST).isoformat(), **next_email(inv, rnd, step))


def write_email(s: Session, inv: Invoice, rnd: int, step: int, subject: str | None, body: str | None):
    """Save a person's words for one step. Nothing given, or the playbook's own words, means the playbook's email."""
    if subject is None and body is None:
        return
    subject, body = " ".join((subject or "").split()), (body or "").replace("\r\n", "\n").strip()
    if not subject or not body:
        raise RuleError("The email needs a subject and a message.")
    if len(subject) > 200 or len(body) > 5000:
        raise RuleError("Keep the subject under 200 characters and the message under 5,000.")
    had = next_email(inv, rnd, step)
    choose(inv, rnd, step, subject=None, body=None)
    usual = next_email(inv, rnd, step)
    if (subject, body) != (usual["subject"], usual["body"].strip()):
        choose(inv, rnd, step, subject=subject, body=body)
    if (subject, body) != (had["subject"], had["body"].strip()):
        name = playbook()[step]["name"]
        log(s, "email_edited", f"{name} rewritten by a person." if chosen(inv, rnd, step).get("body") else f"{name} set back to the usual wording.", inv=inv, actor="person",
            before=inv.status, after=inv.status, step=step, round=rnd, subject=subject, body=body, rule="A person can change the words of the next email")


def edit_next(s: Session, inv: Invoice, subject: str, body: str, on: date | None = None):
    """Change the next email of an invoice that is being chased, or hasn't started."""
    inv = lock_invoice(s, inv.id)
    if inv.status not in (NOT_STARTED, CHASING) or (inv.status == CHASING and not inv.next_step):
        raise RuleError(f"{inv.invoice_no} has no email waiting to go out.")
    if s.scalar(select(Outbox.id).where(Outbox.invoice_id == inv.id, Outbox.status == "SENDING")):
        raise RuleError("This email is going out right now, so it can't be changed.")
    write_email(s, inv, inv.round, inv.next_step or 1, subject, body)
    if on:
        schedule(s, inv, on)


def resume_plan(s: Session, inv: Invoice) -> tuple[int, int, datetime]:
    """Next unsent step, one interval from now. If all were sent, a new round with the final notice only."""
    now = sim_now(s)
    if inv.next_step:
        return inv.round, inv.next_step, step_time(inv, inv.round, inv.next_step, now)
    if inv.chase_started_at is None:
        return inv.round, 1, now
    final = last_step()
    return inv.round + 1, final, now + timedelta(days=gap_before(final))


def describe_plan(plan) -> str:
    rnd, step, at = plan
    return f"{playbook()[step]['name']} goes out {short_date(at.astimezone(IST))}"


def resume(s: Session, inv: Invoice, reason: str, *, on: date | None = None, subject: str | None = None, body: str | None = None, **log_fields):
    """Back to chasing. A person may choose the day and the words of the next email."""
    plan = resume_plan(s, inv)
    if on:
        plan = (*plan[:2], send_day(s, on))
    write_email(s, inv, *plan[:2], subject, body)
    drop_promises(s, inv)
    transition(s, inv, CHASING, actor="person", reason=f"{reason} {describe_plan(plan)}.", type="person_action", **log_fields)
    inv.round, inv.next_step, inv.next_action_at = plan
    inv.chase_started_at = inv.chase_started_at or sim_now(s)


# ---------------------------------------------------------------- promises and cases

def active_promises(s: Session, inv: Invoice) -> list[Promise]:
    return list(s.scalars(select(Promise).where(Promise.invoice_id == inv.id, Promise.status == "ACTIVE")
                          .order_by(Promise.due_date, Promise.id)))


def drop_promises(s: Session, inv: Invoice, status: str = "REPLACED"):
    for p in active_promises(s, inv):
        p.status = status


def open_case_for(s: Session, inv: Invoice) -> Case | None:
    return s.scalar(select(Case).where(Case.invoice_id == inv.id, Case.status == "OPEN").with_for_update(of=Case))


def add_case(s: Session, inv: Invoice | None, code: str, text: str, *, message: Message | None = None,
             evidence: str | None = None, **data) -> Case:
    """One open case per invoice. New reasons join it."""
    label, priority = REASONS[code]
    now = sim_now(s)
    entry = dict(code=code, label=label, priority=priority, text=text, evidence=evidence,
                 message_id=message.id if message else None, at_sim=now.isoformat(), at_real=real_now().isoformat(), data=data)
    case = open_case_for(s, inv) if inv else None
    if case:
        case.reasons = [*case.reasons, entry]
        case.priority = min(case.priority, priority)
        case.version += 1
    else:
        case = Case(invoice_id=inv.id if inv else None, message_id=message.id if message and not inv else None,
                    priority=priority, reasons=[entry], opened_real=real_now(), opened_sim=now)
        s.add(case)
    s.flush()
    return case


def resolve_case(s: Session, case: Case | None, resolution: str, note: str | None = None):
    if case and case.status == "OPEN":
        case.status, case.resolution, case.note, case.resolved_real = "RESOLVED", resolution, note, real_now()
        case.version += 1
        s.flush()


def primary_reason(case: Case) -> dict:
    top = min(r["priority"] for r in case.reasons)
    return [r for r in case.reasons if r["priority"] == top][-1]


# ---------------------------------------------------------------- acting on a checked reading

@dataclass
class Instalment:
    due: date
    amount: int | None
    precision: str = "day"
    phrase: str | None = None

    def words(self) -> str:
        return f"{rs(self.amount) + ' ' if self.amount else ''}by {short_date(self.due)}"


@dataclass
class CheckedReading:
    """A reading after every guardrail. Amounts and dates were settled by code, not by the model."""
    intent: str
    sub_type: str = "none"
    invoice_nos: list[str] = field(default_factory=list)
    instalments: list[Instalment] = field(default_factory=list)
    paid_amount: int | None = None
    payment_reference: str | None = None
    deduction: str = "none"
    evidence: str | None = None
    dispute_reason: str | None = None
    suspicious: bool = False
    flags: list[str] = field(default_factory=list)
    unclear_because: str | None = None
    other_customer: bool = False

    def to_json(self) -> dict:
        d = {k: v for k, v in self.__dict__.items() if k != "instalments"}
        d["instalments"] = [dict(due=i.due.isoformat(), amount=i.amount, precision=i.precision, phrase=i.phrase)
                            for i in self.instalments]
        return d


def save_promises(s: Session, inv: Invoice, r: CheckedReading, msg: Message | None):
    drop_promises(s, inv)
    # With several invoices and one lump sum we know the total, not the split. We don't guess it.
    grouped = len(r.invoice_nos) > 1 and any(i.amount for i in r.instalments)
    for i in r.instalments:
        s.add(Promise(invoice_id=inv.id, amount=None if grouped else (i.amount or inv.balance),
                      group_amount=i.amount if grouped else None, group_invoices=r.invoice_nos if grouped else [],
                      due_date=i.due, precision=i.precision, message_id=msg.id if msg else None))
    s.flush()


def _promise_words(r: CheckedReading) -> str:
    return " and ".join(i.words() for i in r.instalments)


def _paid_words(r: CheckedReading) -> str:
    bits = [f"The customer says they paid{' ' + rs(r.paid_amount) if r.paid_amount else ''}"]
    if len(r.invoice_nos) > 1 and r.paid_amount:
        bits[0] += f" across {', '.join(r.invoice_nos)}, without saying how it was split"
    if r.payment_reference:
        bits.append(f"reference {r.payment_reference}")
    if r.deduction != "none":
        bits.append({"tds": "after deducting TDS", "credit_note": "against a credit note", "advance": "against an advance"}[r.deduction])
    out = ", ".join(bits) + "."
    if r.instalments:
        out += f" They promise {_promise_words(r)}."
    return out


MAX_DATE_MOVES = 2


def hold_siblings(s: Session, inv: Invoice, code: str, text: str, msg: Message | None, **data):
    """Some news is about the address, not one invoice. Chasing also pauses on the customer's other invoices."""
    for iid in s.scalars(select(Invoice.id).where(Invoice.customer_id == inv.customer_id, Invoice.id != inv.id, Invoice.status == CHASING).order_by(Invoice.id)).all():
        other = lock_invoice(s, iid)
        if other.status == CHASING:
            add_case(s, other, code, text, message=msg, **({**data, "step": other.next_step or last_step()} if "step" in data else data))
            transition(s, other, ON_HOLD, actor="agent", type="reply_acted", reason=text, rule="Problems with an address pause every invoice sent to it",
                       message=msg, skip_reason="this address should not be emailed")


def apply_reading(s: Session, inv: Invoice, r: CheckedReading, msg: Message | None, *, actor: str = "agent",
                  model: str | None = None, prompt_version: str | None = None, lessons: list[int] | None = None) -> str:
    """Turn one checked reading into one action on one invoice. Returns what happened, in plain words."""
    inv = lock_invoice(s, inv.id)
    by_person = actor == "person"
    meta = dict(message=msg, evidence=r.evidence, model=model, prompt_version=prompt_version,
                type="reading_corrected" if by_person else "reply_acted",
                understood=INTENT_LABEL[r.intent] + (f", {SUBTYPE_LABEL[r.sub_type]}" if r.intent == "OTHER" else ""),
                **({"lessons": lessons} if lessons else {}))
    waiting = inv.status in WITH_PERSON and not by_person
    status = inv.status

    def note(reason: str, rule: str) -> str:
        m = dict(meta)
        log(s, m.pop("type"), reason, inv=inv, actor=actor, before=status, after=status, rule=rule, **m)
        return reason

    def move(to: str, reason: str, rule: str, skip: str) -> str:
        transition(s, inv, to, actor=actor, reason=reason, rule=rule, skip_reason=skip, **meta)
        return reason

    def case(code: str, text: str, **data):
        add_case(s, inv, code, text, message=msg, evidence=r.evidence, **data)

    if r.intent == "OTHER" and r.sub_type == "auto_reply":
        return note("Automatic reply logged. Chasing continues as planned.", "Automatic replies never count as an answer")

    if not by_person:
        inv.replied = True
    if status in FINISHED:
        text = f"The customer wrote after this invoice was {STATUS_LABEL[status].lower()}."
        case("late_reply", text, understood=meta["understood"])
        return note(f"{text} It stays {STATUS_LABEL[status].lower()} until a person decides.", "Finished invoices never reopen on their own")

    if (r.suspicious or r.other_customer) and not by_person:
        code = "other_customer" if r.other_customer else "suspicious"
        text = ("This reply names an invoice that belongs to another customer." if r.other_customer else
                "This reply looks like it is trying to instruct the agent. Nothing in it was acted on.")
        case(code, text, flags=r.flags)
        rule = "Suspicious replies pause chasing and go to a person"
        return note(text, rule) if waiting else move(ON_HOLD, text, rule, "the last reply looks suspicious")

    if by_person:
        resolve_case(s, open_case_for(s, inv), "corrected")

    if r.intent == "PROMISE":
        words = _promise_words(r)
        if waiting:
            first = r.instalments[0]
            case("follow_up", f"The customer now promises to pay {words}.", promise_date=first.due.isoformat(), promise_amount=first.amount)
            return note(f"Customer now promises {words}. Added to the open case.", "Replies to a case that is with a person join that case")
        save_promises(s, inv, r, msg)
        moved = len(set(s.scalars(select(Promise.message_id).where(Promise.invoice_id == inv.id, Promise.message_id.is_not(None))))) - 1
        if not by_person and moved >= MAX_DATE_MOVES:
            case("promise_moves", f"The customer has now changed the payment date {moved} times. The new date is saved, but a person should look.")
        return move(PROMISED, f"Customer promised to pay {words}.", "A promise stops chasing until the promised day has passed",
                    f"customer promised {short_date(r.instalments[0].due)}")

    if r.intent == "DISPUTE":
        text = f"The customer disputes this invoice: “{r.dispute_reason or r.evidence or 'no reason recorded'}”"
        if waiting and status == AWAITING:
            case("conflict", "The customer said this was paid, and now disputes it.")
            return note("Dispute received after a payment claim. Added to the open case.", "Replies that don't agree go to a person")
        case("dispute", text)
        if waiting and status == DISPUTED:
            return note("More detail on the dispute. Added to the open case.", "Replies to a case that is with a person join that case")
        drop_promises(s, inv)
        return move(DISPUTED, "Customer disputes the invoice.", "Disputes stop chasing and go to a person", "customer disputes the invoice")

    if r.intent == "PAID":
        text = _paid_words(r)
        data = dict(paid_amount=r.paid_amount, reference=r.payment_reference, deduction=r.deduction, invoices=r.invoice_nos,
                    attachments=msg.attachments if msg else [])
        if waiting and status == AWAITING:
            case("follow_up", text, **data)
            return note("Another payment message. Added to the open case.", "Replies to a case that is with a person join that case")
        disputed = status == DISPUTED and not by_person
        if disputed:
            case("conflict", f"The customer disputed this invoice, and now says it is paid. {text}", **data)
        else:
            case("paid", text, **data)
        if r.instalments:
            save_promises(s, inv, r, msg)
        else:
            drop_promises(s, inv)
        return move(AWAITING, "Customer says they have paid." + (" This doesn't agree with their earlier dispute." if disputed else ""),
                    "Only a person can confirm a payment", "customer says they have paid")

    if r.intent == "UNCLEAR":
        text = r.unclear_because or "This reply needs a person. It could mean more than one thing, or it isn't something the agent should answer."
        case("unclear", text)
        rule = "When unsure, stop and ask"
        return note(text, rule) if waiting else move(ON_HOLD, text, rule, "the last reply was unclear")

    # OTHER
    if r.sub_type == "stop_request":
        text = "The customer asked us to stop emailing this address."
        case("stop_request", text)
        if not by_person:
            hold_siblings(s, inv, "stop_request", f"The customer asked us to stop emailing this address, in a reply about {inv.invoice_no}.", msg)
        rule = "A stop request pauses chasing until a person decides"
        return note(text, rule) if waiting else move(ON_HOLD, text, rule, "customer asked us to stop")
    side = {"contact_change": ("new_contact", "The customer gave a different contact. It has not been changed."),
            "extension_request": ("more_time", "The customer asked for more time. No new date is agreed yet."),
            "document_request": ("invoice_copy", "The customer needs a document before they can process this.")}.get(r.sub_type)
    if not side and r.sub_type in ("other", "acknowledgement") and msg and "?" in msg.clean_text:
        side = ("question", "The customer asked something. The agent doesn't answer questions, so someone should.")
    if by_person:
        if status in (CHASING, PROMISED, NOT_STARTED):
            return note("Marked as needing no action. Nothing else changes.", "A person corrected the reading")
        resume(s, inv, "Corrected: this reply needs no action.", **{k: v for k, v in meta.items() if k != "type"})
        return "Chasing resumes."
    if side:
        case(side[0], side[1])
        return note(f"{side[1]} {'Added to the open case.' if waiting else 'Chasing continues meanwhile.'}",
                    "Requests go to a person without stopping the playbook")
    if waiting:
        case("follow_up", f"The customer replied again ({SUBTYPE_LABEL[r.sub_type]}).")
        return note("Reply added to the open case.", "Replies to a case that is with a person join that case")
    return note(f"Reply logged ({SUBTYPE_LABEL[r.sub_type]}). " + ("Chasing continues." if status == CHASING else "Nothing changes."),
                "Anything without a commitment is logged and the playbook continues")


# ---------------------------------------------------------------- time passing

def customers_with_unread(s: Session) -> set[int]:
    return set(s.scalars(select(Message.customer_id).where(Message.status == "NEW", Message.customer_id.is_not(None))))


def check_promises(s: Session):
    """A promise is missed only once its day has fully passed."""
    today = sim_now(s).date()
    busy = customers_with_unread(s)
    late = s.scalars(select(Promise).where(Promise.status == "ACTIVE", Promise.due_date < today).order_by(Promise.invoice_id, Promise.id)).all()
    for p in late:
        inv = lock_invoice(s, p.invoice_id)
        s.refresh(p)
        if p.status != "ACTIVE" or inv.customer_id in busy:
            continue
        p.status = "MISSED"
        if inv.status in FINISHED:
            continue
        amount = p.group_amount or p.amount
        text = f"{rs(amount) if amount else 'Payment'} was promised by {short_date(p.due_date)}. That day has passed without a confirmed payment."
        add_case(s, inv, "promise_missed", text, promise_amount=amount, promise_date=p.due_date.isoformat())
        rule = "A missed promise goes to a person"
        if inv.status == PROMISED:
            transition(s, inv, ON_HOLD, actor="agent", reason=text, rule=rule, type="promise_missed")
        else:
            log(s, "promise_missed", text, inv=inv, before=inv.status, after=inv.status, rule=rule)


def check_finished_playbooks(s: Session):
    now = sim_now(s)
    busy = customers_with_unread(s)
    for iid in s.scalars(select(Invoice.id).where(Invoice.status == CHASING, Invoice.next_step.is_(None),
                                                  Invoice.next_action_at <= now).order_by(Invoice.id)).all():
        inv = lock_invoice(s, iid)
        if inv.status != CHASING or inv.next_step or inv.customer_id in busy:
            continue
        code = "no_commitment" if inv.replied else "no_reply"
        text = ("All follow-ups are sent. The customer replied, but never gave a payment date." if inv.replied else
                "All follow-ups are sent and the customer has not replied.")
        add_case(s, inv, code, text)
        transition(s, inv, NO_RESPONSE, actor="agent", reason=text, type="playbook_finished",
                   rule="One interval after the final notice, a person takes over")


# ---------------------------------------------------------------- what a person can do

def actions_for(s: Session, case: Case, promises: list[Promise] | None = None) -> list[dict]:
    """The buttons on a case, each with the exact effect it will have. The API refuses anything not listed here."""
    inv = case.invoice
    if inv is None:
        return [dict(id="choose_invoice", label="Choose invoice", effect="The reply is read again as an answer to that invoice.", needs="invoice"),
                dict(id="ignore", label="Ignore", effect="The reply stays in the log. Nothing else changes.")]
    codes = {r["code"] for r in case.reasons}
    steps = resume_plan(s, inv)
    plan = describe_plan(steps)
    mail = dict(needs="message", email=preview(inv, steps))  # shown first, so a person can change it
    later = [p for p in (active_promises(s, inv) if promises is None else promises) if p.due_date >= sim_now(s).date()]
    resume_ = lambda label: dict(id="resume", label=label, effect=f"Chasing resumes. {plan}.", **mail)
    close = dict(id="close", label="Close with a note", effect="The invoice is closed. No more emails are sent.", needs="note")
    agree = dict(id="set_promise", label="Agree a date", effect="Chasing waits until that day has passed.", needs="promise")
    received = dict(id="payment_received", label="Payment received", effect="Marks the invoice paid, or keeps chasing any balance.", needs="amount")
    contact = dict(id="update_contact", label="Update contact", needs="contact",
                   effect="Future emails go to the new address." + (f" Chasing resumes. {plan}." if inv.status == ON_HOLD else ""))
    if inv.status == ON_HOLD:
        contact["email"] = mail["email"]
    st = inv.status
    if st in FINISHED:
        return [dict(id="handled", label="Mark handled", effect=f"The invoice stays {STATUS_LABEL[st].lower()}.")]
    if st == AWAITING:
        disputed = any(c in codes for c in ("dispute",))
        if disputed:
            back = "The payment claim is set aside and the dispute stays open."
        elif later:
            back = f"Returns to Promised, due {short_date(later[0].due_date)}."
        else:
            back = f"Chasing resumes. {plan}."
        out = [received, dict(id="not_received", label="Not received", effect=back, **({} if disputed or later else mail))]
        return out + ([resume_("Dispute resolved")] if disputed else []) + [close]
    if st == DISPUTED:
        return [resume_("Resolved, resume chasing"), close, agree]
    if st == ON_HOLD:
        if codes & {"delivery", "send_unknown"}:
            again = (inv.round + 1, failed_step(case), sim_now(s))
            return [dict(id="retry", label="Send it again", effect="Starts a new round from the step that failed, sent right away.", needs="message", email=preview(inv, again)), contact, close]
        if "stop_request" in codes:
            return [contact, resume_("Resume chasing"), close]
        if "promise_missed" in codes:
            return [resume_("Resume chasing"), received, agree, close]
        return [resume_("Resume chasing"), agree, close]
    if st == NO_RESPONSE:
        return [resume_("Resume chasing"), agree, close]
    low = [agree] if "more_time" in codes else [contact] if "new_contact" in codes else []
    if st == CHASING and inv.next_step:
        low.append(dict(id="edit_email", label="Write the next email", needs="message", email=preview(inv, (inv.round, inv.next_step, inv.next_action_at)),
                        effect="Answer them in your own words, now or on a day you choose."))
    return low + [dict(id="handled", label="Mark handled", effect="Removes this from the list. The playbook carries on.")]


def failed_step(case: Case) -> int:
    return next((r["data"]["step"] for r in reversed(case.reasons) if r["data"].get("step")), None) or case.invoice.next_step or last_step()


def suggested_action(case: Case) -> str:
    """Fixed advice per reason. Not AI text."""
    return {
        "suspicious": "Read the message. If it is genuine, choose the correct reading.",
        "unknown_sender": "Check who sent this before you do anything with it.",
        "other_customer": "Check which invoice they mean. Never confirm another customer's details.",
        "conflict": "Check the bank statement first, then settle the dispute.",
        "dispute": "Check the claim with the warehouse or sales team.",
        "paid": "Look for the payment in the bank statement.",
        "stop_request": "Find the right contact for this customer, or call them.",
        "promise_moves": "Call them. A date that keeps moving is often a dispute or a cash problem.",
        "promise_missed": "Check whether the money arrived. If not, resume chasing or call.",
        "unclear": "Read the message and choose what it means.",
        "delivery": "The address may be wrong. Ask the customer for the right one.",
        "send_unknown": "Check the Sent folder. If the email isn't there, send it again.",
        "no_reply": "Emails aren't working here. A phone call is the usual next step.",
        "no_commitment": "They are reading the emails. Ask for a date on the phone.",
        "late_reply": "Read the message. Nothing has changed on the invoice.",
        "follow_up": "Read the new message before you decide.",
        "unmatched": "Choose the invoice this belongs to, or ignore it.",
        "new_contact": "Confirm the new contact before changing it.",
        "more_time": "Agree a date if the request is reasonable.",
        "question": "Answer them, then mark this handled.",
        "invoice_copy": "Send the document, then mark this handled.",
    }[primary_reason(case)["code"]]


def allowed_address(email: str) -> bool:
    """Only the demo customer inbox and its plus addresses can ever be emailed."""
    base = get_settings().customer_email
    local, _, domain = base.partition("@")
    to_local, _, to_domain = email.lower().strip().partition("@")
    return to_domain == domain and (to_local == local or to_local.startswith(local + "+")) and all(
        c.isalnum() or c in "+-_." for c in to_local)


def _snapshot(s: Session, inv: Invoice) -> dict:
    case = s.scalar(select(Case).where(Case.invoice_id == inv.id, Case.status == "OPEN"))
    iso = lambda d: d.astimezone(timezone.utc).isoformat() if d else None  # one time zone, so before and after can be compared
    return dict(status=inv.status, received=inv.received, round=inv.round, next_step=inv.next_step,
                next_action_at=iso(inv.next_action_at), chase_started_at=iso(inv.chase_started_at),
                closing_note=inv.closing_note, draft=inv.draft, email=inv.customer.email, case_id=case.id if case else None,
                case_version=case.version if case else None, reasons=case.reasons if case else None,
                promises={str(p.id): p.status for p in s.scalars(select(Promise).where(Promise.invoice_id == inv.id))})


def with_undo(s: Session, inv: Invoice, label: str, fn) -> UndoEntry:
    inv = lock_invoice(s, inv.id)
    before = _snapshot(s, inv)
    fn()
    s.flush()
    u = UndoEntry(invoice_id=inv.id, label=label, snapshot=before, after=_snapshot(s, inv),
                  expires_real=real_now() + timedelta(seconds=get_settings().undo_seconds))
    s.add(u)
    s.flush()
    return u


def undo(s: Session, undo_id: int):
    u = s.scalar(select(UndoEntry).where(UndoEntry.id == undo_id).with_for_update())
    if not u or u.used:
        raise RuleError("There is nothing to undo.")
    if real_now() > u.expires_real:
        raise RuleError("It's too late to undo this. Use the actions on the invoice instead.")
    inv = lock_invoice(s, u.invoice_id)
    if _snapshot(s, inv) != u.after:
        raise RuleError("This invoice has changed since, so it can't be undone.")
    b, parse = u.snapshot, lambda v: datetime.fromisoformat(v) if v else None
    was = inv.status
    inv.status, inv.received, inv.round, inv.next_step = b["status"], b["received"], b["round"], b["next_step"]
    inv.next_action_at, inv.chase_started_at = parse(b["next_action_at"]), parse(b["chase_started_at"])
    inv.closing_note, inv.draft, inv.customer.email = b["closing_note"], b.get("draft"), b["email"]
    for p in s.scalars(select(Promise).where(Promise.invoice_id == inv.id)):
        p.status = b["promises"].get(str(p.id), "REPLACED")
    current = open_case_for(s, inv)
    if current and current.id != b["case_id"]:
        resolve_case(s, current, "undone")
    if b["case_id"]:
        case = s.get(Case, b["case_id"])
        case.status, case.resolution, case.resolved_real, case.note = "OPEN", None, None, None
        case.reasons, case.version = b["reasons"], case.version + 1
    u.used = True
    log(s, "undone", f"Undone: {u.label}.", inv=inv, actor="person", before=was, after=inv.status, rule="Undo works for 10 seconds")


def record_payment(s: Session, inv: Invoice, amount: int | None, settle_rest: bool, note: str | None = None):
    inv = lock_invoice(s, inv.id)
    amount = inv.balance if amount is None else amount
    if amount <= 0 or amount > inv.balance:
        raise RuleError(f"Enter an amount between Rs 1 and {rs(inv.balance)}.")
    was_disputed = any(r["code"] == "dispute" for c in [open_case_for(s, inv)] if c for r in c.reasons)
    inv.received += amount
    forget_words(inv)  # they may name the old balance
    rest = inv.balance
    extra = f" {note}" if note else ""
    if rest == 0 or settle_rest:
        drop_promises(s, inv, "KEPT")
        resolve_case(s, open_case_for(s, inv), "payment_received", note)
        transition(s, inv, PAID, actor="person", type="person_action", rule="Only a person can confirm a payment", skip_reason="payment confirmed",
                   reason=f"{rs(amount)} confirmed as received." + (f" The remaining {rs(rest)} is treated as settled." if rest else "") + extra)
        return
    # Part payment: what is left is worked out here, never by the AI.
    today = sim_now(s).date()
    promises = active_promises(s, inv)
    settled = 0
    for p in promises:
        if p.amount and settled + p.amount <= amount and len(promises) > 1 and p.due_date <= today:
            p.status, settled = "KEPT", settled + p.amount
    left = [p for p in active_promises(s, inv) if p.due_date >= today]
    head = f"{rs(amount)} confirmed as received.{extra} {rs(rest)} is still due."
    resolve_case(s, open_case_for(s, inv), "part_payment", note)
    if was_disputed:
        add_case(s, inv, "dispute", f"{rs(amount)} was received, but the dispute over the rest is still open.")
        transition(s, inv, DISPUTED, actor="person", type="person_action", reason=f"{head} The dispute stays open.", rule="A payment doesn't settle a dispute")
    elif left:
        for p in left:
            if p.amount and p.amount > rest:
                p.amount = rest
        transition(s, inv, PROMISED, actor="person", type="person_action", reason=f"{head} Promised by {short_date(left[0].due_date)}.",
                   rule="A promise stops chasing until the promised day has passed")
    else:
        resume(s, inv, head, rule="Any balance without a promise is chased")


def act(s: Session, case_id: int, action: str, *, version: int, note: str | None = None, amount: int | None = None,
        settle_rest: bool = False, due: date | None = None, email: str | None = None, contact_name: str | None = None,
        subject: str | None = None, body: str | None = None, send_on: date | None = None) -> UndoEntry | None:
    case = s.scalar(select(Case).where(Case.id == case_id))
    if not case:
        raise RuleError("This case no longer exists.")
    inv = lock_invoice(s, case.invoice_id) if case.invoice_id else None
    case = s.execute(select(Case).where(Case.id == case_id).with_for_update(of=Case).execution_options(populate_existing=True)).scalar_one()
    if case.status != "OPEN" or case.version != version:
        raise Conflict("This case changed while you were looking at it. Here is the latest version.")
    offered = {a["id"]: a for a in actions_for(s, case)}
    if action not in offered:
        raise RuleError("That action isn't available for this case.")
    note = (note or "").strip() or None

    if inv is None:
        resolve_case(s, case, action, note)
        msg = s.get(Message, case.message_id)
        msg.status, msg.outcome = "IGNORED", "Ignored by a person."
        log(s, "person_action", "Unmatched reply ignored.", actor="person", message=msg)
        return None

    words = dict(on=send_on, subject=subject, body=body)

    def run():
        if action == "payment_received":
            record_payment(s, inv, amount, settle_rest, note)
        elif action == "not_received":
            if any(r["code"] == "dispute" for r in case.reasons):
                case.reasons = [r for r in case.reasons if r["code"] == "dispute"]
                case.version += 1
                transition(s, inv, DISPUTED, actor="person", type="person_action", rule="An open dispute is settled before chasing resumes",
                           reason="Payment not received. The earlier dispute is still open, so chasing stays stopped.")
                return
            later = [p for p in active_promises(s, inv) if p.due_date >= sim_now(s).date()]
            resolve_case(s, case, action, note)
            if later:
                transition(s, inv, PROMISED, actor="person", type="person_action", rule="A later promise still stands",
                           reason=f"Payment not received. Waiting for the promise due {short_date(later[0].due_date)}.")
            else:
                resume(s, inv, "Payment not received, so chasing resumes.", **words)
        elif action == "resume":
            resolve_case(s, case, action, note)
            resume(s, inv, "Chasing resumed by a person." + (f" {note}" if note else ""), **words)
        elif action == "close":
            if not note:
                raise RuleError("Closing an invoice needs a note.")
            resolve_case(s, case, action, note)
            drop_promises(s, inv)
            inv.closing_note = note
            transition(s, inv, CLOSED, actor="person", type="person_action", reason=f"Closed: {note}", rule="Closing always needs a note",
                       skip_reason="the invoice was closed")
        elif action == "set_promise":
            today = sim_now(s).date()
            if not due or not today <= due <= today + timedelta(days=60):
                raise RuleError(f"Choose a date from today to {short_date(today + timedelta(days=60))}.")
            if amount is not None and not 0 < amount <= inv.balance:
                raise RuleError(f"Enter an amount between Rs 1 and {rs(inv.balance)}.")
            r = CheckedReading("PROMISE", invoice_nos=[inv.invoice_no], instalments=[Instalment(due, amount)])
            resolve_case(s, case, action, note)
            save_promises(s, inv, r, None)
            transition(s, inv, PROMISED, actor="person", type="person_action", reason=f"Agreed with the customer: {_promise_words(r)}.",
                       rule="A promise stops chasing until the promised day has passed", skip_reason=f"payment agreed for {short_date(due)}")
        elif action == "update_contact":
            new = (email or "").strip().lower()
            if not allowed_address(new):
                raise RuleError(f"This demo can only email {get_settings().customer_email.replace('@', '+name@')}. Use an address like that.")
            old, inv.customer.email = inv.customer.email, new
            if contact_name and contact_name.strip():
                inv.customer.contact_name = contact_name.strip()
            log(s, "contact_changed", f"Contact changed from {old} to {new}.", inv=inv, actor="person", rule="Only a person can change a contact")
            resolve_case(s, case, action, note)
            if inv.status == ON_HOLD:
                resume(s, inv, "Contact updated, so chasing resumes.", **words)
        elif action == "retry":
            step, at = failed_step(case), send_day(s, send_on)
            write_email(s, inv, inv.round + 1, step, subject, body)
            resolve_case(s, case, action, note)
            transition(s, inv, CHASING, actor="person", type="person_action", rule="Only a person can send an email again",
                       reason=f"{playbook()[step]['name']} will be sent again in a new round.")
            inv.round, inv.next_step, inv.next_action_at = inv.round + 1, step, at
        elif action == "edit_email":
            edit_next(s, inv, subject or "", body or "", send_on)
            resolve_case(s, case, action, note)
        elif action == "handled":
            resolve_case(s, case, action, note)
            log(s, "person_action", "Marked as handled." + (f" {note}" if note else ""), inv=inv, actor="person", before=inv.status, after=inv.status)

    return with_undo(s, inv, offered[action]["label"], run)
