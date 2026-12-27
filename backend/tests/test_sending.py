import threading

import pytest
from sqlalchemy import select

from app import db, engine, sender
from app.mail.transport import Ambiguous, FakeTransport, NotSent, Refused
from app.models import Event, Invoice, System
from app.worker import Worker


class Crash(BaseException):
    """Stands in for the process being killed."""


def restarted(w):
    """A new worker after the old one died without releasing its lease."""
    new = Worker(w.mail, w.worker.ai)
    from app.clock import real_now
    from app.models import WorkerLease
    with db.tx() as s:
        if lease := s.get(WorkerLease, 1):
            lease.expires_real = real_now()
    w.worker = new
    new.tick()


def begin(w, no="INV-101"):
    with db.tx() as s:
        engine.start_chasing(s, s.scalar(select(Invoice).where(Invoice.invoice_no == no)))


def test_crash_before_sending_is_never_resent_blindly(w, monkeypatch):
    begin(w)
    monkeypatch.setattr(w.mail, "send", lambda raw: (_ for _ in ()).throw(Crash()))
    with pytest.raises(Crash):
        w.tick()
    monkeypatch.undo()
    restarted(w)
    assert w.sent() == [] and w.outbox("INV-101")[0].status == "UNKNOWN"
    assert w.status("INV-101") == "ON_HOLD" and w.codes("INV-101") == ["send_unknown"]
    w.act("INV-101", "retry")
    w.tick()
    assert len(w.sent()) == 1 and w.status("INV-101") == "CHASING"


def test_crash_after_sending_finds_the_email(w, monkeypatch):
    begin(w)
    monkeypatch.setattr(sender, "record_sent", lambda *a, **k: (_ for _ in ()).throw(Crash()))
    with pytest.raises(Crash):
        w.tick()
    monkeypatch.undo()
    assert len(w.sent()) == 1 and w.outbox("INV-101")[0].status == "SENDING"
    restarted(w)
    assert len(w.sent()) == 1 and w.outbox("INV-101")[0].status == "SENT" and w.status("INV-101") == "CHASING"
    w.days(3)
    assert len(w.sent()) == 2


def test_crash_before_saving_sends_once(w, monkeypatch):
    begin(w)
    monkeypatch.setattr(sender, "render_email", lambda *a, **k: (_ for _ in ()).throw(Crash()))
    with pytest.raises(Crash):
        w.tick()
    monkeypatch.undo()
    assert w.outbox("INV-101") == []
    restarted(w)
    assert len(w.sent()) == 1


def test_only_one_of_two_workers_is_active(w):
    begin(w)
    a, b = Worker(w.mail, w.worker.ai), Worker(w.mail, w.worker.ai)
    threads = [threading.Thread(target=x.tick) for x in (a, b)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert [a.has_lease, b.has_lease].count(True) == 1 and len(w.sent()) == 1


def test_a_worker_that_lost_its_lease_cannot_send(w):
    w.tick()
    begin(w)
    assert sender.claim(w.inv("INV-101").id, "someone-else") is None


def test_concurrent_claims_send_once(w):
    with db.tx() as s:
        engine.start_chasing(s, s.scalar(select(Invoice).where(Invoice.invoice_no == "INV-101")))
    iid, got = w.inv("INV-101").id, []
    threads = [threading.Thread(target=lambda: got.append(sender.claim(iid, "x"))) for _ in range(8)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert len([g for g in got if g]) == 1


def test_reply_arriving_just_before_the_next_email(w):
    w.start("INV-101")
    w.reply("INV-101", "We will pay on 30th December", tick=False)
    w.days(3)
    assert len(w.sent()) == 1 and w.status("INV-101") == "PROMISED"


def test_unread_reply_blocks_sending(w):
    w.start("INV-101")
    raw = w.reply("INV-101", "We will pay on 30th December", tick=False)
    from app.pipeline import store
    store(raw, "x:1")
    from app import clock
    with db.tx() as s:
        clock.advance(s, 3)
    assert sender.claim(w.inv("INV-101").id, w.worker.id) is None


def test_network_failure_is_retried_and_ambiguity_is_not(w, monkeypatch):
    begin(w)
    monkeypatch.setattr(w.mail, "send", lambda raw: (_ for _ in ()).throw(NotSent("down")))
    w.tick()
    assert w.outbox("INV-101")[0].status == "PENDING" and w.status("INV-101") == "CHASING"
    monkeypatch.undo()
    w.worker.mail_backoff = 0
    w.tick()
    assert len(w.sent()) == 1
    begin(w, "INV-104")
    monkeypatch.setattr(w.mail, "send", lambda raw: (_ for _ in ()).throw(Ambiguous("?")))
    w.tick()
    assert w.outbox("INV-104")[0].status == "UNKNOWN"
    begin(w, "INV-106")
    monkeypatch.setattr(w.mail, "send", lambda raw: (_ for _ in ()).throw(Refused("no")))
    w.tick()
    assert w.codes("INV-106") == ["delivery"]


def test_pause_limit_and_allow_list(w, monkeypatch):
    with db.tx() as s:
        s.get(System, 1).sending_paused = True
    begin(w)
    w.tick()
    assert w.sent() == []
    with db.tx() as s:
        s.get(System, 1).sending_paused = False
        s.get(System, 1).emails_this_run = 60
    w.tick()
    assert w.sent() == []
    with db.tx() as s:
        sys = s.get(System, 1)
        assert sys.sending_paused
        sys.sending_paused, sys.emails_this_run = False, 0
        s.scalar(select(Invoice).where(Invoice.invoice_no == "INV-101")).customer.email = "real@customer.com"
    w.tick()
    assert w.sent() == [] and w.status("INV-101") == "ON_HOLD"


@pytest.mark.parametrize("email,ok", [("demo+sharma@example.com", True), ("demo@example.com", True), ("demo+x@example.com.evil.com", False),
                                      ("demo2@example.com", False), ("demo+a@example.com,x@y.com", False), ("demo+a\n@example.com", False)])
def test_allow_list(email, ok):
    assert engine.allowed_address(email) is ok


def test_tokens_never_reach_the_log(w):
    w.start("INV-101")
    w.reply("INV-101", "Noted")
    token = w.outbox("INV-101")[0].token
    with db.tx() as s:
        for e in s.scalars(select(Event)):
            assert token not in f"{e.reason}{e.details}{e.evidence}"


def test_fake_transport_survives_restart(w):
    w.start("INV-101")
    assert FakeTransport().was_sent(w.outbox("INV-101")[0].message_id)
