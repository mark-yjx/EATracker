"""Demo baseline: file suggestions never invent coverage or record money."""

import base64

import pytest
from sqlalchemy import func, select
from test_payment_intake import ROWS, confirm, csv_bytes, ok, payments, preview

from app.modules.payment_intake.models import PaymentIntakeBatch


def inspect(api, data):
    return api.post(
        "/api/payment-intake/inspect",
        json={
            "file_name": "renamed.csv",
            "file_format": "csv",
            "content_base64": base64.b64encode(data).decode(),
        },
    )


@pytest.mark.parametrize(
    "currencies, expected, message",
    [
        (("AUD", "aud"), "AUD", None),
        (("AUD", ""), None, "invalid value"),
        (("", ""), None, "invalid value"),
        (("AUD", "USD"), None, "differs between rows"),
    ],
)
def test_only_unanimous_valid_values_are_suggested(ops_a, runtime, currencies, expected, message):
    data = csv_bytes(
        *(
            f"TX-{i},REF,z1234567,100,{currency},2026-10-05,CF"
            for i, currency in enumerate(currencies)
        )
    )
    result = ok(inspect(ops_a, data), 200)
    assert result["row_count"] == 2
    assert result["detected"].get("currency") == expected
    if message:
        assert message in result["needs_review"]["currency"]
    assert "period_start" in result["needs_review"]
    assert "coverage_status" not in result["detected"]
    assert "amount_basis" not in result["detected"]
    assert payments(runtime) == 0
    with runtime["factory"]() as db:
        assert db.scalar(select(func.count()).select_from(PaymentIntakeBatch)) == 0


def test_prior_identity_is_reused_only_after_confirmation_and_when_unambiguous(ops_a):
    data = csv_bytes(*ROWS)
    batch = ok(preview(ops_a, data))
    assert ok(inspect(ops_a, data), 200)["previous_source"] is None
    ok(confirm(ops_a, batch), 200)
    assert ok(inspect(ops_a, data), 200)["previous_source"] == {
        "source_name": "Synthetic payroll",
        "source_context": "Above EA ledger",
    }
    second = ok(preview(ops_a, data, source_context="Separately recorded ledger"))
    ok(confirm(ops_a, second), 200)
    result = ok(inspect(ops_a, data), 200)
    assert result["previous_source"] is None
    assert "multiple recorded source names" in result["needs_review"]["source_name"]


def test_inspection_requires_operations_access(admin):
    assert inspect(admin, csv_bytes(*ROWS)).status_code == 403


def test_inconsistent_periods_are_not_replaced_by_an_arbitrary_row(ops_a):
    data = csv_bytes(
        "100,AUD,2026-10-05,2026-09-01,2026-09-30",
        "200,AUD,2026-10-05,2026-09-02,2026-09-30",
        header="Amount,Currency,Payment Date,Period Start,Period End",
    )
    result = ok(inspect(ops_a, data), 200)
    assert result["detected"] == {"currency": "AUD", "period_end": "2026-09-30"}
    assert "differs between rows" in result["needs_review"]["period_start"]
