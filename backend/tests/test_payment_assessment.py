"""The common assessment follows committed evidence, without changing money rules."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

import pytest
from case_helpers import create, fetch, patch
from sqlalchemy import func, select
from test_actual_payment_imports_api import calculated_case
from test_allocation_foundations import principal
from test_payment_workflow_api import confirm, inspect, save, source

from app.modules.allocations.models import AllocationLedgerEntry
from app.modules.audit.models import AuditEvent
from app.modules.payments import assessment_refresh
from app.modules.payments.models import CaseReconciliationRun


def prepared(ops, runtime, *, amount="2000.00", coverage="complete"):
    case, _ = calculated_case(
        ops, runtime, "assessment-rule", case_fields={"business_reference": None}
    )
    payment = source(ops, case, coverage_status=coverage)
    draft, _ = save(ops, payment, case, amount=amount)
    preview = inspect(ops, payment, draft)
    return case, payment, draft, preview


def review(ops, case):
    response = ops.get(f"/api/cases/{case['id']}/reconciliation")
    assert response.status_code == 200, response.text
    return response.json()


def count(runtime, model):
    with runtime["factory"]() as db:
        return db.scalar(select(func.count()).select_from(model))


def test_payment_check_starts_when_payroll_has_the_case(ops_a):
    """Before Payroll Processing a missing comparison is not an exception to chase."""
    case = create(ops_a).json()
    for stage in ("Approved", "Submitted to HR"):
        assessment = review(ops_a, case)["assessment"]
        assert (assessment["state"], assessment["freshness"]) == ("not_due", "not_compared")
        assert [r for r in assessment["reasons"] if r["kind"] != "information"] == []
        assert ops_a.get("/api/cases/attention?kind=payment_verification").json()["total"] == 0
        case = patch(ops_a, case, {"stage": stage}).json()
    case = patch(ops_a, case, {"stage": "Payroll Processing"}).json()
    assessment = review(ops_a, case)["assessment"]
    assert assessment["state"] == "pending_verification"
    assert "ASSESSMENT_PENDING" in [r["code"] for r in assessment["reasons"]]


def test_uncompared_is_pending_and_gets_do_not_write_audit(ops_a, runtime):
    case = create(ops_a).json()
    for stage in ("Approved", "Submitted to HR", "Payroll Processing"):
        case = patch(ops_a, case, {"stage": stage}).json()
    assert review(ops_a, case)["assessment"]["policy_versions"] == {
        "review": 0,
        "late_payment": 0,
        "ps_code": 0,
    }
    before = count(runtime, AuditEvent)
    for _ in range(2):
        assessment = review(ops_a, case)["assessment"]
        assert assessment["state"] == "pending_verification"
        assert assessment["freshness"] == "not_compared"
        assert assessment["actual"] is None and assessment["variance"] is None
        queue = ops_a.get("/api/cases/attention?kind=payment_verification").json()
        assert queue["items"][0]["payment_assessment"] == assessment
        assert ops_a.get("/api/payment-sources").status_code == 200
    assert count(runtime, AuditEvent) == before


def test_early_identified_payment_is_not_hidden_by_the_request_stage(ops_a, runtime):
    case, _ = calculated_case(ops_a, runtime, "early-payment")
    source(ops_a, case)
    assessment = review(ops_a, case)["assessment"]
    assert assessment["state"] == "pending_verification"
    assert "ASSESSMENT_PENDING" in [reason["code"] for reason in assessment["reasons"]]


def test_archived_completed_payment_does_not_return_to_exception_queue(ops_a, runtime):
    from test_phase3_lifecycle_repairs import action, setup_financial

    case, payment_id, _, _ = setup_financial(ops_a, runtime)
    assert (
        action(ops_a, case["id"], "payment-completion", evidence_ids=[payment_id]).status_code
        == 200
    )
    assert action(ops_a, case["id"], "reconciliation-completion").status_code == 200
    current = ops_a.get(f"/api/cases/{case['id']}").json()
    archived = ops_a.post(
        f"/api/cases/{case['id']}/archive",
        json={
            "expected_version": current["version"],
            "reason": "Retain completed synthetic history",
        },
    )
    assert archived.status_code == 200, archived.text
    queue = ops_a.get("/api/payment-sources?view=actionable").json()
    assert all(source["id"] != payment_id for source in queue["items"])
    all_sources = ops_a.get("/api/payment-sources?view=all").json()
    retained = next(source for source in all_sources["items"] if source["id"] == payment_id)
    assert retained["cases"][0]["archived"] and retained["cases"][0]["reconciled"]


def test_confirmation_refreshes_once_and_both_views_agree_without_completing(ops_a, runtime):
    case, payment, draft, preview = prepared(ops_a, runtime)
    result, body = confirm(ops_a, payment, draft, preview)
    assert result.status_code == 200, result.text
    current = review(ops_a, case)
    assert current["assessment"]["state"] == "no_open_exception"
    assert current["assessment"]["actual"]["amount"] == "2000.00"
    assert fetch(ops_a, case["id"])["stage"] == case["stage"]
    cases = ops_a.get("/api/cases/attention?include=all").json()["items"]
    sources = ops_a.get("/api/payment-sources?view=all").json()
    assert cases[0]["payment_assessment"] == current["assessment"]
    assert sources["items"][0]["cases"][0]["assessment"] == current["assessment"]
    assert sources["assessment_counts"]["no_open_exception"] == 1
    assert ops_a.get("/api/payment-sources").json()["total"] == 0
    assert confirm(ops_a, payment, draft, preview, body["operation_id"])[0].json() == result.json()
    assert count(runtime, CaseReconciliationRun) == 1
    assert count(runtime, AllocationLedgerEntry) == 1


@pytest.mark.parametrize("coverage,amount", [("complete", "1999.99"), ("partial", "2000.00")])
def test_cent_difference_and_partial_evidence_still_need_attention(
    ops_a, runtime, coverage, amount
):
    case, payment, draft, preview = prepared(ops_a, runtime, amount=amount, coverage=coverage)
    result, _ = confirm(ops_a, payment, draft, preview)
    assert result.status_code == 200, result.text
    current = review(ops_a, case)
    assessment = current["assessment"]
    assert assessment["state"] in {"needs_action", "pending_verification"}
    codes = {reason["code"] for reason in assessment["reasons"]}
    if coverage == "complete":
        assert "AMOUNT_DIFFERENCE" in codes
        assert assessment["variance"]["amount"] == "-0.01"
    else:
        assert "COVERAGE_INCOMPLETE" in codes
        assert current["snapshot"]["actual"]["amount"] != {"amount": "0.00", "currency": "AUD"}
    assert not current["snapshot"]["difference_reviewed"]


def test_refresh_failure_preserves_success_then_idempotent_retry_repairs_assessment(
    ops_a, runtime, monkeypatch
):
    case, payment, draft, preview = prepared(ops_a, runtime)
    original = assessment_refresh.refresh_case

    def failed(*args, **kwargs):
        raise RuntimeError("synthetic refresh outage")

    monkeypatch.setattr(assessment_refresh, "refresh_case", failed)
    result, body = confirm(ops_a, payment, draft, preview)
    assert result.status_code == 200 and result.json()["state"] == "succeeded"
    assert review(ops_a, case)["assessment"]["state"] == "pending_verification"
    assert count(runtime, AllocationLedgerEntry) == 1
    monkeypatch.setattr(assessment_refresh, "refresh_case", original)
    replay, _ = confirm(ops_a, payment, draft, preview, body["operation_id"])
    assert replay.json() == result.json()
    assert review(ops_a, case)["assessment"]["state"] == "no_open_exception"
    assert count(runtime, AllocationLedgerEntry) == 1
    assert count(runtime, CaseReconciliationRun) == 1


def test_stale_calculation_never_relabels_old_money_as_current(ops_a, runtime):
    case, payment, draft, preview = prepared(ops_a, runtime)
    assert confirm(ops_a, payment, draft, preview)[0].status_code == 200
    changed = patch(
        ops_a,
        fetch(ops_a, case["id"]),
        {"approved_hours": "30", "reason": "Correct synthetic approved hours"},
    )
    assert changed.status_code == 200, changed.text
    case = changed.json()
    stale = review(ops_a, case)["assessment"]
    assert stale["state"] == "pending_verification" and stale["freshness"] == "stale"
    assert stale["expected"] is None and stale["actual"] is None and stale["variance"] is None
    recalculated = ops_a.post(
        f"/api/cases/{case['id']}/calculations", json={"expected_version": case["version"]}
    )
    assert recalculated.status_code == 201, recalculated.text
    current = review(ops_a, case)["assessment"]
    assert current["freshness"] == "current" and current["state"] == "needs_action"
    assert current["expected"]["amount"] == "3000.00"


def test_rollback_discards_queued_refresh(runtime, ops_a, monkeypatch):
    case = create(ops_a).json()
    called = []
    monkeypatch.setattr(assessment_refresh, "refresh_case", lambda *args: called.append(args))
    with runtime["factory"]() as db:
        assessment_refresh.queue_refresh(db, principal(runtime), {case["id"]}, runtime["clock"]())
        db.execute(select(1))
        db.rollback()
        assessment_refresh.commit_with_refresh(db)
    assert called == []


def test_deferred_refresh_keeps_committed_changes_on_failure_and_discards_rollback(
    runtime, ops_a, monkeypatch
):
    committed = create(ops_a).json()
    rolled_back = create(ops_a).json()
    called = []
    monkeypatch.setattr(
        assessment_refresh, "refresh_case", lambda db, actor, case_id, now: called.append(case_id)
    )
    with runtime["factory"]() as db:
        with pytest.raises(RuntimeError, match="synthetic batch interruption"):
            with assessment_refresh.defer_refresh(db):
                for _ in range(2):
                    assessment_refresh.queue_refresh(
                        db, principal(runtime), {committed["id"]}, runtime["clock"]()
                    )
                    assessment_refresh.commit_with_refresh(db)
                assert called == []
                assessment_refresh.queue_refresh(
                    db, principal(runtime), {rolled_back["id"]}, runtime["clock"]()
                )
                db.execute(select(1))
                raise RuntimeError("synthetic batch interruption")
        assert assessment_refresh.DEFERRED not in db.info
        assessment_refresh.commit_with_refresh(db)
    assert called == [committed["id"]]


def test_concurrent_refreshes_do_not_append_duplicate_comparisons(ops_a, runtime):
    case, payment, draft, preview = prepared(ops_a, runtime)
    assert confirm(ops_a, payment, draft, preview)[0].status_code == 200
    if runtime["factory"].kw["bind"].dialect.name != "postgresql":
        pytest.skip("PostgreSQL advisory-lock concurrency")
    barrier = Barrier(2)

    def refresh():
        with runtime["factory"]() as db:
            barrier.wait(timeout=10)
            assessment_refresh.refresh_case(db, principal(runtime), case["id"], runtime["clock"]())

    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(lambda _: refresh(), range(2)))
    assert count(runtime, CaseReconciliationRun) == 1


def test_shared_source_refreshes_all_cases_and_counts_cases_once(ops_a, runtime):
    first, _ = calculated_case(
        ops_a, runtime, "shared-assessment", case_fields={"business_reference": None}
    )
    second = create(
        ops_a,
        {
            "subject": "Second shared obligation",
            "description": "Synthetic",
            **{
                key: first[key]
                for key in ("approved_hours", "agreed_rate", "work_start_date", "work_end_date")
            },
        },
    ).json()
    assert (
        ops_a.post(
            f"/api/cases/{second['id']}/calculations",
            json={
                "expected_version": second["version"],
            },
        ).status_code
        == 201
    )
    rows = [
        {
            "external_row_id": "shared-row",
            "payment_reference": None,
            "amount": "4000.00",
            "currency": "AUD",
        }
    ]
    payment = source(ops_a, rows=rows)
    draft, body = save(ops_a, payment, first)
    body.update(operation_id=str(uuid4()), draft_id=draft["id"], expected_draft_version=1)
    body["lines"].append(
        {
            "case_id": second["id"],
            "amount": "2000.00",
            "attribution": "Retained second obligation evidence",
        }
    )
    saved = ops_a.put(f"/api/actual-payments/{payment}/workflow/draft", json=body)
    assert saved.status_code == 200, saved.text
    draft = saved.json()
    assert confirm(ops_a, payment, draft, inspect(ops_a, payment, draft))[0].status_code == 200
    for case in (first, second):
        assert review(ops_a, case)["assessment"]["state"] == "no_open_exception"
    sources = ops_a.get("/api/payment-sources?view=all").json()
    assert sources["total"] == 1 and sources["assessment_counts"]["no_open_exception"] == 2
    rows[0]["amount"] = "4000.01"
    source(ops_a, rows=rows)
    for case in (first, second):
        assessment = review(ops_a, case)["assessment"]
        assert assessment["freshness"] == "current" and assessment["state"] != "no_open_exception"
        assert assessment["comparison_version"] == 2


def test_ps_code_policy_immediately_changes_assessment_without_changing_financial_evidence(
    admin, ops_a, runtime
):
    from app.modules.review_policy.models import PsCodePolicyRevision

    case, payment, draft, preview = prepared(ops_a, runtime)
    assert confirm(ops_a, payment, draft, preview)[0].status_code == 200
    before = review(ops_a, case)
    before_version = before["snapshot"]["run_version"]
    assert "PS_CODE_NOT_RECORDED" in {r["code"] for r in before["assessment"]["reasons"]}
    assert before["assessment"]["state"] == "no_open_exception"  # no PS policy configured

    policy_preview = admin.post(
        f"/api/settings/policies/drafts/{uuid4()}/preview",
        json={
            "expected_draft_version": 0,
            "expected_policy_version": 0,
            "values": {
                "kind": "ps_code",
                "required_from_stage": "Requested",
                "decision_reference": "Synthetic assessment integration test",
            },
            "reason": "Exercise the effective PS Code rule",
        },
    )
    assert policy_preview.status_code == 201, policy_preview.text
    frozen = policy_preview.json()
    published = admin.post(
        f"/api/settings/policies/previews/{frozen['id']}/publish",
        json={
            "submission_id": "assessment-ps-policy-immediate",
            "preview_sha256": frozen["preview_sha256"],
            "confirmed": True,
        },
    )
    assert published.status_code == 200, published.text

    after = review(ops_a, case)
    assert after["assessment"]["policy_versions"]["ps_code"] == 1
    assert after["assessment"]["state"] == "needs_action"
    assert "PS_CODE_REQUIRED" in {r["code"] for r in after["assessment"]["reasons"]}
    assert "PS_CODE_NOT_RECORDED" not in {r["code"] for r in after["assessment"]["reasons"]}
    assert after["snapshot"]["run_version"] == before_version
    assert count(runtime, CaseReconciliationRun) == 1
    assert count(runtime, PsCodePolicyRevision) == 1
    assert fetch(ops_a, case["id"])["stage"] == case["stage"]


@pytest.mark.parametrize(
    ("stage", "required"),
    [("Approved", False), ("Submitted to HR", True), ("Payroll Processing", True)],
)
def test_ps_code_required_at_and_after_configured_stage(admin, ops_a, runtime, stage, required):
    from app.modules.cases.models import Case
    from app.modules.review_policy.models import PsCodePolicyRevision

    case_data = create(ops_a).json()
    with runtime["factory"]() as db:
        case = db.get(Case, case_data["id"])
        case.stage = stage
        db.commit()
    db_now = runtime["clock"]()
    with runtime["factory"]() as db:
        db.add(
            PsCodePolicyRevision(
                version=1,
                required_from_stage="Submitted to HR",
                decision_reference="Synthetic stage boundary",
                reason="Test configured stage boundary",
                changed_by_user_id=runtime["users"]["admin"],
                created_at=db_now,
                effective_at=db_now,
            )
        )
        db.commit()

    assessment = review(ops_a, case_data)["assessment"]
    codes = {reason["code"] for reason in assessment["reasons"]}
    assert ("PS_CODE_REQUIRED" in codes) is required
    if not required:
        assert "PS_CODE_NOT_REQUIRED" in codes
    assert assessment["policy_versions"]["ps_code"] == 1
    assert fetch(ops_a, case_data["id"])["stage"] == stage


def test_scheduled_ps_policy_activates_on_server_clock_without_financial_write(
    admin, ops_a, runtime
):
    from datetime import timedelta

    case, payment, draft, allocation_preview = prepared(ops_a, runtime)
    confirmed, _ = confirm(ops_a, payment, draft, allocation_preview)
    assert confirmed.status_code == 200, confirmed.text
    before = review(ops_a, case)
    original_run = before["snapshot"]["run_version"]
    original_actual = before["snapshot"]["actual"]
    original_variance = before["snapshot"]["comparison"]["variance"]
    original_allocations = count(runtime, AllocationLedgerEntry)

    effective_at = runtime["clock"]() + timedelta(seconds=10)
    frozen_response = admin.post(
        f"/api/settings/policies/drafts/{uuid4()}/preview",
        json={
            "expected_draft_version": 0,
            "expected_policy_version": 0,
            "values": {
                "kind": "ps_code",
                "required_from_stage": "Requested",
                "decision_reference": "Synthetic scheduled policy",
            },
            "reason": "Exercise scheduled activation",
            "effective_at": effective_at.isoformat(),
        },
    )
    assert frozen_response.status_code == 201, frozen_response.text
    frozen = frozen_response.json()
    published = admin.post(
        f"/api/settings/policies/previews/{frozen['id']}/publish",
        json={
            "submission_id": "assessment-ps-policy-scheduled",
            "preview_sha256": frozen["preview_sha256"],
            "confirmed": True,
        },
    )
    assert published.status_code == 200, published.text
    scheduled = review(ops_a, case)
    assert scheduled["assessment"]["policy_versions"]["ps_code"] == 0
    assert "PS_CODE_REQUIRED" not in {r["code"] for r in scheduled["assessment"]["reasons"]}

    runtime["clock"].advance(11)
    after = review(ops_a, case)
    assert after["assessment"]["policy_versions"]["ps_code"] == 1
    assert "PS_CODE_REQUIRED" in {r["code"] for r in after["assessment"]["reasons"]}
    assert after["snapshot"]["run_version"] == original_run
    assert after["snapshot"]["actual"] == original_actual
    assert after["snapshot"]["comparison"]["variance"] == original_variance
    assert count(runtime, AllocationLedgerEntry) == original_allocations
    assert fetch(ops_a, case["id"])["stage"] == case["stage"]


def test_effective_late_policy_reassesses_existing_case_without_payment_edit(admin, ops_a, runtime):
    from datetime import timedelta

    from test_policy_publication import LATE, publish
    from test_policy_publication import preview as preview_policy

    from app.modules.cases.models import Case

    case, payment, draft, allocation_preview = prepared(ops_a, runtime)
    confirmed, _ = confirm(ops_a, payment, draft, allocation_preview)
    assert confirmed.status_code == 200, confirmed.text
    with runtime["factory"]() as db:
        row = db.get(Case, case["id"])
        row.expected_payment_date = runtime["clock"]().date() - timedelta(days=4)
        row.expected_payment_date_source = "Synthetic assessment policy regression"
        db.commit()

    before = review(ops_a, case)
    before_run = before["snapshot"]["run_version"]
    before_actual = before["snapshot"]["actual"]
    before_variance = before["snapshot"]["comparison"]["variance"]
    before_allocations = count(runtime, AllocationLedgerEntry)
    effective_at = runtime["clock"]() + timedelta(seconds=10)
    frozen_response = preview_policy(admin, LATE, effective_at=effective_at.isoformat())
    assert frozen_response.status_code == 201, frozen_response.text
    assert publish(admin, frozen_response.json()).status_code == 200

    scheduled = review(ops_a, case)
    assert scheduled["assessment"]["policy_versions"]["late_payment"] == 0
    assert scheduled["assessment"]["late_payment"]["state"] == "not_configured"

    runtime["clock"].advance(11)
    after = review(ops_a, case)
    assert after["assessment"]["policy_versions"]["late_payment"] == 1
    assert after["assessment"]["late_payment"]["state"] == "late"
    assert "PAYMENT_LATE" in {r["code"] for r in after["assessment"]["reasons"]}
    assert after["assessment"]["state"] == "needs_action"
    assert after["snapshot"]["run_version"] == before_run
    assert after["snapshot"]["actual"] == before_actual
    assert after["snapshot"]["comparison"]["variance"] == before_variance
    assert count(runtime, AllocationLedgerEntry) == before_allocations
    assert fetch(ops_a, case["id"])["stage"] == case["stage"]
