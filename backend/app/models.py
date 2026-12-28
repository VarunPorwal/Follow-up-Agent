from datetime import date, datetime

from sqlalchemy import (BigInteger, Boolean, Date, DateTime, Float, ForeignKey, Index, Integer, String, Text,
                        UniqueConstraint, func, text)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship

TS = DateTime(timezone=True)


class Base(DeclarativeBase):
    type_annotation_map = {datetime: TS, dict: JSONB, list: JSONB}


class Customer(Base):
    __tablename__ = "customers"
    id: Mapped[int] = mapped_column(primary_key=True)
    slug: Mapped[str] = mapped_column(String(80), unique=True)
    name: Mapped[str] = mapped_column(String(200))
    contact_name: Mapped[str] = mapped_column(String(200))
    email: Mapped[str] = mapped_column(String(320))
    invoices: Mapped[list["Invoice"]] = relationship(back_populates="customer", order_by="Invoice.invoice_no")


class Invoice(Base):
    __tablename__ = "invoices"
    id: Mapped[int] = mapped_column(primary_key=True)
    invoice_no: Mapped[str] = mapped_column(String(40), unique=True)
    customer_id: Mapped[int] = mapped_column(ForeignKey("customers.id"), index=True)
    invoice_date: Mapped[date]
    due_date: Mapped[date]
    amount: Mapped[int] = mapped_column(BigInteger)
    received: Mapped[int] = mapped_column(BigInteger, default=0)  # confirmed by a person, never by a reply
    status: Mapped[str] = mapped_column(String(30), default="NOT_STARTED", index=True)
    round: Mapped[int] = mapped_column(Integer, default=1)
    next_step: Mapped[int | None]  # playbook step still to send; None once all are sent
    next_action_at: Mapped[datetime | None]  # simulated time; None while not chasing
    chase_started_at: Mapped[datetime | None]
    replied: Mapped[bool] = mapped_column(Boolean, default=False)  # a real reply, not an automatic one
    closing_note: Mapped[str | None] = mapped_column(Text)
    draft: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))  # what a person chose for coming emails: round, then the words and day of each step
    customer: Mapped[Customer] = relationship(back_populates="invoices", lazy="joined", innerjoin=True)

    @property
    def balance(self) -> int:
        return self.amount - self.received


class Promise(Base):
    __tablename__ = "promises"
    id: Mapped[int] = mapped_column(primary_key=True)
    invoice_id: Mapped[int] = mapped_column(ForeignKey("invoices.id"), index=True)
    amount: Mapped[int | None] = mapped_column(BigInteger)  # None when only a customer-level total is known
    group_amount: Mapped[int | None] = mapped_column(BigInteger)
    group_invoices: Mapped[list] = mapped_column(JSONB, default=list)
    due_date: Mapped[date]
    precision: Mapped[str] = mapped_column(String(10), default="day")
    status: Mapped[str] = mapped_column(String(20), default="ACTIVE")  # ACTIVE, MISSED, KEPT, REPLACED
    message_id: Mapped[int | None] = mapped_column(ForeignKey("messages.id"))


class Case(Base):
    __tablename__ = "cases"
    id: Mapped[int] = mapped_column(primary_key=True)
    invoice_id: Mapped[int | None] = mapped_column(ForeignKey("invoices.id"), index=True)
    message_id: Mapped[int | None] = mapped_column(ForeignKey("messages.id"))  # for unmatched replies
    status: Mapped[str] = mapped_column(String(10), default="OPEN")
    priority: Mapped[int] = mapped_column(Integer)  # 1 high, 2 medium, 3 low
    reasons: Mapped[list] = mapped_column(JSONB, default=list)
    version: Mapped[int] = mapped_column(Integer, default=1)
    opened_real: Mapped[datetime]
    opened_sim: Mapped[datetime]
    resolved_real: Mapped[datetime | None]
    resolution: Mapped[str | None] = mapped_column(String(40))
    note: Mapped[str | None] = mapped_column(Text)
    invoice: Mapped[Invoice | None] = relationship(lazy="joined")
    __table_args__ = (Index("one_open_case_per_invoice", "invoice_id", unique=True, postgresql_where=text("status = 'OPEN'")),)


class Outbox(Base):
    __tablename__ = "outbox"
    id: Mapped[int] = mapped_column(primary_key=True)
    invoice_id: Mapped[int] = mapped_column(ForeignKey("invoices.id"), index=True)
    round: Mapped[int]
    step: Mapped[int]
    token: Mapped[str] = mapped_column(String(16), unique=True)
    message_id: Mapped[str] = mapped_column(String(200), unique=True)
    to_email: Mapped[str] = mapped_column(String(320))
    subject: Mapped[str] = mapped_column(Text)
    body: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(12), default="PENDING")  # PENDING, SENDING, SENT, UNKNOWN, FAILED
    error: Mapped[str | None] = mapped_column(Text)
    claimed_by: Mapped[str | None] = mapped_column(String(64))
    sent_real: Mapped[datetime | None]
    sent_sim: Mapped[datetime | None]
    __table_args__ = (UniqueConstraint("invoice_id", "round", "step", name="one_email_per_step"),)


class Message(Base):
    """An inbound email. The raw text is saved before anything is done with it."""
    __tablename__ = "messages"
    id: Mapped[int] = mapped_column(primary_key=True)
    mailbox_uid: Mapped[str] = mapped_column(String(80), unique=True)
    header_id: Mapped[str] = mapped_column(String(500), unique=True)
    raw: Mapped[str] = mapped_column(Text)
    from_email: Mapped[str] = mapped_column(String(320))
    subject: Mapped[str] = mapped_column(Text, default="")
    text: Mapped[str] = mapped_column(Text, default="")  # visible text, with quoted history
    clean_text: Mapped[str] = mapped_column(Text, default="")  # what the AI reads
    truncated: Mapped[bool] = mapped_column(default=False)
    hidden_text: Mapped[bool] = mapped_column(default=False)
    attachments: Mapped[list] = mapped_column(JSONB, default=list)
    kind: Mapped[str] = mapped_column(String(12), default="reply")  # reply, auto, bounce
    received_real: Mapped[datetime]
    received_sim: Mapped[datetime]
    status: Mapped[str] = mapped_column(String(12), default="NEW", index=True)  # NEW, PROCESSED, IGNORED
    customer_id: Mapped[int | None] = mapped_column(ForeignKey("customers.id"), index=True)
    outbox_id: Mapped[int | None] = mapped_column(ForeignKey("outbox.id"))
    match_method: Mapped[str | None] = mapped_column(String(30))
    invoice_nos: Mapped[list] = mapped_column(JSONB, default=list)
    outcome: Mapped[str | None] = mapped_column(Text)  # plain-language result, for the trace


class Reading(Base):
    __tablename__ = "readings"
    id: Mapped[int] = mapped_column(primary_key=True)
    message_id: Mapped[int] = mapped_column(ForeignKey("messages.id"), index=True)
    attempt: Mapped[int]
    source: Mapped[str] = mapped_column(String(10), default="ai")  # ai or person
    model: Mapped[str] = mapped_column(String(80))
    prompt_version: Mapped[str] = mapped_column(String(40))
    raw_output: Mapped[str] = mapped_column(Text, default="")
    parsed: Mapped[dict | None]
    checks: Mapped[list] = mapped_column(JSONB, default=list)
    accepted: Mapped[bool]
    result: Mapped[dict | None]  # the reading after checks, with amounts and dates settled by code
    error: Mapped[str | None] = mapped_column(Text)
    tokens_in: Mapped[int | None]
    tokens_out: Mapped[int | None]
    latency_ms: Mapped[int | None]
    lesson_ids: Mapped[list] = mapped_column(JSONB, default=list)
    created_real: Mapped[datetime] = mapped_column(server_default=func.now())


class Event(Base):
    """Append-only. A database trigger refuses updates and deletes."""
    __tablename__ = "events"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    real_time: Mapped[datetime]
    sim_time: Mapped[datetime]
    invoice_id: Mapped[int | None] = mapped_column(ForeignKey("invoices.id"), index=True)
    customer_id: Mapped[int | None] = mapped_column(ForeignKey("customers.id"), index=True)
    actor: Mapped[str] = mapped_column(String(10))  # agent, person, system
    type: Mapped[str] = mapped_column(String(40), index=True)
    status_before: Mapped[str | None] = mapped_column(String(30))
    status_after: Mapped[str | None] = mapped_column(String(30))
    reason: Mapped[str] = mapped_column(Text)
    rule: Mapped[str | None] = mapped_column(String(200))
    evidence: Mapped[str | None] = mapped_column(Text)
    message_id: Mapped[int | None] = mapped_column(ForeignKey("messages.id"))
    model: Mapped[str | None] = mapped_column(String(80))
    prompt_version: Mapped[str | None] = mapped_column(String(40))
    details: Mapped[dict] = mapped_column(JSONB, default=dict)


class Lesson(Base):
    __tablename__ = "lessons"
    id: Mapped[int] = mapped_column(primary_key=True)
    phrase: Mapped[str] = mapped_column(Text)
    intent: Mapped[str] = mapped_column(String(10))
    scope: Mapped[str] = mapped_column(String(10))  # customer, everyone
    customer_id: Mapped[int | None] = mapped_column(ForeignKey("customers.id"))
    author: Mapped[str] = mapped_column(String(80), default="workspace user")
    active: Mapped[bool]
    created_real: Mapped[datetime] = mapped_column(server_default=func.now())


class UndoEntry(Base):
    __tablename__ = "undo"
    id: Mapped[int] = mapped_column(primary_key=True)
    invoice_id: Mapped[int] = mapped_column(ForeignKey("invoices.id"))
    label: Mapped[str] = mapped_column(String(200))
    snapshot: Mapped[dict]
    after: Mapped[dict]
    expires_real: Mapped[datetime]
    used: Mapped[bool] = mapped_column(default=False)


class System(Base):
    """One row: the clock, the switches and the mailbox cursor."""
    __tablename__ = "system"
    id: Mapped[int] = mapped_column(primary_key=True)
    anchor_sim: Mapped[datetime]
    anchor_real: Mapped[datetime]
    day_seconds: Mapped[float] = mapped_column(Float)
    clock_paused: Mapped[bool] = mapped_column(default=True)
    sending_paused: Mapped[bool] = mapped_column(default=False)
    emails_this_run: Mapped[int] = mapped_column(default=0)
    mail_cursor: Mapped[str | None] = mapped_column(String(80))
    last_inbox_check: Mapped[datetime | None]
    mail_error: Mapped[str | None] = mapped_column(Text)
    ai_error: Mapped[str | None] = mapped_column(Text)
    ai_last_ok: Mapped[datetime | None]


class WorkerLease(Base):
    __tablename__ = "worker_lease"
    id: Mapped[int] = mapped_column(primary_key=True)
    holder: Mapped[str] = mapped_column(String(64))
    expires_real: Mapped[datetime]


class FakeMail(Base):
    """Stands in for Gmail when MAIL_MODE=fake. It survives restarts, as a mailbox would."""
    __tablename__ = "fake_mail"
    id: Mapped[int] = mapped_column(primary_key=True)
    folder: Mapped[str] = mapped_column(String(10))  # inbox or sent
    raw: Mapped[str] = mapped_column(Text)
