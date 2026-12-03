"""Real signed-in HTTP journey; no workflow advertisements or balances are mocked."""

from datetime import date, datetime
from uuid import UUID, uuid4

import pytest
from case_helpers import MINIMAL, create, patch
from sqlalchemy import func, select
from test_actual_payment_imports_api import calculated_case, payload
from test_allocation_foundations import principal
from test_case_actions import add
from test_case_deprecation import _mark_deprecated
from test_case_handover import _add_user

from app.modules.accounts.models import User
from app.modules.allocations import store
from app.modules.allocations.models import AllocationLedgerEntry, AllocationProposal
from app.modules.imports.models import CaseImportReference
from app.modules.payments.models import (
    ActualPayment,
    ActualPaymentImport,
    ActualPaymentImportRow,
    CaseReconciliationRun,
)


def source(ops, case=None, **overrides):
    body = payload(amount="2000.00")
    body.update(overrides)
    if case:
        body["rows"][0].update(
            payment_reference=case["payment_id"], payment_reference_type="internal_payment_id"
        )
    response = ops.post(
        "/api/actual-payment-imports", headers={"Idempotency-Key": str(uuid4())}, json=body
    )
    assert response.status_code == 201, response.text
    return response.json()["rows"][0]["actual_payment"]["id"]


def save(ops, payment_id, case, *, amount="2000.00", previous=None, operation_id=None):
    base = f"/api/actual-payments/{payment_id}/workflow"
    workspace = ops.get(base + "/workspace").json()
    body = {
        "operation_id": operation_id or str(uuid4()),
        "expected_draft_version": previous["version"] if previous else 0,
        "draft_id": previous["id"] if previous else None,
        "source_version": workspace["source_version"],
        "allocation_version": workspace["allocation_version"],
        "lines": [
            {
                "case_id": case["id"],
                "amount": amount,
                "attribution": "Verified against synthetic obligation evidence",
            }
        ],
        "reason": "Allocate the current source to its verified Case",
    }
    response = ops.put(base + "/draft", json=body)
    assert response.status_code == 200, response.text
    return response.json(), body


def inspect(ops, payment_id, draft):
    response = ops.post(
        f"/api/actual-payments/{payment_id}/workflow/preview",
        json={"draft_id": draft["id"], "expected_draft_version": draft["version"]},
    )
    assert response.status_code == 200, response.text
    return response.json()


def confirm(ops, payment_id, draft, preview, operation_id=None):
    body = {
        "operation_id": operation_id or str(uuid4()),
        "preview_id": preview["id"],
        "draft_id": draft["id"],
        "expected_draft_version": draft["version"],
    }
    return ops.post(f"/api/actual-payments/{payment_id}/workflow/confirm", json=body), body


def test_advertised_workflow_compares_automatically_after_confirm_and_recovers(ops_a, runtime):
    case, _ = calculated_case(ops_a, runtime, "workflow-calculation")
    payment_id = source(ops_a, case)
    initial = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()
    assert initial["snapshot"] is None
    assert initial["detail_comparison"]["case_version"] == case["version"]
    advertised = initial["workflow_options"][0]
    assert advertised["payment_id"] == payment_id
    assert ops_a.get(advertised["workflow"]["workspace"]).status_code == 200
    draft, _ = save(ops_a, payment_id, case)
    preview = inspect(ops_a, payment_id, draft)
    assert preview["allocated"] == {"amount": "2000.00", "currency": "AUD"}
    assert preview["can_confirm"] and not preview["requires_review"]
    with runtime["factory"]() as db:
        assert db.scalar(select(func.count()).select_from(AllocationLedgerEntry)) == 0
        assert db.scalar(select(func.count()).select_from(AllocationProposal)) == 0
    response, body = confirm(ops_a, payment_id, draft, preview)
    assert response.status_code == 200, response.text
    assert response.json()["state"] == "succeeded"
    recovered = ops_a.get("/api/payment-workflow-operations?operation_id=" + body["operation_id"])
    assert recovered.json() == response.json()
    replay, _ = confirm(ops_a, payment_id, draft, preview, body["operation_id"])
    assert replay.json() == response.json()
    current = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()
    assert current["snapshot"]["comparison"]["kind"] == "equal"
    assert current["detail_comparison"]["current"]
    with runtime["factory"]() as db:
        assert db.scalar(select(func.count()).select_from(AllocationLedgerEntry)) == 1
        assert db.scalar(select(func.count()).select_from(CaseReconciliationRun)) == 1


def test_saved_draft_operation_replay_returns_the_original_revision(ops_a):
    case = create(ops_a).json()
    payment_id = source(ops_a, case)
    first, body = save(ops_a, payment_id, case)
    second, _ = save(ops_a, payment_id, case, previous=first, amount="1500.00")
    assert second["version"] == 2
    replay = ops_a.put(f"/api/actual-payments/{payment_id}/workflow/draft", json=body)
    assert replay.status_code == 200
    assert replay.json() == first
    body["reason"] = "Changed content with the same identity"
    assert (
        ops_a.put(f"/api/actual-payments/{payment_id}/workflow/draft", json=body).status_code == 409
    )


def test_changed_case_invalidates_whole_group_preview_and_preserves_draft(ops_a, runtime):
    case = create(ops_a).json()
    payment_id = source(ops_a, case)
    draft, _ = save(ops_a, payment_id, case)
    preview = inspect(ops_a, payment_id, draft)
    changed = patch(ops_a, case, {"subject": "Changed Case attribution context"})
    assert changed.status_code == 200
    response, _ = confirm(ops_a, payment_id, draft, preview)
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "ALLOCATION_PREVIEW_CHANGED"
    workspace = ops_a.get(f"/api/actual-payments/{payment_id}/workflow/workspace").json()
    assert workspace["draft"]["id"] == draft["id"]
    assert workspace["allocated"]["amount"] == "0.00"
    with runtime["factory"]() as db:
        assert db.scalar(select(func.count()).select_from(AllocationProposal)) == 0


def test_protected_correction_uses_independent_review_and_never_applies_on_submit(
    ops_a, runtime, sign_in
):
    _add_user(runtime, "workflow-reviewer", ["operations", "case_supervisor"])
    reviewer = sign_in("workflow-reviewer")
    case = create(ops_a).json()
    payment_id = source(ops_a, case)
    first, _ = save(ops_a, payment_id, case, amount="1000.00")
    response, _ = confirm(ops_a, payment_id, first, inspect(ops_a, payment_id, first))
    assert response.status_code == 200
    with runtime["factory"].begin() as db:
        store.protect_ledger_in_transaction(
            db,
            principal(runtime),
            payment_id=UUID(payment_id),
            expected_version=1,
            case_ids={case["id"]},
            conclusion_reference="synthetic-approved-conclusion",
            now=runtime["clock"](),
        )
    updated, _ = save(ops_a, payment_id, case, previous=first, amount="1500.00")
    preview = inspect(ops_a, payment_id, updated)
    assert preview["requires_review"]
    response, _ = confirm(ops_a, payment_id, updated, preview)
    assert response.status_code == 200, response.text
    workspace = ops_a.get(f"/api/actual-payments/{payment_id}/workflow/workspace").json()
    assert workspace["allocated"]["amount"] == "1000.00"
    proposal = next(item for item in workspace["proposals"] if item["state"] == "pending")
    assert not proposal["permissions"]["approve"]
    body = {
        "operation_id": str(uuid4()),
        "proposal_id": proposal["id"],
        "expected_version": proposal["version"],
        "decision": "approve",
        "reason": "Independently verified the complete affected group",
    }
    denied = ops_a.post(f"/api/actual-payments/{payment_id}/workflow/review", json=body)
    assert denied.status_code == 403
    approved = reviewer.post(f"/api/actual-payments/{payment_id}/workflow/review", json=body)
    assert approved.status_code == 200, approved.text
    workspace = ops_a.get(f"/api/actual-payments/{payment_id}/workflow/workspace").json()
    assert workspace["allocated"]["amount"] == "1500.00"


def test_known_chartfield_without_source_identity_blocks_completion_without_hiding_money(
    ops_a, runtime
):
    case, _ = calculated_case(ops_a, runtime, "workflow-project-identity")
    case = patch(ops_a, case, {"chartfield": "CF-known-case"}).json()
    payment_id = source(ops_a, case)
    draft, _ = save(ops_a, payment_id, case)
    response, _ = confirm(ops_a, payment_id, draft, inspect(ops_a, payment_id, draft))
    assert response.status_code == 200
    compared = ops_a.post(
        f"/api/cases/{case['id']}/actual-payments/{payment_id}/comparison",
        json={
            "operation_id": str(uuid4()),
            "expected_case_version": case["version"],
            "reason": "Check current evidence",
        },
    )
    assert compared.status_code == 200, compared.text
    current = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()
    assert current["snapshot"]["comparison"]["kind"] == "equal"
    assert not current["snapshot"]["financial_completion_eligible"]
    assert "ATTRIBUTION_CHARTFIELD" in current["snapshot"]["financial_completion_blockers"]


def test_source_queue_preserves_archived_unfinished_work_owner_and_original_deadline(
    ops_a, runtime
):
    case = create(ops_a).json()
    payment_id = source(ops_a, case)
    draft, _ = save(ops_a, payment_id, case, amount="500.00")
    response, _ = confirm(ops_a, payment_id, draft, inspect(ops_a, payment_id, draft))
    assert response.status_code == 200
    action = add(ops_a, case, deadline="2026-10-09", source="Original evidence").json()
    _mark_deprecated(runtime, case["id"], runtime["users"]["ops-a"])
    with runtime["factory"].begin() as db:
        owner = db.get(User, runtime["users"]["ops-a"])
        owner.active = False
    # A different active colleague still sees the financial task and original due date.
    from conftest import Api

    colleague = Api(runtime["app"], "ops-b")
    response = colleague.get("/api/payment-sources?view=actionable&limit=20&offset=0")
    assert response.status_code == 200, response.text
    row = response.json()["items"][0]
    assert row["id"] == payment_id and row["unallocated_amount"] == "1500.00"
    retained = row["cases"][0]
    assert retained["archived"] and retained["owner_needs_assignment"]
    assert retained["owner_display_name"] == "ops-a"
    assert retained["original_due_date"] == action["deadline"]


def test_workflow_and_recovery_do_not_cross_team_or_actor(ops_a, ops_b, runtime, sign_in):
    case = create(ops_a).json()
    payment_id = source(ops_a, case)
    _, body = save(ops_a, payment_id, case)
    assert (
        ops_b.get(
            "/api/payment-workflow-operations?operation_id=" + body["operation_id"]
        ).status_code
        == 404
    )
    _add_user(runtime, "foreign-workflow", ["operations"], team="Other synthetic team")
    foreign = sign_in("foreign-workflow")
    assert foreign.get(f"/api/actual-payments/{payment_id}/workflow/workspace").status_code == 404
    assert foreign.get("/api/payment-sources?view=all").json()["items"] == []


def test_cross_delivery_installments_share_case_totals_and_comparison(ops_a, runtime):
    case, _ = calculated_case(ops_a, runtime, "workflow-installments")
    first = source(ops_a, case, source_reference="first-cycle")
    second = source(ops_a, case, source_reference="second-cycle")
    first_draft, _ = save(ops_a, first, case, amount="500.00")
    assert (
        confirm(ops_a, first, first_draft, inspect(ops_a, first, first_draft))[0].status_code == 200
    )
    second_draft, _ = save(ops_a, second, case, amount="1500.00")
    impact = inspect(ops_a, second, second_draft)
    assert impact["cases"][0]["before"]["amount"] == "500.00"
    assert impact["cases"][0]["after"]["amount"] == "2000.00"
    assert impact["cases"][0]["variance"]["amount"] == "0.00"
    assert confirm(ops_a, second, second_draft, impact)[0].status_code == 200
    response = ops_a.post(
        f"/api/cases/{case['id']}/actual-payments/{second}/comparison",
        json={
            "operation_id": str(uuid4()),
            "expected_case_version": case["version"],
            "reason": "Compare all installments across separate deliveries",
        },
    )
    assert response.status_code == 200, response.text
    current = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()
    assert current["snapshot"]["comparison"]["kind"] == "equal"
    assert current["snapshot"]["actual"]["amount"]["amount"] == "2000.00"
    workspace = ops_a.get(f"/api/actual-payments/{second}/workflow/workspace").json()
    candidate = next(item for item in workspace["candidates"] if item["case_id"] == case["id"])
    assert candidate["confirmed"]["amount"] == "2000.00"


def test_other_payment_change_invalidates_group_preview_even_without_case_edit(ops_a):
    case = create(ops_a).json()
    first = source(ops_a, case, source_reference="preview-first")
    second = source(ops_a, case, source_reference="preview-second")
    first_draft, _ = save(ops_a, first, case, amount="500.00")
    old_preview = inspect(ops_a, first, first_draft)
    second_draft, _ = save(ops_a, second, case, amount="1500.00")
    assert (
        confirm(ops_a, second, second_draft, inspect(ops_a, second, second_draft))[0].status_code
        == 200
    )
    response, _ = confirm(ops_a, first, first_draft, old_preview)
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "ALLOCATION_PREVIEW_CHANGED"


def test_partial_secondary_delivery_cannot_claim_final_variance(ops_a, runtime):
    case, _ = calculated_case(ops_a, runtime, "workflow-partial-installment")
    first = source(ops_a, case, source_reference="partial-cycle", coverage_status="partial")
    second = source(ops_a, case, source_reference="complete-cycle")
    for payment_id in (first, second):
        draft, _ = save(ops_a, payment_id, case, amount="1000.00")
        assert (
            confirm(ops_a, payment_id, draft, inspect(ops_a, payment_id, draft))[0].status_code
            == 200
        )
    response = ops_a.post(
        f"/api/cases/{case['id']}/actual-payments/{second}/comparison",
        json={
            "operation_id": str(uuid4()),
            "expected_case_version": case["version"],
            "reason": "Preserve incomplete coverage for the other installment",
        },
    )
    assert response.status_code == 200, response.text
    current = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"]
    assert not current["financial_completion_eligible"]
    assert current["comparison"]["kind"] == "partial"
    assert current["comparison"]["variance"] is None
    assert current["actual"]["amount"]["amount"] == "2000.00"


def test_explicit_internal_id_for_another_case_cannot_be_overridden_by_allocation(ops_a, runtime):
    expected, _ = calculated_case(ops_a, runtime, "workflow-wrong-identity")
    other = create(ops_a).json()
    payment_id = source(ops_a, other)
    draft, _ = save(ops_a, payment_id, expected)
    assert (
        confirm(ops_a, payment_id, draft, inspect(ops_a, payment_id, draft))[0].status_code == 200
    )
    response = ops_a.post(
        f"/api/cases/{expected['id']}/actual-payments/{payment_id}/comparison",
        json={
            "operation_id": str(uuid4()),
            "expected_case_version": expected["version"],
            "reason": "Check explicitly contradictory source identity",
        },
    )
    assert response.status_code == 200, response.text
    snapshot = ops_a.get(f"/api/cases/{expected['id']}/reconciliation").json()["snapshot"]
    assert snapshot["comparison"]["kind"] == "ambiguous"
    assert snapshot["comparison"]["variance"] is None
    assert not snapshot["financial_completion_eligible"]


def normalized_source(runtime, case, business, *, typed_reference=True):
    """Insert package 03's normalized immutable source shape; do not mutate evidence."""
    from app.modules.allocations.sources import digest
    from app.modules.audit.service import append_event

    batch_id, payment_id = uuid4(), uuid4()
    actor = principal(runtime)
    source_reference = str(uuid4())
    values = {
        "external_row_id": "normalized-row",
        "payment_reference": case["payment_id"] if typed_reference else None,
        "payment_reference_type": "internal_payment_id" if typed_reference else "unknown",
        "amount": "2000.00",
        "currency": "AUD",
        "paid_at": "2026-10-20T01:30:00+00:00",
        "business": business,
    }
    with runtime["factory"].begin() as db:
        db.add(
            ActualPaymentImport(
                id=batch_id,
                operations_team_id=actor.operations_team_id,
                source_name="Synthetic normalized evidence",
                source_reference=source_reference,
                source_kind="synthetic",
                amount_basis="above_ea_supplement",
                currency="AUD",
                period_start=date(2026, 10, 1),
                period_end=date(2026, 10, 31),
                cutoff_at=datetime.fromisoformat("2026-10-31T23:59:59+00:00"),
                coverage_status="complete",
                idempotency_key=source_reference,
                request_sha256=digest(values),
                created_by_user_id=actor.user_id,
                created_at=runtime["clock"](),
            )
        )
        db.flush()
        db.add(
            ActualPayment(
                id=payment_id,
                operations_team_id=actor.operations_team_id,
                source_name="Synthetic normalized evidence",
                source_reference=source_reference,
                external_row_id="normalized-row",
                payment_reference=values["payment_reference"],
                amount="2000.00",
                amount_basis="above_ea_supplement",
                currency="AUD",
                paid_at=datetime.fromisoformat(values["paid_at"]),
                source_payload=values,
                content_sha256=digest(values),
                first_import_id=batch_id,
                created_by_user_id=actor.user_id,
                created_at=runtime["clock"](),
            )
        )
        db.flush()
        db.add(
            ActualPaymentImportRow(
                import_id=batch_id,
                row_number=1,
                external_row_id="normalized-row",
                outcome="imported",
                submitted_payload=values,
                submitted_sha256=digest(values),
                actual_payment_id=payment_id,
            )
        )
        append_event(
            db,
            actor,
            runtime["clock"],
            entity_kind="payment_import",
            entity_id=str(batch_id),
            event_type="payment_import.created",
            before_values={},
            after_values={"source_name": "Synthetic normalized evidence"},
            operations_team_id=actor.operations_team_id,
            reason="Normalized source fixture",
        )
    return str(payment_id)


@pytest.mark.parametrize("source_sow", [None, "SOW-different", "SOW-2026-014"])
def test_known_sow_requires_corroboration_even_when_amounts_equal(ops_a, runtime, source_sow):
    case, _ = calculated_case(ops_a, runtime, "workflow-sow-identity")
    payment_id = normalized_source(runtime, case, {"business_reference": source_sow})
    draft, _ = save(ops_a, payment_id, case)
    assert (
        confirm(ops_a, payment_id, draft, inspect(ops_a, payment_id, draft))[0].status_code == 200
    )
    response = ops_a.post(
        f"/api/cases/{case['id']}/actual-payments/{payment_id}/comparison",
        json={
            "operation_id": str(uuid4()),
            "expected_case_version": case["version"],
            "reason": "Compare independent SOW attribution",
        },
    )
    assert response.status_code == 200, response.text
    snapshot = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"]
    assert snapshot["comparison"]["kind"] == "equal"
    assert snapshot["financial_completion_eligible"] is (source_sow == case["business_reference"])


def test_nested_internal_id_contradicting_external_mapping_blocks_conclusion(ops_a, runtime):
    case, _ = calculated_case(ops_a, runtime, "workflow-dual-identity")
    other = create(ops_a).json()
    payment_id = normalized_source(
        runtime, case, {"internal_payment_id": other["payment_id"], "payment_reference": "OBL-A"}
    )
    with runtime["factory"].begin() as db:
        payment = db.get(ActualPayment, UUID(payment_id))
        db.add(
            CaseImportReference(
                operations_team_id=payment.operations_team_id,
                payment_reference="OBL-A",
                canonical_version=1,
                content_sha256="0" * 64,
                snapshot={},
                case_id=case["id"],
                created_at=runtime["clock"](),
            )
        )
    draft, _ = save(ops_a, payment_id, case)
    assert (
        confirm(ops_a, payment_id, draft, inspect(ops_a, payment_id, draft))[0].status_code == 200
    )
    response = ops_a.post(
        f"/api/cases/{case['id']}/actual-payments/{payment_id}/comparison",
        json={
            "operation_id": str(uuid4()),
            "expected_case_version": case["version"],
            "reason": "Do not choose between contradictory labelled identifiers",
        },
    )
    assert response.status_code == 200, response.text
    snapshot = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"]
    assert snapshot["comparison"]["kind"] == "ambiguous"
    assert not snapshot["financial_completion_eligible"]


def test_duplicate_delivery_keeps_comparison_current_but_coverage_only_change_invalidates(
    ops_a, runtime, monkeypatch
):
    from types import SimpleNamespace

    from app.modules.payments import workflow

    case, _ = calculated_case(ops_a, runtime, "workflow-delivery-semantics")
    payment_id = source(ops_a, case)
    draft, _ = save(ops_a, payment_id, case)
    assert (
        confirm(ops_a, payment_id, draft, inspect(ops_a, payment_id, draft))[0].status_code == 200
    )
    response = ops_a.post(
        f"/api/cases/{case['id']}/actual-payments/{payment_id}/comparison",
        json={
            "operation_id": str(uuid4()),
            "expected_case_version": case["version"],
            "reason": "Retain a comparison before repeated delivery",
        },
    )
    assert response.status_code == 200, response.text
    affected = []
    monkeypatch.setattr(
        workflow,
        "financial_module",
        lambda: SimpleNamespace(
            recheck_payments=lambda _db, _actor, payment_ids, _now, _reason: affected.append(
                payment_ids
            )
        ),
    )
    assert source(ops_a, case) == payment_id
    assert affected[-1] == set()
    snapshot = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"]
    assert not snapshot["stale"]
    changed = payload(amount="2000.00", coverage="partial")
    changed["rows"] = []
    response = ops_a.post(
        "/api/actual-payment-imports", headers={"Idempotency-Key": str(uuid4())}, json=changed
    )
    assert response.status_code == 201, response.text
    assert affected[-1] == {UUID(payment_id)}
    snapshot = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"]
    assert not snapshot["stale"] and not snapshot["financial_completion_eligible"]


@pytest.mark.parametrize(
    "identity_kind", ["internal", "external", "submitted_internal", "contradictory"]
)
def test_new_unallocated_identified_source_invalidates_old_run_and_remains_in_fresh_comparison(
    ops_a, runtime, identity_kind
):
    case, _ = calculated_case(ops_a, runtime, "workflow-new-source-identity")
    first = normalized_source(runtime, case, {"business_reference": case["business_reference"]})
    draft, _ = save(ops_a, first, case)
    assert confirm(ops_a, first, draft, inspect(ops_a, first, draft))[0].status_code == 200
    endpoint = f"/api/cases/{case['id']}/actual-payments/{first}/comparison"
    body = {
        "expected_case_version": case["version"],
        "reason": "Compare the complete known obligation evidence",
    }
    assert ops_a.post(endpoint, json={**body, "operation_id": str(uuid4())}).status_code == 200
    assert ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"][
        "financial_completion_eligible"
    ]
    if identity_kind in {"external", "contradictory"}:
        referenced_case = case if identity_kind == "external" else create(ops_a).json()
        with runtime["factory"].begin() as db:
            db.add(
                CaseImportReference(
                    operations_team_id=principal(runtime).operations_team_id,
                    payment_reference="EXTERNAL-KNOWN",
                    canonical_version=1,
                    content_sha256="0" * 64,
                    snapshot={},
                    case_id=referenced_case["id"],
                    created_at=runtime["clock"](),
                )
            )
        identity = {"payment_reference": "EXTERNAL-KNOWN"}
        if identity_kind == "contradictory":
            identity["internal_payment_id"] = case["payment_id"]
    else:
        identity = {"internal_payment_id": case["payment_id"]}
    if identity_kind == "submitted_internal":
        # A later attempt explicitly names this Case although its immutable
        # canonical source did not. The attempted identity must also be considered.
        other = create(ops_a).json()
        extra = normalized_source(
            runtime, other, {"internal_payment_id": other["payment_id"]}, typed_reference=False
        )
        with runtime["factory"].begin() as db:
            payment = db.get(ActualPayment, UUID(extra))
            submitted = {**payment.source_payload, "business": identity}
            db.add(
                ActualPaymentImportRow(
                    import_id=payment.first_import_id,
                    row_number=2,
                    external_row_id="normalized-row",
                    outcome="conflict",
                    submitted_payload=submitted,
                    submitted_sha256="1" * 64,
                    actual_payment_id=payment.id,
                )
            )
    else:
        extra = normalized_source(runtime, case, identity, typed_reference=False)
    stale = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"]
    # This fixture writes directly to storage, outside the committed command hooks.
    # A GET must expose stale evidence without repairing or fabricating a comparison.
    assert stale["stale"] and not stale["financial_completion_eligible"]
    assert ops_a.post(endpoint, json={**body, "operation_id": str(uuid4())}).status_code == 200
    current = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"]
    assert not current["stale"]
    assert current["actual"]["amount"]["amount"] == "2000.00"
    assert current["comparison"]["variance"] is None
    assert current["comparison"]["kind"] == "ambiguous"
    assert not current["financial_completion_eligible"]
    assert (
        next(row for row in current["sources"] if row["id"] == extra)["allocation"] == "candidate"
    )


def test_payment_options_rank_case_evidence_before_newer_unrelated_imports(ops_a, runtime):
    case = create(ops_a, MINIMAL).json()
    linked = source(ops_a, case)
    newer = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": str(uuid4())},
        json=payload(amount="999.00", row_id="newer-unrelated-row"),
    )
    assert newer.status_code == 201, newer.text
    newer_id = newer.json()["rows"][0]["actual_payment"]["id"]
    options = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["workflow_options"]
    ids = [option["payment_id"] for option in options]
    # Relevance, not import time: the older linked payment comes first.
    assert ids.index(linked) < ids.index(newer_id)
    first, other = options[ids.index(linked)], options[ids.index(newer_id)]
    assert first["relation"] == "identifier" and first["reliable"]
    assert first["reasons"][0] == f"Payment ID {case['payment_id']}"
    assert first["issues"] == []
    assert first["amount"] == {"amount": "2000.00", "currency": "AUD"}
    assert first["available"]["amount"] in {"2000.00", "2000"}
    assert first["payment_date"] == "2026-10-20"
    assert first["amount_basis"] == "above_ea_supplement"
    assert other["relation"] == "none" and not other["reliable"]
    assert other["reasons"] == [] and other["available"] is None
    assert other["amount"] == {"amount": "999.00", "currency": "AUD"}
    # Reading candidates never creates a draft, proposal or allocation.
    with runtime["factory"]() as db:
        assert db.scalar(select(func.count()).select_from(AllocationLedgerEntry)) == 0
        assert db.scalar(select(func.count()).select_from(AllocationProposal)) == 0


def test_identifier_match_is_not_reliable_when_the_sow_is_not_corroborated(ops_a):
    case = create(ops_a).json()
    linked = source(ops_a, case)
    options = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["workflow_options"]
    option = next(item for item in options if item["payment_id"] == linked)
    assert option["relation"] == "identifier"
    assert not option["reliable"]
    assert any("SOW / business reference" in issue for issue in option["issues"])
