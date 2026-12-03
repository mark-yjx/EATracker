from sqlalchemy import text
from sqlalchemy.orm import Session


def lock_account_changes(db: Session) -> None:
    """Acquire before authenticating a multi-account writer or locking any account.

    This serialises account status/admin membership writers and Case transfers.
    Locking each actor first would deadlock when two administrators disable one
    another. The guard is released by commit/rollback, including failed requests.
    Any future administrator capability writer must acquire this same guard.
    Case transfers use it too because they lock both actor and recipient.
    """
    if db.in_transaction():
        raise RuntimeError("Account change guard must be the first database operation.")
    dialect = db.get_bind().dialect.name
    if dialect == "postgresql":
        # Two fixed signed-int keys: DONU namespace / S06 account controls.
        db.execute(text("SELECT pg_advisory_xact_lock(1146048085, 6)"))
    elif dialect == "sqlite":
        # Portable tests use SQLite. Production settings require PostgreSQL.
        db.execute(text("BEGIN IMMEDIATE"))
    else:
        raise RuntimeError("Account controls require PostgreSQL.")
    db.info["account_change_transaction"] = db.get_transaction()


def require_account_change_lock(db: Session) -> None:
    transaction = db.get_transaction()
    if transaction is None or db.info.get("account_change_transaction") is not transaction:
        raise RuntimeError("Account status changes require the account change guard.")
