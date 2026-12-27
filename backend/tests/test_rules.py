from datetime import date

import pytest
from sqlalchemy import select, text

from app import clock, db, engine
from app.engine import AGENT_MOVES, PERSON_MOVES, Conflict, RuleError
from app.models import Event, Invoice, Promise

ALL = list(engine.STATUS_LABEL)


@pytest.mark.parametrize("actor,moves", [("agent", AGENT_MOVES), ("person", PERSON_MOVES)])
def test_every_allowed_and_forbidden_change(w, actor, moves):
    with db.tx() as s:
        inv = s.scalar(select(Invoice).where(Invoice.invoice_no == "INV-101"))
        for a in ALL:
            for b in ALL:
                inv.status = a
                s.flush()
                stays = actor == "person" and a == b and a not in engine.FINISHED
                if b in moves[a] or stays:
                    engine.transition(s, inv, b, actor=actor, reason="test")
                    assert inv.status == b
                else:
                    with pytest.raises(RuleError):
                        engine.transition(s, inv, b, actor=actor, reason="test")
                    assert inv.status == a


def test_the_agent_can_never_finish_an_invoice():
    assert not any(engine.FINISHED & targets for targets in AGENT_MOVES.values())


def test_the_log_is_append_only(w):
    w.start("INV-101")
    for sql in ("UPDATE events SET reason = 'x'", "DELETE FROM events"):
        with pytest.raises(Exception, match="append-only"), db.tx() as s:
            s.execute(text(sql))


def test_clock_never_jumps(w):
    with db.tx() as s:
        before = clock.sim_now(s)
        clock.set_clock(s, paused=False, day_seconds=86400)
        clock.set_clock(s, day_seconds=5)
        clock.set_clock(s, paused=True)
        assert 0 <= (clock.sim_now(s) - before).total_seconds() < 5 * 86400 / 5


def test_playbook_timing_and_silence(w):
    w.start("INV-136")
    assert len(w.sent()) == 1
    w.days(2.9)
    assert len(w.sent()) == 1
    w.days(0.2)
    assert len(w.sent()) == 2 and "not yet received payment or a response" in w.sent()[1].replace("=\n", "").replace("\n", " ")
    w.days(4)
    assert len(w.sent()) == 3
    w.days(3)
    assert w.status("INV-136") == "CHASING"
    w.days(1)
    assert w.status("INV-136") == "NO_RESPONSE" and w.codes("INV-136") == ["no_reply"]


def test_noted_is_neither_silence_nor_success(w):
    w.start("INV-118")
    w.reply("INV-118", "Noted.")
    assert w.status("INV-118") == "CHASING"
    w.days(3)
    assert "Thank you for your earlier reply" in w.outbox("INV-118")[1].body
    assert "not yet received" not in w.outbox("INV-118")[1].body
    w.days(4)
    w.days(4)
    assert w.codes("INV-118") == ["no_commitment"]


def test_automatic_reply_counts_as_silence(w):
    w.start("INV-137")
    w.reply("INV-137", "Away until Monday", headers={"Auto-Submitted": "auto-replied"})
    assert w.status("INV-137") == "CHASING" and not w.inv("INV-137").replied
    for d in (3, 4, 4):
        w.days(d)
    assert w.codes("INV-137") == ["no_reply"]


def test_promise_waits_for_the_whole_day(w):
    w.start("INV-101")
    w.reply("INV-101", "We will pay tomorrow")
    assert w.status("INV-101") == "PROMISED"
    skipped = w.events("INV-101", "email_skipped")
    assert len(skipped) == 1 and "customer promised 23 December" in skipped[0].reason
    w.days(1.6)  # 23 December, 23:24
    assert w.status("INV-101") == "PROMISED"
    w.days(0.1)
    assert w.status("INV-101") == "ON_HOLD" and w.codes("INV-101") == ["promise_missed"]
    assert len(w.sent()) == 1


def test_two_instalments_are_checked_one_by_one(w):
    w.start("INV-107")
    w.reply("INV-107", "We'll pay Rs 20,000 this Friday and the rest by mid-January.")
    with db.tx() as s:
        rows = s.scalars(select(Promise).order_by(Promise.due_date)).all()
        assert [(p.amount, p.due_date) for p in rows] == [(20000, date(2026, 12, 25)), (18470, date(2027, 1, 15))]
    w.days(4)
    assert w.codes("INV-107") == ["promise_missed"]
    w.act("INV-107", "payment_received", amount=20000)
    assert w.status("INV-107") == "PROMISED" and w.inv("INV-107").balance == 18470
    w.days(25)
    assert w.status("INV-107") == "ON_HOLD" and w.codes("INV-107") == ["promise_missed"]


def test_dispute_then_paid(w):
    w.start("INV-103")
    w.reply("INV-103", "2 of the 10 coils delivered were damaged.")
    assert w.status("INV-103") == "DISPUTED"
    first = w.case("INV-103").id
    w.reply("INV-103", "Already paid, please check your account.")
    assert w.status("INV-103") == "AWAITING_CONFIRMATION"
    assert w.codes("INV-103") == ["dispute", "conflict"] and w.case("INV-103").id == first
    w.act("INV-103", "not_received")
    assert w.status("INV-103") == "DISPUTED"  # the dispute was never settled
    w.act("INV-103", "resume")
    assert w.status("INV-103") == "CHASING" and w.case("INV-103") is None


def test_not_received_resumes_with_the_next_step(w):
    w.start("INV-104")
    w.reply("INV-104", "Payment done yesterday via NEFT. UTR: HDFCN52026122104471. Please check.")
    assert w.status("INV-104") == "AWAITING_CONFIRMATION"
    w.act("INV-104", "not_received")
    assert w.status("INV-104") == "CHASING"
    w.days(2.5)
    assert len(w.sent()) == 1
    w.days(0.6)
    assert [o.step for o in w.outbox("INV-104")] == [1, 2]


def test_not_received_with_a_later_promise_returns_to_promised(w):
    w.start("INV-121")
    w.reply("INV-121", "Paid Rs 2,00,000 against INV-121 today. Balance will follow by month end.")
    w.act("INV-121", "not_received")
    assert w.status("INV-121") == "PROMISED"


def test_part_payment_keeps_the_rest_promised(w):
    w.start("INV-121")
    w.reply("INV-121", "Paid Rs 2,00,000 against INV-121 today. Balance will follow by month end.")
    w.act("INV-121", "payment_received", amount=200000)
    assert w.status("INV-121") == "PROMISED" and w.inv("INV-121").balance == 170900


def test_new_round_sends_only_the_final_notice(w):
    w.start("INV-136")
    for d in (3, 4, 4):
        w.days(d)
    w.act("INV-136", "resume")
    w.days(4)
    assert [(o.round, o.step) for o in w.outbox("INV-136")] == [(1, 1), (1, 2), (1, 3), (2, 3)]
    w.days(4)
    assert w.status("INV-136") == "NO_RESPONSE"


@pytest.mark.parametrize("finish", ["PAID", "CLOSED"])
def test_a_reply_never_reopens_a_finished_invoice(w, finish):
    w.start("INV-104")
    w.reply("INV-104", "Payment done yesterday.")
    w.act("INV-104", "payment_received") if finish == "PAID" else w.act("INV-104", "close", note="Written off")
    assert w.status("INV-104") == finish
    w.reply("INV-104", "We will pay tomorrow")
    assert w.status("INV-104") == finish and w.codes("INV-104") == ["late_reply"]


def test_closing_needs_a_note_and_stale_cases_are_refused(w):
    w.start("INV-103")
    w.reply("INV-103", "The coils were damaged.")
    with pytest.raises(RuleError, match="note"):
        w.act("INV-103", "close", note="  ")
    old = w.case("INV-103").version
    w.reply("INV-103", "Already paid, please check.")
    with pytest.raises(Conflict):
        w.act("INV-103", "close", note="done", version=old)
    with pytest.raises(RuleError):
        w.act("INV-103", "retry")


def test_undo(w):
    w.start("INV-103")
    w.reply("INV-103", "The coils were damaged.")
    before = w.case("INV-103")
    u = w.act("INV-103", "close", note="Settled by phone")
    assert w.status("INV-103") == "CLOSED"
    with db.tx() as s:
        engine.undo(s, u.id)
    assert w.status("INV-103") == "DISPUTED" and w.case("INV-103").id == before.id and w.case("INV-103").reasons == before.reasons
    with pytest.raises(RuleError), db.tx() as s:
        engine.undo(s, u.id)


def test_undo_is_refused_once_something_changed(w):
    w.start("INV-103")
    w.reply("INV-103", "The coils were damaged.")
    u = w.act("INV-103", "resume")
    w.days(3)  # the next follow-up goes out
    assert len(w.outbox("INV-103")) == 2
    with pytest.raises(RuleError, match="changed"), db.tx() as s:
        engine.undo(s, u.id)


def test_stop_request_and_contact_rules(w):
    w.start("INV-142")
    w.reply("INV-142", "Unsubscribe")
    assert w.status("INV-142") == "ON_HOLD" and w.codes("INV-142") == ["stop_request"]
    with pytest.raises(RuleError, match="only email"):
        w.act("INV-142", "update_contact", email="someone@real-company.com")
    w.act("INV-142", "update_contact", email="demo+newperson@example.com")
    assert w.status("INV-142") == "CHASING" and w.inv("INV-142").customer.email == "demo+newperson@example.com"


def test_requests_do_not_stop_chasing(w):
    w.start("INV-105", "INV-125", "INV-115")
    w.reply("INV-105", "Can you resend the invoice copy? We can't find it.")
    w.reply("INV-125", "Can we get 15 more days on this one?")
    w.reply("INV-115", "Please send this to our new AP email: payables@saikrishnatex.example.com.")
    assert [w.status(n) for n in ("INV-105", "INV-125", "INV-115")] == ["CHASING"] * 3
    assert [w.codes(n) for n in ("INV-105", "INV-125", "INV-115")] == [["invoice_copy"], ["more_time"], ["new_contact"]]
    assert w.inv("INV-115").customer.email == "demo+sai@example.com"


def test_no_invoice_is_ever_lost(w, monkeypatch):
    """Whatever happens, each invoice is chased, waiting on a date, waiting on a person, or finished."""
    from app.config import get_settings
    from app.mail.simulate import samples
    monkeypatch.setattr(get_settings(), "max_emails_per_run", 500)
    with db.tx() as s:
        nos = list(s.scalars(select(Invoice.invoice_no)))
    w.start(*nos)
    for smp in samples():
        w.reply(smp["invoice_nos"], smp["text"])
    for _ in range(45):
        w.days(1)
        with db.tx() as s:
            for i in s.scalars(select(Invoice)):
                case = engine.open_case_for(s, i)
                ok = {"CHASING": i.next_action_at, "PROMISED": engine.active_promises(s, i)}.get(i.status, case)
                assert ok or i.status in engine.FINISHED, (i.invoice_no, i.status)
    with db.tx() as s:
        assert [(i.invoice_no, i.status, i.next_step, i.next_action_at) for i in s.scalars(
            select(Invoice).where(Invoice.status.in_(["CHASING", "PROMISED", "PAID", "CLOSED"])))] == []
        assert s.scalar(select(Event.id).limit(1))
