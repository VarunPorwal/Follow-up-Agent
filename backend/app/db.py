import time
from contextlib import contextmanager

from functools import wraps

from sqlalchemy import create_engine, event
from sqlalchemy.exc import DisconnectionError, OperationalError
from sqlalchemy.orm import Session, sessionmaker

from .config import get_settings

_engine = None
_factory = None

# Counts the changes this process has saved. The website reads it to know when to look again, and cached pages are thrown away with it.
_changes = {"all": 0, "content": 0}
QUIET = {"system", "worker_lease", "fake_mail"}  # heartbeats and mailbox contents: nothing a list on screen shows


def changes(kind: str = "content") -> int:
    return _changes[kind]


def _tables_touched(session: Session) -> set[str]:
    return session.info.setdefault("touched", set())



def configure(url: str | None = None):
    """Create the engine. Tests and evals call this with their own database."""
    global _engine, _factory
    if _engine is not None:
        _engine.dispose()
    _engine = create_engine(url or get_settings().sqlalchemy_url, pool_size=20, max_overflow=10)
    event.listen(_engine, "checkin", _note_use)
    event.listen(_engine, "checkout", _test_if_idle)
    _factory = sessionmaker(_engine, expire_on_commit=False)
    event.listen(_factory, "before_flush", lambda s, *_: _tables_touched(s).update(o.__tablename__ for o in (*s.new, *s.dirty, *s.deleted)))
    event.listen(_factory, "do_orm_execute", _note_statement)
    return _engine


def _note_statement(state):
    if not state.is_select:
        table = getattr(state.statement, "table", None)
        _tables_touched(state.session).add(table.name if table is not None else "unknown")


def warm(n: int = 6):
    """Open a few connections now. Each takes several round trips to a hosted database, which the first clicks would otherwise pay for."""
    for conn in [engine().connect() for _ in range(n)]:
        conn.close()


def _note_use(conn, record):
    record.info["used"] = time.monotonic()


def _test_if_idle(conn, record, _proxy):
    """A hosted database drops idle connections. Testing one on every use would cost a round trip each time, so only rested ones are."""
    if time.monotonic() - record.info.get("used", time.monotonic()) < 20:
        return
    try:
        conn.autocommit = True
        conn.execute("SELECT 1")
        conn.autocommit = False
    except Exception as e:
        raise DisconnectionError() from e  # the pool opens a new one and carries on


def engine():
    return _engine if _engine is not None else configure()


@contextmanager
def tx():
    """One transaction: commits on success, rolls back on any error."""
    engine()
    session: Session = _factory()
    try:
        yield session
        session.commit()
        if touched := session.info.get("touched"):
            _changes["all"] += 1
            _changes["content"] += bool(touched - QUIET)
    except BaseException:
        session.rollback()
        raise
    finally:
        session.close()


@contextmanager
def read():
    """For looking only. Without BEGIN and COMMIT it makes two fewer round trips than tx()."""
    quick = engine().execution_options(isolation_level="AUTOCOMMIT")
    session: Session = _factory(bind=quick)
    try:
        yield session
    finally:
        session.close()


def retry_deadlock(fn):
    """Postgres stops one of two transactions that wait for each other. It saved nothing, so running it again is safe."""
    @wraps(fn)
    def run(*a, **k):
        for attempt in range(4):
            try:
                return fn(*a, **k)
            except OperationalError as e:
                if attempt == 3 or getattr(e.orig, "sqlstate", None) != "40P01":
                    raise
                time.sleep(0.05 * (attempt + 1))
    return run
