"""One clock for all business logic. Retries, timeouts and Undo use real time instead."""
from datetime import datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from .models import System

IST = ZoneInfo("Asia/Kolkata")


def real_now() -> datetime:
    return datetime.now(timezone.utc)


def system(s: Session, lock: bool = False) -> System:
    """Looked up once in each transaction, unless it is being locked for a change."""
    if not lock:
        s.info["system"] = found = s.get_one(System, 1)  # held here, because a session forgets rows nobody holds
        return found
    return s.execute(select(System).where(System.id == 1).with_for_update().execution_options(populate_existing=True)).scalar_one()


def sim_at(sys: System, real: datetime) -> datetime:
    if sys.clock_paused:
        return sys.anchor_sim.astimezone(IST)
    return (sys.anchor_sim + (real - sys.anchor_real) * (86400 / sys.day_seconds)).astimezone(IST)


def sim_now(s: Session) -> datetime:
    return sim_at(system(s), real_now())


def set_clock(s: Session, *, paused: bool | None = None, day_seconds: float | None = None) -> System:
    """Both anchors move on every change, so simulated time never jumps."""
    sys = system(s, lock=True)
    now = real_now()
    sys.anchor_sim, sys.anchor_real = sim_at(sys, now), now
    if paused is not None:
        sys.clock_paused = paused
    if day_seconds is not None:
        if not 1 <= day_seconds <= 86400:
            raise ValueError("A day must last between 1 second and 86,400 seconds.")
        sys.day_seconds = day_seconds
    return sys


def advance(s: Session, days: float):
    """Tests and evals move the clock directly."""
    sys = system(s, lock=True)
    now = real_now()
    sys.anchor_sim, sys.anchor_real = sim_at(sys, now) + timedelta(days=days), now


def start_of_day(d) -> datetime:
    return datetime.combine(d, time(9, 0), IST)
