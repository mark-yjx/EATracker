"""Production startup and business writes with a real non-owner PostgreSQL login."""

import secrets
from datetime import UTC, date, datetime
from uuid import uuid4

import pytest
from case_helpers import VALID
from conftest import PASSWORD
from fastapi.testclient import TestClient
from psycopg import sql
from sqlalchemy import create_engine, text
from sqlalchemy.exc import DBAPIError, OperationalError

from app.core.config import Settings
from app.main import create_app
from app.modules.calculations.models import CalculationRuleVersion
from app.preflight_permissions import run_checks
from app.runtime_provisioning import apply_runtime_grants


@pytest.fixture
def runtime_login(runtime):
    owner = runtime["engine"]
    if owner.dialect.name != "postgresql":
        pytest.skip("Real runtime login and production permissions require PostgreSQL.")
    role = "donut_runtime_" + uuid4().hex
    password = secrets.token_urlsafe(32)
    with owner.begin() as connection:
        schema = connection.scalar(text("SELECT current_schema()"))
        connection.exec_driver_sql(
            sql.SQL("CREATE ROLE {} LOGIN PASSWORD {}")
            .format(sql.Identifier(role), sql.Literal(password))
            .as_string()
        )
    try:
        with owner.begin() as connection:
            apply_runtime_grants(connection, role)
        url = owner.url.set(username=role, password=password).update_query_dict(
            {"options": f"-csearch_path={schema}"}
        )
        engine = create_engine(url, hide_parameters=True)
        try:
            yield engine, role
        finally:
            engine.dispose()
    finally:
        with owner.begin() as connection:
            connection.execute(text(f'DROP OWNED BY "{role}"'))
            connection.execute(text(f'DROP ROLE "{role}"'))


def production_settings():
    return Settings(
        environment="production",
        database_url="postgresql+psycopg://unused/db",
        allowed_origins=["https://demo.example"],
        checkpoint_storage_mode="s3",
        checkpoint_bucket="synthetic-checkpoints",
        checkpoint_region="ap-southeast-2",
        checkpoint_access_key_id="synthetic-only",
        checkpoint_secret_access_key="synthetic-only",
        checkpoint_session_token="synthetic-only",
    )


def test_production_startup_rejects_owner_or_sqlite(runtime):
    app = create_app(production_settings(), engine=runtime["engine"], clock=runtime["clock"])
    with pytest.raises(RuntimeError, match="permissions are not ready"):
        with TestClient(app):
            pytest.fail("Unsafe runtime must not start")


def test_production_startup_does_not_expose_driver_credentials(runtime, monkeypatch):
    def unavailable(_engine):
        raise OperationalError("secret SQL", {}, Exception("password=private-secret"))

    monkeypatch.setattr(type(runtime["engine"]), "connect", unavailable)
    app = create_app(production_settings(), engine=runtime["engine"], clock=runtime["clock"])
    with pytest.raises(RuntimeError) as failure:
        with TestClient(app):
            pytest.fail("Unavailable runtime must not start")
    assert "private-secret" not in str(failure.value)
    assert failure.value.__suppress_context__ is True


def test_production_refuses_newly_unsafe_grants(runtime, runtime_login):
    engine, role = runtime_login
    with runtime["engine"].begin() as connection:
        connection.execute(text(f'GRANT UPDATE (reason) ON audit_events TO "{role}"'))
    app = create_app(production_settings(), engine=engine, clock=runtime["clock"])
    with pytest.raises(RuntimeError, match="permissions are not ready"):
        with TestClient(app):
            pytest.fail("Unsafe audit grants must prevent production startup")


def test_production_refuses_unsafe_calculation_grants(runtime, runtime_login):
    engine, role = runtime_login
    with runtime["engine"].begin() as connection:
        connection.execute(text(f'GRANT UPDATE (above_ea) ON calculation_results TO "{role}"'))
    app = create_app(production_settings(), engine=engine, clock=runtime["clock"])
    with pytest.raises(RuntimeError, match="permissions are not ready"):
        with TestClient(app):
            pytest.fail("Unsafe calculation grants must prevent production startup")


def test_production_refuses_unsafe_payment_evidence_grants(runtime, runtime_login):
    engine, role = runtime_login
    with runtime["engine"].begin() as connection:
        connection.execute(text(f'GRANT UPDATE (amount) ON actual_payments TO "{role}"'))
    app = create_app(production_settings(), engine=engine, clock=runtime["clock"])
    with pytest.raises(RuntimeError, match="permissions are not ready"):
        with TestClient(app):
            pytest.fail("Unsafe payment evidence grants must prevent production startup")


@pytest.mark.parametrize(
    "table,column",
    [
        ("review_policy_revisions", "reason"),
        ("late_payment_policies", "reason"),
        ("ps_code_policy_revisions", "reason"),
        ("policy_previews", "reason"),
        ("policy_publications", "request_sha256"),
    ],
)
def test_policy_runtime_cannot_rewrite_history_or_start_with_unsafe_grants(
    runtime, runtime_login, table, column
):
    engine, role = runtime_login
    for template in (
        "UPDATE {table} SET {column} = 'changed'",
        "DELETE FROM {table}",
        "TRUNCATE {table}",
    ):
        statement = (
            sql.SQL(template)
            .format(table=sql.Identifier(table), column=sql.Identifier(column))
            .as_string()
        )
        with engine.begin() as connection:
            with pytest.raises(DBAPIError):
                connection.exec_driver_sql(statement)
            connection.rollback()
    with runtime["engine"].begin() as connection:
        connection.exec_driver_sql(
            sql.SQL("GRANT UPDATE ({}) ON {} TO {}")
            .format(sql.Identifier(column), sql.Identifier(table), sql.Identifier(role))
            .as_string()
        )
    report, code = run_checks(engine.url, "policies")
    assert code == 1 and report["checks"][-1]["name"] == "policies"
    app = create_app(production_settings(), engine=engine, clock=runtime["clock"])
    with pytest.raises(RuntimeError, match="permissions are not ready"):
        with TestClient(app):
            pytest.fail("Unsafe policy history grants must prevent production startup")


def test_restricted_runtime_can_append_both_policy_histories(runtime, runtime_login):
    from test_review_policy import confirmation

    engine, _ = runtime_login
    settings = production_settings()
    app = create_app(settings, engine=engine, clock=runtime["clock"])
    with TestClient(app, base_url="https://demo.example") as client:
        login = client.post(
            "/api/auth/login",
            json={"username": "admin", "password": PASSWORD},
            headers={"Origin": "https://demo.example"},
        )
        assert login.status_code == 200
        headers = {
            "Origin": "https://demo.example",
            "X-CSRF-Token": client.cookies[settings.csrf_cookie],
        }
        review = client.put("/api/review-policy/confirmation", json=confirmation(), headers=headers)
        assert review.status_code == 200, review.text
        for version, days in enumerate([3, 5]):
            late = client.put(
                "/api/late-payment-policy",
                headers=headers,
                json={
                    "expected_version": version,
                    "follow_up_after_days": days,
                    "reason": "Synthetic runtime policy change",
                },
            )
            assert late.status_code == 200, late.text
        assert len(client.get("/api/late-payment-policy/history").json()) == 2
        # Exercise the new immutable preview/publication tables through the real login.
        from test_policy_publication import PS, ROOT

        frozen = client.post(
            f"{ROOT}/drafts/{uuid4()}/preview",
            headers=headers,
            json={
                "expected_draft_version": 0,
                "expected_policy_version": 0,
                "values": PS,
                "reason": "Synthetic restricted-runtime policy publication",
            },
        )
        assert frozen.status_code == 201, frozen.text
        row = frozen.json()
        published = client.post(
            f"{ROOT}/previews/{row['id']}/publish",
            headers=headers,
            json={
                "submission_id": str(uuid4()),
                "preview_sha256": row["preview_sha256"],
                "confirmed": True,
            },
        )
        assert published.status_code == 200, published.text
        assert client.get(ROOT).json()["effective_versions"]["ps_code"] == 1


def test_restricted_production_login_supports_case_account_and_audit_transactions(
    runtime, runtime_login
):
    engine, role = runtime_login
    with runtime["factory"]() as db:
        db.add(
            CalculationRuleVersion(
                version="EA-2026-SYNTHETIC",
                ea_rate="200.0000",
                effective_from=date(2026, 1, 1),
                effective_to=date(2026, 12, 31),
                business_validation_status="demonstrator",
                created_at=datetime(2026, 1, 1, tzinfo=UTC),
            )
        )
        db.commit()
    report, code = run_checks(engine.url)
    assert code == 0 and report["status"] == "passed"
    assert report["database"]["role"] == report["database"]["login_role"] == role
    settings = production_settings()
    app = create_app(settings, engine=engine, clock=runtime["clock"])
    with (
        TestClient(app, base_url="https://demo.example") as first,
        TestClient(app, base_url="https://demo.example") as colleague,
        TestClient(app, base_url="https://demo.example") as admin,
    ):
        for client, name in [(first, "ops-a"), (colleague, "ops-b"), (admin, "admin")]:
            response = client.post(
                "/api/auth/login",
                json={"username": name, "password": PASSWORD},
                headers={"Origin": "https://demo.example"},
            )
            assert response.status_code == 200
            assert all("Secure" in header for header in response.headers.get_list("set-cookie"))

        def headers(client):
            return {
                "Origin": "https://demo.example",
                "X-CSRF-Token": client.cookies[settings.csrf_cookie],
            }

        response = first.post(
            "/api/cases",
            json={
                **VALID,
                "approved_hours": "20.00",
                "agreed_rate": "300.00",
                "work_start_date": "2026-02-01",
                "work_end_date": "2026-02-28",
            },
            headers={**headers(first), "Idempotency-Key": str(uuid4())},
        )
        assert response.status_code == 201
        case = response.json()
        assert colleague.get(f"/api/cases/{case['id']}").json() == case
        calculation = first.post(
            f"/api/cases/{case['id']}/calculations",
            json={"expected_version": case["version"]},
            headers=headers(first),
        )
        assert calculation.status_code == 201
        assert calculation.json()["amounts"]["above_ea"] == "2000.00"
        assert colleague.get(f"/api/cases/{case['id']}/calculations").status_code == 200
        imported = first.post(
            "/api/actual-payment-imports",
            json={
                "source_name": "synthetic-runtime-test",
                "source_reference": "runtime-cycle-001",
                "source_kind": "synthetic",
                "amount_basis": "above_ea_supplement",
                "currency": "AUD",
                "period_start": "2026-10-01",
                "period_end": "2026-10-31",
                "cutoff_at": "2026-10-31T23:59:59Z",
                "coverage_status": "complete",
                "rows": [
                    {
                        "external_row_id": "runtime-row-001",
                        "payment_reference": case["payment_id"],
                        "payment_reference_type": "internal_payment_id",
                        "amount": "2000.00",
                        "currency": "AUD",
                    }
                ],
            },
            headers={**headers(first), "Idempotency-Key": "runtime-import-001"},
        )
        assert imported.status_code == 201, imported.text
        payment_id = imported.json()["rows"][0]["actual_payment"]["id"]
        allocation = first.get(f"/api/actual-payments/{payment_id}/allocation")
        assert allocation.status_code == 200, allocation.text
        draft_id = str(uuid4())
        draft = first.put(
            f"/api/actual-payments/{payment_id}/allocation-drafts/{draft_id}",
            json={
                "expected_version": 0,
                "operation_id": str(uuid4()),
                "fields": {
                    "source_token": allocation.json()["source_token"],
                    "allocation_version": allocation.json()["version"],
                    "currency": "AUD",
                    "lines": [
                        {
                            "case_id": case["id"],
                            "amount": "2000.00",
                            "attribution": "Synthetic runtime allocation.",
                        }
                    ],
                    "reason": "Exercise restricted runtime payment workflow.",
                },
            },
            headers=headers(first),
        )
        assert draft.status_code == 200, draft.text
        proposal = first.post(
            f"/api/allocation-drafts/{draft_id}/proposals",
            json={"expected_draft_version": 1, "operation_id": str(uuid4())},
            headers=headers(first),
        )
        assert proposal.status_code == 201, proposal.text
        applied = first.post(
            f"/api/allocation-proposals/{proposal.json()['resource_id']}/apply",
            json={"expected_event_version": 1, "operation_id": str(uuid4())},
            headers=headers(first),
        )
        assert applied.status_code == 200, applied.text
        reconciliation = first.post(
            f"/api/cases/{case['id']}/reconciliation/runs",
            json={
                "expected_case_version": case["version"],
                "calculation_result_id": calculation.json()["id"],
                "expected_currency": "AUD",
                "source_import_id": imported.json()["id"],
                "reason": "Synthetic runtime-role check.",
            },
            headers={**headers(first), "Idempotency-Key": "runtime-reconciliation-001"},
        )
        assert reconciliation.status_code == 201, reconciliation.text
        assert reconciliation.json()["variance"] == "0.00"
        reconciliation_state = first.get(f"/api/cases/{case['id']}/reconciliation")
        assert reconciliation_state.status_code == 200
        investigation = first.post(
            f"/api/cases/{case['id']}/reconciliation/investigations",
            json={
                "submission_id": "runtime-investigation-001",
                "expected_version": 0,
                "run_id": reconciliation.json()["id"],
                "run_version": reconciliation.json()["run_version"],
                "status": "investigating",
                "note": "Synthetic follow-up through the production database role.",
                "evidence_reference": "synthetic-runtime-note-01",
            },
            headers=headers(first),
        )
        assert investigation.status_code == 201, investigation.text
        assert investigation.json()["entries"][0]["submission_id"] == "runtime-investigation-001"
        assert (
            colleague.get(f"/api/cases/{case['id']}/reconciliation").json()["investigation"][
                "version"
            ]
            == 1
        )
        assert admin.get("/api/cases").status_code == 403
        assert colleague.get("/api/accounts").status_code == 403
        blocker = colleague.post(
            f"/api/cases/{case['id']}/blockers",
            json={"description": "Waiting for HR"},
            headers=headers(colleague),
        ).json()
        response = first.patch(
            f"/api/cases/{case['id']}/blockers/{blocker['id']}",
            json={"description": "Waiting for Salaries"},
            headers=headers(first),
        )
        assert response.status_code == 200
        event = colleague.get(f"/api/cases/{case['id']}/history").json()[0]
        assert event["changes"]["blocker_description"] == {
            "old": "Waiting for HR",
            "new": "Waiting for Salaries",
        }
        owner_id = case["owner_user_id"]
        for active, version in [(False, 1), (True, 2)]:
            response = admin.patch(
                f"/api/accounts/{owner_id}/status",
                json={"active": active, "expected_version": version, "reason": "Synthetic review"},
                headers=headers(admin),
            )
            assert response.status_code == 200
            assert colleague.get(f"/api/cases/{case['id']}").json()["owner_active"] is active
            assert first.get("/api/cases").status_code == 401
        assert len(admin.get(f"/api/accounts/{owner_id}/history").json()) == 2
        assert (
            first.post(
                "/api/auth/login",
                json={"username": "ops-a", "password": PASSWORD},
                headers={"Origin": "https://demo.example"},
            ).status_code
            == 200
        )
        assert first.get("/api/cases").status_code == 200
        assert first.get("/health/ready").status_code == 200

    with engine.connect() as connection:
        for statement in [
            "UPDATE audit_events SET reason = 'rewrite'",
            "DELETE FROM audit_events",
            "TRUNCATE audit_events",
            "UPDATE calculation_results SET above_ea = 0",
            "DELETE FROM calculation_results",
            "TRUNCATE calculation_results",
            "UPDATE actual_payments SET amount = '0'",
            "DELETE FROM actual_payments",
            "TRUNCATE actual_payments",
            "UPDATE case_reconciliation_runs SET variance = '0'",
            "DELETE FROM case_reconciliation_runs",
            "TRUNCATE case_reconciliation_runs",
            "INSERT INTO calculation_rule_versions "
            "(id, version, ea_rate, effective_from, effective_to, created_at) "
            "VALUES (9001, 'FORBIDDEN', 1, CURRENT_DATE, CURRENT_DATE, CURRENT_TIMESTAMP)",
            "UPDATE calculation_rule_versions SET ea_rate = 1",
            "DELETE FROM calculation_rule_versions",
            "TRUNCATE calculation_rule_versions",
            "SELECT setval('calculation_rule_versions_id_seq', 1)",
        ]:
            with pytest.raises(DBAPIError):
                connection.execute(text(statement))
            connection.rollback()
