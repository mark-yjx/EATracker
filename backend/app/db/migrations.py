"""Transaction boundaries for SQLite's published batch-table migrations."""

import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager, nullcontext
from typing import cast

from sqlalchemy.engine import Connection


def _check_foreign_keys(connection: Connection) -> None:
    if connection.exec_driver_sql("PRAGMA foreign_key_check").first() is not None:
        raise RuntimeError("SQLite migration would leave invalid foreign-key references.")


def sqlite_migration_checkpoint(connection: Connection) -> None:
    """Validate a completed revision before clearing transient table-rebuild debt."""
    _check_foreign_keys(connection)
    # SQLite can retain deferred violations from DROP/rename even after all
    # references point to the replacement table. Only clear them after checking
    # the actual schema/data, then defer again for the next published revision.
    connection.exec_driver_sql("PRAGMA defer_foreign_keys=OFF")
    connection.exec_driver_sql("PRAGMA defer_foreign_keys=ON")


@contextmanager
def sqlite_migration_transaction(connection: Connection) -> Iterator[None]:
    """Keep DDL atomic without committing a caller-owned transaction.

    Application connections keep foreign_keys enabled. Only the migration
    connection defers validation while Alembic replaces referenced tables.
    A savepoint restores tables, triggers and revision markers on failure, even
    if an embedding caller catches that failure inside its outer transaction.
    """
    with nullcontext() if connection.in_transaction() else connection.begin():
        driver = cast(sqlite3.Connection, connection.connection.driver_connection)
        # sqlite3 legacy mode does not BEGIN for DDL or SAVEPOINT statements.
        if not driver.in_transaction:
            connection.exec_driver_sql("BEGIN")
        if connection.exec_driver_sql("PRAGMA foreign_keys").scalar() != 1:
            raise RuntimeError("SQLite migrations require foreign-key enforcement to be enabled.")
        _check_foreign_keys(connection)
        was_deferred = connection.exec_driver_sql("PRAGMA defer_foreign_keys").scalar()
        try:
            with connection.begin_nested():
                connection.exec_driver_sql("PRAGMA defer_foreign_keys=ON")
                yield
                _check_foreign_keys(connection)
                connection.exec_driver_sql("PRAGMA defer_foreign_keys=OFF")
        finally:
            connection.exec_driver_sql(
                "PRAGMA defer_foreign_keys=ON" if was_deferred else "PRAGMA defer_foreign_keys=OFF"
            )
