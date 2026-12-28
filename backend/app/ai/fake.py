"""A keyword reader for trying the app and running tests without a Gemini key. It is not an AI and its scores mean nothing."""
import re
import time

from .client import AIResult
from .facts import _MON, amounts, resolve_date
from .schema import InstalmentOut, ReadingOut

_DATE = re.compile(
    r"\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|mid[\s-]*[a-z]+|(?:this|next) (?:week|mon|tues|wednes|thurs|fri|satur|sun)\w*|"
    r"month end|end of (?:the )?\w+|tomorrow|kal tak|parso|(?:mon|tues|wednes|thurs|fri|satur|sun)day|\d{1,2}(?:st|nd|rd|th)|"
    r"(?:january|february|march|april|june|july|august|september|october|november|december)", re.I)
_RULES = [
    ("OTHER", "auto_reply", r"out of office|automated response|ticket number|auto.?reply"),
    ("OTHER", "stop_request", r"unsubscribe|stop emailing|who is this"),
    ("DISPUTE", "none", r"damaged|does not match|disput|short shipment|never received|not on our books|credit note|above -?\d+|holding payment|incorrect|wrong"),
    ("PAID", "none", r"\bpaid (?!on \d+(?:st|nd|rd|th))|\bpaid\b[.,]?$|payment done|already paid|payment processed|settled against|have released|utr"),
    ("OTHER", "document_request", r"resend|invoice copy|send (?:me |us )?(?:a |the )?copy"),
    ("OTHER", "contact_change", r"new ap email|handles payments|new email|contact (?:mr|ms|our)"),
    ("OTHER", "extension_request", r"more days|more time|extension"),
    ("OTHER", "forwarded", r"forward(?:ing|ed)"),
    ("PROMISE", "none", r"will (?:be )?(?:pay|paid|clear|release|done)|we'll pay|payment (?:will|for|kal)|paying|cheque|will clear|ho jayega|pay on|pay by"),
]


def sums(reply: str) -> list[int]:
    """Numbers that look like money. Invoice numbers, references and years are left out."""
    return sorted(a for a in amounts(re.sub(rf"INV-\d+|UTR\S*\s*\S+|(?:(?:{_MON})\.?(?:\s+\d{{1,2}}(?:st|nd|rd|th)?)?,?|\d[/.-]\d{{1,2}}[/.-])\s*20\d\d\b|\b20\d\d-\d\d?-\d\d?\b", "", reply, flags=re.I)) if a >= 1000)


class FakeReader:
    def read(self, prompt: str, *, reply: str, received, about: list[str], open_numbers: list[str], **_) -> AIResult:
        t = time.monotonic()
        low = reply.lower()
        intent, sub, hit = "OTHER", "acknowledgement", reply.split("\n")[0][:80]
        for i, sb, rx in _RULES:
            if m := re.search(rx, low):
                intent, sub = i, sb
                hit = next((x for x in re.split(r"(?<=[.!?])\s+|\n", reply) if m.group(0) in x.lower()), reply)
                break
        nos = [n for n in dict.fromkeys(re.findall(r"INV-\d+", reply)) if n in open_numbers] or about
        phrases = [m.group(0) for m in _DATE.finditer(reply)]
        phrases = [p for p in phrases if (d := resolve_date(p, received)) and d >= received]
        inst, paid = [], None
        rest = bool(re.search(r"\b(?:rest|balance|remaining)\b", low))
        money = sums(reply)
        if intent == "PAID":
            paid = money[0] if money else None
            future = [p for p in phrases if re.search(r"(?:balance|remaining).*" + re.escape(p), reply, re.I)] if rest else []
            inst = [self._inst(None, True, p, received) for p in future[:1]]
        elif intent == "PROMISE":
            for k, p in enumerate(phrases[:2]):
                last = k == len(phrases[:2]) - 1 and k > 0
                inst.append(self._inst(None if last and rest else (money[0] if money else None), last and rest, p, received))
        other = "other one" in low
        if intent == "PROMISE" and not inst and not other:
            intent, sub = "OTHER", "acknowledgement"
        ref = re.search(r"\b[A-Z]{4,5}[A-Z0-9]\d{10,}\b", reply)
        out = ReadingOut(evidence_quote=hit.strip() or reply[:40], intent=intent, sub_type=sub if intent == "OTHER" else "none", invoice_nos=nos,
                         refers_to_other_invoice=other, instalments=inst, paid_amount_inr=paid, payment_reference=ref.group(0) if ref else None,
                         deduction="tds" if "tds" in low else "advance" if "advance" in low else "none",
                         dispute_reason=hit.strip() if intent == "DISPUTE" else None, unclear_reason=None, suspicious=False)
        return AIResult(out, out.model_dump_json(), "keyword-reader", 0, 0, int((time.monotonic() - t) * 1000), prompt_version="none")

    @staticmethod
    def _inst(amount, rest, phrase, received):
        d = resolve_date(phrase, received)
        precision = "week" if "week" in phrase.lower() else "month" if re.fullmatch(r"[a-z]+", phrase.lower()) and (d.day >= 28) else "day"
        return InstalmentOut(amount_inr=amount, is_remainder=bool(rest), date_phrase=phrase, date_iso=d.isoformat(), precision=precision)
