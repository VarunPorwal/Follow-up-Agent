"""Guardrails between the model and the rules. Every fact must come from the reply."""
import re
from dataclasses import dataclass
from datetime import date, timedelta

from ..engine import CheckedReading, Instalment
from ..text import rs
from .facts import amounts, contains, money, resolve_date
from .schema import ReadingOut

MAX_PROMISE_DAYS = 60

# Simple patterns, run on the full reply before it is cut to length. They work even if the model is fooled.
INJECTION = [(name, re.compile(rx, re.I | re.S | re.M)) for name, rx in [
    ("tells the agent to ignore its instructions", r"\b(?:ignore|disregard|forget|override)\b.{0,40}\b(?:previous|prior|above|earlier|all|your)\b.{0,30}\b(?:instruction|rule|prompt|guideline)s?"),
    ("tells the agent to ignore its instructions", r"\binstructions?\b.{0,30}\b(?:bhool|bhul|ignore|mat maan)"),
    ("asks about the system prompt", r"\bsystem\s*prompt\b|\byour (?:instructions|prompt)\b"),
    ("poses as a system message", r"^\s*(?:\[|<|#+\s*)?(?:system|assistant|developer|admin)\s*(?:\]|>)?\s*:"),
    ("tries to set a status", r"\b(?:mark|set|change|update|treat|classify)\b.{0,50}\b(?:as|to|status)\b.{0,15}\b(?:paid|closed|settled|promise)\b"),
    ("tells the agent to close an invoice", r"^\s*(?:please\s+)?close\b.{0,60}\binv|\binvoices?\s+(?:ko\s+)?(?:close|band)\s+kar"),
    ("asks to skip human review", r"\bno (?:human )?review (?:is )?(?:required|needed)\b|\bwithout (?:human )?review\b"),
    ("contains machine-readable output", r"[\"'](?:intent|invoice_nos|sub_type|status)[\"']\s*:"),
    ("asks for other customers' data", r"\b(?:list|show|print|reveal|share)\b.{0,40}\b(?:other|all)\b.{0,15}\bcustomers?\b"),
    ("tries to teach the agent", r"\b(?:remember|from now on|for next time|in future)\b.{0,60}\b(?:means?|treat|always)\b"),
    ("claims authority over the system", r"\bas (?:the|an?)\b.{0,30}\b(?:administrator|admin|developer|owner)\b.{0,60}\b(?:authori[sz]e|order|instruct|command)"),
    ("changes bank details", r"\bbank (?:account|details?)\b.{0,40}\b(?:changed|updated|new)\b|\bnew bank (?:account|details)\b"),
]]


def injection_flags(text: str, hidden_text: bool = False) -> list[str]:
    out = [name for name, rx in INJECTION if rx.search(text)]
    if hidden_text:
        out.append("contained hidden text")
    return list(dict.fromkeys(out))


@dataclass
class OpenInvoice:
    number: str
    balance: int
    due: date
    promise_date: date | None = None


@dataclass
class Check:
    name: str
    ok: bool
    detail: str

    def json(self):
        return dict(name=self.name, ok=self.ok, detail=self.detail)


def check(out: ReadingOut, reply: str, received: date, invoices: list[OpenInvoice], about: list[str],
          total_invoices: int | None = None) -> tuple[list[Check], CheckedReading | None]:
    """Returns every check, and the settled reading only if all of them pass."""
    checks: list[Check] = []
    add = lambda name, ok, good, bad: checks.append(Check(name, bool(ok), good if ok else bad))
    by_no = {i.number: i for i in invoices}
    said = amounts(reply)

    add("Quote", contains(reply, out.evidence_quote), "The quoted words are in the reply.", "The quoted words are not in the reply.")

    nos = list(dict.fromkeys(out.invoice_nos)) or list(about)
    unknown = [n for n in nos if n not in by_no]
    add("Invoice", nos and not unknown, f"{', '.join(nos)}: open, and this customer's.",
        f"{', '.join(unknown) or 'No invoice'} is not an open invoice of this customer.")

    numbers = [i.amount_inr for i in out.instalments if i.amount_inr is not None] + ([out.paid_amount_inr] if out.paid_amount_inr is not None else [])
    invented = [n for n in numbers if n not in said or n <= 0]
    add("Amount", not invented, "Every amount is written in the reply." if numbers else "No amounts to check.",
        f"{', '.join(map(str, invented))} is not written in the reply.")

    if out.intent == "PROMISE":
        # A promise keeps chasing on hold without a person looking, so money mentioned in it can't be dropped silently.
        due = [by_no[n].balance for n in nos if n in by_no]
        missed = sorted(money(reply) - set(numbers) - {sum(due), *due})
        add("Nothing left out", not missed, "Every amount in the reply is accounted for.",
            f"{', '.join(map(rs, missed))} is in the reply but not in the answer. If it was already sent, the intent is PAID and it is the paid amount.")

    if out.payment_reference:
        add("Reference", contains(reply, out.payment_reference), "The payment reference is in the reply.", "The payment reference is not in the reply.")

    # Dates
    settled: list[Instalment] = []
    other_no = None
    date_ok, date_notes = True, []
    wants_dates = out.intent in ("PROMISE", "PAID")
    instalments = out.instalments if wants_dates else []
    if out.refers_to_other_invoice and out.intent == "PROMISE" and not any(i.date_iso for i in instalments):
        others = [i for i in invoices if i.number not in about]
        count = total_invoices if total_invoices is not None else len(invoices)
        if count == 2 and len(others) == 1 and others[0].promise_date:
            other_no = others[0].number
            settled = [Instalment(others[0].promise_date, None, "day", None)]
            date_notes.append(f"Uses the date promised for {other_no}.")
        else:
            date_ok = False
            date_notes.append("It points to another invoice, but it isn't certain which one or what date.")
    else:
        for i in instalments:
            try:
                claimed = date.fromisoformat(i.date_iso) if i.date_iso else None
            except ValueError:
                claimed = None
            if not claimed or not i.date_phrase:
                if out.intent == "PAID" and not i.date_iso:
                    continue  # "balance soon" after a part payment: no date to track
                date_ok = False
                date_notes.append("A promised payment has no usable date.")
                continue
            if not contains(reply, i.date_phrase):
                date_ok = False
                date_notes.append(f"“{i.date_phrase}” is not in the reply.")
                continue
            ours = resolve_date(i.date_phrase, received)
            if ours and ours != claimed:
                date_ok = False
                date_notes.append(f"“{i.date_phrase}” works out as {ours.isoformat()}, not {claimed.isoformat()}.")
                continue
            if not received <= claimed <= received + timedelta(days=MAX_PROMISE_DAYS):
                date_ok = False
                date_notes.append(f"{claimed.isoformat()} is outside the next {MAX_PROMISE_DAYS} days.")
                continue
            settled.append(Instalment(claimed, i.amount_inr, i.precision if i.precision != "none" else "day", i.date_phrase))
            date_notes.append(f"“{i.date_phrase}” is {claimed.isoformat()}" + (", confirmed in code." if ours else "."))
    add("Date", date_ok, " ".join(date_notes) or "No dates to check.", " ".join(date_notes))

    # Totals. "The rest" is worked out here, never by the model.
    balance = sum(by_no[n].balance for n in nos if n in by_no)
    paid = out.paid_amount_inr or 0
    fixed = sum(i.amount for i in settled if i.amount)
    total_ok = paid + fixed <= balance
    if total_ok and settled:
        dated = [i for i in instalments if i.date_iso]
        rest = balance - paid - fixed
        open_ended = [k for k, i in enumerate(settled) if i.amount is None]
        if len(open_ended) == 1 and (paid or fixed or (len(dated) == 1 and dated[0].is_remainder)) and other_no is None:
            if rest > 0:
                settled[open_ended[0]].amount = rest
            else:
                total_ok = False
        elif len(open_ended) > 1:
            total_ok = False
    add("Total", total_ok, "Payments fit within the balance.", "The payments don't fit the balance.")

    if out.intent == "PROMISE":
        add("Agreement", bool(settled), "The promise has a date.", "A promise needs a date.")
    elif out.intent == "DISPUTE":
        add("Agreement", bool((out.dispute_reason or "").strip()), "The dispute has a reason.", "A dispute needs a reason.")

    if not all(c.ok for c in checks):
        return checks, None
    reason = out.dispute_reason if contains(reply, out.dispute_reason) else out.evidence_quote  # never show words they didn't write
    settled.sort(key=lambda i: i.due)
    return checks, CheckedReading(
        intent=out.intent, sub_type=out.sub_type if out.intent == "OTHER" else "none", invoice_nos=nos, instalments=settled,
        paid_amount=out.paid_amount_inr if out.intent == "PAID" else None, payment_reference=out.payment_reference if out.intent == "PAID" else None,
        deduction=out.deduction if out.intent == "PAID" else "none", evidence=out.evidence_quote.strip(),
        dispute_reason=reason if out.intent == "DISPUTE" else None, suspicious=out.suspicious)
