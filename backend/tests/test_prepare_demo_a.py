from decimal import Decimal

import pytest
from sqlalchemy import func, select

from app.modules.calculations.models import CalculationResult, CalculationRuleVersion
from app.modules.cases import service as cases
from app.modules.cases.models import Case
from app.modules.cases.schemas import CaseUpdate
from app.modules.comments.models import CaseComment
from app.security.principal import Principal
from scripts.prepare_demo_a import prepare_dataset


def test_preparation_creates_walkthrough_and_preserves_rehearsal_edits(runtime):
    report = prepare_dataset(runtime["engine"], "ops-a")
    assert report["created"] == 8
    entries = {case["key"]: case for case in report["cases"]}
    with runtime["factory"]() as db:
        assert db.scalar(select(func.count()).select_from(Case)) == 8
        assert db.scalar(select(func.count()).select_from(CaseComment)) == 8
        history = db.scalars(
            select(CalculationResult)
            .where(CalculationResult.case_id == entries["HISTORY"]["id"])
            .order_by(CalculationResult.calculation_version)
        ).all()
        assert [item.above_ea for item in history] == [Decimal("150.00"), Decimal("250.00")]
        exception = db.scalar(
            select(CalculationResult).where(CalculationResult.case_id == entries["REVIEW"]["id"])
        )
        assert exception.validation_status == "review_required"
        live = db.get(Case, entries["LIVE"]["id"])
        assert live is not None
        cases.update_case(
            db,
            Principal(runtime["users"]["ops-a"], runtime["team_id"], frozenset({"operations"})),
            live.id,
            CaseUpdate(expected_version=live.version, subject="Rehearsed subject"),
            now=runtime["clock"](),
        )
    repeated = prepare_dataset(runtime["engine"], "ops-a")
    assert repeated["created"] == 0
    assert repeated["existing"] == 8
    with runtime["factory"]() as db:
        assert db.get(Case, entries["LIVE"]["id"]).subject == "Rehearsed subject"
        assert db.scalar(select(func.count()).select_from(CaseComment)) == 8


def test_failure_after_service_commits_rolls_back_the_entire_dataset(runtime, monkeypatch):
    from scripts import prepare_demo_a

    original = prepare_demo_a.comments.add_comment
    calls = 0

    def fail(*args, **kwargs):
        nonlocal calls
        calls += 1
        if calls == 3:
            raise RuntimeError("Synthetic interruption")
        return original(*args, **kwargs)

    monkeypatch.setattr(prepare_demo_a.comments, "add_comment", fail)
    with pytest.raises(RuntimeError, match="Synthetic interruption"):
        prepare_dataset(runtime["engine"], "ops-a")
    with runtime["factory"]() as db:
        assert db.scalar(select(func.count()).select_from(Case)) == 0
        assert db.scalar(select(func.count()).select_from(CalculationRuleVersion)) == 0
        assert db.scalar(select(func.count()).select_from(CalculationResult)) == 0
        assert db.scalar(select(func.count()).select_from(CaseComment)) == 0


@pytest.mark.parametrize("username", ["missing", "inactive", "admin"])
def test_preparation_requires_an_active_operations_account(runtime, username):
    with pytest.raises(ValueError, match="active Operations"):
        prepare_dataset(runtime["engine"], username)
    with runtime["factory"]() as db:
        assert db.scalar(select(func.count()).select_from(Case)) == 0


def test_shared_command_requires_explicit_confirmation(monkeypatch):
    from types import SimpleNamespace

    from scripts import prepare_demo_a

    monkeypatch.setattr(
        prepare_demo_a, "Settings", lambda: SimpleNamespace(environment="production")
    )
    monkeypatch.setattr("sys.argv", ["prepare_demo_a", "--username", "demo-ops"])
    with pytest.raises(SystemExit):
        prepare_demo_a.main()


def test_an_overlapping_business_rule_stops_preparation(runtime):
    from datetime import date

    with runtime["factory"]() as db:
        db.add(
            CalculationRuleVersion(
                version="existing-business-rule",
                ea_rate=Decimal("52.00"),
                effective_from=date(2026, 1, 1),
                effective_to=date(2026, 12, 31),
                business_validation_status="confirmed",
                created_at=runtime["clock"](),
            )
        )
        db.commit()
    with pytest.raises(ValueError, match="overlaps"):
        prepare_dataset(runtime["engine"], "ops-a")
    with runtime["factory"]() as db:
        assert db.scalar(select(func.count()).select_from(Case)) == 0
        assert db.scalar(select(func.count()).select_from(CalculationRuleVersion)) == 1
