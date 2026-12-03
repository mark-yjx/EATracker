"""EA-5 — versioned and explainable Above EA calculations."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path

import pytest
from alembic.config import Config
from case_helpers import VALID, create, error_of, patch
from sqlalchemy import MetaData, Table, delete, func, select, text, update
from sqlalchemy.exc import DBAPIError, OperationalError
from sqlalchemy.orm import Session
from test_cases_migration import database_at

from alembic import command
from app.modules.audit.chain import verify_chain
from app.modules.audit.models import AuditChainEntry
from app.modules.calculations.models import CalculationResult, CalculationRuleVersion


@pytest.fixture
def rule(runtime):
    with runtime["factory"]() as db:
        value = CalculationRuleVersion(
            version="EA-2026-SYNTHETIC",
            ea_rate="200.0000",
            effective_from=date(2026, 1, 1),
            effective_to=date(2026, 12, 31),
            business_validation_status="demonstrator",
            created_at=datetime(2026, 1, 1, tzinfo=UTC),
        )
        db.add(value)
        db.commit()
        return value.id


def calculation_case(api, **overrides):
    return create(
        api,
        {
            **VALID,
            "approved_hours": "20.00",
            "agreed_rate": "300.00",
            "work_start_date": "2026-02-01",
            "work_end_date": "2026-02-28",
            **overrides,
        },
    ).json()


def calculate(api, case):
    return api.post(
        f"/api/cases/{case['id']}/calculations",
        json={"expected_version": case["version"]},
    )


def test_ac1_and_ac2_calculation_is_exact_and_explainable(ops_a, rule):
    case = calculation_case(ops_a)
    response = calculate(ops_a, case)
    assert response.status_code == 201
    result = response.json()
    assert (result["calculation_version"], result["case_version"]) == (1, 1)
    assert result["inputs"] == {
        "approved_hours": "20.00",
        "agreed_rate": "300.00",
        "work_start_date": "2026-02-01",
        "work_end_date": "2026-02-28",
    }
    assert result["rule"] == {
        "id": rule,
        "version": "EA-2026-SYNTHETIC",
        "ea_rate": "200.0000",
        "effective_from": "2026-01-01",
        "effective_to": "2026-12-31",
        "business_validation_status": "demonstrator",
    }
    assert result["amounts"] == {
        "agreed_amount": "6000.00",
        "base_ea": "4000.00",
        "above_ea": "2000.00",
    }
    assert result["formula"]["version"] == "above-ea-v1"
    assert result["rounding"] == {"mode": "ROUND_HALF_UP", "scale": 2}
    assert [step["name"] for step in result["steps"]] == [
        "agreed_amount",
        "base_ea",
        "above_ea",
    ]
    assert result["validation"] == {"status": "valid", "issues": []}
    assert result["calculated_by_user_id"] == ops_a.user_id


def test_ac2_rules_are_read_only_to_operations_users(ops_a, admin, rule):
    response = ops_a.get("/api/calculation-rules")
    assert response.status_code == 200
    assert response.json()[0]["version"] == "EA-2026-SYNTHETIC"
    assert response.json()[0]["business_validation_status"] == "demonstrator"
    assert admin.get("/api/calculation-rules").status_code == 403
    assert ops_a.post("/api/calculation-rules", json={}).status_code == 405


def test_ac3_invalid_attempt_is_saved_with_null_amounts(ops_a, rule):
    case = calculation_case(ops_a, approved_hours="", agreed_rate="")
    result = calculate(ops_a, case).json()
    assert result["validation"]["status"] == "invalid"
    assert {issue["code"] for issue in result["validation"]["issues"]} == {
        "MISSING_HOURS",
        "MISSING_AGREED_RATE",
    }
    assert result["amounts"] == {
        "agreed_amount": None,
        "base_ea": None,
        "above_ea": None,
    }
    assert ops_a.get(f"/api/cases/{case['id']}/calculations").json() == [result]


def test_ac3_missing_ea_rate_is_reported_and_saved(ops_a):
    case = calculation_case(ops_a)
    result = calculate(ops_a, case).json()
    assert result["validation"]["status"] == "invalid"
    assert [issue["code"] for issue in result["validation"]["issues"]] == ["MISSING_EA_RATE"]
    assert result["rule"] is None


def test_ac3_cross_rule_period_requires_review_and_is_saved(ops_a, runtime, rule):
    with runtime["factory"]() as db:
        first = db.get(CalculationRuleVersion, rule)
        # Rules are immutable in normal operation, so build this boundary before any calculation.
        # The test database trigger also prevents changing the first rule; insert a second overlap
        # and use a case that no single rule fully covers.
        db.add(
            CalculationRuleVersion(
                version="EA-2027-SYNTHETIC",
                ea_rate="210.0000",
                effective_from=date(2027, 1, 1),
                effective_to=date(2027, 12, 31),
                business_validation_status="demonstrator",
                created_at=datetime(2026, 12, 1, tzinfo=UTC),
            )
        )
        assert first is not None
        db.commit()
    case = calculation_case(ops_a, work_start_date="2026-12-31", work_end_date="2027-01-01")
    result = calculate(ops_a, case).json()
    assert result["validation"]["status"] == "review_required"
    assert [issue["code"] for issue in result["validation"]["issues"]] == ["CROSS_RULE_PERIOD"]
    assert result["rule"] is None


@pytest.mark.parametrize(
    ("version", "effective_from", "effective_to"),
    [
        ("EA-2026-PARTIAL-TAIL", date(2026, 2, 15), date(2026, 12, 31)),
        ("EA-2026-NESTED", date(2026, 2, 10), date(2026, 2, 20)),
    ],
)
def test_p1_covering_rule_does_not_hide_an_overlapping_rule(
    ops_a, runtime, rule, version, effective_from, effective_to
):
    with runtime["factory"]() as db:
        db.add(
            CalculationRuleVersion(
                version=version,
                ea_rate="250.0000",
                effective_from=effective_from,
                effective_to=effective_to,
                business_validation_status="pending",
                created_at=datetime(2026, 2, 1, tzinfo=UTC),
            )
        )
        db.commit()

    case = calculation_case(ops_a)
    result = calculate(ops_a, case).json()

    assert result["validation"]["status"] == "review_required"
    assert [issue["code"] for issue in result["validation"]["issues"]] == ["RULE_CONFLICT"]
    assert result["rule"] is None
    assert result["amounts"] == {
        "agreed_amount": None,
        "base_ea": None,
        "above_ea": None,
    }


def test_ac4_recalculation_appends_and_preserves_old_snapshot(ops_a, rule):
    case = calculation_case(ops_a)
    first = calculate(ops_a, case).json()
    updated = patch(
        ops_a,
        case,
        {"approved_hours": "25.00", "reason": "Approved hours corrected"},
    ).json()
    second = calculate(ops_a, updated).json()
    history = ops_a.get(f"/api/cases/{case['id']}/calculations").json()
    assert [item["calculation_version"] for item in history] == [2, 1]
    assert [item["case_version"] for item in history] == [2, 1]
    assert history[1] == first
    assert second["amounts"]["above_ea"] == "2500.00"


def test_p2_business_validation_status_is_stored_in_snapshot(ops_a, runtime, rule):
    case = calculation_case(ops_a)
    result = calculate(ops_a, case).json()

    assert result["rule"]["business_validation_status"] == "demonstrator"
    with runtime["factory"]() as db:
        stored = db.get(CalculationResult, result["id"])
        assert stored is not None
        assert stored.rule_business_validation_status == "demonstrator"


def _copy_legacy_calculation_rows(source, target):
    """Seed a historical schema using only columns that existed at that revision."""
    # Forward-only evidence migrations intentionally prohibit manufacturing old
    # databases by downgrading current production-like data. Copy into a fresh
    # historical schema instead, preserving the exact pre-upgrade row values.
    names = (
        "operations_teams",
        "users",
        "cases",
        "calculation_rule_versions",
        "calculation_results",
        "audit_events",
    )
    with source.connect() as current, target.begin() as legacy:
        for name in names:
            new = Table(name, MetaData(), autoload_with=current)
            old = Table(name, MetaData(), autoload_with=legacy)
            rows = list(current.execute(select(*(new.c[col.name] for col in old.c))).mappings())
            if rows:
                legacy.execute(old.insert(), [dict(row) for row in rows])


def _check_current_schema(engine):
    config = Config(str(Path(__file__).parents[1] / "alembic.ini"))
    with engine.begin() as connection:
        config.attributes["connection"] = connection
        command.check(config)


def test_0007_upgrade_preserves_legacy_calculations_without_inventing_status(
    ops_a,
    runtime,
    rule,
    tmp_path,
):
    if runtime["engine"].dialect.name == "sqlite":
        pytest.skip("Legacy NUMERIC snapshots are covered on PostgreSQL; SQLite uses exact text.")
    case = calculation_case(ops_a)
    original = calculate(ops_a, case).json()
    with database_at(tmp_path, "0006_calculations") as (legacy, migrate):
        _copy_legacy_calculation_rows(runtime["engine"], legacy)
        migrate(command.upgrade, "head")
        _check_current_schema(legacy)
        with Session(legacy) as db:
            upgraded = db.get(CalculationResult, original["id"])
            assert upgraded is not None
            assert {
                key: f"{getattr(upgraded, key):.2f}" for key in original["amounts"]
            } == original["amounts"]
            assert upgraded.rule_version == original["rule"]["version"]
            assert upgraded.rule_business_validation_status is None


def test_p3_extreme_amounts_round_trip_exactly_through_sqlite_history(ops_a, runtime, rule):
    if runtime["engine"].dialect.name != "sqlite":
        pytest.skip("This regression targets SQLite's NUMERIC-to-REAL coercion.")

    case = calculation_case(
        ops_a,
        approved_hours="99999999.99",
        agreed_rate="9999999999.99",
    )
    response = calculate(ops_a, case)
    assert response.status_code == 201
    posted = response.json()

    expected_agreed = Decimal("99999999.99") * Decimal("9999999999.99")
    expected_base = Decimal("99999999.99") * Decimal("200.0000")
    assert posted["amounts"] == {
        "agreed_amount": f"{expected_agreed:.2f}",
        "base_ea": f"{expected_base:.2f}",
        "above_ea": f"{expected_agreed - expected_base:.2f}",
    }
    assert posted["steps"][0]["rounded_result"] == posted["amounts"]["agreed_amount"]

    history = ops_a.get(f"/api/cases/{case['id']}/calculations")
    assert history.status_code == 200
    assert history.json()[0]["amounts"] == posted["amounts"]


def test_audit_and_rule_lifecycle_upgrade_preserves_calculation_history(
    ops_a,
    runtime,
    rule,
    tmp_path,
):
    if runtime["engine"].dialect.name == "sqlite":
        pytest.skip("Legacy exact NUMERIC snapshots are verified on PostgreSQL.")
    case = calculation_case(
        ops_a,
        approved_hours="99999999.99",
        agreed_rate="9999999999.99",
    )
    original = calculate(ops_a, case).json()
    with database_at(tmp_path, "0009_comment_reactions") as (legacy, migrate):
        _copy_legacy_calculation_rows(runtime["engine"], legacy)
        migrate(command.upgrade, "head")
        _check_current_schema(legacy)
        with Session(legacy) as db:
            upgraded = db.get(CalculationResult, original["id"])
            assert upgraded is not None
            assert {
                key: f"{getattr(upgraded, key):.2f}" for key in original["amounts"]
            } == original["amounts"]
            assert upgraded.rule_version == original["rule"]["version"]
            assert upgraded.rule_business_validation_status == "demonstrator"
            assert verify_chain(db) == (True, None)
            assert db.scalar(select(func.count()).select_from(AuditChainEntry)) >= 1
        with Session(legacy) as db, pytest.raises(DBAPIError, match="append-only"):
            db.execute(
                update(CalculationResult)
                .where(CalculationResult.id == original["id"])
                .values(above_ea="999.00")
            )
            db.commit()


def test_ac4_database_rejects_result_update_and_delete(ops_a, runtime, rule):
    case = calculation_case(ops_a)
    result_id = calculate(ops_a, case).json()["id"]
    for statement in (
        update(CalculationResult)
        .where(CalculationResult.id == result_id)
        .values(above_ea="999.00"),
        delete(CalculationResult).where(CalculationResult.id == result_id),
    ):
        with runtime["factory"]() as db:
            with pytest.raises(DBAPIError):
                db.execute(statement)
                db.commit()
            db.rollback()
    with runtime["factory"]() as db:
        assert db.get(CalculationResult, result_id).above_ea == 2000


def test_ac4_rule_versions_are_immutable(runtime, rule):
    for statement in (
        update(CalculationRuleVersion)
        .where(CalculationRuleVersion.id == rule)
        .values(ea_rate="999.0000"),
        delete(CalculationRuleVersion).where(CalculationRuleVersion.id == rule),
    ):
        with runtime["factory"]() as db:
            with pytest.raises(DBAPIError):
                db.execute(statement)
                db.commit()
            db.rollback()


def test_ac4_postgresql_rejects_history_truncation(runtime, rule):
    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("PostgreSQL statement triggers are required for TRUNCATE.")
    for table in ("calculation_results", "calculation_rule_versions"):
        with runtime["factory"]() as db:
            with pytest.raises(DBAPIError):
                db.execute(text(f"TRUNCATE TABLE {table}"))
                db.commit()
            db.rollback()


def test_ac4_explicit_repeat_appends_without_changing_case_version(ops_a, rule):
    case = calculation_case(ops_a)
    first = calculate(ops_a, case).json()
    second = calculate(ops_a, case).json()
    assert [first["calculation_version"], second["calculation_version"]] == [1, 2]
    assert first["case_version"] == second["case_version"] == case["version"]
    assert ops_a.get(f"/api/cases/{case['id']}").json()["version"] == case["version"]


def test_ac4_concurrent_recalculations_get_distinct_versions(sign_in, runtime, rule):
    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("Requires PostgreSQL row locking")
    first_session, second_session = sign_in("ops-a"), sign_in("ops-a")
    case = calculation_case(first_session)
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(
            pool.map(lambda api: calculate(api, case), (first_session, second_session))
        )
    assert [response.status_code for response in responses] == [201, 201]
    assert {response.json()["calculation_version"] for response in responses} == {1, 2}


def test_ac5_case_version_is_required_and_stale_version_is_rejected(ops_a, ops_b, rule):
    case = calculation_case(ops_a)
    missing = ops_a.post(f"/api/cases/{case['id']}/calculations", json={})
    assert missing.status_code == 422
    assert error_of(missing)["fields"] == {"body.expected_version": "This field is required."}
    current = patch(ops_b, case, {"ps_code": "PS1"}).json()
    stale = calculate(ops_a, case)
    assert stale.status_code == 409
    assert error_of(stale)["code"] == "CASE_VERSION_CONFLICT"
    assert error_of(stale)["current"] == current
    assert ops_a.get(f"/api/cases/{case['id']}/calculations").json() == []


def test_ac5_authentication_capability_csrf_and_team_scope(client, ops_a, admin, foreign_ops, rule):
    case = calculation_case(ops_a)
    url = f"/api/cases/{case['id']}/calculations"
    assert client.get(url).status_code == 401
    assert client.post(url, json={"expected_version": 1}).status_code == 401
    assert admin.get(url).status_code == 403
    assert foreign_ops.get(url).status_code == 404
    assert foreign_ops.post(url, json={"expected_version": 1}).status_code == 404
    assert (
        ops_a.client.post(
            url,
            json={"expected_version": 1},
            headers={"Origin": "http://testserver"},
        ).status_code
        == 403
    )


def test_ac5_client_cannot_supply_server_fields(ops_a, rule):
    case = calculation_case(ops_a)
    response = ops_a.post(
        f"/api/cases/{case['id']}/calculations",
        json={"expected_version": 1, "above_ea": "999", "calculation_version": 42},
    )
    assert response.status_code == 422
    assert set(error_of(response)["fields"]) == {
        "body.above_ea",
        "body.calculation_version",
    }


def test_ac5_commit_failure_saves_no_calculation(ops_a, runtime, rule, monkeypatch):
    case = calculation_case(ops_a)

    def fail_commit(_self):
        raise OperationalError("COMMIT", None, RuntimeError("database unavailable"))

    monkeypatch.setattr(Session, "commit", fail_commit)
    response = calculate(ops_a, case)
    monkeypatch.undo()
    assert response.status_code == 503
    assert error_of(response)["code"] == "SERVICE_UNAVAILABLE"
    with runtime["factory"]() as db:
        count = db.scalar(select(func.count()).select_from(CalculationResult))
    assert count == 0
