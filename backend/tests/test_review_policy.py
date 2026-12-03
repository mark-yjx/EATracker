"""API regressions for versioned review-policy configuration and evaluation."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime
from decimal import Decimal
from threading import Barrier
from uuid import UUID, uuid4

import pytest
from case_helpers import VALID, create
from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import DBAPIError

from app.modules.accounts.models import UserCapability
from app.modules.audit.models import AuditEvent
from app.modules.calculations.models import CalculationRuleVersion
from app.modules.review_policy.models import ReviewPolicyRevision


def confirmation(*, threshold="100.00", submission_id="policy-confirm-1", **overrides):
    return {
        "expected_version": 0,
        "submission_id": submission_id,
        "amount_basis": "absolute_variance",
        "currency": "AUD",
        "threshold": threshold,
        "boundary": "greater_than_or_equal",
        "confirmation_reference": "EA-56 approved decision record",
        "reason": "Configure the confirmed synthetic review policy.",
        **overrides,
    }


def threshold_update(*, threshold="150.00", submission_id="policy-update-1", **overrides):
    return {
        "expected_version": 1,
        "submission_id": submission_id,
        "threshold": threshold,
        "reason": "Apply the next confirmed threshold.",
        **overrides,
    }


def _policy_counts(runtime):
    with runtime["factory"]() as db:
        return (
            db.scalar(select(func.count()).select_from(ReviewPolicyRevision)),
            db.scalar(
                select(func.count())
                .select_from(AuditEvent)
                .where(AuditEvent.entity_kind == "review_policy")
            ),
        )


def _allocate(ops, payment_id, case_id, amount):
    snapshot = ops.get(f"/api/actual-payments/{payment_id}/allocation").json()
    draft_id = str(uuid4())
    saved = ops.put(
        f"/api/actual-payments/{payment_id}/allocation-drafts/{draft_id}",
        json={
            "expected_version": 0,
            "operation_id": str(uuid4()),
            "fields": {
                "source_token": snapshot["source_token"],
                "allocation_version": snapshot["version"],
                "currency": "AUD",
                "lines": [{"case_id": case_id, "amount": amount, "attribution": "Synthetic test"}],
                "reason": "Synthetic threshold fixture allocation.",
            },
        },
    )
    assert saved.status_code == 200, saved.text
    submitted = ops.post(
        f"/api/allocation-drafts/{draft_id}/proposals",
        json={"expected_draft_version": 1, "operation_id": str(uuid4())},
    )
    assert submitted.status_code == 201, submitted.text
    applied = ops.post(
        f"/api/allocation-proposals/{submitted.json()['resource_id']}/apply",
        json={"expected_event_version": 1, "operation_id": str(uuid4())},
    )
    assert applied.status_code == 200, applied.text


def test_policy_is_unconfirmed_until_explicit_admin_confirmation(ops_a, admin):
    assert ops_a.get("/api/review-policy").json() == {
        "version": 0,
        "confirmed": False,
        "amount_basis": None,
        "currency": None,
        "threshold": None,
        "boundary": None,
        "permissions": {"can_edit": False},
        "updated_at": None,
        "updated_by": None,
        "audit_reference": None,
    }
    assert admin.get("/api/review-policy").status_code == 200
    assert ops_a.put("/api/review-policy/confirmation", json=confirmation()).status_code == 403
    assert ops_a.put("/api/review-policy", json=threshold_update()).status_code == 403
    assert admin.get("/api/review-policy/history").status_code == 200
    assert ops_a.get("/api/review-policy/history").status_code == 403


def test_confirmation_and_second_sqlite_write_are_audited_and_timezone_safe(admin, runtime):
    first = admin.put("/api/review-policy/confirmation", json=confirmation())
    assert first.status_code == 200, first.text
    assert first.json()["updated_at"].endswith("Z")

    updated = admin.put("/api/review-policy", json=threshold_update())
    assert updated.status_code == 200, updated.text
    assert updated.json()["version"] == 2
    assert updated.json()["threshold"] == "150.00"
    assert updated.json()["updated_at"].endswith("Z")
    assert _policy_counts(runtime) == (2, 2)

    history = admin.get("/api/review-policy/history").json()
    assert len(history) == 2
    assert [event["event_type"] for event in history] == [
        "review_policy.configuration_confirmed",
        "review_policy.threshold_updated",
    ]


def test_idempotency_canonicalizes_decimal_scale_and_rejects_changed_content(admin, runtime):
    body = confirmation(threshold="100")
    first = admin.put("/api/review-policy/confirmation", json=body)
    replay = admin.put("/api/review-policy/confirmation", json={**body, "threshold": "100.00"})
    assert first.status_code == replay.status_code == 200
    assert replay.json() == first.json()
    assert _policy_counts(runtime) == (1, 1)

    conflict = admin.put(
        "/api/review-policy/confirmation",
        json={**body, "threshold": "101.00"},
    )
    assert conflict.status_code == 409
    assert conflict.json()["error"]["code"] == "IDEMPOTENCY_CONFLICT"
    assert _policy_counts(runtime) == (1, 1)


def test_stale_and_unchanged_policy_writes_return_distinct_conflicts(admin):
    confirmed = admin.put("/api/review-policy/confirmation", json=confirmation())
    assert confirmed.status_code == 200
    second = admin.put("/api/review-policy", json=threshold_update())
    assert second.status_code == 200

    stale = admin.put(
        "/api/review-policy", json=threshold_update(expected_version=1, submission_id="stale")
    )
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "VERSION_CONFLICT"

    unchanged = admin.put(
        "/api/review-policy",
        json=threshold_update(
            expected_version=2,
            threshold="150.00",
            submission_id="unchanged",
        ),
    )
    assert unchanged.status_code == 409
    assert unchanged.json()["error"]["code"] == "POLICY_UNCHANGED"


def test_validation_rejects_non_decimal_blank_and_unconfirmed_threshold(admin, ops_a):
    invalid = admin.put("/api/review-policy/confirmation", json=confirmation(threshold=100))
    assert invalid.status_code == 422
    blank = admin.put(
        "/api/review-policy/confirmation",
        json=confirmation(reason="   ", submission_id="blank-reason"),
    )
    assert blank.status_code == 422
    unconfirmed = admin.put("/api/review-policy", json=threshold_update())
    assert unconfirmed.status_code == 409
    assert unconfirmed.json()["error"]["code"] == "REVIEW_POLICY_UNCONFIRMED"
    assert ops_a.put("/api/review-policy/confirmation", json=confirmation()).status_code == 403


def test_policy_evaluation_is_advisory_and_conservative_without_current_comparison(
    ops_a, admin, runtime
):
    case = create(ops_a).json()
    pending = ops_a.get(f"/api/cases/{case['id']}/review-evaluation")
    assert pending.status_code == 200
    assert pending.json()["decision"] == "pending_confirmation"
    assert pending.json()["independent_reviewer"] is True

    assert admin.put("/api/review-policy/confirmation", json=confirmation()).status_code == 200
    fallback = ops_a.get(f"/api/cases/{case['id']}/review-evaluation")
    assert fallback.status_code == 200
    assert fallback.json()["decision"] == "required"
    assert fallback.json()["evaluated_amount"] is None
    assert fallback.json()["independent_reviewer"] is True
    assert ops_a.get("/api/cases/999999/review-evaluation").status_code == 404
    assert admin.get(f"/api/cases/{case['id']}/review-evaluation").status_code == 403


def test_review_policy_revisions_are_append_only(admin, runtime):
    response = admin.put("/api/review-policy/confirmation", json=confirmation())
    assert response.status_code == 200, response.text
    with runtime["factory"]() as db:
        revision = db.get(ReviewPolicyRevision, 1)
        assert revision is not None
        with pytest.raises(DBAPIError):
            db.execute(
                update(ReviewPolicyRevision)
                .where(ReviewPolicyRevision.version == 1)
                .values(reason="tampered")
            )
            db.commit()
        db.rollback()
        with pytest.raises(DBAPIError):
            db.execute(delete(ReviewPolicyRevision).where(ReviewPolicyRevision.version == 1))
            db.commit()
        db.rollback()


def test_operations_supervisor_cannot_write_policy(ops_b, runtime, sign_in):
    with runtime["factory"]() as db:
        db.add(UserCapability(user_id=UUID(ops_b.user_id), capability="case_supervisor"))
        db.commit()
    supervisor = sign_in("ops-b")
    for api in (ops_b, supervisor):
        assert (
            api.put(
                "/api/review-policy/confirmation", json=confirmation(submission_id="denied")
            ).status_code
            == 403
        )
        assert (
            api.put(
                "/api/review-policy", json=threshold_update(submission_id="denied-update")
            ).status_code
            == 403
        )


def test_concurrent_confirmations_serialize_on_postgresql(admin, runtime, sign_in):
    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("PostgreSQL advisory-lock concurrency coverage")
    second_admin = sign_in("admin")
    barrier = Barrier(2)

    def confirm(api, submission_id):
        barrier.wait()
        return api.put(
            "/api/review-policy/confirmation",
            json=confirmation(submission_id=submission_id),
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(
            pool.map(
                lambda args: confirm(*args),
                ((admin, "parallel-a"), (second_admin, "parallel-b")),
            )
        )
    assert sorted(response.status_code for response in responses) == [200, 409]
    conflict = next(response for response in responses if response.status_code == 409)
    assert conflict.json()["error"]["code"] == "VERSION_CONFLICT"
    assert _policy_counts(runtime) == (1, 1)


@pytest.mark.parametrize(
    ("boundary", "actual", "expected_decision"),
    [
        ("greater_than_or_equal", "2099.99", "not_required"),
        ("greater_than_or_equal", "2100.00", "required"),
        ("greater_than_or_equal", "2100.01", "required"),
        ("greater_than", "2099.99", "not_required"),
        ("greater_than", "2100.00", "not_required"),
        ("greater_than", "2100.01", "required"),
    ],
)
@pytest.mark.parametrize("amount_basis", ["absolute_variance", "actual_payment_amount"])
def test_evaluation_respects_threshold_boundaries_and_one_cent(
    ops_a, admin, runtime, boundary, actual, expected_decision, amount_basis
):
    if amount_basis == "actual_payment_amount":
        actual = format(Decimal(actual) - Decimal("2000.00"), ".2f")
    with runtime["factory"]() as db:
        db.add(
            CalculationRuleVersion(
                version="EA-REVIEW-POLICY-SYNTHETIC",
                ea_rate=Decimal("200.0000"),
                effective_from=date(2026, 1, 1),
                effective_to=date(2026, 12, 31),
                business_validation_status="demonstrator",
                created_at=datetime(2026, 1, 1, tzinfo=UTC),
            )
        )
        db.commit()

    case = create(
        ops_a,
        {
            **VALID,
            "approved_hours": "20.00",
            "agreed_rate": "300.00",
            "work_start_date": "2026-02-01",
            "work_end_date": "2026-02-28",
        },
    ).json()
    calculation = ops_a.post(
        f"/api/cases/{case['id']}/calculations",
        json={"expected_version": case["version"]},
    ).json()
    payment = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": "review-policy-payment"},
        json={
            "source_name": "synthetic-review-policy",
            "source_reference": "synthetic-threshold-boundary",
            "source_kind": "synthetic",
            "amount_basis": "above_ea_supplement",
            "currency": "AUD",
            "period_start": "2026-02-01",
            "period_end": "2026-02-28",
            "cutoff_at": "2026-02-28T23:59:59Z",
            "coverage_status": "complete",
            "rows": [
                {
                    "external_row_id": "synthetic-threshold-row",
                    "payment_reference": case["payment_id"],
                    "payment_reference_type": "internal_payment_id",
                    "amount": actual,
                    "currency": "AUD",
                    "paid_at": "2026-02-20T12:00:00Z",
                }
            ],
        },
    )
    assert payment.status_code == 201, payment.text
    _allocate(
        ops_a,
        payment.json()["rows"][0]["actual_payment"]["id"],
        case["id"],
        actual,
    )
    run = ops_a.post(
        f"/api/cases/{case['id']}/reconciliation/runs",
        headers={"Idempotency-Key": "review-policy-run"},
        json={
            "expected_case_version": case["version"],
            "calculation_result_id": calculation["id"],
            "expected_currency": "AUD",
            "source_import_id": payment.json()["id"],
            "reason": "Synthetic threshold boundary fixture.",
        },
    )
    assert run.status_code == 201, run.text

    configured = admin.put(
        "/api/review-policy/confirmation",
        json=confirmation(boundary=boundary, amount_basis=amount_basis),
    )
    assert configured.status_code == 200, configured.text
    result = ops_a.get(f"/api/cases/{case['id']}/review-evaluation")
    assert result.status_code == 200, result.text
    assert result.json()["evaluated_amount"] == format(
        abs(Decimal(actual) - Decimal("2000.00"))
        if amount_basis == "absolute_variance"
        else Decimal(actual),
        ".2f",
    )
    assert result.json()["decision"] == expected_decision
    assert result.json()["independent_reviewer"] is (expected_decision == "required")


def test_policy_write_requires_csrf(admin):
    raw = admin.client.put(
        "/api/review-policy/confirmation",
        json=confirmation(),
        headers={"Origin": "http://testserver"},
    )
    assert raw.status_code == 403
