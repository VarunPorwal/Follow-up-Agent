"""Decide which customer and invoices a reply belongs to. When nothing fits, a person decides."""
from dataclasses import dataclass, field

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..models import Customer, Invoice, Outbox
from .parse import ParsedMail, invoice_numbers


@dataclass
class Match:
    customer: Customer | None = None
    invoices: list[Invoice] = field(default_factory=list)
    outbox: Outbox | None = None
    method: str | None = None
    sender_known: bool = True
    foreign_invoices: list[str] = field(default_factory=list)  # named, but another customer's


def match(s: Session, m: ParsedMail) -> Match:
    known = s.scalars(select(Customer).where((Customer.email == m.from_email) | Customer.known_emails.contains([m.from_email]))).all()
    out, method = None, None
    if m.token and (out := s.scalar(select(Outbox).where(Outbox.token == m.token))):
        method = "reply token"
    if not out and (m.references or m.bounced_ids):
        if out := s.scalar(select(Outbox).where(Outbox.message_id.in_(m.references + m.bounced_ids)).order_by(Outbox.id.desc()).limit(1)):
            method = "email thread"
    named = invoice_numbers(m.full_clean_text)
    if out:
        inv = s.get(Invoice, out.invoice_id)
        customer, invoices = inv.customer, [inv]
    elif named and known:
        rows = s.scalars(select(Invoice).where(Invoice.invoice_no.in_(named))).all()
        owners = {i.customer_id for i in rows}
        if len(owners) != 1 or not owners & {c.id for c in known}:
            return Match()
        customer, invoices, method = rows[0].customer, list(rows), "invoice number"
    else:
        return Match()

    # The subject and text may name more invoices from the same conversation.
    subject = invoice_numbers(m.subject)
    rows = {i.invoice_no: i for i in s.scalars(select(Invoice).where(Invoice.invoice_no.in_(named + subject)))}
    foreign = [no for no, i in rows.items() if i.customer_id != customer.id]
    own = [i for no, i in sorted(rows.items()) if i.customer_id == customer.id]
    text_named = [i for i in own if i.invoice_no in named]
    if text_named:
        invoices = text_named
    elif own:
        invoices = sorted({i.id: i for i in [*invoices, *own]}.values(), key=lambda i: i.invoice_no)

    base = get_settings().customer_email
    ok = m.from_email in (customer.email, *customer.known_emails) or (method == "reply token" and m.from_email == base)
    return Match(customer, invoices, out, method, ok and not m.forged, foreign)
