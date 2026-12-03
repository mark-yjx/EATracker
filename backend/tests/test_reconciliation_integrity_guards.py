"""Retained comparisons and independent review must fail closed on corrupt or changed basis."""

from datetime import UTC, date, datetime
from decimal import Decimal
from types import SimpleNamespace as NS
from unittest.mock import MagicMock
from uuid import uuid4

import pytest

from app.core.errors import ApiError
from app.modules.payments import batch, service
from app.security.principal import Principal

NOW = datetime(2026, 11, 14, tzinfo=UTC)


@pytest.fixture
def ctx(monkeypatch):
    db = MagicMock()
    principal = Principal(uuid4(), uuid4(), frozenset({"operations", "case_supervisor"}))
    case = NS(id=12, version=1, work_start_date=None, work_end_date=None)
    monkeypatch.setattr(service.case_queries, "get_case", lambda *a, **kw: case)
    monkeypatch.setattr(service, "lock_payments", MagicMock())
    db.get_bind.return_value.dialect.name = "sqlite"
    return NS(db=db, principal=principal, case=case)


@pytest.mark.parametrize("present", [False, True])
def test_investigation_requires_exact_retained_run_version(ctx, present):
    ctx.db.scalar.side_effect = [None, NS(run_version=2) if present else None]
    data = NS(
        status="open",
        submission_id="new-note",
        run_id=uuid4(),
        run_version=1,
        model_dump=lambda **kw: {},
    )
    with pytest.raises(ApiError) as error:
        service.record_investigation(ctx.db, ctx.principal, 12, data, now=NOW)
    assert error.value.code == ("RECONCILIATION_RUN_CONFLICT" if present else "NOT_FOUND")
    ctx.db.rollback.assert_called_once()
    ctx.db.add.assert_not_called()


@pytest.mark.parametrize(
    "problem",
    [
        "missing_run",
        "missing_case",
        "missing_version",
        "changed_version",
        "decided",
        "invalid_marker",
        "invalid_allocation_version",
    ],
)
def test_review_never_approves_a_missing_or_changed_allocation_basis(ctx, monkeypatch, problem):
    run = NS(id=uuid4())
    request = NS(run_id=run.id, version=1, status="pending_review", actor_user_id=uuid4())
    data = NS(
        submission_id="review", expected_version=1, decision="approve", model_dump=lambda **kw: {}
    )
    link = NS(
        reason="legacy-unversioned"
        if problem == "invalid_marker"
        else "allocation-snapshot:v2|invalid|10.00|source"
    )
    ctx.db.execute.return_value = [(link, NS(id=uuid4(), source_name="Synthetic"))]
    ctx.db.scalar.side_effect = [
        request,
        None if problem == "missing_run" else run,
        None,
        None if problem == "missing_version" else 2 if problem == "changed_version" else 1,
    ]
    if problem == "missing_case":
        monkeypatch.setattr(service.case_queries, "get_case", lambda *a, **kw: None)
    if problem == "decided":
        request.status = "accepted_difference"
    monkeypatch.setattr(
        service,
        "get_reconciliation",
        lambda *a, **kw: NS(snapshot=NS(run_id=run.id), permissions=NS(can_accept_difference=True)),
    )
    with pytest.raises(ApiError) as error:
        service.review_investigation(ctx.db, ctx.principal, 12, uuid4(), data, now=NOW)
    assert error.value.code == (
        "NOT_FOUND"
        if problem in {"missing_run", "missing_case"}
        else "ALLOCATION_BASIS_UNAVAILABLE"
        if problem.startswith("invalid_")
        else "INVESTIGATION_VERSION_CONFLICT"
    )
    ctx.db.rollback.assert_called_once()
    ctx.db.add.assert_not_called()


@pytest.mark.parametrize("problem", ["legacy", "rule_changed", "audit_missing", "source_changed"])
def test_current_run_cannot_reuse_legacy_or_changed_calculation_source(ctx, monkeypatch, problem):
    run = NS(
        id=uuid4(),
        match_rule_version="legacy" if problem == "legacy" else "effective-allocation-v1",
        calculation_result_id=4,
        calculation_version=1,
        source_import_id=uuid4(),
    )
    calc = NS(rule_version_id=1)
    original = NS(period_start=None, period_end=None, cutoff_at=None, coverage_status="complete")
    changed = NS(period_start=None, period_end=None, cutoff_at=None, coverage_status="partial")
    ctx.db.get.side_effect = [calc, original]
    ctx.db.scalar.side_effect = [1, None if problem == "audit_missing" else 7]
    ctx.db.execute.return_value = []
    monkeypatch.setattr(service, "_calculation_matches_case", lambda *a: True)
    monkeypatch.setattr(service, "latest_source", lambda *a: changed)
    if problem == "rule_changed":
        ctx.case.work_start_date = ctx.case.work_end_date = date(2026, 11, 14)
        monkeypatch.setattr(service.calculation_queries, "covering_rules", lambda *a: [NS(id=2)])
    assert service._run_is_stale(ctx.db, ctx.case, run)


def test_batch_missing_date_does_not_invent_payment_day():
    assert batch._paid_on(NS(source_payload={}, paid_at=None)) is None


def test_batch_external_identifiers_deduplicate_cases_and_keep_evidence_label(monkeypatch):
    db = MagicMock()
    case = NS(id=12)
    db.scalars.return_value = [case, case]
    monkeypatch.setattr(batch, "source_identifiers", lambda *a: (set(), {"OBL-1"}))
    rows, carried = batch._candidate_cases(
        db, uuid4(), NS(source_payload={}, payment_reference="OBL-1")
    )
    assert rows == [case] and carried == "payment reference OBL-1"


@pytest.mark.parametrize(
    "problem", ["unusable", "ambiguous", "archived", "no_attribution", "no_calculation"]
)
def test_batch_match_keeps_unverified_sources_visible_instead_of_auto_allocating(
    ctx, monkeypatch, problem
):
    case = NS(
        id=12,
        payment_id="AEA-12",
        subject="Synthetic",
        stage="Payroll Processing",
        deprecated_at=NOW if problem == "archived" else None,
    )
    source = NS(usable=problem != "unusable", issues=["unknown_kind"], amount=10)
    monkeypatch.setattr(
        batch,
        "_candidate_cases",
        lambda *a: (
            [case, NS(**{**vars(case), "id": 13})] if problem == "ambiguous" else [case],
            "AEA-12",
        ),
    )
    monkeypatch.setattr(
        batch, "_expected", lambda *a: None if problem == "no_calculation" else Decimal("10")
    )
    monkeypatch.setattr(batch, "attribution_blockers", lambda *a: [])
    monkeypatch.setattr(
        batch,
        "source_attribution",
        lambda *a: None if problem == "no_attribution" else "Payment ID matches",
    )
    status, reasons, rows, chosen = batch._unallocated(
        ctx.db,
        ctx.principal,
        ctx.principal.operations_team_id,
        NS(amount_basis="above_ea_supplement"),
        NS(source=source),
        {},
    )
    assert status == (
        "source_issue"
        if problem == "unusable"
        else "ready"
        if problem == "no_calculation"
        else "needs_review"
    )
    assert reasons
    if problem != "no_calculation":
        assert chosen is None
    else:
        assert chosen == 12 and rows[0]["expected"] is None


def test_batch_retained_missing_case_and_absent_assessment_are_explicit(ctx, monkeypatch):
    assert batch._allocated(
        ctx.db, ctx.principal, {}, NS(lines=[NS(case_id=999)]), {}, NOW, {}
    ) == ("reconciled", [], [])
    from app.modules.payments import service as ps

    monkeypatch.setattr(ps, "get_reconciliation", lambda *a, **kw: NS(assessment=None))
    ctx.case.stage = "Paid"
    status, messages = batch._case_state(ctx.db, ctx.principal, ctx.case, NOW)
    assert status == "unverified" and "not available" in messages[0]
