"""Turn a raw email into safe plain text. Nothing here renders HTML or opens an attachment."""
import re
from dataclasses import dataclass, field
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser
from email.utils import getaddresses, parseaddr

from bs4 import BeautifulSoup, Comment

MAX_AI_CHARS = 6000
TOKEN = re.compile(r"\+([a-z0-9]{8})@", re.I)
INVOICE_NO = re.compile(r"\bINV[\s\-_#]*0*(\d{1,6})\b", re.I)

HIDDEN_STYLE = re.compile(
    r"display:none|visibility:hidden|opacity:0(?![.\d])|font-size:0(?![.\d])|font-size:1px|mso-hide:all|"
    r"max-height:0(?![.\d])|text-indent:-\d{3,}|left:-\d{3,}|color:transparent")
WHITE = re.compile(r"(?<![-\w])color:(?:#fff(?:fff)?\b|white|rgba?\(255,255,255)")
QUOTE_START = [
    re.compile(r"^\s*On\b.{4,300}\bwrote:\s*$", re.I | re.M | re.S),
    re.compile(r"^\s*-{2,}\s*(?:Original|Forwarded) message\s*-{2,}", re.I | re.M),
    re.compile(r"^\s*_{10,}\s*$", re.M),
    re.compile(r"^\s*From:.+\n\s*(?:Sent|Date|To):", re.I | re.M),
]
SIGNATURE = re.compile(r"^(?:-- ?|Sent from my .{2,40}|Get Outlook for .{2,20})$", re.I | re.M)


@dataclass
class ParsedMail:
    header_id: str
    from_email: str
    subject: str
    text: str
    clean_text: str
    full_clean_text: str
    truncated: bool
    hidden_text: bool
    kind: str
    token: str | None
    references: list[str]
    attachments: list[str] = field(default_factory=list)
    failed_recipient: str | None = None
    bounced_ids: list[str] = field(default_factory=list)
    forged: bool = False


def html_to_text(html: str) -> tuple[str, bool]:
    """Visible text, and whether any hidden text was removed."""
    soup = BeautifulSoup(html, "html.parser")
    for tag in soup(["script", "style", "head", "title", "template", "noscript"]):
        tag.decompose()
    for c in soup.find_all(string=lambda t: isinstance(t, Comment)):
        c.extract()
    hidden = False
    for tag in soup.find_all(True):
        if tag.decomposed:
            continue
        style = re.sub(r"\s+", "", str(tag.get("style") or "")).lower()
        white_on_white = (WHITE.search(style) or str(tag.get("color") or "").lower() in ("#fff", "#ffffff", "white")) and not re.search(
            r"background(?:-color)?:(?!#fff|white|transparent|rgba?\(255,255,255)", style)
        if HIDDEN_STYLE.search(style) or tag.has_attr("hidden") or white_on_white:
            hidden = hidden or bool(tag.get_text(strip=True))
            tag.decompose()
    for br in soup.find_all("br"):
        br.replace_with("\n")
    for block in soup.find_all(["p", "div", "li", "tr", "blockquote", "h1", "h2", "h3"]):
        if block.name == "blockquote" or "gmail_quote" in (block.get("class") or []):
            block.insert(0, "\n> ")
        block.append("\n")
    return re.sub(r"\n{3,}", "\n\n", soup.get_text()).strip(), hidden


def strip_quotes(text: str) -> str:
    text = text.replace("\r\n", "\n")
    # Some people answer below or between the quoted lines. If every quoted line is marked, only those lines go.
    if (m := QUOTE_START[0].search(text)) and sum(l.lstrip().startswith(">") for l in text[m.end():].split("\n")) >= 3:
        text = text[:m.start()] + "\n" + text[m.end():]
    cut = min((m.start() for p in QUOTE_START if (m := p.search(text))), default=len(text))
    body = "\n".join(l for l in text[:cut].split("\n") if not l.lstrip().startswith(">"))
    if m := SIGNATURE.search(body):
        body = body[:m.start()]
    return re.sub(r"\n{3,}", "\n\n", body).strip()


def _content(part) -> str:
    try:
        return part.get_content()
    except (LookupError, UnicodeError):
        return (part.get_payload(decode=True) or b"").decode("utf-8", "replace")


def _kind(msg: EmailMessage, sender: str) -> str:
    if msg.get_content_type() == "multipart/report" or sender.split("@")[0] in ("mailer-daemon", "postmaster"):
        # A delay notice is not a failure: the mail server is still trying.
        late = [str(p.get("Action", "")).strip().lower() for part in msg.walk() if part.get_content_type() == "message/delivery-status"
                for p in part.get_payload() if p.get("Action")]
        return "delay" if late and all(a == "delayed" for a in late) else "bounce"
    auto = str(msg.get("Auto-Submitted", "")).lower()
    precedence = str(msg.get("Precedence", "")).lower()
    # "auto-generated" is not here on purpose: accounting systems send payment advice that way, so it must be read.
    if auto.startswith("auto-replied") or msg.get("X-Autoreply") or msg.get("X-Autorespond") or precedence in ("auto_reply", "auto-reply"):
        return "auto"
    if msg.get("List-Unsubscribe") or msg.get("List-Id") or precedence in ("bulk", "list", "junk") or re.match(r"(?:no|do-?not)[-_.]?reply", sender):
        return "bulk"  # read as usual if it matches something we sent, and ignored if it doesn't
    return "reply"


def _forged(msg: EmailMessage) -> bool:
    """Gmail checks each sender and writes the result at the top. Later copies of the header could be the sender's own."""
    first = str((msg.get_all("Authentication-Results") or [""])[0]).lower()
    return first.lstrip().startswith("mx.google.com") and "dmarc=fail" in first


def clean(text: str) -> str:
    """The database can't store null characters or broken Unicode, and one such email must not stop the inbox."""
    return text.replace("\x00", "").encode("utf-8", "replace").decode()


def parse(raw: str) -> ParsedMail:
    """`raw` holds the original bytes decoded as Latin-1, which keeps every byte as it was."""
    msg: EmailMessage = BytesParser(policy=policy.default).parsebytes(raw.encode("latin-1", "replace"))
    sender = parseaddr(str(msg.get("From", "")))[1].lower()
    plain, html, attachments = [], [], []
    for part in msg.walk():
        if part.is_multipart():
            continue
        name = part.get_filename()
        if name or part.get_content_disposition() == "attachment":
            attachments.append(name or "unnamed file")
        elif part.get_content_type() == "text/plain":
            plain.append(_content(part))
        elif part.get_content_type() == "text/html":
            html.append(_content(part))
        elif part.get_content_maintype() == "image":
            attachments.append("inline image")

    html_text, hidden = html_to_text("\n".join(html)) if html else ("", False)
    text = clean("\n".join(plain).strip() or html_text)
    full = strip_quotes(text)

    recipients = " ".join(str(v) for h in ("To", "Cc", "Delivered-To", "X-Original-To") for v in msg.get_all(h, []))
    token = TOKEN.search(" ".join(a for _, a in getaddresses([recipients])) or recipients)
    kind = _kind(msg, sender)
    failed, bounced = None, []
    if kind in ("bounce", "delay"):
        blob = raw
        if m := re.search(r"Final-Recipient:\s*rfc822;\s*(\S+)", blob, re.I) or re.search(r"X-Failed-Recipients:\s*(\S+)", blob, re.I):
            failed = m.group(1).lower()
        bounced = re.findall(r"<fu\.[a-z0-9]{8}@[^>\s]+>", blob)
    refs = re.findall(r"<[^>\s]+>", f"{msg.get('In-Reply-To', '')} {msg.get('References', '')}")
    return ParsedMail(
        header_id=clean(str(msg.get("Message-ID", ""))).strip(), from_email=clean(sender)[:320], subject=clean(str(msg.get("Subject", ""))), text=text,
        clean_text=full[:MAX_AI_CHARS], full_clean_text=full, truncated=len(full) > MAX_AI_CHARS, hidden_text=hidden, kind=kind,
        token=token.group(1).lower() if token else None, references=refs, attachments=[clean(a) for a in attachments],
        failed_recipient=failed, bounced_ids=bounced, forged=_forged(msg))


def invoice_numbers(text: str) -> list[str]:
    seen = []
    for n in INVOICE_NO.findall(text or ""):
        no = f"INV-{n}"
        if no not in seen:
            seen.append(no)
    return seen
