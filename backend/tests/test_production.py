"""What goes wrong with real people, real inboxes and real outages."""
import smtplib

import pytest
from sqlalchemy import select

from app import clock, db, sender
from app.ai.client import AIUnavailable
from app.ai.fake import FakeReader
from app.mail import transport
from app.mail.parse import parse, strip_quotes
from app.mail.transport import GmailTransport, NotSent, Refused
from app.models import Case, Event, FakeMail, Message

from .conftest import ScriptedAI, inst, reading


def raw(body, frm="demo+sharma@example.com", to="agent@example.com", subject="Hello", extra=""):
    return f"From: {frm}\r\nTo: {to}\r\nMessage-ID: <{abs(hash((body, frm, extra)))}@x>\r\nSubject: {subject}\r\n{extra}\r\n{body}"


def sent_count(no, w):
    with db.tx() as s:
        return len([1 for r in s.scalars(select(FakeMail.raw).where(FakeMail.folder == "sent")) if no in r])


def test_a_broken_email_does_not_block_the_inbox(w, monkeypatch):
    import app.worker as worker
    real = worker.store
    monkeypatch.setattr(worker, "store", lambda r, uid: (_ for _ in ()).throw(ValueError("bad header")) if "BROKEN" in r else real(r, uid))
    w.start("INV-101")
    w.mail.deliver(raw("BROKEN \x01"))
    w.reply("INV-101", "We will pay tomorrow")
    assert w.status("INV-101") == "PROMISED"
    with db.tx() as s:
        assert [c.reasons[0]["code"] for c in s.scalars(select(Case).where(Case.invoice_id.is_(None)))] == ["unmatched"]


def test_null_characters_in_a_reply_are_removed(w):
    w.start("INV-101")
    body = "V2Ugd2lsbCBwYXkAIHRvbW9ycm93"  # "We will pay\0 tomorrow"
    w.reply("INV-101", "x", tick=False)
    with db.tx() as s:
        m = s.scalar(select(FakeMail).where(FakeMail.folder == "inbox"))
        head = m.raw.split("\r\n\r\n")[0].replace("Content-Transfer-Encoding: 7bit", "Content-Transfer-Encoding: base64")
        m.raw = head + "\r\n\r\n" + body
    w.tick()
    assert w.status("INV-101") == "PROMISED"


def test_a_short_ai_outage_only_delays_the_reply(w):
    w.start("INV-101", "INV-136")
    w.worker.ai = ScriptedAI(AIUnavailable("429"))
    w.reply("INV-101", "We will pay on 30th December")
    assert w.status("INV-101") == "CHASING" and not w.case("INV-101")
    w.days(3)  # the follow-up is due, but there is an unread reply from Sharma
    assert sent_count("INV-101", w) == 1 and sent_count("INV-136", w) == 2
    w.worker.ai, w.worker.ai_backoff = FakeReader(), 0
    w.tick()
    assert w.status("INV-101") == "PROMISED"


def siblings(w):
    with db.tx() as s:
        from app.models import Customer, Invoice
        c = s.scalar(select(Customer).join(Invoice).where(Invoice.invoice_no == "INV-132"))
        return [i.invoice_no for i in c.invoices]


def test_a_stop_request_covers_every_invoice_sent_to_that_address(w):
    nos = siblings(w)
    assert len(nos) > 1
    w.start(*nos)
    w.reply(nos[0], "Please stop emailing this address.")
    assert {w.status(n) for n in nos} == {"ON_HOLD"}
    before = sum(sent_count(n, w) for n in nos)
    w.days(4)
    assert sum(sent_count(n, w) for n in nos) == before


@pytest.mark.parametrize("action,status", [("failed", "ON_HOLD"), ("delayed", "CHASING")])
def test_a_delay_notice_is_not_a_failure(w, action, status):
    w.start("INV-101")
    with db.tx() as s:
        mid = s.scalar(select(sender.Outbox.message_id))
    w.mail.deliver("From: Mail Delivery Subsystem <mailer-daemon@googlemail.com>\r\nTo: agent@example.com\r\nMessage-ID: <d@g>\r\nSubject: Delivery Status Notification\r\n"
                   'MIME-Version: 1.0\r\nContent-Type: multipart/report; report-type=delivery-status; boundary="b"\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nNote\r\n'
                   f"--b\r\nContent-Type: message/delivery-status\r\n\r\nReporting-MTA: dns; g\r\n\r\nFinal-Recipient: rfc822; demo+sharma@example.com\r\nAction: {action}\r\n\r\n"
                   f"--b\r\nContent-Type: text/rfc822-headers\r\n\r\nMessage-ID: {mid}\r\n\r\n--b--\r\n")
    w.tick()
    assert w.status("INV-101") == status


def test_payment_advice_from_an_accounting_system_is_read(w):
    w.start("INV-101")
    w.reply("INV-101", "Paid. UTR ICICR52026120998812.", headers={"Auto-Submitted": "auto-generated"})
    assert w.status("INV-101") == "AWAITING_CONFIRMATION"


def test_newsletters_do_not_become_work(w):
    w.mail.deliver(raw("Big sale", "news@shop.example", extra="List-Unsubscribe: <https://shop.example/u>\r\n"))
    w.tick()
    with db.tx() as s:
        assert not s.scalar(select(Case)) and s.scalar(select(Message)).status == "IGNORED"
        assert s.scalar(select(Event).where(Event.type == "email_ignored"))


def test_a_forged_sender_is_not_acted_on(w):
    w.start("INV-101")
    w.reply("INV-101", "We will pay tomorrow", tick=False)
    with db.tx() as s:
        m = s.scalar(select(FakeMail).where(FakeMail.folder == "inbox"))
        m.raw = "Authentication-Results: mx.google.com; dmarc=fail (p=REJECT) header.from=example.com\r\n" + m.raw
    w.tick()
    assert w.codes("INV-101") == ["unknown_sender"]


def test_a_customer_cannot_move_the_date_for_ever(w):
    w.start("INV-101")
    for n, day in enumerate((24, 26, 28)):
        w.worker.ai = ScriptedAI(reading("PROMISE", "pay", instalments=[inst(f"{day} December", f"2026-12-{day}")]))
        w.reply("INV-101", f"We will pay on {day} December")
        assert w.status("INV-101") == "PROMISED" and bool(w.case("INV-101")) == (n == 2)
    assert w.codes("INV-101") == ["promise_moves"]


def test_replies_written_below_or_between_the_quotes_are_kept():
    text = "Hi\n\nOn Tue, 22 Dec 2026 Accounts wrote:\n> Dear Rakesh,\n>\n> INV-101 is due.\n\nWe dispute this.\n\n> Regards,\n> Accounts\n\nThanks"
    assert "We dispute this." in strip_quotes(text) and "INV-101" not in strip_quotes(text)
    html = parse("From: a@b.c\r\nContent-Type: text/html\r\n\r\n<p>Paid</p><div>On Tue, 22 Dec Accounts wrote:</div><blockquote><p>Dear R</p><p>INV-101 is due</p></blockquote>")
    assert html.clean_text == "Paid"


@pytest.mark.parametrize("error,expected", [
    (smtplib.SMTPDataError(550, b"5.7.1 message rejected"), Refused), (smtplib.SMTPDataError(550, b"5.4.5 Daily user sending limit exceeded"), NotSent),
    (smtplib.SMTPDataError(451, b"try later"), NotSent), (smtplib.SMTPRecipientsRefused({"a": (450, b"greylisted")}), NotSent),
    (smtplib.SMTPRecipientsRefused({"a": (550, b"no such user")}), Refused)])
def test_only_temporary_send_errors_are_repeated(monkeypatch, error, expected):
    class Conn:
        sock = True

        def send_message(self, _):
            raise error

        def quit(self):
            pass
    monkeypatch.setattr(GmailTransport, "_smtp", lambda self: Conn())
    with pytest.raises(expected):
        GmailTransport().send(transport.build_email(to="a@b.c", subject="s", body="b", message_id="<a@b>"))


def test_a_failing_mail_server_is_tried_less_and_less_often(w, monkeypatch):
    def fail(_):
        raise NotSent("limit")
    monkeypatch.setattr(w.mail, "send", fail)
    import time
    waits = []
    w.start("INV-101")
    for _ in range(3):
        waits.append(w.worker.mail_backoff - time.monotonic())
        w.worker.mail_backoff = 0
        w.tick()
    assert waits[0] < waits[1] < waits[2] and sent_count("INV-101", w) == 0


def test_a_question_reaches_a_person_while_chasing_continues(w):
    w.start("INV-101")
    w.worker.ai = ScriptedAI(reading("OTHER", "which bank account", sub_type="other"))
    w.reply("INV-101", "which bank account should we use?")
    assert w.codes("INV-101") == ["question"] and w.status("INV-101") == "CHASING"


def test_resuming_a_chase_can_be_undone(w):
    from fastapi.testclient import TestClient

    from app.api import app
    w.start("INV-101")
    w.reply("INV-101", "Paid. UTR ICICR52026120998812.")
    case, client = w.case("INV-101"), TestClient(app)
    r = client.post(f"/api/cases/{case.id}/act", json=dict(action="not_received", version=case.version)).json()
    assert w.status("INV-101") == "CHASING"
    assert client.post(f"/api/undo/{r['undo_id']}").status_code == 200
    assert w.status("INV-101") == "AWAITING_CONFIRMATION"


def test_the_fallback_model_reads_when_the_daily_quota_is_spent(monkeypatch):
    import httpx

    from app.ai import client
    cfg, asked = client.get_settings(), []
    monkeypatch.setattr(cfg, "gemini_transport", "bearer")
    monkeypatch.setattr(client.Gemini, "main_rests_until", 0.0)
    answer = reading("OTHER", "ok", sub_type="acknowledgement").model_dump_json()

    def post(_self, url, json, **_):
        asked.append(json["model"])
        req = httpx.Request("POST", url)
        if json["model"] == cfg.gemini_model:
            return httpx.Response(429, text="Quota exceeded. Please retry in 13h24m41.19s.", request=req)
        return httpx.Response(200, json=dict(choices=[dict(message=dict(content=answer))]), request=req)
    monkeypatch.setattr(client.httpx.Client, "post", post)
    g = client.Gemini()
    assert [g.read("x").model, g.read("x").model] == [cfg.gemini_fallback_model] * 2
    assert asked == [cfg.gemini_model, cfg.gemini_fallback_model, cfg.gemini_fallback_model]
    limit = httpx.HTTPStatusError("", request=None, response=httpx.Response(429, text="requests per day. Please retry in 41.2s."))
    assert not client._daily_quota_spent(limit)


def test_a_follow_up_goes_out_on_the_day_a_person_picks(w):
    from datetime import timedelta

    from fastapi.testclient import TestClient

    from app.api import app
    client, today = TestClient(app), clock_day()
    sent = lambda: len(w.sent("INV-101"))
    r = client.post("/api/schedule", json=dict(invoice_nos=["INV-101"], on=str(today + timedelta(days=2)))).json()
    with db.tx() as s:
        clock.set_clock(s, paused=True)
    w.tick()
    assert (w.status("INV-101"), sent(), r["scheduled"]) == ("CHASING", 0, 1)
    w.days(3)
    assert sent() == 1
    client.post("/api/schedule", json=dict(invoice_nos=["INV-101"], on=str(clock_day() + timedelta(days=10))))
    w.days(9)
    assert sent() == 1, "the follow-up waited for its new day"
    w.days(2)
    assert sent() == 2


def test_scheduling_can_be_undone_and_respects_the_rules(w):
    from datetime import timedelta

    from fastapi.testclient import TestClient

    from app.api import app
    client, today = TestClient(app), clock_day()
    r = client.post("/api/schedule", json=dict(invoice_nos=["INV-101"], on=str(today + timedelta(days=2)))).json()
    assert client.post(f"/api/undo/{r['undo_id']}").status_code == 200
    assert w.status("INV-101") == "NOT_STARTED"
    for day in (today - timedelta(days=1), today + timedelta(days=61)):
        assert client.post("/api/schedule", json=dict(invoice_nos=["INV-101"], on=str(day))).status_code == 422
    w.start("INV-103")
    w.reply("INV-103", "We dispute this. 2 coils were damaged.")
    assert client.post("/api/schedule", json=dict(invoice_nos=["INV-103"])).status_code == 422, "a dispute is settled first"


def clock_day():
    with db.tx() as s:
        return clock.sim_now(s).astimezone(clock.IST).date()


def test_a_refused_sdk_call_is_tried_again_without_the_sdk(monkeypatch):
    from app.ai import client
    from app.ai.schema import ReadingOut
    from app.config import get_settings

    class Refused(Exception):
        status_code = 400

    monkeypatch.setattr(get_settings(), "gemini_transport", "bearer")
    monkeypatch.setattr(client.Gemini, "sdk_failed", False)
    g = client.Gemini()
    g.sdk = object()
    monkeypatch.setattr(g, "_call_sdk", lambda _: (_ for _ in ()).throw(Refused()))
    monkeypatch.setattr(g, "_call_bearer", lambda _: ("{}", 1, 1))
    monkeypatch.setattr(ReadingOut, "model_validate_json", classmethod(lambda cls, raw: raw))
    assert g._read("hello", "a-model").out == "{}"
    assert client.Gemini.sdk_failed


def test_a_quiet_worker_asks_one_question():
    from sqlalchemy import event

    from app import db
    from app.worker import Worker

    w = Worker()
    w.tick()
    w.tick()
    seen = []
    hit = lambda *a: seen.append(a[2])
    event.listen(db.engine(), "before_cursor_execute", hit)
    try:
        w.tick()
    finally:
        event.remove(db.engine(), "before_cursor_execute", hit)
        w.release()
    assert len(seen) == 1


def test_a_hanging_ai_call_is_asked_again():
    import threading
    import time

    from app.ai.client import first_answer

    calls, stuck = [], threading.Event()

    def call(prompt):
        calls.append(prompt)
        if len(calls) == 1:
            stuck.wait(5)
        return "answer"

    start = time.monotonic()
    assert first_answer(call, "q", wait=0.1) == "answer"
    stuck.set()
    assert len(calls) == 2 and time.monotonic() - start < 1

    def broken(_):
        calls.append("broken")
        raise ValueError("refused")

    calls.clear()
    with pytest.raises(ValueError):
        first_answer(broken, "q", wait=0.1)
    assert len(calls) == 1  # an error isn't silence: the usual retry rules decide what happens next


def test_a_hosted_backend_visits_itself_until_the_chosen_day(monkeypatch):
    from datetime import date
    from threading import Event

    import httpx

    from app import awake
    from app.config import get_settings

    seen, stop = [], Event()

    def head(url, timeout):
        seen.append(url)
        if len(seen) == 1:
            raise httpx.ConnectError("down")
        stop.set()

    monkeypatch.setattr(awake.httpx, "head", head)
    monkeypatch.setattr(get_settings(), "render_external_url", "https://example.com/")
    monkeypatch.setattr(get_settings(), "keep_awake_until", date(2099, 1, 1))
    awake.stay_awake(stop, every=0.01)
    assert seen == ["https://example.com/health"] * 2  # one failure doesn't end it
    stop.clear()
    monkeypatch.setattr(get_settings(), "keep_awake_until", date(2020, 1, 1))
    awake.stay_awake(stop, every=0.01)
    assert len(seen) == 2


def test_the_offline_reader_does_not_take_a_year_for_money():
    import app.ai.fake as fake

    src = [("We will pay on 5 January 2027.", []), ("Will pay by Jan 5, 2027", []), ("Paying on 05/01/2027", []),
           ("We will pay Rs 50,000 on 5 January 2027.", [50000]), ("Paying 2000 on Monday", [2000])]
    for text, expected in src:
        assert fake.sums(text) == expected, text
