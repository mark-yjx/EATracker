"""Short transaction locks shared with payment import; no editor/session locks.

Order: operation ID, source names (sorted), payment IDs (sorted), draft ID,
Case IDs (sorted). Acquire the complete resource set before changing anything.
The caller owns commit/rollback and must not perform network I/O while locked.
"""

from collections.abc import Iterable
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session


def begin_write(db: Session) -> None:
    if db.get_bind().dialect.name == "sqlite":
        connection = db.connection()
        raw = connection.connection.driver_connection
        if raw is not None and not raw.in_transaction:
            connection.exec_driver_sql("BEGIN IMMEDIATE")


def lock_keys(db: Session, keys: Iterable[str]) -> None:
    if db.get_bind().dialect.name == "postgresql":
        for key in sorted(set(keys)):
            db.execute(
                text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"), {"key": key}
            )


def lock_operation(db: Session, team_id: UUID, operation_id: str) -> None:
    begin_write(db)
    lock_keys(db, [f"allocation-operation:{team_id}:{operation_id}"])


def lock_payments(db: Session, team_id: UUID, payments: Iterable[tuple[UUID, str]]) -> None:
    rows = list(payments)
    # Same namespace as payments.service.import_actual_payments. All future source
    # correction writers must take this lock before changing effective evidence.
    lock_keys(db, [f"actual-payment:{team_id}:{name}" for _, name in rows])
    lock_keys(db, [f"allocation-payment:{team_id}:{payment_id}" for payment_id, _ in rows])
