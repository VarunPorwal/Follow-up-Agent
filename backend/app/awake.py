"""Render stops a free instance after 15 minutes without visitors. Until a chosen day, this one visits itself."""
import logging
from datetime import datetime
from threading import Event

import httpx

from .clock import IST
from .config import get_settings

EVERY = 600  # seconds


def stay_awake(stop: Event, every: float = EVERY):
    cfg = get_settings()
    while not stop.wait(every) and datetime.now(IST).date() <= cfg.keep_awake_until:
        try:
            httpx.head(f"{cfg.render_external_url.rstrip('/')}/health", timeout=30)
        except httpx.HTTPError as e:  # the next visit tries again
            logging.getLogger(__name__).warning("keep-awake visit failed: %s", type(e).__name__)
