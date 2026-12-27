from contextlib import contextmanager

from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from .config import get_settings

_engine = None
_factory = None


def configure(url: str | None = None):
    """Create the engine. Tests and evals call this with their own database."""
    global _engine, _factory
    if _engine is not None:
        _engine.dispose()
    _engine = create_engine(url or get_settings().sqlalchemy_url, pool_pre_ping=True, pool_size=10, max_overflow=20)
    _factory = sessionmaker(_engine, expire_on_commit=False)
    return _engine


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
