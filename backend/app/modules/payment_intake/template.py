"""The actual-payment evidence template and row interpretation (Phase 3 R02, R05, R14).

A row is payment evidence: something that says money was paid. It is never a
request or forecast. Values are interpreted exactly; nothing is rounded, and an
ambiguous or unsupported value is a row error rather than a guess.

Identity. A row with a source Transaction ID has a reliable identity within its
source (provider + context). Without one, the row is identified by the exact file
bytes and its row number, so the same file uploaded again under another name is
recognised, while a different file with similar values is only a possible
duplicate for a person to decide. The file name never identifies a payment.
"""

import re
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any

from app.modules.imports.template import (
    DATE,
    NUMBER,
    TEXT_CELL,
    RawCell,
    RawRecord,
    map_header,
)

DATA_SHEET = "Payments"
HEADERS = {
    "Transaction ID": "transaction_id",
    "Payment Reference": "payment_reference",
    "Internal Payment ID": "internal_payment_id",
    "Payroll Ticket": "payroll_ticket",
    "Employee zID": "recipient_zid",
    "Program": "program",
    "PS Code": "ps_code",
    "Chartfield": "chartfield",
    "SOW Reference": "business_reference",
    "Amount": "amount",
    "Currency": "currency",
    "Payment Date": "payment_date",
    "Period Start": "period_start",
    "Period End": "period_end",
    "Payment Completion": "completion",
}
FIELDS = tuple(HEADERS.values())
REQUIRED = ("amount", "payment_date")
TEXT_FIELDS = (
    "transaction_id",
    "payment_reference",
    "internal_payment_id",
    "payroll_ticket",
    "program",
    "ps_code",
    "chartfield",
    "business_reference",
)
DATE_FIELDS = ("payment_date", "period_start", "period_end")
COMPLETION = {"final": "final", "instalment": "instalment", "installment": "instalment"}
SUPPORTED_CURRENCIES = {"AUD": 2}
ZID = re.compile(r"[zZ]\d{7}")
ISO_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")
AU_DATE = re.compile(r"(\d{1,2})/(\d{1,2})/(\d{4})")
MAX_TEXT = 200


def map_payment_header(names: list[str]) -> list[str | None]:
    return map_header(names, headers=HEADERS, required=REQUIRED)


@dataclass
class PaymentRow:
    number: int
    location: str
    original: dict[str, str | None]
    values: dict[str, str | None]  # exact, normalised strings; None when not supplied
    normalizations: list[dict[str, str]] = field(default_factory=list)
    errors: dict[str, str] = field(default_factory=dict)
    issues: list[str] = field(default_factory=list)  # retained, but needs review
    provenance: dict[str, Any] = field(default_factory=dict)


def _original(cell: RawCell | None) -> str | None:
    if cell is None or cell.value is None:
        return None
    if isinstance(cell.value, datetime):
        return cell.value.isoformat(sep=" ")
    return str(cell.value)


def _text(name: str, cell: RawCell, note) -> str | None:
    if cell.kind != TEXT_CELL:
        raise ValueError("Enter this identifier as text so leading zeros are not lost.")
    raw = cell.value or ""
    value = raw.strip()
    if value != raw and value:
        note(name, "Removed spaces at the start or end.")
    if len(value) > MAX_TEXT:
        raise ValueError(f"Enter at most {MAX_TEXT} characters.")
    return value or None


def _amount(cell: RawCell) -> Decimal:
    if cell.kind == NUMBER and not isinstance(cell.value, bool):
        # Payment XLSX reads preserve the stored decimal literal before float conversion.
        if isinstance(cell.value, float):
            raise ValueError(
                "Enter the amount as decimal text; this numeric value is not lossless."
            )
        number = Decimal(cell.value)
    elif cell.kind == TEXT_CELL:
        text = str(cell.value or "").strip()
        if not re.fullmatch(r"-?\d+(\.\d+)?", text):
            raise ValueError("Enter the amount as a plain decimal, for example 1200.50.")
        try:
            number = Decimal(text)
        except InvalidOperation:
            raise ValueError("Enter the amount as a plain decimal.") from None
    else:
        raise ValueError("Enter the amount as a plain decimal.")
    if not number.is_finite():
        raise ValueError("Enter a finite amount.")
    return number


def _date(name: str, cell: RawCell, note) -> date:
    if cell.kind == DATE and isinstance(cell.value, datetime):
        if cell.value.time() != datetime.min.time():
            raise ValueError("Enter a calendar date without a time.")
        note(name, "Converted from an Excel date cell to YYYY-MM-DD.")
        return cell.value.date()
    if cell.kind != TEXT_CELL:
        raise ValueError("Enter the date as YYYY-MM-DD or DD/MM/YYYY.")
    text = (cell.value or "").strip()
    if ISO_DATE.fullmatch(text):
        try:
            return date.fromisoformat(text)
        except ValueError:
            raise ValueError("This date does not exist.") from None
    match = AU_DATE.fullmatch(text)
    if match:
        day, month, year = (int(part) for part in match.groups())
        try:
            value = date(year, month, day)
        except ValueError:
            raise ValueError("Read as DD/MM/YYYY, this date does not exist.") from None
        note(name, f"Read as DD/MM/YYYY: {value.strftime('%d %b %Y')}.")
        return value
    raise ValueError("Enter the date as YYYY-MM-DD or DD/MM/YYYY.")


def interpret(record: RawRecord, *, default_currency: str | None) -> PaymentRow:
    """Interpret one raw record. Errors keep the row visible but unselectable."""
    row = PaymentRow(
        number=record.number,
        location=record.location,
        original={name: _original(record.cells.get(name)) for name in FIELDS},
        values=dict.fromkeys(FIELDS),
        errors=dict(record.errors),
    )

    def note(name: str, reason: str) -> None:
        row.normalizations.append({"field": name, "reason": reason})

    for name in FIELDS:
        cell = record.cells.get(name)
        if (
            cell is None
            or cell.value is None
            or (cell.kind == TEXT_CELL and not str(cell.value).strip())
        ):
            continue
        try:
            if name in TEXT_FIELDS:
                row.values[name] = _text(name, cell, note)
            elif name == "recipient_zid":
                text = _text(name, cell, note)
                if text is not None and not ZID.fullmatch(text):
                    raise ValueError("Enter a zID such as z1234567.")
                row.values[name] = text.lower() if text else None
            elif name == "amount":
                row.values[name] = format(_amount(cell), "f")
            elif name == "currency":
                text = _text(name, cell, note) or ""
                if not re.fullmatch(r"[A-Za-z]{3}", text):
                    raise ValueError("Enter a three-letter currency code such as AUD.")
                row.values[name] = text.upper()
            elif name in DATE_FIELDS:
                row.values[name] = _date(name, cell, note).isoformat()
            elif name == "completion":
                text = (_text(name, cell, note) or "").casefold()
                if text not in COMPLETION:
                    raise ValueError("Enter final or instalment, or leave it blank.")
                row.values[name] = COMPLETION[text]
        except ValueError as error:
            row.errors.setdefault(name, str(error))
    for name in REQUIRED:
        if row.values.get(name) is None and name not in row.errors:
            row.errors[name] = f"Enter the {_header(name)}."
    if row.values["currency"] is None and "currency" not in row.errors:
        if default_currency:
            row.values["currency"] = default_currency
            note("currency", f"Used the batch currency {default_currency}.")
        else:
            row.errors["currency"] = "Enter the currency; it is never inferred from a symbol."
    start, end = row.values["period_start"], row.values["period_end"]
    if start and end and end < start:
        row.errors.setdefault("period_end", "The period cannot end before it starts.")
    review_issues(row)
    return row


def review_issues(row: PaymentRow) -> None:
    """Evidence that is retained but cannot fund an allocation without review."""
    amount, currency = row.values.get("amount"), row.values.get("currency")
    if amount is None or "amount" in row.errors:
        return
    number = Decimal(amount)
    if number <= 0:
        row.issues.append(
            "Zero or negative payment (refund or reversal): retained for review; "
            "it needs a link to the original transaction before it affects any balance."
        )
    precision = SUPPORTED_CURRENCIES.get(currency or "")
    if precision is None:
        row.issues.append(
            f"No supported precision for currency {currency}; retained for review, never converted."
        )
    elif -number.as_tuple().exponent > precision:  # type: ignore[operator]
        row.errors["amount"] = (
            f"{currency} supports {precision} decimal places; correct the source value "
            "instead of rounding it."
        )


def _header(name: str) -> str:
    return next(header for header, field_name in HEADERS.items() if field_name == name)


BUSINESS_FIELDS = tuple(name for name in FIELDS if name != "transaction_id")


def business_content(values: dict[str, str | None], amount_basis: str) -> dict[str, str | None]:
    """What a repeat must equal: money, currency, attribution, time, basis (R14)."""
    return {**{name: values.get(name) for name in BUSINESS_FIELDS}, "amount_basis": amount_basis}
