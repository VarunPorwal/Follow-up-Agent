"""The real SMTP and IMAP code, against a local GreenMail server. Skipped unless GREENMAIL=1 (see `make test-mail`)."""
import os
import smtplib

import pytest

from app import db
from app.config import get_settings
from app.mail.simulate import customer_reply
from app.mail.transport import GmailTransport, NotSent
from app.models import Message
from app.worker import Worker

pytestmark = pytest.mark.skipif(not os.environ.get("GREENMAIL"), reason="needs a GreenMail server")


@pytest.fixture
def live(w, monkeypatch):
    c = get_settings()
    for k, v in dict(mail_mode="gmail", smtp_host="127.0.0.1", smtp_port=3025, imap_host="127.0.0.1", imap_port=3143, mail_tls=False, agent_app_password="pw", inbox_poll_seconds=0).items():
        monkeypatch.setattr(c, k, v)
    box = GmailTransport()
    with box._imap(None) as m:
        m.folder.set("INBOX")
        if uids := m.uids():
            m.delete(uids)
        if not m.folder.exists("Sent"):
            m.folder.create("Sent")
        m.folder.set("Sent")
        if uids := m.uids():
            m.delete(uids)
    w.mail, w.worker = box, Worker(box, w.worker.ai)
    with db.tx() as s:
        from app.clock import system
        system(s).mail_cursor = None
    return w


def deliver(raw):
    """Plus addressing: Gmail puts agent+token@ in the agent's inbox, so the envelope goes to the base address."""
    with smtplib.SMTP("127.0.0.1", 3025) as conn:
        conn.sendmail("demo@example.com", ["agent@example.com"], raw.encode("latin-1"))


def test_send_and_read_real_mail(live):
    from email.message import EmailMessage
    old = EmailMessage()
    old["From"], old["To"], old["Message-ID"], old["Subject"] = "friend@example.com", "agent@example.com", "<old@x>", "private"
    old.set_content("Mail from before the agent started")
    deliver(old.as_string())
    live.start("INV-101")
    assert live.outbox("INV-101")[0].status == "SENT"
    with GmailTransport("demo+sharma@example.com", "demo+sharma@example.com")._imap() as m:
        got = list(m.fetch(mark_seen=False))[-1]
    row = live.outbox("INV-101")[0]
    assert got.subject == "Payment reminder: INV-101" and "Rs 75,090" in got.text and "30 November 2026" in got.text
    assert got.reply_to == (f"agent+{row.token}@example.com",) and got.headers["message-id"] == (row.message_id,)

    with db.tx() as s:
        raw = customer_reply(s, ["INV-101"], "We will pay tomorrow — ₹75,090 पक्का", from_email="demo@example.com")
    deliver(raw)
    live.tick()
    live.tick()
    assert live.status("INV-101") == "PROMISED"
    with db.tx() as s:
        msgs = s.query(Message).all()
        assert [m.match_method for m in msgs] == ["reply token"] and "₹75,090 पक्का" in msgs[0].clean_text  # the old mail was never read


def test_sent_folder_lookup(live):
    raw = "From: agent@example.com\r\nTo: x@example.com\r\nMessage-ID: <fu.abcd1234@example.com>\r\nReply-To: agent+abcd1234@example.com\r\nSubject: s\r\n\r\nx"
    assert live.mail.was_sent("<fu.abcd1234@example.com>") is False
    with live.mail._imap(None) as m:
        m.append(raw.encode(), "Sent")
    assert live.mail.was_sent("<fu.abcd1234@example.com>") is True
    assert live.mail.was_sent("<fu.zzzz9999@example.com>") is False


def test_a_dead_server_is_safe_to_retry(live, monkeypatch):
    monkeypatch.setattr(get_settings(), "smtp_port", 1)
    with pytest.raises(NotSent):
        live.mail.send("From: a@b\r\nTo: demo@example.com\r\n\r\nx")
