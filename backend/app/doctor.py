"""make doctor: checks every setting the demo depends on. It logs in to the mail servers, but sends no email."""
import sys

from sqlalchemy import text

from .ai.client import Gemini
from .config import get_settings
from .db import tx
from .mail.transport import GmailTransport

bad = 0


def check(name: str, fn, fix: str = ""):
    global bad
    try:
        print(f"  ok    {name}: {fn()}")
        return True
    except Exception as e:  # noqa: BLE001 - every failure becomes a line of advice
        bad += 1
        # Mail servers echo account details in their errors, so only the type is printed.
        print(f"  FAIL  {name}: {type(e).__name__}. {fix}")
        return False


def database():
    with tx() as s:
        return f"{s.scalar(text('SELECT count(*) FROM invoices'))} invoices"


def gemini():
    r = Gemini().read("This is a connection test. The customer wrote: <reply>We will pay tomorrow.</reply>")
    return f"{r.model} answered in {r.latency_ms / 1000:.1f} s"


def smtp(email: str, password: str):
    def go():
        GmailTransport(email, password)._smtp().quit()
        return "signed in"
    return go


def imap(email: str, password: str):
    def go():
        GmailTransport(email, password).cursor()
        return "signed in, inbox readable"
    return go


def main():
    cfg = get_settings()
    print("Database")
    check("connection", database, "Is Postgres running, and has the backend started once?")

    print("Gemini")
    if cfg.ai_mode == "fake":
        print("  skip  AI_MODE=fake, so a keyword reader is used. It is a stand-in, not an AI.")
    elif not check("reading", gemini, "Check GEMINI_API_KEY and GEMINI_MODEL, and today's quota.") and cfg.gemini_transport == "sdk":
        cfg.gemini_transport = "bearer"
        if check("the same through the other endpoint", gemini, "Both failed, so the key, model or quota is the likely cause."):
            print("        Set GEMINI_TRANSPORT=bearer in .env.")

    print("Email")
    if cfg.mail_mode == "fake":
        print("  skip  MAIL_MODE=fake, so nothing leaves this computer.")
    else:
        app_pw = "Use a 16-letter App Password, not the normal one. If it timed out, this network blocks mail ports."
        check("agent, sending", smtp(cfg.agent_email, cfg.agent_app_password), app_pw)
        check("agent, reading", imap(cfg.agent_email, cfg.agent_app_password), app_pw)
        if cfg.customer_email in ("demo@example.com", cfg.agent_email):
            globals().update(bad=bad + 1)
            print("  FAIL  customer: set CUSTOMER_EMAIL to a second account that you control.")
        elif cfg.customer_app_password:
            check("customer, sending", smtp(cfg.customer_email, cfg.customer_app_password), app_pw)
        else:
            print("  skip  no CUSTOMER_APP_PASSWORD. Reply from that inbox by hand.")

    print("\nReady." if not bad else f"\n{bad} thing{'s' if bad > 1 else ''} to fix.")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
