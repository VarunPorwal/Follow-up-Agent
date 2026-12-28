"""Two mailboxes with one interface: a fake one kept in Postgres, and Gmail over SMTP and IMAP."""
import re
import smtplib
import ssl
from contextlib import contextmanager
from datetime import date, timedelta
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser

from imap_tools import AND, BaseMailBox, MailBox, MailBoxUnencrypted
from sqlalchemy import func, select

from ..config import get_settings
from ..db import tx
from ..models import FakeMail


BATCH = 25
MAX_BYTES = 2_000_000


class NotSent(Exception):
    """The server never accepted the email, so trying again is safe."""


class Refused(Exception):
    """The server refused this recipient. Trying again won't help."""


class Ambiguous(Exception):
    """The connection broke after the email was handed over. It may or may not have gone out."""


def build_email(*, to: str, subject: str, body: str, message_id: str, reply_to: str | None = None, sender: str | None = None,
                display: str = "Accounts Receivable", in_reply_to: str | None = None, html: str | None = None,
                headers: dict | None = None) -> str:
    m = EmailMessage(policy=policy.SMTP)
    m["From"] = f"{display} <{sender or get_settings().agent_email}>"
    m["To"] = to
    m["Subject"] = subject
    m["Message-ID"] = message_id
    if reply_to:
        m["Reply-To"] = reply_to
    if in_reply_to:
        m["In-Reply-To"] = m["References"] = in_reply_to
    for k, v in (headers or {}).items():
        m[k] = v
    if html:
        m.set_content(html, subtype="html")
    else:
        m.set_content(body)
    return m.as_bytes().decode("latin-1")


class FakeTransport:
    def send(self, raw: str):
        with tx() as s:
            s.add(FakeMail(folder="sent", raw=raw))

    def deliver(self, raw: str):
        """A customer's email arrives."""
        with tx() as s:
            s.add(FakeMail(folder="inbox", raw=raw))

    def cursor(self) -> str:
        with tx() as s:
            return str(s.scalar(select(func.max(FakeMail.id)).where(FakeMail.folder == "inbox")) or 0)

    def fetch(self, cursor: str | None) -> tuple[list[tuple[str, str]], str]:
        with tx() as s:
            rows = s.scalars(select(FakeMail).where(FakeMail.folder == "inbox", FakeMail.id > int(cursor or 0)).order_by(FakeMail.id)).all()
            return [(f"fake:{r.id}", r.raw) for r in rows], str(rows[-1].id if rows else cursor or 0)

    def was_sent(self, message_id: str) -> bool:
        with tx() as s:
            return bool(s.scalar(select(func.count()).select_from(FakeMail).where(
                FakeMail.folder == "sent", FakeMail.raw.contains(message_id, autoescape=True))))


class GmailTransport:
    def __init__(self, email: str | None = None, password: str | None = None):
        cfg = get_settings()
        self.cfg, self.email, self.password = cfg, email or cfg.agent_email, password or cfg.agent_app_password
        self._in_batch = False
        self._smtp_conn: smtplib.SMTP | None = None
        self._imap_box: BaseMailBox | None = None

    def _smtp(self) -> smtplib.SMTP:
        c = self.cfg
        if not c.mail_tls:
            conn = smtplib.SMTP(c.smtp_host, c.smtp_port, timeout=20)
        elif c.smtp_port == 587:
            conn = smtplib.SMTP(c.smtp_host, c.smtp_port, timeout=20)
            conn.starttls(context=ssl.create_default_context())
        else:
            conn = smtplib.SMTP_SSL(c.smtp_host, c.smtp_port, timeout=20, context=ssl.create_default_context())
        conn.login(self.email, self.password)
        return conn

    def _close_smtp(self):
        conn, self._smtp_conn = self._smtp_conn, None
        if conn is not None:
            try:
                conn.quit()
            except (OSError, smtplib.SMTPException):
                pass

    @contextmanager
    def sending(self):
        """Reuse one authenticated SMTP connection across a batch of sends."""
        self._in_batch = True
        try:
            yield
        finally:
            self._in_batch = False
            self._close_smtp()

    def _imap(self, folder: str | None = "INBOX") -> BaseMailBox:
        c = self.cfg
        box = (MailBox if c.mail_tls else MailBoxUnencrypted)(c.imap_host, c.imap_port, timeout=20)
        return box.login(self.email, self.password, initial_folder=folder)

    def _inbox(self) -> BaseMailBox:
        """Keep one IMAP connection open so polling takes ~200ms instead of a full TLS + LOGIN every time."""
        if self._imap_box is not None:
            return self._imap_box
        self._imap_box = self._imap("INBOX")
        return self._imap_box

    def _drop_inbox(self):
        box, self._imap_box = self._imap_box, None
        if box is not None:
            try:
                box.logout()
            except Exception:  # noqa: BLE001 - best-effort cleanup of a stale socket
                pass

    def close(self):
        self._close_smtp()
        self._drop_inbox()

    def send(self, raw: str):
        msg = BytesParser(policy=policy.SMTP).parsebytes(raw.encode("latin-1"))
        conn = self._smtp_conn if self._in_batch else None
        if conn is not None:
            try:
                code, _ = conn.noop()
                if code != 250:
                    raise smtplib.SMTPServerDisconnected("noop rejected")
            except (OSError, smtplib.SMTPException):
                self._close_smtp()
                conn = None
        if conn is None:
            try:
                conn = self._smtp()
            except (OSError, smtplib.SMTPException) as e:
                raise NotSent(f"Can't reach the outgoing mail server ({type(e).__name__}).") from e
            if self._in_batch:
                self._smtp_conn = conn
        try:
            conn.send_message(msg)
        except smtplib.SMTPRecipientsRefused as e:
            if all(code < 500 for code, _ in e.recipients.values()):
                raise NotSent("The mail server asked us to try this address later.") from e
            raise Refused("The mail server refused this address.") from e
        except smtplib.SMTPDataError as e:
            # Only this email is refused, unless it is a sending limit. Trying it again would block every email behind it.
            if e.smtp_code >= 500 and b"5.4.5" not in (e.smtp_error or b"") and b"limit" not in (e.smtp_error or b"").lower():
                raise Refused(f"The mail server refused this email (code {e.smtp_code}).") from e
            raise NotSent(f"The mail server didn't accept the email (code {e.smtp_code}).") from e
        except smtplib.SMTPSenderRefused as e:
            raise NotSent(f"The mail server didn't accept the email (code {e.smtp_code}).") from e
        except (OSError, smtplib.SMTPException) as e:
            if self._in_batch:
                self._close_smtp()
            raise Ambiguous(f"The connection broke while sending ({type(e).__name__}).") from e
        finally:
            if not self._in_batch:
                try:
                    conn.quit()
                except (OSError, smtplib.SMTPException):
                    pass

    def cursor(self) -> str:
        """Start from now: mail already in the inbox is never read or sent to the AI."""
        for attempt in range(2):
            try:
                box = self._inbox()
                st = box.folder.status("INBOX", ["UIDVALIDITY", "UIDNEXT"])
                return f"{st['UIDVALIDITY']}:{st['UIDNEXT'] - 1}"
            except Exception:
                self._drop_inbox()
                if attempt:
                    raise

    def fetch(self, cursor: str | None) -> tuple[list[tuple[str, str]], str]:
        for attempt in range(2):
            try:
                box = self._inbox()
                st = box.folder.status("INBOX", ["UIDVALIDITY", "UIDNEXT"])
                validity, last = str(st["UIDVALIDITY"]), 0
                if cursor:
                    old_validity, _, uid = cursor.partition(":")
                    # If the server renumbered the mailbox, re-read recent mail. Message-ID stops duplicates.
                    last = int(uid) if old_validity == validity else max(0, st["UIDNEXT"] - 200)
                out = []
                # "n:*" always returns at least the newest message, so filter by hand.
                ok, parts = box.client.uid("fetch", f"{last + 1}:*", "(UID)")
                if ok != "OK":
                    raise NotSent("The inbox could not be read.")
                waiting = sorted(u for p in parts if isinstance(p, bytes) and (m := re.search(rb"UID (\d+)", p)) and (u := int(m[1])) > last)
                if not waiting:
                    return [], f"{validity}:{last}"
                # A few at a time and without the bulk of attachments, so a backlog can't fill the memory. PEEK leaves mail unread.
                batch = ",".join(map(str, waiting[:BATCH]))
                ok, parts = box.client.uid("fetch", batch, f"(UID BODY.PEEK[]<0.{MAX_BYTES}>)")
                if ok != "OK":
                    raise NotSent("The inbox could not be read.")
                for part in parts:
                    if isinstance(part, tuple) and (uid := re.search(rb"UID (\d+)", part[0])) and int(uid[1]) > last:
                        out.append((f"{validity}:{int(uid[1])}", part[1].decode("latin-1").replace("\x00", "")))
                out.sort(key=lambda t: int(t[0].split(":")[1]))
                top = waiting[:BATCH][-1]
                return out, f"{validity}:{top}"
            except NotSent:
                self._drop_inbox()
                raise
            except Exception:
                self._drop_inbox()
                if attempt:
                    raise

    def was_sent(self, message_id: str) -> bool:
        with self._imap(None) as box:
            sent = next((f.name for f in box.folder.list() if "\\Sent" in f.flags), None) or next(
                (f.name for f in box.folder.list() if f.name.lower() in ("sent", "[gmail]/sent mail")), None)
            if not sent:
                raise NotSent("The Sent folder could not be found.")
            box.folder.set(sent)
            since = date.today() - timedelta(days=2)
            for m in box.fetch(AND(date_gte=since), headers_only=True, mark_seen=False, reverse=True, limit=300, bulk=True):
                if message_id in " ".join(m.headers.get("message-id", ())):
                    return True
                # Gmail can rewrite Message-ID, so the reply token is checked too.
                if message_id.split(".")[1].split("@")[0] in " ".join(m.headers.get("reply-to", ())):
                    return True
            return False


def transport():
    return GmailTransport() if get_settings().mail_mode == "gmail" else FakeTransport()
