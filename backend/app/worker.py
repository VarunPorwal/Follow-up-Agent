"""The loop. It is the only thing that sends email, and a lease makes sure only one copy runs."""
import logging
import os
import secrets
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
from datetime import timedelta

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import DataError

from .clock import real_now, sim_now, system
from .config import get_settings
from .db import read, tx
from .engine import CHASING, check_finished_playbooks, check_promises
from .mail.transport import NotSent, transport
from .models import FakeMail, Invoice, Message, Outbox, Promise, System, WorkerLease
from .pipeline import AIWait, give_up, process, store, store_unreadable
from .sender import due_invoices, recover, send_one

logger = logging.getLogger("worker")
_wake = threading.Event()


def wake_worker():
    """Wake the embedded worker immediately after an API call queues work."""
    _wake.set()


class Worker:
    def __init__(self, mailbox=None, ai=None):
        self.id = f"{os.getpid()}-{secrets.token_hex(4)}"
        self.mailbox = mailbox or transport()
        self.ai = ai
        self.stop_event = threading.Event()
        self.has_lease = False
        self.next_poll = 0.0
        self.last_fetch_at = 0.0
        self.mail_backoff = 0.0
        self.mail_failures = 0
        self.ai_backoff = 0.0
        self.poll_seconds = 0 if get_settings().mail_mode == "fake" else get_settings().inbox_poll_seconds
        self.reply_workers = 4

    # -- lease
    def renew(self) -> bool:
        now = real_now()
        until = now + timedelta(seconds=get_settings().lease_seconds)
        with tx() as s:
            stmt = insert(WorkerLease).values(id=1, holder=self.id, expires_real=until)
            stmt = stmt.on_conflict_do_update(index_elements=[WorkerLease.id], set_=dict(holder=self.id, expires_real=until),
                                              where=(WorkerLease.holder == self.id) | (WorkerLease.expires_real < now)).returning(WorkerLease.holder)
            self.has_lease = s.scalar(stmt) == self.id
        return self.has_lease

    def release(self):
        with tx() as s:
            lease = s.get(WorkerLease, 1, with_for_update=True)
            if lease and lease.holder == self.id:
                lease.expires_real = real_now() - timedelta(seconds=1)
        self.has_lease = False

    # -- one pass
    def fetch(self, force: bool = False):
        if not force and time.monotonic() < self.next_poll:
            return
        with tx() as s:
            cursor = system(s).mail_cursor
        more = True
        while more:
            cursor, more = self.fetch_batch(cursor)
        now = time.monotonic()
        self.last_fetch_at = now
        self.next_poll = now + self.poll_seconds

    def fetch_batch(self, cursor: str | None) -> tuple[str, bool]:
        try:
            if cursor is None:
                items, cursor = [], self.mailbox.cursor()
            else:
                items, cursor = self.mailbox.fetch(cursor)
        except Exception as e:  # noqa: BLE001 - imaplib raises many types; none may stop the loop
            self.next_poll = time.monotonic() + 15
            logger.warning("Inbox check failed: %s: %s", type(e).__name__, str(e)[:200])
            with tx() as s:
                system(s, lock=True).mail_error = f"Can't read the inbox ({type(e).__name__})."
            raise NotSent("inbox unavailable") from e
        for uid, raw in items:
            try:
                store(raw, uid)
            except (ValueError, LookupError, TypeError, AttributeError, RecursionError, DataError) as e:
                # An email we can't even parse. Keep it for a person, so it can't block the ones behind it.
                logger.warning("Email %s could not be parsed: %s", uid, type(e).__name__)
                store_unreadable(raw, uid)
        # The cursor moves only after everything is saved, so a crash here re-reads instead of losing mail.
        with tx() as s:
            sys = system(s, lock=True)
            sys.mail_cursor, sys.last_inbox_check, sys.mail_error = cursor, real_now(), None
        return cursor, bool(items)

    def process_new(self):
        if time.monotonic() < self.ai_backoff:
            return  # unread replies wait, and nothing is sent to those customers meanwhile
        with read() as s:
            rows = list(s.execute(select(Message.id, Message.customer_id).where(Message.status == "NEW").order_by(Message.id)).all())
        if not rows:
            return
        # Group by customer so one customer's replies stay in order while different customers run concurrently.
        groups: list[list[int]] = []
        by_customer: dict[int, list[int]] = {}
        for mid, cid in rows:
            if cid is None:
                groups.append([mid])
            elif cid in by_customer:
                by_customer[cid].append(mid)
            else:
                bucket = [mid]
                by_customer[cid] = bucket
                groups.append(bucket)

        wait_hit = threading.Event()

        def run_group(mids: list[int]):
            for mid in mids:
                if wait_hit.is_set():
                    return
                try:
                    process(mid, self.ai)
                except AIWait:
                    wait_hit.set()
                    return
                except Exception:  # noqa: BLE001 - one bad email must not block the rest
                    logger.exception("Reply %s failed", mid)
                    give_up(mid)

        if len(groups) > 1 and self.ai is None:
            with ThreadPoolExecutor(max_workers=min(self.reply_workers, len(groups)), thread_name_prefix="reply") as pool:
                list(pool.map(run_group, groups))
        else:
            for g in groups:
                run_group(g)
                if wait_hit.is_set():
                    break
        if wait_hit.is_set():
            self.ai_backoff = time.monotonic() + 20

    def work_waiting(self) -> bool:
        """One question to the database, so a quiet agent costs a single round trip and notices a new reply at once."""
        quick = lambda q: q.scalar_subquery()
        chasing = select(func.min(Invoice.next_action_at)).where(Invoice.status == CHASING)
        with read() as s:
            sys, unread, sending, due, promised, inbox = s.execute(select(
                System, quick(select(func.count()).select_from(Message).where(Message.status == "NEW")),
                quick(select(func.count()).select_from(Outbox).where(Outbox.status == "SENDING")), quick(chasing),
                quick(select(func.min(Promise.due_date)).where(Promise.status == "ACTIVE")),
                quick(select(func.max(FakeMail.id)).where(FakeMail.folder == "inbox"))).where(System.id == 1)).one()
            now = sim_now(s)
            arrived = not self.poll_seconds and (sys.mail_cursor is None or (inbox or 0) > int(sys.mail_cursor))
            return bool(unread or sending or arrived or (due and due <= now) or (promised and promised < now.date()))

    def tick(self):
        if not self.has_lease and not self.renew():
            return
        inbox_due = self.poll_seconds and time.monotonic() >= self.next_poll
        if not inbox_due and not self.work_waiting():
            return
        try:
            self.fetch()
            inbox_ok = True
        except NotSent:
            inbox_ok = False
        self.process_new()
        # Look at the inbox once more before anything is sent or judged late: a reply may have just arrived.
        if inbox_ok and time.monotonic() >= self.mail_backoff:
            try:
                recover(self.mailbox)
                due = due_invoices()
                if due and self.poll_seconds and time.monotonic() - self.last_fetch_at > 1.5:
                    self.fetch(force=True)
                    self.process_new()
                if due:
                    sending_cm = self.mailbox.sending() if hasattr(self.mailbox, "sending") else nullcontext()
                    with sending_cm:
                        for iid in due:
                            if self.stop_event.is_set() or not self.has_lease:
                                return
                            if send_one(iid, self.mailbox, self.id):
                                self.mail_failures = 0
            except NotSent as e:
                logger.warning("Sending will be tried again: %s", e)
                # Wait longer each time, up to ten minutes. Hammering a mail server gets the account locked.
                self.mail_failures += 1
                self.mail_backoff = time.monotonic() + min(600, 5 * 2 ** self.mail_failures)
        if inbox_ok:
            with tx() as s:
                check_promises(s)
            with tx() as s:
                check_finished_playbooks(s)

    # -- threads
    def run(self):
        def keep_lease():
            while not self.stop_event.wait(get_settings().lease_seconds / 3):
                try:
                    self.renew()
                except Exception:  # noqa: BLE001
                    self.has_lease = False
        threading.Thread(target=keep_lease, daemon=True).start()
        logger.info("Worker %s started", self.id)
        while not self.stop_event.is_set():
            _wake.clear()
            try:
                self.tick()
            except Exception:  # noqa: BLE001 - log it, keep every other invoice moving
                logger.exception("Worker pass failed")
                self.stop_event.wait(2)
            _wake.wait(0.5)
        if hasattr(self.mailbox, "close"):
            self.mailbox.close()
        self.release()


def main():
    import signal

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    w = Worker()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: w.stop_event.set())
    w.run()


if __name__ == "__main__":
    main()
