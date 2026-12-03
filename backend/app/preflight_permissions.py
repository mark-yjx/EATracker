"""Read-only audit permission checks using the application's PostgreSQL runtime login."""

import argparse
import json
import os
from collections.abc import Sequence

from sqlalchemy import Connection, create_engine, text
from sqlalchemy.engine import URL, make_url
from sqlalchemy.exc import SQLAlchemyError

from app.modules.audit.permissions import verify_history_writer
from app.modules.calculations.permissions import verify_calculation_runtime
from app.modules.payments.permissions import verify_payment_runtime
from app.modules.policy_evidence.permissions import verify_evidence_runtime
from app.modules.review_policy.permissions import verify_policy_runtime


def check_runtime_connection(
    connection: Connection, scope: str = "all"
) -> tuple[dict[str, object], int]:
    """Inspect a fresh runtime connection without granting privileges or writing data."""
    checks: list[dict[str, str]] = []
    report: dict[str, object] = {"status": "failed", "checks": checks}
    if connection.dialect.name != "postgresql":
        checks.append({"name": "runtime_identity", "status": "failed"})
        return report, 1
    connection.execute(text("SET TRANSACTION READ ONLY"))
    connection.execute(text("SET LOCAL statement_timeout = '5s'"))
    connection.execute(text("SET LOCAL lock_timeout = '1s'"))
    identity = (
        connection.execute(
            text(
                "SELECT current_database() AS database, current_user AS role, "
                "session_user AS login_role, current_schema() AS schema"
            )
        )
        .mappings()
        .one()
    )
    report["database"] = dict(identity)
    if identity["role"] != identity["login_role"]:
        checks.append(
            {
                "name": "runtime_identity",
                "status": "failed",
                "detail": "Connect directly as the runtime login; do not switch roles.",
            }
        )
        return report, 1
    checks.append({"name": "runtime_identity", "status": "passed"})
    if scope in {"all", "audit"}:
        try:
            verify_history_writer(connection)
        except ValueError:
            checks.append(
                {
                    "name": "audit",
                    "status": "failed",
                    "detail": "Requires audit_events and a non-owner role with SELECT/INSERT only.",
                }
            )
            return report, 1
        checks.append({"name": "audit", "status": "passed"})
    if scope in {"all", "calculations"}:
        try:
            verify_calculation_runtime(connection)
        except ValueError:
            checks.append(
                {
                    "name": "calculations",
                    "status": "failed",
                    "detail": "Requires read-only rules and append-only calculation results.",
                }
            )
            return report, 1
        checks.append({"name": "calculations", "status": "passed"})
    if scope in {"all", "payments"}:
        try:
            verify_payment_runtime(connection)
        except ValueError:
            checks.append(
                {
                    "name": "payments",
                    "status": "failed",
                    "detail": "Requires non-owner SELECT/INSERT-only access to payment evidence.",
                }
            )
            return report, 1
        checks.append({"name": "payments", "status": "passed"})
    if scope in {"all", "policies"}:
        try:
            verify_policy_runtime(connection)
        except ValueError:
            checks.append(
                {
                    "name": "policies",
                    "status": "failed",
                    "detail": "Requires non-owner SELECT/INSERT-only access to policy histories.",
                }
            )
            return report, 1
        checks.append({"name": "policies", "status": "passed"})
    if scope in {"all", "evidence"}:
        try:
            verify_evidence_runtime(connection)
        except ValueError:
            checks.append(
                {
                    "name": "evidence",
                    "status": "failed",
                    "detail": "Requires append-only access to policy evidence and bulletins.",
                }
            )
            return report, 1
        checks.append({"name": "evidence", "status": "passed"})
    report["status"] = "passed"
    return report, 0


def run_checks(url: URL, scope: str = "all") -> tuple[dict[str, object], int]:
    engine = None
    try:
        engine = create_engine(
            url, hide_parameters=True, connect_args={"connect_timeout": 5}, echo=False
        )
        with engine.connect() as connection:
            # Roll back on context exit, including success. No grants or data writes.
            return check_runtime_connection(connection, scope)
    except (SQLAlchemyError, OSError, ValueError):
        return {
            "status": "error",
            "checks": [],
            "error": "Database connection or catalog check failed; verify runtime configuration.",
        }, 2
    finally:
        if engine is not None:
            engine.dispose()


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--scope",
        choices=("all", "audit", "calculations", "payments", "policies", "evidence"),
        default="all",
    )
    args = parser.parse_args(argv)
    # No development fallback, CLI DSN, or implicit .env loading.
    raw_url = os.environ.get("DONUT_DATABASE_URL")
    try:
        if not raw_url:
            raise ValueError
        url = make_url(raw_url)
        if url.drivername != "postgresql+psycopg":
            raise ValueError
    except (ValueError, SQLAlchemyError):
        report: dict[str, object] = {
            "status": "error",
            "checks": [],
            "error": "Set DONUT_DATABASE_URL explicitly to the PostgreSQL+psycopg runtime URL.",
        }
        exit_code = 2
    else:
        report, exit_code = run_checks(url, args.scope)
    report["scope"] = args.scope
    print(json.dumps(report, indent=2, sort_keys=True))
    return exit_code


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
