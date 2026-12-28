"""Money, dates and playbook text."""
import json
from datetime import date
from functools import lru_cache

from .config import get_settings


def inr(n: int) -> str:
    """Indian grouping: 449460 -> 4,49,460."""
    s = str(abs(int(n)))
    if len(s) > 3:
        head, tail = s[:-3], s[-3:]
        groups = []
        while head:
            groups.insert(0, head[-2:])
            head = head[:-2]
        s = ",".join(groups + [tail])
    return ("-" if n < 0 else "") + s


def rs(n: int) -> str:
    return f"Rs {inr(n)}"


def long_date(d: date) -> str:
    return f"{d.day} {d:%B %Y}"


def short_date(d: date) -> str:
    return f"{d.day} {d:%B}"


@lru_cache
def playbook() -> dict[int, dict]:
    steps = json.loads((get_settings().data_dir / "playbook.json").read_text(encoding="utf-8"))["steps"]
    return {s["step"]: s for s in steps}


# Used for step 2 when the customer has already replied: the original would tell them we had
# "not yet received payment or a response", which is untrue.
STEP2_AFTER_REPLY = (
    "Dear {contact_name},\n\nFollowing up on invoice {invoice_no} for Rs {amount_inr}, which was due on {due_date}. "
    "Thank you for your earlier reply. We still need a payment date from you.\n\n"
    "Please let us know when we can expect payment, or if there is any issue with the invoice.\n\n"
    "Regards,\nAccounts Receivable"
)


def render_email(step: int, *, contact_name: str, invoice_no: str, amount: int, due_date: date, replied: bool):
    s = playbook()[step]
    values = dict(contact_name=contact_name, invoice_no=invoice_no, amount_inr=inr(amount), due_date=long_date(due_date))
    body = STEP2_AFTER_REPLY if step == 2 and replied else s["body"]
    return s["subject"].format(**values), body.format(**values)
