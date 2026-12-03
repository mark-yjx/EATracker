"""Policy and payroll boundaries retain isolation and immutable audit evidence."""

from datetime import UTC, datetime
from types import SimpleNamespace as NS
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from test_client_feedback import cycle
from test_client_feedback import team_admin as team_admin  # noqa: F401
from test_review_policy import confirmation

from app.core.errors import ApiError
from app.modules.audit.permissions import verify_history_writer
from app.modules.calculations import supervisor
from app.modules.cases import late_payment
from app.modules.cases.schemas import LatePaymentPolicyIn
from app.modules.payroll import service as payroll
from app.modules.policy_evidence import packages
from app.modules.policy_evidence import store as evidence_store
from app.modules.review_policy import governance, service
from app.modules.review_policy.governance_schemas import PreviewIn
from app.modules.review_policy.schemas import PolicyConfirmation, ReviewPolicyThresholdUpdate
from app.security.principal import Principal

NOW = datetime(2026, 11, 14, tzinfo=UTC)


@pytest.fixture
def principal():
    return Principal(uuid4(), uuid4(), frozenset({"operations", "account_admin"}))


@pytest.mark.parametrize(
    "section,message",
    [
        ("chain", "Audit-chain writer"),
        ("metadata", "metadata must be read-only"),
        ("outbox", "outbox privileges"),
    ],
)
def test_audit_preflight_refuses_mutable_chain_metadata_and_overprivileged_outbox(section, message):
    connection = MagicMock()
    connection.dialect.name = "postgresql"
    history = {
        k: False
        for k in [
            "rolsuper",
            "rolcreaterole",
            "can_elevate",
            "owns_table",
            "owns_schema",
            "owns_database",
            "can_update",
            "can_delete",
            "can_truncate",
            "can_trigger",
        ]
    }
    history.update(can_read=True, can_append=True)
    chain = dict(
        owns_table=False,
        can_update=False,
        can_delete=False,
        can_truncate=False,
        can_trigger=False,
        can_read=True,
        can_insert=True,
    )
    metadata = dict(
        owns_table=False,
        can_read=True,
        can_insert=False,
        can_update=False,
        can_delete=False,
        can_truncate=False,
    )
    outbox = dict(
        can_read=True,
        can_insert=True,
        can_delete=False,
        can_truncate=False,
        table_update=False,
        owns_table=False,
        status_update=True,
        attempts_update=True,
        delivered_update=True,
        key_update=True,
        version_update=True,
        error_update=True,
        id_update=False,
        sequence_update=False,
        created_update=False,
    )
    {"chain": chain, "metadata": metadata, "outbox": outbox}[section]["owns_table"] = True
    results = []
    for value in [history, chain, metadata, outbox]:
        result = MagicMock()
        result.mappings.return_value.one_or_none.return_value = value
        result.mappings.return_value.one.return_value = value
        results.append(result)
    connection.execute.side_effect = results
    with pytest.raises(ValueError, match=message):
        verify_history_writer(connection)


def test_preexisting_ea_rule_without_lifecycle_retains_published_state():
    db = MagicMock()
    db.scalar.return_value = None
    assert supervisor._state(db, NS(id=7)) == ("published", 1)


@pytest.mark.parametrize("target", ["governance", "review", "late"])
def test_policy_writes_require_timezone_aware_application_clock(principal, target):
    db = MagicMock()
    naive = NOW.replace(tzinfo=None)
    with pytest.raises(ValueError, match="timezone-aware"):
        if target == "governance":
            governance._clock(naive)
        elif target == "review":
            service.confirm_policy(
                db, principal, lambda: naive, PolicyConfirmation(**confirmation())
            )
        else:
            late_payment.update_policy(
                db,
                principal,
                LatePaymentPolicyIn(expected_version=0, follow_up_after_days=3, reason="Approved"),
                now=naive,
            )
    db.add.assert_not_called()


def test_old_sqlite_policy_time_is_normalized_to_utc_without_changing_actor():
    actor = uuid4()
    row = NS(
        created_at=NOW.replace(tzinfo=None),
        version=2,
        follow_up_after_days=3,
        day_basis="sydney_calendar_days",
        decision_reference="Original approval",
        changed_by_user_id=actor,
    )
    snapshot = late_payment._audit_snapshot(row)
    assert snapshot["updated_at"] == NOW and snapshot["updated_by_user_id"] == actor
    assert packages.instant(None) is None and packages.aggregate_impact({}) is None
    assert (
        evidence_store.assurance_for(NS(evidence_storage_mode="s3")) == "locked_retention_verified"
    )


@pytest.mark.parametrize(
    "model,field", [(PolicyConfirmation, "reason"), (ReviewPolicyThresholdUpdate, "reason")]
)
def test_required_policy_text_validator_rejects_whitespace(model, field):
    with pytest.raises(ValueError, match="Must not be blank"):
        model.required_text("   ")


@pytest.mark.parametrize(
    "fault,code",
    [
        ("kind", "DRAFT_KIND_CONFLICT"),
        ("policy_version", "VERSION_CONFLICT"),
        ("unchanged", "POLICY_UNCHANGED"),
    ],
)
def test_policy_preview_rechecks_fixed_draft_kind_version_and_actual_change(
    principal, monkeypatch, fault, code
):
    db = MagicMock()
    values = {"kind": "late_payment", "follow_up_after_days": 3, "decision_reference": "Approval"}
    data = PreviewIn(
        expected_draft_version=1, expected_policy_version=1, values=values, reason="Approved policy"
    )
    previous = NS(
        actor_user_id=principal.user_id,
        policy_kind="review" if fault == "kind" else "late_payment",
        draft_version=1,
    )
    for name in ["begin_write", "lock_keys", "_lock", "require_no_pending_revision"]:
        monkeypatch.setattr(governance, name, MagicMock())
    monkeypatch.setattr(governance, "_draft_head", lambda *_: previous)
    monkeypatch.setattr(
        governance, "_latest", lambda *_: NS(version=2 if fault == "policy_version" else 1)
    )
    monkeypatch.setattr(governance, "_values", lambda *_: values)
    with pytest.raises(ApiError) as error:
        governance.create_preview(db, principal, uuid4(), data, NOW)
    assert error.value.code == code
    db.rollback.assert_called_once()
    db.add.assert_not_called()


@pytest.mark.parametrize("missing", ["threshold", "boundary"])
def test_confirmed_but_incomplete_review_policy_never_silently_skips_independent_review(
    principal, monkeypatch, missing
):
    db = MagicMock()
    policy = NS(
        confirmed=True,
        version=1,
        currency="AUD",
        amount_basis="absolute_variance",
        threshold="100",
        boundary="greater_than",
    )
    setattr(policy, missing, None)
    snapshot = NS(
        stale=False,
        coverage=NS(status="complete"),
        comparison=NS(variance=NS(amount="50"), kind="under"),
        expected=NS(amount=NS(currency="AUD", amount="100"), basis="above_ea"),
        actual=NS(amount=NS(currency="AUD", amount="50"), basis="above_ea"),
    )
    monkeypatch.setattr(
        service.case_queries, "get_case", lambda *args, **kwargs: NS(id=12, version=1)
    )
    monkeypatch.setattr(service, "effective_row", lambda *_: policy)
    monkeypatch.setattr(
        service.payment_service, "get_reconciliation", lambda *args, **kwargs: NS(snapshot=snapshot)
    )
    with pytest.raises(ApiError) as error:
        service.evaluate_case(db, principal, 12, NOW)
    assert error.value.code == "REVIEW_POLICY_INVALID"


def test_payroll_cycle_list_and_stale_version_update_are_isolated_and_audited(ops_a, team_admin):
    first = cycle(team_admin)
    result = ops_a.get("/api/payroll/cycles")
    assert result.status_code == 200 and first["id"] in [row["id"] for row in result.json()]
    values = {k: v for k, v in first.items() if k not in {"id", "version"}}
    response = team_admin.put(
        f"/api/payroll/cycles/{first['id']}",
        json={**values, "expected_version": 0, "reason": "Outdated edit"},
    )
    assert response.status_code == 409


def test_case_payroll_read_does_not_expose_cross_team_cycle(principal, monkeypatch):
    db = MagicMock()
    assignment = NS(cycle_id=uuid4())
    foreign = NS(operations_team_id=uuid4())
    db.get.side_effect = [assignment, foreign, None]
    case = NS(id=12)
    monkeypatch.setattr(payroll.cases, "get_case", lambda *args, **kwargs: case)
    evaluate = MagicMock(return_value="unconfigured")
    monkeypatch.setattr(payroll, "evaluate", evaluate)
    assert payroll.read_case(db, principal, 12, NOW) == "unconfigured"
    evaluate.assert_called_once_with(case, None, None, NOW)
