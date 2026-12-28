import csv
from datetime import date

from sqlalchemy import select, text

from .clock import real_now, start_of_day
from .config import get_settings
from .db import tx
from .models import Base, Customer, Invoice, System


def seed(reset: bool = False) -> bool:
    """Load the CSV. The placeholder addresses become plus addresses of the test inbox; the CSV itself is not changed."""
    cfg = get_settings()
    local, _, domain = cfg.customer_email.partition("@")
    with tx() as s:
        old = s.get(System, 1)
        if old and not reset:
            return False
        cursor = old.mail_cursor if old and cfg.mail_mode == "gmail" else None
        s.expunge_all()
        s.execute(text("TRUNCATE " + ", ".join(t.name for t in Base.metadata.sorted_tables if t.name != "worker_lease") + " CASCADE"))
        s.add(System(id=1, anchor_sim=start_of_day(cfg.sim_start), anchor_real=real_now(), day_seconds=cfg.day_seconds, clock_paused=True,
                     mail_cursor=cursor or ("0" if cfg.mail_mode == "fake" else None)))
        customers: dict[str, Customer] = {}
        with open(cfg.data_dir / "invoices.csv", newline="", encoding="utf-8") as f:
            for row in csv.DictReader(f):
                name = row["customer"]
                if name not in customers:
                    slug = name.split()[0].lower()
                    customers[name] = Customer(slug=slug, name=name, contact_name=row["contact_name"], email=f"{local}+{slug}@{domain}")
                    s.add(customers[name])
                    s.flush()
                s.add(Invoice(invoice_no=row["invoice_no"], customer_id=customers[name].id, invoice_date=date.fromisoformat(row["invoice_date"]),
                              due_date=date.fromisoformat(row["due_date"]), amount=int(row["amount_inr"])))
    return True


if __name__ == "__main__":
    import sys

    did = seed(reset="--reset" in sys.argv)
    with tx() as s:
        n = len(s.scalars(select(Invoice)).all())
    print(f"{'Loaded' if did else 'Already loaded:'} {n} invoices. {'' if did else 'Use `make reset` to start again.'}")
