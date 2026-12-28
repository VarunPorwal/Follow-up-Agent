"""One call per reading. The model has no tools, no web access and no way to act."""
import json
import queue
import random
import re
import threading
import time
from dataclasses import dataclass
from functools import lru_cache

import httpx
from pydantic import ValidationError

from ..config import get_settings
from .prompt import PROMPT_VERSION, SYSTEM
from .schema import ReadingOut


class AIUnavailable(Exception):
    """No usable answer after the retries. The reply goes to a person."""


class QuotaSpent(AIUnavailable):
    """The daily limit. Waiting a few seconds won't help."""


@dataclass
class AIResult:
    out: ReadingOut | None
    raw: str
    model: str
    tokens_in: int | None = None
    tokens_out: int | None = None
    latency_ms: int = 0
    error: str | None = None
    prompt_version: str = PROMPT_VERSION


def _daily_quota_spent(e: Exception) -> bool:
    """A per-minute limit clears by waiting. A per-day limit doesn't, so there is no point in retrying."""
    body = e.response.text if isinstance(e, httpx.HTTPStatusError) else str(e)
    if wait := re.search(r"retry in (?:(\d+)h)?(?:(\d+)m)?(?:[\d.]+m?s)?", body):
        return int(wait[1] or 0) * 60 + int(wait[2] or 0) >= 5  # Google says how long. Minutes can be waited out, hours can't
    return "per day" in body.lower() or "perday" in body.lower()


def _is_transient(e: Exception) -> bool:
    code = getattr(e, "status_code", None) or getattr(e, "code", None)
    if isinstance(e, httpx.HTTPStatusError):
        code = e.response.status_code
    if isinstance(code, int):
        return code in (408, 429) or code >= 500
    return isinstance(e, (httpx.TransportError, TimeoutError)) or "timeout" in type(e).__name__.lower() or "connection" in type(e).__name__.lower()


def first_answer(call, prompt: str, wait: float = 3, most: int = 3):
    """Gemini sometimes hangs. After a few silent seconds the same question is asked again, and the first answer is used.
    Asking twice is safe, because a reading changes nothing. An error counts only once nobody is left to answer."""
    done: queue.Queue = queue.Queue()

    def ask():
        try:
            done.put((call(prompt), None))
        except Exception as e:  # noqa: BLE001 - passed on to the caller below
            done.put((None, e))

    asked = failed = 0
    while True:
        if asked < most:
            threading.Thread(target=ask, daemon=True).start()
            asked += 1
        while True:
            try:
                answer, error = done.get(timeout=wait if asked < most else None)
            except queue.Empty:
                break  # silent, so ask again
            if error is None:
                return answer
            failed += 1
            if failed == asked:
                raise error


@lru_cache
def _http() -> httpx.Client:
    """Shared, so each reply doesn't pay for a new secure connection."""
    return httpx.Client(limits=httpx.Limits(max_keepalive_connections=8, keepalive_expiry=120))


@lru_cache
def _sdk(key: str, timeout_s: float):
    from google import genai
    from google.genai import types
    return genai.Client(api_key=key, http_options=types.HttpOptions(timeout=int(timeout_s * 1000), retry_options=types.HttpRetryOptions(attempts=1)))


class Gemini:
    main_rests_until = 0.0
    sdk_failed = False  # the SDK was refused, so this process uses the plain endpoint

    def __init__(self):
        self.cfg = get_settings()
        self.schema = ReadingOut.model_json_schema()
        self.sdk = None
        if self.cfg.gemini_transport == "sdk" and not Gemini.sdk_failed:
            if not self.cfg.gemini_api_key:
                raise AIUnavailable("GEMINI_API_KEY is not set.")
            self.sdk = _sdk(self.cfg.gemini_api_key, self.cfg.gemini_timeout_s)

    def _call_sdk(self, prompt: str) -> tuple[str, int | None, int | None]:
        r = self.sdk.interactions.create(
            model=self.model, system_instruction=SYSTEM, input=prompt, store=False,
            generation_config={"thinking_level": "low"}, timeout=self.cfg.gemini_timeout_s,
            response_format={"type": "text", "mime_type": "application/json", "schema": self.schema})
        u = r.usage
        return r.output_text or "", getattr(u, "total_input_tokens", None), getattr(u, "total_output_tokens", None)

    def _call_bearer(self, prompt: str) -> tuple[str, int | None, int | None]:
        key = self.cfg.gemini_api_key
        r = _http().post(
            "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", timeout=self.cfg.gemini_timeout_s,
            headers={"Authorization": f"Bearer {key}"} if key else {},
            json=dict(model=self.model, reasoning_effort="low",
                      messages=[dict(role="system", content=SYSTEM), dict(role="user", content=prompt)],
                      response_format=dict(type="json_schema", json_schema=dict(name="reading", schema=self.schema))))
        r.raise_for_status()
        d = r.json()
        u = d.get("usage") or {}
        return d["choices"][0]["message"].get("content") or "", u.get("prompt_tokens"), u.get("completion_tokens")

    def read(self, prompt: str, **_) -> AIResult:
        """The main model, or the fallback for as long as the main model's daily quota is spent."""
        spare = self.cfg.gemini_fallback_model
        if spare in ("none", self.cfg.gemini_model):
            return self._read(prompt, self.cfg.gemini_model)
        if time.monotonic() >= Gemini.main_rests_until:
            try:
                return self._read(prompt, self.cfg.gemini_model)
            except QuotaSpent:
                Gemini.main_rests_until = time.monotonic() + 1800
        return self._read(prompt, spare)

    def _read(self, prompt: str, model: str) -> AIResult:
        self.model = model
        for attempt in range(3):
            t = time.monotonic()
            call = self._call_sdk if self.sdk else self._call_bearer
            try:
                raw, tin, tout = first_answer(call, prompt)
                break
            except Exception as e:  # noqa: BLE001 - the SDK raises several unrelated types
                if _daily_quota_spent(e):
                    raise QuotaSpent(f"Today's Gemini quota for {model} is used up. Enable billing, or set another GEMINI_MODEL.") from e
                if self.sdk and attempt < 2 and not _is_transient(e):
                    self.sdk, Gemini.sdk_failed = None, True  # same key and prompt, simpler request
                    continue
                if attempt == 2 or not _is_transient(e):
                    # The error text can hold request details, so only its type and code are kept.
                    code = getattr(getattr(e, "response", None), "status_code", None) or getattr(e, "status_code", None) or getattr(e, "code", "")
                    raise AIUnavailable(f"Gemini didn't answer ({type(e).__name__} {code}).".replace(" )", ")")) from e
                time.sleep(2 ** attempt * 1.5 + random.random())
        ms = int((time.monotonic() - t) * 1000)
        try:
            return AIResult(ReadingOut.model_validate_json(raw), raw, model, tin, tout, ms)
        except ValidationError:
            return AIResult(None, raw, model, tin, tout, ms, "The answer didn't match the form.")


def reader():
    if get_settings().ai_mode == "gemini":
        return Gemini()
    from .fake import FakeReader
    return FakeReader()


def raw_json(out: ReadingOut) -> str:
    return json.dumps(out.model_dump())
