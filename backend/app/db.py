import time
from contextlib import contextmanager

from sqlalchemy import create_engine, event
from sqlalchemy.exc import DisconnectionError
from sqlalchemy.orm import Session, sessionmaker

from .config import get_settings

_engine = None
_factory = None


def configure(url: str | None = None):
    """Create the engine. Tests and evals call this with their own database."""
    global _engine, _factory
    if _engine is not None:
        _engine.dispose()
    _engine = create_engine(url or get_settings().sqlalchemy_url, pool_size=10, max_overflow=20)
    event.listen(_engine, "checkin", _note_use)
    event.listen(_engine, "checkout", _test_if_idle)
    _factory = sessionmaker(_engine, expire_on_commit=False)
    return _engine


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
