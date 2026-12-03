"""Payment commands fail before writes when identity, version or source context changes."""

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import pytest

from app.core.errors import ApiError
from app.modules.payments import routine_commands, service
from app.security.principal import Principal

NOW = datetime(2026, 11, 13, tzinfo=UTC)


@pytest.fixture
def context(monkeypatch):
    db = Mock()
    db.get_bind.return_value.dialect.name = "postgresql"
    principal = Principal(uuid4(), uuid4(), frozenset({"operations"}))
    case = SimpleNamespace(id=12, version=3)
    calculation = SimpleNamespace(id=4, case_id=12)
    source = SimpleNamespace(id=uuid4(), coverage_status="partial")
    db.scalar.side_effect = [None, calculation, source]
    db.scalars.return_value = []
    get_case = Mock(return_value=case)
    monkeypatch.setattr(service.case_queries, "get_case", get_case)
    monkeypatch.setattr(service, "_calculation_matches_case", Mock(return_value=True))
    monkeypatch.setattr(service, "related_payments", Mock(return_value=[]))
    monkeypatch.setattr(service, "referenced_payments", Mock(return_value=[]))
    monkeypatch.setattr(service, "lock_payments", Mock())
    payload = SimpleNamespace(
        expected_case_version=3,
        calculation_result_id=4,
        source_import_id=source.id,
        model_dump=Mock(return_value={"synthetic": "command"}),
    )
    return SimpleNamespace(
        db=db,
        principal=principal,
        case=case,
        calculation=calculation,
        source=source,
        get_case=get_case,
        payload=payload,
    )


def compare(ctx, **options):
    return service.create_reconciliation(
        ctx.db,
        ctx.principal,
        12,
        ctx.payload,
        idempotency_key=options.get("key", "synthetic-operation"),
        now=options.get("now", NOW),
    )


@pytest.mark.parametrize("name", ["import", "compare"])
@pytest.mark.parametrize("invalid", ["blank", "long", "naive_clock"])
def test_payment_commands_validate_operation_id_and_clock_before_database_work(
    context, name, invalid
):
    ctx = context
    options = {
        "idempotency_key": " "
        if invalid == "blank"
        else "x" * 101
        if invalid == "long"
        else "valid",
        "now": datetime(2026, 11, 13) if invalid == "naive_clock" else NOW,
    }
    with pytest.raises((ApiError, ValueError)):
        if name == "import":
            service.import_actual_payments(ctx.db, ctx.principal, ctx.payload, **options)
        else:
            service.create_reconciliation(ctx.db, ctx.principal, 12, ctx.payload, **options)
    ctx.db.add.assert_not_called()
    ctx.db.execute.assert_not_called()


@pytest.mark.parametrize(
    "problem,code",
    [
        ("reused_key", "IDEMPOTENCY_KEY_REUSED"),
        ("missing_case", "NOT_FOUND"),
        ("stale_case", "CASE_VERSION_CONFLICT"),
        ("missing_calculation", "NOT_FOUND"),
        ("stale_calculation", "CALCULATION_STALE"),
        ("missing_source", "NOT_FOUND"),
        ("incomplete_coverage", "COVERAGE_WINDOW_REQUIRED"),
        ("case_removed_under_lock", "NOT_FOUND"),
        ("case_changed_under_lock", "CASE_VERSION_CONFLICT"),
        ("calculation_changed_under_lock", "CALCULATION_STALE"),
        ("allocation_changed_under_lock", "ALLOCATION_CONTEXT_CHANGED"),
    ],
)
def test_comparison_revalidates_context_after_acquiring_locks_and_rolls_back_on_failure(
    context, problem, code
):
    ctx = context
    if problem == "reused_key":
        ctx.db.scalar.side_effect = [SimpleNamespace(request_sha256="different")]
    elif problem == "missing_case":
        ctx.get_case.return_value = None
    elif problem == "stale_case":
        ctx.case.version = 4
    elif problem == "missing_calculation":
        ctx.db.scalar.side_effect = [None, None]
    elif problem == "stale_calculation":
        service._calculation_matches_case.return_value = False
    elif problem == "missing_source":
        ctx.db.scalar.side_effect = [None, ctx.calculation, None]
    elif problem == "incomplete_coverage":
        ctx.source.coverage_status = "complete"
        ctx.source.period_start = None
    elif problem == "case_removed_under_lock":
        ctx.get_case.side_effect = [ctx.case, None]
    elif problem == "case_changed_under_lock":
        ctx.get_case.side_effect = [ctx.case, SimpleNamespace(id=12, version=4)]
    elif problem == "calculation_changed_under_lock":
        service._calculation_matches_case.side_effect = [True, False]
    else:
        service.related_payments.side_effect = [[], [SimpleNamespace(id=uuid4())]]
    with pytest.raises(ApiError) as caught:
        compare(ctx)
    assert caught.value.code == code
    ctx.db.rollback.assert_called_once()
    ctx.db.commit.assert_not_called()
    ctx.db.add.assert_not_called()
    if "under_lock" in problem:
        assert ctx.get_case.call_args.kwargs == {"lock": True}


@pytest.mark.parametrize(
    "line,code",
    [
        ({"case_id": 12, "attribution_code": "invented"}, "ATTRIBUTION_CHOICE_INVALID"),
        ({"case_id": True, "attribution_code": "source_identifier"}, "CASE_REQUIRED"),
        ({"case_id": "12", "attribution_code": "source_identifier"}, "CASE_REQUIRED"),
        ({"case_id": 12, "attribution_code": "source_identifier"}, "NOT_FOUND"),
    ],
)
def test_routine_attribution_requires_a_known_choice_and_authorised_integer_case(
    context, line, code
):
    ctx = context
    ctx.db.scalar.side_effect = None
    ctx.db.scalar.return_value = None
    with pytest.raises(ApiError) as caught:
        routine_commands.routine_fields(
            ctx.db,
            ctx.principal,
            SimpleNamespace(id=uuid4()),
            [line],
            "Reviewed",
            "allocate_payment",
        )
    assert caught.value.code == code
