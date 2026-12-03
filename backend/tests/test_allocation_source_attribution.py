"""Material attribution conflicts invalidate drafts without replacing evidence."""

from copy import deepcopy
from uuid import uuid4

import pytest
from sqlalchemy import func, select
from test_allocation_foundations import apply, content, draft, principal, setup, snapshot, submit

from app.core.errors import ApiError
from app.modules.allocations.sources import digest
from app.modules.payments.models import ActualPayment, ActualPaymentImportRow


def attributed_payment(ops, runtime):
    cases, original_id = setup(ops, amount="1200.00")
    with runtime["factory"].begin() as db:
        original = db.get(ActualPayment, original_id)
        values = {
            column.name: getattr(original, column.name)
            for column in ActualPayment.__table__.columns
        }
        values["id"] = uuid4()
        values["external_row_id"] = f"attributed:{uuid4()}"
        source = {
            **original.source_payload,
            "external_row_id": values["external_row_id"],
            "business": {
                "recipient_zid": "z1234567",
                "chartfield": "CF-A",
                "internal_payment_id": "P-123",
                "period_start": "2026-10-01",
                "amount": "1200.00",
                "currency": "AUD",
            },
            "provenance": {"file_name": "first.csv", "intake_batch_id": "first"},
        }
        values["source_payload"] = source
        values["content_sha256"] = digest(source)
        db.add(ActualPayment(**values))
        db.flush()
        db.add(
            ActualPaymentImportRow(
                import_id=original.first_import_id,
                row_number=2,
                external_row_id=values["external_row_id"],
                outcome="imported",
                submitted_payload=source,
                submitted_sha256=digest(source),
                actual_payment_id=values["id"],
            )
        )
    return cases, values["id"], source


def add_attempt(runtime, payment_id, source, *, outcome):
    with runtime["factory"].begin() as db:
        payment = db.get(ActualPayment, payment_id)
        number = db.scalar(
            select(func.max(ActualPaymentImportRow.row_number)).where(
                ActualPaymentImportRow.import_id == payment.first_import_id
            )
        )
        db.add(
            ActualPaymentImportRow(
                import_id=payment.first_import_id,
                row_number=number + 1,
                external_row_id=payment.external_row_id,
                outcome=outcome,
                submitted_payload=source,
                submitted_sha256=digest(source),
                actual_payment_id=payment_id,
            )
        )


@pytest.mark.parametrize(
    ("field", "changed"),
    [
        ("recipient_zid", "z7654321"),
        ("chartfield", "CF-B"),
        ("internal_payment_id", "P-456"),
        ("period_start", "2026-10-02"),
    ],
)
def test_attribution_conflict_blocks_both_old_draft_and_fixed_proposal(
    ops_a, runtime, field, changed
):
    cases, payment_id, original = attributed_payment(ops_a, runtime)
    actor = principal(runtime)
    before = snapshot(runtime, actor, payment_id)
    data = content(runtime, actor, payment_id, {cases[0]: "1200.00"})
    saved = draft(runtime, actor, data)
    proposal = submit(runtime, actor, saved)
    another_draft = draft(runtime, actor, data)
    conflicting = deepcopy(original)
    conflicting["business"][field] = changed
    add_attempt(runtime, payment_id, conflicting, outcome="conflict")

    after = snapshot(runtime, actor, payment_id)
    assert not after.source.usable
    assert "source_conflict" in after.source.issues
    assert after.source.semantic_token != before.source.semantic_token
    for action in (
        lambda: submit(runtime, actor, another_draft),
        lambda: apply(runtime, actor, proposal),
    ):
        with pytest.raises(ApiError) as failure:
            action()
        assert failure.value.status == 409
    assert snapshot(runtime, actor, payment_id).allocated == 0
    with runtime["factory"]() as db:
        assert db.get(ActualPayment, payment_id).source_payload == original


def test_renamed_repeat_keeps_attributed_payment_and_saved_draft_current(ops_a, runtime):
    cases, payment_id, original = attributed_payment(ops_a, runtime)
    actor = principal(runtime)
    before = snapshot(runtime, actor, payment_id)
    saved = draft(runtime, actor, content(runtime, actor, payment_id, {cases[0]: "1200.00"}))
    repeated = deepcopy(original)
    repeated["provenance"] = {"file_name": "renamed.csv", "intake_batch_id": "second"}
    repeated["business"]["amount"] = "1200.0"
    add_attempt(runtime, payment_id, repeated, outcome="duplicate")
    after = snapshot(runtime, actor, payment_id)
    assert after.source.usable
    assert after.source.semantic_token == before.source.semantic_token
    apply(runtime, actor, submit(runtime, actor, saved))
    assert snapshot(runtime, actor, payment_id).remaining == 0
