import os
from datetime import date
from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

ROOT = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=(ROOT / ".env", ".env"), env_file_encoding="utf-8-sig", extra="ignore", env_ignore_empty=True)

    database_url: str = "postgresql://followup:followup@localhost:5432/followup"
    data_dir: Path = ROOT / "data"
    evals_dir: Path = ROOT / "backend" / "evals"

    ai_mode: Literal["fake", "gemini"] = "fake"
    gemini_api_key: str = ""
    gemini_model: str = "gemini-3.1-flash-lite"
    gemini_fallback_model: str = "gemini-3.5-flash-lite"  # used only when today's quota for the main model is spent
    # "sdk" is the official google-genai client. "bearer" calls Google's OpenAI-compatible
    # endpoint, for environments where a proxy adds the key as an Authorization header.
    gemini_transport: Literal["sdk", "bearer"] = "sdk"
    gemini_timeout_s: float = 20

    mail_mode: Literal["fake", "gmail"] = "fake"
    agent_email: str = "agent@example.com"
    agent_app_password: str = ""
    customer_email: str = "demo@example.com"
    customer_app_password: str = ""
    smtp_host: str = "smtp.gmail.com"
    smtp_port: int = 465
    imap_host: str = "imap.gmail.com"
    imap_port: int = 993
    mail_tls: bool = True  # only ever False for the local GreenMail test server
    inbox_poll_seconds: float = 3

    day_seconds: float = 20
    sim_start: date = date(2026, 12, 22)
    max_emails_per_run: int = 60
    worker_mode: Literal["embedded", "separate", "off"] = "embedded"
    lease_seconds: float = 15
    undo_seconds: float = 10
    render_external_url: str = ""  # set by Render itself
    keep_awake_until: date = date(2027, 1, 1)  # a free Render instance is kept from sleeping up to this day
    api_key: str = ""
    ai_wait_minutes: float = 5  # how long an unread reply waits for Gemini before a person gets it
    allow_reset: bool = not os.environ.get("RENDER")  # reset deletes the log, so it is off on a server

    @field_validator("agent_email", "customer_email", mode="before")
    @classmethod
    def _blank_means_placeholder(cls, v, info):
        return (v or "").strip().lower() or cls.model_fields[info.field_name].default

    @field_validator("agent_app_password", "customer_app_password", mode="before")
    @classmethod
    def _google_shows_passwords_with_spaces(cls, v):
        return (v or "").replace(" ", "")

    @property
    def sqlalchemy_url(self) -> str:
        url = self.database_url
        for prefix in ("postgresql://", "postgres://"):
            if url.startswith(prefix):
                return "postgresql+psycopg://" + url[len(prefix):]
        return url


@lru_cache
def get_settings() -> Settings:
    return Settings()
