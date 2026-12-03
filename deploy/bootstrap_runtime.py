"""Provision the dedicated non-owner login using the one-off migration connection."""

import os
import re

from app.core.config import Settings
from app.preflight_permissions import run_checks
from app.runtime_provisioning import apply_runtime_grants
from psycopg import sql
from sqlalchemy import create_engine, text
from sqlalchemy.exc import SQLAlchemyError


def main():
    password = os.environ["DONUT_RUNTIME_DB_PASSWORD"]
    if not re.fullmatch(r"[0-9a-f]{64}", password):
        raise ValueError("Runtime password must be generated locally")
    owner = create_engine(
        Settings().database_url.get_secret_value(), hide_parameters=True
    )
    role = "donut_runtime"
    try:
        with owner.begin() as connection:
            exists = connection.scalar(
                text("SELECT 1 FROM pg_roles WHERE rolname = :role"), {"role": role}
            )
            operation = "ALTER" if exists else "CREATE"
            connection.exec_driver_sql(
                sql.SQL(operation + " ROLE {} LOGIN PASSWORD {}")
                .format(sql.Identifier(role), sql.Literal(password))
                .as_string()
            )
            apply_runtime_grants(connection, role)
        runtime_url = owner.url.set(username=role, password=password)
        report, code = run_checks(runtime_url)
        if code or report["status"] != "passed":
            raise RuntimeError(
                "Provisioned runtime role failed production permission checks"
            )
    finally:
        owner.dispose()
    print("Dedicated runtime login passed production permission checks")


if __name__ == "__main__":
    try:
        main()
    except (SQLAlchemyError, KeyError, ValueError, RuntimeError, OSError):
        # Driver diagnostics may contain a password literal; keep them off CI logs.
        raise SystemExit(
            "Runtime provisioning failed; inspect privately on T14s"
        ) from None
