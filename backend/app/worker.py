"""Three workers side by side: one listens for replies, one reads them, one sends. None waits for another to finish its list.

A lease makes sure only one copy of the three runs. Two rules hold between them: nothing is sent unless the inbox has just been
checked, and nothing is sent to a customer whose reply is still unread."""
import logging
import os
import secrets
import threading
import time
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from datetime import timedelta

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import DataError

from .clock import real_now, sim_now, system
from .config import get_settings
from .db import read, retry_deadlock, tx
from .engine import CHASING, check_finished_playbooks, check_promises
from .mail.transport import NotSent, transport
from .models import FakeMail, Invoice, Message, Outbox, Promise, System, WorkerLease
from .pipeline import AIWait, give_up, process, store, store_unreadable
from .sender import due_invoices, recover, send_one

logger = logging.getLogger("worker")
SENDERS = 6  # each has its own connection. Gmail slows down accounts that open many more
READERS = 4
_bells: list[threading.Event] = []


def wake_worker():
    """Something was just queued by the website, so don't wait for the next look."""
    for bell in list(_bells):
        bell.set()


class Worker:
    def __init__(self, mailbox=None, ai=None):
        self.id = f"{os.getpid()}-{secrets.token_hex(4)}"
        self.mailbox = mailbox or transport()
        self.ai = ai
        self.stop_event = threading.Event()
        self.has_lease = False
        self.next_poll = 0.0
        self.last_fetch_at = -1e9
        self.noted_at = -1e9
        self.mail_was_down = True
        self.inbox_guard = threading.Lock()
        self.to_read, self.to_send, self.to_listen = threading.Event(), threading.Event(), threading.Event()
        self.mail_backoff = 0.0
        self.mail_failures = 0
        self.ai_backoff = 0.0
        self.poll_seconds = 0 if get_settings().mail_mode == "fake" else get_settings().inbox_poll_seconds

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
        with self.inbox_guard:
            began = time.monotonic()
            with read() as s:
                cursor = system(s).mail_cursor
            more = True
            while more:
                cursor, more = self.fetch_batch(cursor)
            self.last_fetch_at = began
            self.next_poll = time.monotonic() + self.poll_seconds

    def fetch_batch(self, cursor: str | None) -> tuple[str, bool]:
        before = cursor
        try:
            if cursor is None:
                items, cursor = [], self.mailbox.cursor()
            else:
                items, cursor = self.mailbox.fetch(cursor)
        except Exception as e:  # noqa: BLE001 - imaplib raises many types; none may stop the loop
            self.next_poll = time.monotonic() + 15
            logger.warning("Inbox check failed: %s: %s", type(e).__name__, str(e)[:200])
            with tx() as s:
                self.mail_was_down = True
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
        # A check that found nothing is noted only now and then, which keeps a quiet inbox cheap.
        if cursor != before or self.mail_was_down or time.monotonic() - self.noted_at > 10:
            with tx() as s:
                sys = system(s, lock=True)
                sys.mail_cursor, sys.last_inbox_check, sys.mail_error = cursor, real_now(), None
            self.mail_was_down, self.noted_at = False, time.monotonic()
        if items:
            self.to_read.set()
        return cursor, bool(items)

    def unread(self) -> list[tuple[int, int | None]]:
        with read() as s:
            return [tuple(r) for r in s.execute(select(Message.id, Message.customer_id).where(Message.status == "NEW").order_by(Message.id))]

    def handle(self, message_id: int):
        """Read one reply and act on it."""
        if time.monotonic() < self.ai_backoff:
            return
        try:
            process(message_id, self.ai)
        except AIWait:
            self.ai_backoff = time.monotonic() + 20  # unread replies wait, and nothing is sent to those customers meanwhile
        except Exception:  # noqa: BLE001 - one bad email must not block the rest
            logger.exception("Reply %s failed", message_id)
            try:
                give_up(message_id)
            except Exception:  # noqa: BLE001 - the database is probably away. The reply is still unread, so it is tried again
                logger.exception("Reply %s could not be handed over", message_id)
                self.ai_backoff = time.monotonic() + 2

    def process_new(self):
        if time.monotonic() >= self.ai_backoff:
            for mid, _ in self.unread():
                self.handle(mid)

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

    def fresh_inbox(self) -> bool:
        """Look at the inbox just before anything is sent or judged late: a reply may have arrived a moment ago."""
        if self.poll_seconds and time.monotonic() - self.last_fetch_at < 1.5:
            return True
        try:
            self.fetch(force=True)
            return True
        except NotSent:
            return False

    def send_due(self, pool: ThreadPoolExecutor | None = None):
        """Everything that is due, a few at a time."""
        if time.monotonic() < self.mail_backoff:
            return
        trouble: list[NotSent] = []

        def go(invoice_id: int):
            if trouble or self.stop_event.is_set() or not self.has_lease:
                return
            try:
                if send_one(invoice_id, self.mailbox, self.id):
                    self.mail_failures = 0
            except NotSent as e:
                trouble.append(e)
            except Exception:  # noqa: BLE001 - one bad invoice must not block the rest
                if pool is None:
                    raise
                logger.exception("Sending for invoice %s failed", invoice_id)

        try:
            recover(self.mailbox)  # nothing is on its way out at this point, so anything still marked SENDING was left by a crash
            due = due_invoices()
            for at in range(0, len(due), 12):  # the inbox is looked at again between groups
                if trouble or (at and not self.fresh_inbox()):
                    break
                list((pool.map if pool else map)(go, due[at:at + 12]))
        except NotSent as e:
            trouble.append(e)
        if trouble:
            logger.warning("Sending will be tried again: %s", trouble[0])
            # Wait longer each time, up to ten minutes. Hammering a mail server gets the account locked.
            self.mail_failures += 1
            self.mail_backoff = time.monotonic() + min(600, 5 * 2 ** self.mail_failures)

    @retry_deadlock
    def judge(self):
        with tx() as s:
            check_promises(s)
        with tx() as s:
            check_finished_playbooks(s)

    def tick(self):
        """One pass of everything in order, in one thread. Tests and evals use it. The app runs the same steps side by side."""
        if not self.has_lease and not self.renew():
            return
        if not (self.poll_seconds and time.monotonic() >= self.next_poll) and not self.work_waiting():
            return
        try:
            self.fetch()
            inbox_ok = True
        except NotSent:
            inbox_ok = False
        self.process_new()
        if inbox_ok:
            self.send_due()
            self.judge()

    # -- threads
    def run(self):
        def keep_lease():
            while not self.stop_event.wait(get_settings().lease_seconds / 3):
                try:
                    self.renew()
                except Exception:  # noqa: BLE001
                    self.has_lease = False
        def loop(step, bell: threading.Event, every: float):
            while not self.stop_event.is_set():
                bell.clear()
                try:
                    if self.has_lease:
                        step()
                except Exception:  # noqa: BLE001 - log it, keep every other invoice moving
                    logger.exception("Worker step failed: %s", step.__name__)
                    self.stop_event.wait(2)
                bell.wait(every)

        bells = [self.to_listen, self.to_read, self.to_send]
        _bells.extend(bells)
        threading.Thread(target=keep_lease, daemon=True).start()
        logger.info("Worker %s started", self.id)
        with ThreadPoolExecutor(READERS, "read") as readers, ThreadPoolExecutor(SENDERS, "send") as senders:
            self.readers, self.senders, self.reading = readers, senders, {}
            threads = [threading.Thread(target=loop, args=a, name=a[0].__name__) for a in
                       ((self.listen_step, self.to_listen, 0.01 if self.poll_seconds else 0.5), (self.read_step, self.to_read, 1), (self.send_step, self.to_send, 0.5))]
            [th.start() for th in threads]
            while not self.stop_event.is_set():
                try:
                    if not self.has_lease and self.renew():
                        [b.set() for b in bells]
                except Exception:  # noqa: BLE001
                    logger.exception("Lease check failed")
                self.stop_event.wait(1)
            [b.set() for b in bells]
            [th.join() for th in threads]
        [_bells.remove(b) for b in bells]
        if hasattr(self.mailbox, "close"):
            self.mailbox.close()
        self.release()

    def listen_step(self):
        """Gmail rings a bell when mail arrives. The inbox is also checked every few seconds, in case a bell is missed."""
        if self.poll_seconds:
            self.mailbox.wait_for_mail(max(0.05, self.next_poll - time.monotonic()))
            try:
                self.fetch(force=True)
            except NotSent:
                self.stop_event.wait(5)
        elif self.mail_arrived():
            self.fetch(force=True)

    def mail_arrived(self) -> bool:
        with read() as s:
            cursor, newest = s.execute(select(System.mail_cursor, select(func.max(FakeMail.id)).where(FakeMail.folder == "inbox").scalar_subquery()).where(System.id == 1)).one()
        return cursor is None or (newest or 0) > int(cursor)

    def read_step(self):
        """Customers are read side by side. One customer's replies are read in the order they came."""
        while time.monotonic() >= self.ai_backoff and not self.stop_event.is_set():
            for mid, customer in self.unread():
                key = customer or -mid
                if key not in self.reading:
                    self.reading[key] = self.readers.submit(self.handle, mid)
            if not self.reading:
                return
            self.to_read.clear()
            while not (done := wait(self.reading.values(), 0.1, FIRST_COMPLETED).done) and not self.to_read.is_set():
                pass
            self.reading = {k: f for k, f in self.reading.items() if f not in done}
            if done:
                self.to_send.set()  # that customer's other invoices may have been waiting

    def send_step(self):
        if self.poll_seconds and hasattr(self.mailbox, "close_idle"):
            self.mailbox.close_idle()
        if not self.work_waiting() or not self.fresh_inbox():
            return
        self.send_due(self.senders)
        self.judge()


def main():
    import signal

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    w = Worker()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: w.stop_event.set())
    w.run()


if __name__ == "__main__":
    main()
