"""The three workers running side by side, as they do in the app."""
import logging
import threading
import time
from contextlib import contextmanager

from sqlalchemy import func, select

from app import db, engine, views
from app.clock import set_clock
from app.config import get_settings
from app.mail.simulate import customer_reply
from app.mail.transport import FakeTransport, GmailTransport
from app.models import Event, FakeMail, Invoice, Message, Outbox
from app.worker import Worker


class SlowPost(FakeTransport):
    """Each email takes a while, as a real mail server does."""
    def __init__(self, seconds=0.3):
        self.seconds, self.now, self.most, self.guard = seconds, 0, 0, threading.Lock()

    def send(self, raw):
        with self.guard:
            self.now += 1
            self.most = max(self.most, self.now)
        time.sleep(self.seconds)
        super().send(raw)
        with self.guard:
            self.now -= 1


@contextmanager
def running(w, mail, ai=None):
    worker = Worker(mail, ai or w.worker.ai)
    thread = threading.Thread(target=worker.run)
    thread.start()
    try:
        yield worker
    finally:
        worker.stop_event.set()
        thread.join(20)
        assert not thread.is_alive()


def chase(*nos, day_seconds=86400):
    with db.tx() as s:
        q = select(Invoice).order_by(Invoice.id)
        for i in s.scalars(q.where(Invoice.invoice_no.in_(nos)) if nos else q):
            engine.start_chasing(s, i)
        s.flush()
        set_clock(s, paused=False, day_seconds=day_seconds)


def until(check, seconds=15):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if check():
            return True
        time.sleep(0.03)
    return False


def count(q):
    with db.read() as s:
        return s.scalar(select(func.count()).select_from(q.subquery()))


SENT = select(Outbox.id).where(Outbox.status == "SENT")


def test_a_reply_is_read_while_emails_are_still_going_out(w):
    mail = SlowPost(0.5)
    chase()
    with running(w, mail):
        assert until(lambda: count(SENT) >= 1)
        with db.tx() as s:
            no = s.scalar(select(Invoice.invoice_no).join(Outbox).where(Outbox.status == "SENT").order_by(Outbox.id))
            raw = customer_reply(s, [no], "We will pay on 30th December")
        mail.deliver(raw)
        assert until(lambda: w.status(no) == "PROMISED")
        assert count(SENT) < 43  # it did not wait for the list to finish
        assert until(lambda: count(SENT) == 43)
    assert 1 < mail.most <= 6
    assert len(w.sent()) == 43


def test_nothing_is_sent_while_that_customers_reply_is_unread(w):
    w.start("INV-107")

    class Thinking:
        go = threading.Event()

        def read(self, *a, **k):
            self.go.wait(10)
            return w.worker.ai.read(*a, **k)

    w.worker.release()
    ai = Thinking()
    w.reply("INV-107", "We will pay on 30th December", tick=False)
    with running(w, w.mail, ai):
        assert until(lambda: count(select(Message.id).where(Message.status == "NEW")) == 1)
        chase("INV-106", "INV-104")  # the same customer, and another one
        assert until(lambda: len(w.sent("INV-104")) == 1)
        time.sleep(0.8)
        assert w.sent("INV-106") == []
        ai.go.set()
        assert until(lambda: len(w.sent("INV-106")) == 1)
    assert w.status("INV-107") == "PROMISED"


def test_replies_and_sends_at_full_speed_lose_and_repeat_nothing(w, caplog):
    mail = SlowPost(0.02)
    chase(day_seconds=1)  # seven playbook days pass in seven seconds
    answered = {}
    with caplog.at_level(logging.ERROR), running(w, mail):
        words = ["We will pay on 30th December", "The coils were damaged.", "Payment done, UTR HDFC1234567", "Noted.", "Please send the invoice copy"]
        end = time.monotonic() + 9
        while time.monotonic() < end:
            with db.tx() as s:
                fresh = [n for n in s.scalars(select(Invoice.invoice_no).join(Outbox).where(Outbox.status == "SENT").group_by(Invoice.id).order_by(Invoice.id)) if n not in answered][:6]
                raws = [customer_reply(s, [n], words[(len(answered) + k) % 5]) for k, n in enumerate(fresh)]
            for n, raw in zip(fresh, raws):
                mail.deliver(raw)
                answered[n] = raw
            time.sleep(0.1)
        assert until(lambda: count(select(FakeMail.id).where(FakeMail.folder == "inbox")) == count(select(Message.id).where(Message.status == "PROCESSED")))
    assert not caplog.records, caplog.text
    assert len(answered) == 43
    with db.tx() as s:
        rows = s.scalars(select(Outbox)).all()
        assert {r.status for r in rows} == {"SENT"} and len(rows) == len(w.sent())  # every email recorded once, and sent once
        assert len({(r.invoice_id, r.round, r.step) for r in rows}) == len(rows)
        stopped = s.scalars(select(Event).where(Event.type == "reply_acted", Event.status_before == "CHASING", Event.status_after != "CHASING")).all()
        assert stopped
        for e in stopped:  # no email was chosen for sending after its reply had been acted on
            later = [r for r in rows if r.invoice_id == e.invoice_id and r.sent_real and (r.sent_real - e.real_time).total_seconds() > 1]
            assert not later


def test_the_website_is_told_when_something_changes(w, monkeypatch):
    monkeypatch.setattr(get_settings(), "worker_mode", "embedded")
    calls = []
    make = lambda: calls.append(1) or len(calls)
    before = views.state()["version"]
    assert views.remembered("t", make) == views.remembered("t", make) == 1
    w.worker.renew()  # a heartbeat is not news
    assert views.state()["version"] == before and views.remembered("t", make) == 1
    w.start("INV-101")
    assert views.state()["version"] != before and views.remembered("t", make) == 2
    assert views.state()["counts"]["CHASING"] == 1


class Bell:
    def __init__(self, *answers):
        self.answers, self.idle, self.client = list(answers), self, self
    start = stop = shutdown = lambda self: None

    def poll(self, timeout):
        a = self.answers.pop(0)
        if a is None:
            time.sleep(timeout)
        return a or []


def test_gmails_new_mail_notice(monkeypatch):
    box = GmailTransport("a@b.c", "x")
    monkeypatch.setattr(box, "_imap", lambda *a: Bell(None, [b"* 7 EXISTS"], []))
    assert box.wait_for_mail(0.1) is True  # just connected: look once
    assert box.wait_for_mail(0.1) is False
    assert box.wait_for_mail(5) is True
    t = time.monotonic()
    assert box.wait_for_mail(0.2) is False  # the server hung up: an ordinary wait, never a busy loop
    assert time.monotonic() - t >= 0.2 and box._bell is None
    assert box.wait_for_mail(0.1) is False


def test_a_signed_in_connection_is_used_again(monkeypatch):
    opened = []

    class Conn:
        sock = True

        def __init__(self):
            opened.append(self)
        send_message = quit = close = lambda self, *a: None
        noop = lambda self: (421, b"bye")
    box = GmailTransport("a@b.c", "x")
    monkeypatch.setattr(box, "_smtp", Conn)
    raw = "From: a@b.c\r\nTo: d@e.f\r\n\r\nx"
    box.send(raw)
    box.send(raw)
    assert len(opened) == 1
    box._smtp_idle = [(c, t - 10) for c, t in box._smtp_idle]  # rested, and the server has gone
    box.send(raw)
    assert len(opened) == 2
    box.close_idle(0)
    assert not box._smtp_idle
