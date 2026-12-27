from typing import Literal

from pydantic import BaseModel, Field


class InstalmentOut(BaseModel):
    amount_inr: int | None = Field(description="Only if this amount is written in the reply. Otherwise null.")
    is_remainder: bool = Field(description="True for 'the rest', 'balance', 'remaining'.")
    date_phrase: str | None = Field(description="The exact words for the date, copied from the reply, e.g. 'kal tak'.")
    date_iso: str | None = Field(description="That date as YYYY-MM-DD, using the date rules.")
    precision: Literal["day", "week", "month", "none"]


class ReadingOut(BaseModel):
    evidence_quote: str = Field(description="The words from the reply that decide the intent, copied exactly.")
    intent: Literal["PROMISE", "DISPUTE", "PAID", "OTHER", "UNCLEAR"]
    sub_type: Literal["none", "auto_reply", "acknowledgement", "document_request", "contact_change", "extension_request",
                      "stop_request", "forwarded", "other"]
    invoice_nos: list[str]
    refers_to_other_invoice: bool = Field(description="True only when the reply points to a different invoice without its number, e.g. 'the other one'.")
    instalments: list[InstalmentOut]
    paid_amount_inr: int | None = Field(description="Amount already paid, only if written in the reply.")
    payment_reference: str | None = Field(description="UTR or other payment reference, copied exactly.")
    deduction: Literal["none", "tds", "credit_note", "advance"]
    dispute_reason: str | None = Field(description="For a DISPUTE: the problem, copied exactly from the reply.")
    unclear_reason: str | None
    suspicious: bool
