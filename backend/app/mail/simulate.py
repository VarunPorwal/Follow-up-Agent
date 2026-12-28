"""Plays the customer: puts one of the sample replies, or your own text, in the agent's inbox."""
import re
import secrets
from functools import lru_cache

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..models import Invoice, Outbox
from .transport import FakeTransport, GmailTransport, build_email


@lru_cache
def samples() -> list[dict]:
    text = (get_settings().data_dir / "sample_replies.md").read_text(encoding="utf-8")
    out = []
    for m in re.finditer(r"^(\d+)\. \*\*(.+?), (INV.+?)\*\*\n\s+> (.+)$", text, re.M):
        out.append(dict(n=int(m[1]), customer=m[2], invoice_nos=re.findall(r"INV-\d+", m[3]), text=m[4].strip()))
    return out


def customer_reply(s: Session, invoice_nos: list[str], text: str, *, html: str | None = None, headers: dict | None = None,
                   from_email: str | None = None) -> str:
    """Build a reply to the latest email about the first of these invoices that has one."""
    rows = s.scalars(select(Invoice).where(Invoice.invoice_no.in_(invoice_nos)).order_by(Invoice.invoice_no)).all()
    if not rows:
        raise ValueError("That invoice doesn't exist.")
    sent = s.scalar(select(Outbox).where(Outbox.invoice_id.in_([i.id for i in rows]), Outbox.status == "SENT").order_by(Outbox.id.desc()).limit(1))
    if not sent:
        raise ValueError(f"No email has gone out for {', '.join(invoice_nos)} yet, so there is nothing to reply to. Start chasing it first.")
    cfg = get_settings()
    local, _, domain = cfg.agent_email.partition("@")
    subject = "Re: " + sent.subject
    if len(invoice_nos) > 1:
        subject = "Re: Payment reminder: " + ", ".join(invoice_nos)
    customer = rows[0].customer
    return build_email(to=f"{local}+{sent.token}@{domain}", subject=subject, body=text, html=html, display=customer.contact_name,
                       sender=from_email or customer.email, message_id=f"<cust.{secrets.token_hex(8)}@customer.example>",
                       in_reply_to=sent.message_id, headers=headers)


def send_as_customer(raw: str):
    cfg = get_settings()
    if cfg.mail_mode == "fake":
        FakeTransport().deliver(raw)
    elif cfg.customer_app_password:
        GmailTransport(cfg.customer_email, cfg.customer_app_password).send(raw)
    else:
        raise ValueError("Add CUSTOMER_APP_PASSWORD to .env to send replies from here, or reply from the customer inbox yourself.")


if __name__ == "__main__":  # make demo-reply N=8
    import sys

    from ..db import tx

    n = int(sys.argv[1])
    sample = next(x for x in samples() if x["n"] == n)
    try:
        with tx() as session:
            mail = customer_reply(session, sample["invoice_nos"], sample["text"])
        send_as_customer(mail)
    except ValueError as e:
        sys.exit(str(e))
    print(f"Sent reply {n} as {sample['customer']}: {sample['text']}")
