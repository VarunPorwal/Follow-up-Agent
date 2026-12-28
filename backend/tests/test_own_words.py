"""A person can write the next email, when they send an invoice back to chasing and before any email goes out."""
from datetime import timedelta

import pytest

from app import clock, db, engine
from app.engine import RuleError
from app.sender import playbook

MINE = dict(subject="Credit note sent", body="Dear Suresh,\n\nThe credit note is attached to your account.")


def offer(w, no, action):
    with db.read() as s:
        c = s.get(engine.Case, w.case(no).id)
        return next(a for a in engine.actions_for(s, c) if a["id"] == action)


def test_a_dispute_is_answered_in_a_persons_words_once(w):
    w.start("INV-103")
    w.reply("INV-103", "2 of the 10 coils were damaged, please send a credit note")
    email = offer(w, "INV-103", "resume")["email"]
    assert email["step"] == "Follow-up" and "INV-103" in email["body"] and not email["custom"]
    with db.read() as s:
        today = clock.sim_now(s).date()
    w.act("INV-103", "resume", send_on=today, **MINE)
    w.tick()
    mine = w.outbox("INV-103")[1]
    assert (mine.subject, mine.body, mine.step) == (MINE["subject"], MINE["body"], 2)
    assert w.inv("INV-103").draft is None
    assert w.events("INV-103", "email_edited") and w.events("INV-103", "email_sent")[-1].rule == "The words were written by a person"
    w.days(4)
    assert w.outbox("INV-103")[2].body.startswith("Dear") and MINE["body"] not in w.outbox("INV-103")[2].body  # the playbook takes over again


def test_the_reply_to_an_edited_email_is_matched(w):
    w.start("INV-103")
    w.reply("INV-103", "2 of the 10 coils were damaged, please send a credit note")
    w.act("INV-103", "resume", **MINE)
    w.days(3)
    w.reply("INV-103", "Payment done. UTR HDFCN52026122104471")
    assert w.status("INV-103") == "AWAITING_CONFIRMATION"


def test_unchanged_words_leave_the_playbook_alone(w):
    w.start("INV-103")
    w.reply("INV-103", "2 of the 10 coils were damaged, please send a credit note")
    email = offer(w, "INV-103", "resume")["email"]
    w.act("INV-103", "resume", subject=email["subject"], body=email["body"].replace("\n", "\r\n"))
    assert w.inv("INV-103").draft is None and not w.events("INV-103", "email_edited")


def test_undo_takes_the_words_back(w):
    w.start("INV-103")
    w.reply("INV-103", "2 of the 10 coils were damaged, please send a credit note")
    u = w.act("INV-103", "resume", **MINE)
    assert w.inv("INV-103").draft
    with db.tx() as s:
        engine.undo(s, u.id)
    assert w.inv("INV-103").draft is None and w.status("INV-103") == "DISPUTED"


def test_a_new_balance_drops_the_old_words(w):
    w.start("INV-103")
    with db.tx() as s:
        engine.edit_next(s, w.inv("INV-103"), **MINE)
        inv = engine.lock_invoice(s, w.inv("INV-103").id)
        engine.record_payment(s, inv, 1000, False)
    assert w.inv("INV-103").draft is None


def test_a_question_is_answered_without_stopping_the_playbook(w):
    w.start("INV-105")
    w.reply("INV-105", "Can you resend the invoice copy?")
    with db.read() as s:
        today = clock.sim_now(s).date()
    w.act("INV-105", "edit_email", send_on=today, **MINE)
    w.tick()
    assert w.outbox("INV-105")[1].body == MINE["body"] and w.status("INV-105") == "CHASING" and not w.case("INV-105")


def test_the_first_email_can_be_written_before_starting(w):
    with db.tx() as s:
        engine.edit_next(s, w.inv("INV-101"), **MINE)
    w.start("INV-101")
    assert w.outbox("INV-101")[0].subject == MINE["subject"]


def test_bad_emails_are_refused(w):
    for bad in (dict(subject=" ", body="x"), dict(subject="x", body=" "), dict(subject="x" * 201, body="x"), dict(subject="x", body="x" * 5001)):
        with pytest.raises(RuleError), db.tx() as s:
            engine.edit_next(s, w.inv("INV-101"), **bad)
    with db.tx() as s:  # a line break in a subject could add headers
        engine.edit_next(s, w.inv("INV-101"), "Hello\r\nBcc: someone@example.com", "x")
    assert "\n" not in w.inv("INV-101").draft["subject"]
    with pytest.raises(RuleError), db.tx() as s:
        engine.edit_next(s, w.inv("INV-101"), "a", "b", clock.sim_now(s).date() + timedelta(days=90))


def test_braces_in_a_persons_words_are_left_alone(w):
    with db.tx() as s:
        engine.edit_next(s, w.inv("INV-101"), "Hi {amount}", "Use {this} as is")
    w.start("INV-101")
    assert w.outbox("INV-101")[0].body == "Use {this} as is" and playbook()
