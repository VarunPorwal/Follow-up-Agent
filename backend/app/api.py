import hmac
import json
import logging
import os
import threading
from contextlib import asynccontextmanager
from datetime import date
from typing import Literal

from fastapi import APIRouter, Depends, FastAPI, Header, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import select

from . import engine, views
from .awake import stay_awake
from .clock import set_clock, sim_now, system
from .config import get_settings
from .db import read, tx, warm
from .engine import CheckedReading, Conflict, Instalment, RuleError, log
from .mail.simulate import customer_reply, samples, send_as_customer
from .mail.transport import Ambiguous, NotSent, Refused
from .models import Case, Invoice, Lesson, Message, Reading
from .pipeline import CHOSEN
from .seed import seed
from .worker import wake_worker


@asynccontextmanager
async def lifespan(app: FastAPI):
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    if os.environ.get("RENDER") and not get_settings().api_key:
        raise RuntimeError("Set API_KEY before putting the backend on the internet.")
    warm()
    seed()
    worker = thread = None
    if get_settings().worker_mode == "embedded":
        from .worker import Worker
        worker = Worker()
        thread = threading.Thread(target=worker.run, name="worker")
        thread.start()
    stop = threading.Event()
    if get_settings().render_external_url:
        threading.Thread(target=stay_awake, args=(stop,), name="stay-awake", daemon=True).start()
    yield
    stop.set()
    if worker:
        worker.stop_event.set()
        thread.join(timeout=30)


def require_key(x_api_key: str = Header(default="")):
    key = get_settings().api_key
    if key and not hmac.compare_digest(x_api_key.encode(), key.encode()):
        raise HTTPException(401, "Wrong or missing API key.")


app = FastAPI(title="Follow-Up Agent", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.exception_handler(RuleError)
def rule_error(_, e: RuleError):
    return JSONResponse({"detail": str(e)}, 409 if isinstance(e, Conflict) else 422)


@app.exception_handler(ValueError)
def value_error(_, e: ValueError):
    return JSONResponse({"detail": str(e)}, 422)


@app.api_route("/health", methods=["GET", "HEAD"])  # uptime monitors often send HEAD
def health():
    with read() as s:
        system(s)
    return {"ok": True}


r = APIRouter(prefix="/api", dependencies=[Depends(require_key)])


def _invoice(s, no: str, lock=False) -> Invoice:
    inv = s.scalar(select(Invoice).where(Invoice.invoice_no == no))
    if not inv:
        raise HTTPException(404, "That invoice doesn't exist.")
    return engine.lock_invoice(s, inv.id) if lock else inv


# ---- reading

@r.get("/state")
def get_state():
    return views.state()


@r.get("/cases")
def get_cases():
    def make():
        with read() as s:
            return views.cases(s)
    return views.remembered("cases", make)


@r.get("/cases/{case_id}")
def get_case(case_id: int):
    with read() as s:
        c = s.get(Case, case_id)
        if not c:
            raise HTTPException(404, "That case doesn't exist.")
        return views.case_detail(s, c)


@r.get("/invoices")
def get_invoices():
    def make():
        with read() as s:
            return views.summaries(s, list(s.scalars(select(Invoice).order_by(Invoice.invoice_no))))
    return views.remembered("invoices", make)


@r.get("/replies")
def get_replies():
    def make():
        with read() as s:
            return views.replies(s)
    return views.remembered("replies", make)


@r.get("/invoices/{no}")
def get_invoice(no: str):
    def make():
        with read() as s:
            return views.invoice_detail(s, _invoice(s, no))
    return views.remembered(f"invoice {no}", make)


@r.get("/events")
def get_events(invoice_no: str | None = None, customer: str | None = None, type: str | None = None, actor: str | None = None,
               before_id: int | None = None, limit: int = 100):
    with read() as s:
        return views.events(s, invoice_no=invoice_no, customer=customer, type=type, actor=actor, before_id=before_id, limit=limit)


@r.get("/evals")
def get_evals():
    path = get_settings().evals_dir / "report.json"
    if not path.exists():
        raise HTTPException(404, "No evaluation has been run yet.")
    return json.loads(path.read_text(encoding="utf-8"))


@r.get("/samples")
def get_samples():
    return samples()


@r.get("/lessons")
def get_lessons():
    with read() as s:
        return [dict(id=l.id, phrase=l.phrase, intent=l.intent, scope=l.scope, active=l.active, author=l.author) for l in s.scalars(select(Lesson).order_by(Lesson.id.desc()))]


# ---- acting

class ActIn(BaseModel):
    action: str
    version: int
    note: str | None = Field(None, max_length=1000)
    amount: int | None = None
    settle_rest: bool = False
    due: date | None = None
    email: str | None = Field(None, max_length=320)
    contact_name: str | None = Field(None, max_length=200)
    invoice_no: str | None = None
    subject: str | None = Field(None, max_length=400)
    body: str | None = Field(None, max_length=10000)
    send_on: date | None = None  # None keeps the planned day


@r.post("/cases/{case_id}/act")
def act(case_id: int, body: ActIn):
    with tx() as s:
        if body.action == "choose_invoice":
            c = s.scalar(select(Case).where(Case.id == case_id).with_for_update(of=Case))
            if not c or c.status != "OPEN" or c.version != body.version:
                raise Conflict("This case changed while you were looking at it. Here is the latest version.")
            if c.invoice_id or not body.invoice_no:
                raise RuleError("Choose an invoice first.")
            inv = _invoice(s, body.invoice_no)
            msg = s.get(Message, c.message_id)
            engine.resolve_case(s, c, "matched by a person")
            msg.invoice_nos, msg.customer_id, msg.match_method, msg.status = [inv.invoice_no], inv.customer_id, CHOSEN, "NEW"
            log(s, "person_action", f"Unmatched reply linked to {inv.invoice_no}.", inv=inv, actor="person", message=msg)
            u = None
        else:
            u = engine.act(s, case_id, body.action, version=body.version, note=body.note, amount=body.amount, settle_rest=body.settle_rest, due=body.due,
                           email=body.email, contact_name=body.contact_name, subject=body.subject, body=body.body, send_on=body.send_on)
    wake_worker()
    return {"undo_id": u.id if u else None, "label": u.label if u else None}


@r.post("/undo/{undo_id}")
def undo(undo_id: int):
    with tx() as s:
        engine.undo(s, undo_id)
        return {"ok": True}


class CorrectIn(BaseModel):
    invoice_no: str
    intent: Literal["PROMISE", "DISPUTE", "PAID", "OTHER"]
    due: date | None = None
    amount: int | None = None
    scope: Literal["once", "customer", "everyone"] = "once"


@r.post("/messages/{message_id}/correct")
def correct(message_id: int, body: CorrectIn):
    """A person chooses the right reading, and the rules run again with it."""
    with tx() as s:
        inv = _invoice(s, body.invoice_no, lock=True)
        msg = s.get(Message, message_id)
        if not msg or inv.invoice_no not in msg.invoice_nos:
            raise RuleError("That reply isn't part of this invoice's conversation.")
        if inv.status in engine.FINISHED:
            raise RuleError("This invoice is finished, so its replies can't be re-read.")
        instalments = []
        if body.intent == "PROMISE":
            today = sim_now(s).date()
            if not body.due or not today <= body.due or (body.due - today).days > 60:
                raise RuleError("Choose the promised date, up to 60 days from today.")
            instalments = [Instalment(body.due, body.amount or None)]
        if body.amount is not None and not 0 < body.amount <= inv.balance:
            raise RuleError("The amount must be more than zero and within the balance.")
        quote = msg.clean_text[:300]
        reading = CheckedReading(body.intent, "other" if body.intent == "OTHER" else "none", [inv.invoice_no], instalments,
                                 paid_amount=body.amount if body.intent == "PAID" else None, evidence=quote, dispute_reason=quote if body.intent == "DISPUTE" else None)
        s.add(Reading(message_id=msg.id, attempt=1, source="person", model="corrected by a person", prompt_version="none", accepted=True, result=reading.to_json()))
        u = engine.with_undo(s, inv, "Corrected reading", lambda: engine.apply_reading(s, inv, reading, msg, actor="person"))
        lesson = None
        if body.scope != "once":
            # "Everyone" stays off until `make eval` passes with it.
            lesson = Lesson(phrase=quote, intent=body.intent, scope=body.scope, customer_id=inv.customer_id if body.scope == "customer" else None, active=body.scope == "customer")
            s.add(lesson)
            s.flush()
            log(s, "lesson_saved", f"Lesson saved for {'this customer' if body.scope == 'customer' else 'everyone, inactive until the evaluation passes with it'}.",
                inv=inv, actor="person", lesson_id=lesson.id, evidence=quote)
        return {"undo_id": u.id, "label": u.label, "lesson_id": lesson.id if lesson else None}


class LessonIn(BaseModel):
    active: bool


@r.post("/lessons/{lesson_id}")
def set_lesson(lesson_id: int, body: LessonIn):
    with tx() as s:
        lesson = s.get(Lesson, lesson_id)
        if not lesson:
            raise HTTPException(404, "That lesson doesn't exist.")
        if body.active and lesson.scope == "everyone":
            raise RuleError("A lesson for everyone is switched on by `make eval`, once the evaluation passes with it.")
        lesson.active = body.active
        log(s, "lesson_changed", f"Lesson switched {'on' if body.active else 'off'}.", actor="person", customer_id=lesson.customer_id, lesson_id=lesson.id)
        return {"ok": True}


class ScheduleIn(BaseModel):
    invoice_nos: list[str] = Field(min_length=1, max_length=200)
    on: date | None = None  # None sends it now


@r.post("/schedule")
def schedule(body: ScheduleIn):
    with tx() as s:
        first = not s.scalar(select(Invoice.id).where(Invoice.status != engine.NOT_STARTED).limit(1))
        undos = [engine.with_undo(s, inv, "Follow-up scheduled", lambda i=inv: engine.schedule(s, i, body.on))
                 for inv in [_invoice(s, no) for no in sorted(set(body.invoice_nos))]]
        if first:
            s.flush()
            set_clock(s, paused=False)  # the first thing ever scheduled starts the clock, or its day would never come
    wake_worker()
    return {"scheduled": len(undos), "undo_id": undos[0].id if len(undos) == 1 else None}


class StepIn(BaseModel):
    step: int
    on: date | None = None  # None sends it now. Only the first email can be sent now
    subject: str = Field(max_length=400)
    body: str = Field(max_length=10000)


class PlanIn(BaseModel):
    steps: list[StepIn] = Field(min_length=1, max_length=20)


@r.post("/invoices/{no}/plan")
def plan(no: str, body: PlanIn):
    """The day and the words of every follow-up still to go, saved together."""
    with tx() as s:
        first = not s.scalar(select(Invoice.id).where(Invoice.status != engine.NOT_STARTED).limit(1))
        inv = _invoice(s, no)
        u = engine.with_undo(s, inv, "Follow-ups scheduled", lambda: engine.plan_steps(s, inv, [x.model_dump() for x in body.steps]))
        if first:
            s.flush()
            set_clock(s, paused=False)
    wake_worker()
    return {"undo_id": u.id, "label": u.label}


class EmailIn(BaseModel):
    subject: str = Field(max_length=400)
    body: str = Field(max_length=10000)
    send_on: date | None = None


@r.post("/invoices/{no}/email")
def write_email(no: str, body: EmailIn):
    """The next email, in a person's own words."""
    with tx() as s:
        inv = _invoice(s, no)
        u = engine.with_undo(s, inv, "Email edited", lambda: engine.edit_next(s, inv, body.subject, body.body, body.send_on))
        return {"undo_id": u.id, "label": u.label}


class PaidIn(BaseModel):
    amount: int | None = None
    settle_rest: bool = False
    note: str | None = Field(None, max_length=1000)


@r.post("/invoices/{no}/mark-paid")
def mark_paid(no: str, body: PaidIn):
    with tx() as s:
        inv = _invoice(s, no, lock=True)
        if inv.status in engine.FINISHED:
            raise RuleError("This invoice is already finished.")
        u = engine.with_undo(s, inv, "Payment recorded", lambda: engine.record_payment(s, inv, body.amount, body.settle_rest, body.note))
        return {"undo_id": u.id, "label": u.label}


class CallIn(BaseModel):
    note: str = Field(min_length=1, max_length=1000)


@r.post("/invoices/{no}/log-call")
def log_call(no: str, body: CallIn):
    with tx() as s:
        inv = _invoice(s, no)
        log(s, "call_logged", f"Call: {body.note.strip()}", inv=inv, actor="person", before=inv.status, after=inv.status)
        return {"ok": True}


# ---- running

class StartIn(BaseModel):
    invoice_nos: list[str] = Field(min_length=1)
    day_seconds: float = 20


@r.post("/run/start")
def start(body: StartIn):
    with tx() as s:
        rows = s.scalars(select(Invoice).where(Invoice.invoice_no.in_(body.invoice_nos), Invoice.status == engine.NOT_STARTED).order_by(Invoice.invoice_no)).all()
        if not rows:
            raise RuleError("Those invoices have already started.")
        for inv in rows:
            engine.start_chasing(s, inv)
        s.flush()
        set_clock(s, paused=False, day_seconds=body.day_seconds).emails_this_run = 0
    wake_worker()
    return {"started": len(rows)}


@r.post("/run/reset")
def reset():
    if not get_settings().allow_reset:
        raise RuleError("Reset is switched off here.")
    seed(reset=True)
    return {"ok": True}


class ClockIn(BaseModel):
    paused: bool | None = None
    day_seconds: float | None = None


@r.post("/clock")
def clock(body: ClockIn):
    with tx() as s:
        before = system(s).clock_paused
        sys = set_clock(s, paused=body.paused, day_seconds=body.day_seconds)
        text = f"Speed set: one day lasts {sys.day_seconds:g} seconds." if body.day_seconds else "Clock paused." if sys.clock_paused else "Clock running."
        if body.day_seconds or before != sys.clock_paused:
            log(s, "clock_changed", text, actor="person")
        return views.state(s)


class SendingIn(BaseModel):
    paused: bool


@r.post("/sending")
def sending(body: SendingIn):
    with tx() as s:
        sys = system(s, lock=True)
        if sys.sending_paused != body.paused:
            sys.sending_paused = body.paused
            if not body.paused and sys.emails_this_run >= get_settings().max_emails_per_run:
                sys.emails_this_run = 0
            log(s, "sending_paused" if body.paused else "sending_resumed", "All sending paused." if body.paused else "Sending is on again.", actor="person")
        return views.state(s)


class SimulateIn(BaseModel):
    invoice_nos: list[str] = Field(min_length=1)
    text: str = Field(min_length=1, max_length=20000)


@r.post("/simulate-reply")
def simulate(body: SimulateIn):
    with tx() as s:
        raw = customer_reply(s, body.invoice_nos, body.text)
    try:
        send_as_customer(raw)
    except (NotSent, Refused, Ambiguous) as e:
        raise RuleError(str(e)) from e
    wake_worker()
    return {"ok": True}


app.include_router(r)
