"""Works out amounts and dates again in code, so the model's arithmetic is never trusted."""
import calendar
import re
from datetime import date, timedelta

MONTHS = {m.lower(): i for i, m in enumerate(calendar.month_name) if m} | {m.lower(): i for i, m in enumerate(calendar.month_abbr) if m} | {"sept": 9}
DAYS = {d.lower(): i for i, d in enumerate(calendar.day_name)} | {d.lower(): i for i, d in enumerate(calendar.day_abbr)} | {
    "tues": 1, "thur": 3, "thurs": 3, "somvar": 0, "mangalvar": 1, "budhvar": 2, "guruvar": 3, "shukravar": 4, "shanivar": 5}
WORDS = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "ten": 10, "fifteen": 15, "do": 2, "teen": 3}
_MON = "|".join(sorted(MONTHS, key=len, reverse=True))
_DAY = "|".join(sorted(DAYS, key=len, reverse=True))

_AMOUNT = re.compile(r"(?<![\w.,/-])(?:rs\.?|inr|₹)?\s*(\d{1,3}(?:,\d{2,3})+|\d+)(\.\d+)?\s*(lakhs?|lacs?|lac|l|crores?|cr|k|thousand|hazaa?r)?(?![\w])", re.I)
_SCALE = {"l": 1e5, "c": 1e7, "k": 1e3, "t": 1e3, "h": 1e3}


def normalise(text: str) -> str:
    text = text.lower().translate(str.maketrans("“”‘’–—\u00a0", "\"\"''-- "))
    return re.sub(r"\s+", " ", text).strip()


def contains(haystack: str, needle: str | None) -> bool:
    return bool(needle and needle.strip()) and normalise(needle).strip(" .,!\"'") in normalise(haystack)


def amounts(text: str) -> set[int]:
    """20,000 / Rs 2,00,000 / 1.5 lakh / 50k, as whole rupees."""
    out = set()
    for m in _AMOUNT.finditer(text):
        value = float(m[1].replace(",", "") + (m[2] or ""))
        if m[3]:
            value *= _SCALE[m[3][0].lower()]
        out.add(round(value))
    return out


def money(text: str) -> set[int]:
    """Only the numbers clearly written as money, such as Rs 20,000 or 1.5 lakh. Counts, dates and references are left out."""
    out: set[int] = set()
    for m in _AMOUNT.finditer(text):
        if re.match(r"\s*(?:rs|inr|₹)", m[0], re.I) or m[3]:
            out |= amounts(m[0])
    return out


def _month_end(y: int, m: int) -> date:
    return date(y, m, calendar.monthrange(y, m)[1])


def _next_month_day(today: date, day: int, month: int | None = None, year: int | None = None) -> date | None:
    try:
        if month and year:
            return date(year, month, day)
        if month:
            d = date(today.year, month, day)
            return d if d >= today else date(today.year + 1, month, day)
        y, m = today.year, today.month
        for _ in range(12):
            if day <= calendar.monthrange(y, m)[1] and date(y, m, day) >= today:
                return date(y, m, day)
            y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    except ValueError:
        pass
    return None


def _month_year(today: date, month: int) -> int:
    return today.year if month >= today.month else today.year + 1


def resolve_date(phrase: str, today: date) -> date | None:
    """The date a phrase means, or None when this code doesn't know the phrase."""
    p = normalise(phrase)
    friday = today + timedelta(days=4 - today.weekday())
    if m := re.search(r"\b(\d{4})-(\d{1,2})-(\d{1,2})\b", p):
        return _next_month_day(today, int(m[3]), int(m[2]), int(m[1]))
    if m := re.search(r"\b(\d{1,2})(?:/(\d{1,2})(?:/(\d{2,4}))?|[.-](\d{1,2})[.-](\d{2,4}))\b", p):  # day first, as in India; "2-3" alone is a range, not a date
        y = int(m[3] or m[5]) if m[3] or m[5] else None
        return _next_month_day(today, int(m[1]), int(m[2] or m[4]), y + 2000 if y and y < 100 else y)
    if m := re.search(rf"\bmid[\s-]*(?:of\s+)?({_MON}|month)\b", p):
        if m[1] == "month":
            return _next_month_day(today, 15)
        return date(_month_year(today, MONTHS[m[1]]), MONTHS[m[1]], 15)
    if m := re.search(rf"\b(\d{{1,2}})(?:st|nd|rd|th)?\s*(?:of\s+)?({_MON})\b\.?,?\s*(\d{{4}})?", p):
        return _next_month_day(today, int(m[1]), MONTHS[m[2]], int(m[3]) if m[3] else None)
    if m := re.search(rf"\b({_MON})\.?\s+(\d{{1,2}})(?:st|nd|rd|th)?\b(?:,?\s*(\d{{4}}))?", p):
        return _next_month_day(today, int(m[2]), MONTHS[m[1]], int(m[3]) if m[3] else None)
    if re.search(r"\b(?:next month end|end of next month)\b", p):
        y, mo = (today.year + 1, 1) if today.month == 12 else (today.year, today.month + 1)
        return _month_end(y, mo)
    if re.search(r"\bmonth[\s-]*end\b|\bend of (?:the |this )?month\b|\bmahine ke (?:end|aakhir|ant)\b", p):
        return _month_end(today.year, today.month)
    if re.search(r"\b(?:day after tomorrow|parso|parson)\b", p):
        return today + timedelta(days=2)
    if re.search(r"\b(?:tomorrow|tmrw|tmr|kal)\b", p):
        return today + timedelta(days=1)
    if m := re.search(rf"\b(this |next |coming )?({_DAY})\b", p):
        ahead = (DAYS[m[2]] - today.weekday()) % 7 or 7
        if (m[1] or "").strip() == "next":  # the one in next week; if the model disagrees, a person decides
            monday = today - timedelta(days=today.weekday())
            return monday + timedelta(days=7 + DAYS[m[2]])
        return today + timedelta(days=ahead)
    if re.search(r"\b(?:next week|agle hafte|agle week)\b", p):
        return friday + timedelta(days=7)
    if re.search(r"\b(?:this week|is hafte|week ?end|end of (?:the )?week)\b", p):
        return friday if friday >= today else friday + timedelta(days=7)
    if m := re.search(r"\b(\d{1,2}|" + "|".join(WORDS) + r")\s*(?:working |business )?(days?|din|weeks?|hafte)\b", p):
        if "working" in p or "business" in p:
            return None
        n = int(m[1]) if m[1].isdigit() else WORDS[m[1]]
        return today + timedelta(days=n * (7 if m[2][0] in "wh" else 1))
    if m := re.search(r"\b(\d{1,2})(?:st|nd|rd|th|\s+tarikh|\s+tareekh)\b", p):
        return _next_month_day(today, int(m[1]))
    if re.search(r"\b(?:today|aaj)\b", p):
        return today
    if re.search(r"\bnext month\b", p):
        y, mo = (today.year + 1, 1) if today.month == 12 else (today.year, today.month + 1)
        return _month_end(y, mo)
    if m := re.search(rf"\b({_MON})\b", p):
        return _month_end(_month_year(today, MONTHS[m[1]]), MONTHS[m[1]])
    return None
