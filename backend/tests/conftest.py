import os

URL = os.environ.get("TEST_DATABASE_URL", "postgresql://followup:followup@localhost:5432/followup_test")
os.environ.update(DATABASE_URL=URL, AI_MODE="fake", MAIL_MODE="fake", WORKER_MODE="off", API_KEY="", AGENT_EMAIL="agent@example.com", CUSTOMER_EMAIL="demo@example.com",
                  MAX_EMAILS_PER_RUN="60")

import pytest  # noqa: E402
from sqlalchemy import select, text  # noqa: E402

from app import clock, db, engine  # noqa: E402
from app.ai.fake import FakeReader  # noqa: E402
from app.ai.schema import InstalmentOut, ReadingOut  # noqa: E402
from app.config import get_settings  # noqa: E402
from app.mail.simulate import customer_reply  # noqa: E402
from app.mail.transport import FakeTransport  # noqa: E402
from app.models import Case, Event, FakeMail, Invoice, Outbox  # noqa: E402
from app.seed import seed  # noqa: E402
from app.worker import Worker  # noqa: E402


@pytest.fixture(scope="session", autouse=True)
def schema():
    from alembic import command
    from alembic.config import Config
    eng = db.configure(get_settings().sqlalchemy_url)
    assert eng.url.database.endswith("_test"), "Tests wipe the database, so its name must end in _test"
    with eng.begin() as c:
        c.execute(text("DROP SCHEMA public CASCADE; CREATE SCHEMA public"))
    command.upgrade(Config(str(get_settings().data_dir.parent / "backend" / "alembic.ini")), "head")


class World:
    """A small harness: a paused clock moved by hand, a fake mailbox and a fake AI."""

    def __init__(self):
        seed(reset=True)
        self.mail = FakeTransport()
        self.worker = Worker(self.mail, FakeReader())
        with db.tx() as s:
            s.execute(text("DELETE FROM worker_lease"))

    def start(self, *nos):
        with db.tx() as s:
            for i in s.scalars(select(Invoice).where(Invoice.invoice_no.in_(nos)).order_by(Invoice.id)):
                engine.start_chasing(s, i)
        self.tick()

    def tick(self):
        self.worker.tick()

    def days(self, n):
        with db.tx() as s:
            clock.advance(s, n)
        self.tick()

    def reply(self, no, body, tick=True, **kw):
        with db.tx() as s:
            raw = customer_reply(s, no if isinstance(no, list) else [no], body, **kw)
        self.mail.deliver(raw)
        if tick:
            self.tick()
        return raw

    def inv(self, no) -> Invoice:
        with db.tx() as s:
            return s.scalar(select(Invoice).where(Invoice.invoice_no == no))

    def status(self, no):
        return self.inv(no).status

    def case(self, no) -> Case | None:
        with db.tx() as s:
            return s.scalar(select(Case).where(Case.invoice_id == self.inv(no).id, Case.status == "OPEN"))

    def codes(self, no):
        c = self.case(no)
        return [r["code"] for r in c.reasons] if c else []

    def act(self, no, action, **kw):
        c = self.case(no)
        with db.tx() as s:
            return engine.act(s, c.id, action, version=kw.pop("version", c.version), **kw)

    def sent(self, no=None) -> list[str]:
        with db.tx() as s:
            rows = s.scalars(select(FakeMail.raw).where(FakeMail.folder == "sent").order_by(FakeMail.id)).all()
        return [r for r in rows if not no or no in r]

    def outbox(self, no) -> list[Outbox]:
        with db.tx() as s:
            return s.scalars(select(Outbox).where(Outbox.invoice_id == self.inv(no).id).order_by(Outbox.id)).all()

    def events(self, no, type=None) -> list[Event]:
        with db.tx() as s:
            q = select(Event).where(Event.invoice_id == self.inv(no).id).order_by(Event.id)
            return s.scalars(q.where(Event.type == type) if type else q).all()


@pytest.fixture
def w():
    return World()


class ScriptedAI:
    """Returns exactly what a test says, as if the model had been fooled."""

    def __init__(self, *outs):
        self.outs, self.calls, self.prompts = list(outs), 0, []

    def read(self, prompt, **_):
        from app.ai.client import AIResult
        self.prompts.append(prompt)
        out = self.outs[min(self.calls, len(self.outs) - 1)]
        self.calls += 1
        if isinstance(out, Exception):
            raise out
        return AIResult(out, out.model_dump_json(), "scripted", 1, 1, 1)


def reading(intent="OTHER", quote="", **kw) -> ReadingOut:
    base = dict(evidence_quote=quote, intent=intent, sub_type="none", invoice_nos=[], refers_to_other_invoice=False, instalments=[], paid_amount_inr=None,
                payment_reference=None, deduction="none", dispute_reason=None, unclear_reason=None, suspicious=False)
    return ReadingOut(**{**base, **kw})


def inst(phrase, iso, amount=None, rest=False, precision="day"):
    return InstalmentOut(amount_inr=amount, is_remainder=rest, date_phrase=phrase, date_iso=iso, precision=precision)
