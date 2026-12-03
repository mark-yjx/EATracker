"""Exact source values, dates and identifiers must survive payment import validation."""

from datetime import datetime
from decimal import Decimal, InvalidOperation
from unittest.mock import Mock

import pytest

from app.modules.imports.template import DATE, NUMBER, RawCell, RawRecord
from app.modules.payment_intake import template as t


@pytest.mark.parametrize(
    "cell,message",
    [
        (RawCell(12, NUMBER), "identifier as text"),
        (RawCell("x" * 201), "at most 200"),
    ],
)
def test_identifiers_reject_lossy_or_excessive_input(cell, message):
    with pytest.raises(ValueError, match=message):
        t._text("transaction_id", cell, Mock())


@pytest.mark.parametrize(
    "cell,message",
    [
        (RawCell(0.1, NUMBER), "not lossless"),
        (RawCell(True, NUMBER), "plain decimal"),
        (RawCell(Decimal("NaN"), NUMBER), "finite amount"),
        (RawCell("1,000.00"), "plain decimal"),
    ],
)
def test_amounts_never_convert_float_boolean_nonfinite_or_formatted_input(cell, message):
    with pytest.raises(ValueError, match=message):
        t._amount(cell)


def test_decimal_conversion_failure_is_a_reviewable_value_error(monkeypatch):
    def invalid(_):
        raise InvalidOperation()

    monkeypatch.setattr(t, "Decimal", invalid)
    with pytest.raises(ValueError, match="plain decimal"):
        t._amount(RawCell("12.00"))


@pytest.mark.parametrize(
    "cell,message",
    [
        (RawCell(datetime(2026, 11, 13, 12), DATE), "without a time"),
        (RawCell(1, NUMBER), "YYYY-MM-DD"),
        (RawCell("2026-02-30"), "does not exist"),
        (RawCell("31/02/2026"), "DD/MM/YYYY, this date does not exist"),
        (RawCell("Friday"), "YYYY-MM-DD"),
    ],
)
def test_dates_refuse_invalid_or_ambiguous_non_calendar_input(cell, message):
    with pytest.raises(ValueError, match=message):
        t._date("payment_date", cell, Mock())


def test_date_conversion_records_original_and_normalization():
    cell = RawCell(datetime(2026, 11, 13), DATE)
    note = Mock()
    assert t._date("payment_date", cell, note).isoformat() == "2026-11-13"
    assert t._original(cell) == "2026-11-13 00:00:00"
    note.assert_called_once_with("payment_date", "Converted from an Excel date cell to YYYY-MM-DD.")
    note.reset_mock()
    assert t._date("payment_date", RawCell("13/11/2026"), note).isoformat() == "2026-11-13"
    assert "Read as DD/MM/YYYY" in note.call_args.args[1]


def test_payment_row_retains_invalid_fields_without_defaulting_currency_or_period():
    record = RawRecord(
        2,
        "Payments!2",
        {
            "amount": RawCell("12.00"),
            "payment_date": RawCell("2026-11-13"),
            "currency": RawCell("$"),
            "recipient_zid": RawCell("invalid"),
            "period_start": RawCell("2026-11-14"),
            "period_end": RawCell("2026-11-13"),
        },
    )
    row = t.interpret(record, default_currency="AUD")
    assert row.values["currency"] is None
    assert set(row.errors) == {"currency", "recipient_zid", "period_end"}
    assert row.original["currency"] == "$"
    assert row.values["amount"] == "12.00"
