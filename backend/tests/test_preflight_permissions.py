import json
import os
import secrets
import subprocess
import sys
from pathlib import Path
from uuid import uuid4

import pytest
from psycopg import sql
from sqlalchemy import text
from sqlalchemy.exc import OperationalError

from app import preflight_permissions
from app.modules.audit.permissions import verify_history_writer
from app.modules.calculations.permissions import verify_calculation_runtime
from app.modules.payments.permissions import verify_payment_runtime


@pytest.mark.parametrize(
    "url",
    [None, "sqlite:///unused.sqlite", "postgresql://user:secret@example/db", "invalid-secret"],
)
def test_requires_explicit_psycopg_runtime_url(monkeypatch, capsys, url):
    if url is None:
        monkeypatch.delenv("DONUT_DATABASE_URL", raising=False)
    else:
        monkeypatch.setenv("DONUT_DATABASE_URL", url)
    assert preflight_permissions.main([]) == 2
    output = capsys.readouterr().out
    assert json.loads(output)["status"] == "error"
    assert "secret" not in output


def test_connection_failure_is_nonzero_and_does_not_print_driver_secrets(monkeypatch, capsys):
    monkeypatch.setenv("DONUT_DATABASE_URL", "postgresql+psycopg://runtime:secret@example/db")

    def unavailable(*args, **kwargs):
        raise OperationalError("secret SQL", {}, Exception("private-host password=secret"))

    monkeypatch.setattr(preflight_permissions, "create_engine", unavailable)
    assert preflight_permissions.main([]) == 2
    output = capsys.readouterr().out
    assert json.loads(output)["status"] == "error"
    assert "secret" not in output and "private-host" not in output


def test_postgresql_preflight_uses_real_login_and_rejects_bad_grants(engine, monkeypatch, capsys):
    if engine.dialect.name != "postgresql":
        pytest.skip("Runtime login and privilege verification require PostgreSQL.")
    role = "donut_preflight_" + uuid4().hex
    password = secrets.token_urlsafe(32)
    with engine.begin() as connection:
        schema = connection.scalar(text("SELECT current_schema()"))
        connection.exec_driver_sql(
            sql.SQL("CREATE ROLE {} LOGIN PASSWORD {}")
            .format(sql.Identifier(role), sql.Literal(password))
            .as_string()
        )
    try:
        with engine.begin() as connection:
            connection.execute(text(f'GRANT USAGE ON SCHEMA "{schema}" TO "{role}"'))
            for name in (
                "audit-writer-grants.sql",
                "checkpoint-writer-grants.sql",
                "calculation-writer-grants.sql",
                "payment-writer-grants.sql",
                "policy-writer-grants.sql",
                "evidence-writer-grants.sql",
            ):
                template = (Path(__file__).parents[1] / "sql" / name).read_text()
                connection.exec_driver_sql(template.replace(':"runtime_role"', f'"{role}"'))
        runtime_url = engine.url.set(username=role, password=password).update_query_dict(
            {"options": f"-csearch_path={schema}"}
        )
        monkeypatch.setenv("DONUT_DATABASE_URL", runtime_url.render_as_string(hide_password=False))

        def read_only_audit(connection):
            assert connection.scalar(text("SHOW transaction_read_only")) == "on"
            verify_history_writer(connection)

        def read_only_calculations(connection):
            assert connection.scalar(text("SHOW transaction_read_only")) == "on"
            verify_calculation_runtime(connection)

        def read_only_payments(connection):
            assert connection.scalar(text("SHOW transaction_read_only")) == "on"
            verify_payment_runtime(connection)

        monkeypatch.setattr(preflight_permissions, "verify_history_writer", read_only_audit)
        monkeypatch.setattr(
            preflight_permissions, "verify_calculation_runtime", read_only_calculations
        )
        monkeypatch.setattr(preflight_permissions, "verify_payment_runtime", read_only_payments)
        assert preflight_permissions.main([]) == 0
        report = json.loads(capsys.readouterr().out)
        assert report["status"] == "passed"
        assert report["database"]["role"] == report["database"]["login_role"] == role
        assert report["database"]["schema"] == schema
        assert {item["name"] for item in report["checks"]} == {
            "runtime_identity",
            "audit",
            "calculations",
            "payments",
            "policies",
            "evidence",
        }
        completed = subprocess.run(
            [sys.executable, "-m", "app.preflight_permissions"],
            cwd=Path(__file__).parents[1],
            env=os.environ.copy(),
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        assert completed.returncode == 0
        assert json.loads(completed.stdout)["status"] == "passed"
        assert password not in completed.stdout + completed.stderr

        with engine.begin() as connection:
            connection.execute(text(f'GRANT DELETE ON audit_events TO "{role}"'))
        assert preflight_permissions.main(["--scope", "audit"]) == 1
        assert json.loads(capsys.readouterr().out)["checks"][-1]["status"] == "failed"

        for grant in (
            "UPDATE (body) ON policy_evidence_jobs",
            "DELETE ON policy_bulletins",
            "UPDATE (assurance) ON policy_evidence_proofs",
        ):
            with engine.begin() as connection:
                connection.execute(text(f'GRANT {grant} TO "{role}"'))
            assert preflight_permissions.main(["--scope", "evidence"]) == 1
            assert json.loads(capsys.readouterr().out)["checks"][-1]["status"] == "failed"
            with engine.begin() as connection:
                connection.execute(text(f'REVOKE {grant} FROM "{role}"'))
        assert preflight_permissions.main(["--scope", "evidence"]) == 0
        capsys.readouterr()

        with engine.begin() as connection:
            connection.execute(text(f'REVOKE DELETE ON audit_events FROM "{role}"'))
            connection.execute(text(f'GRANT UPDATE (above_ea) ON calculation_results TO "{role}"'))
        assert preflight_permissions.main(["--scope", "calculations"]) == 1
        assert json.loads(capsys.readouterr().out)["checks"][-1]["status"] == "failed"
        with engine.begin() as connection:
            connection.execute(
                text(f'REVOKE UPDATE (above_ea) ON calculation_results FROM "{role}"')
            )
            connection.execute(
                text(f'REVOKE USAGE ON SEQUENCE calculation_rule_versions_id_seq FROM "{role}"')
            )
        assert preflight_permissions.main(["--scope", "calculations"]) == 1
        assert json.loads(capsys.readouterr().out)["checks"][-1]["status"] == "failed"
        with engine.begin() as connection:
            connection.execute(
                text(f'GRANT USAGE ON SEQUENCE calculation_rule_versions_id_seq TO "{role}"')
            )
            connection.execute(text(f'GRANT UPDATE (amount) ON actual_payments TO "{role}"'))
        assert preflight_permissions.main(["--scope", "payments"]) == 1
        assert json.loads(capsys.readouterr().out)["checks"][-1]["status"] == "failed"
        with engine.begin() as connection:
            connection.execute(text(f'REVOKE UPDATE (amount) ON actual_payments FROM "{role}"'))

        # A missing schema/table must not accidentally produce a green result.
        missing_url = runtime_url.update_query_dict({"options": "-csearch_path=pg_catalog"})
        monkeypatch.setenv("DONUT_DATABASE_URL", missing_url.render_as_string(hide_password=False))
        assert preflight_permissions.main([]) == 1
        report = json.loads(capsys.readouterr().out)
        assert [item["status"] for item in report["checks"][1:]] == ["failed"]

        owner_url = engine.url.update_query_dict({"options": f"-csearch_path={schema}"})
        monkeypatch.setenv("DONUT_DATABASE_URL", owner_url.render_as_string(hide_password=False))
        assert preflight_permissions.main([]) == 1
        report = json.loads(capsys.readouterr().out)
        assert [item["status"] for item in report["checks"][1:]] == ["failed"]

        # An owner login must not be made acceptable by switching to a lesser role.
        switched_url = engine.url.update_query_dict(
            {"options": f"-csearch_path={schema} -crole={role}"}
        )
        monkeypatch.setenv("DONUT_DATABASE_URL", switched_url.render_as_string(hide_password=False))
        assert preflight_permissions.main([]) == 1
        assert json.loads(capsys.readouterr().out)["checks"][0]["status"] == "failed"
    finally:
        with engine.begin() as connection:
            connection.execute(text(f'DROP OWNED BY "{role}"'))
            connection.execute(text(f'DROP ROLE "{role}"'))
