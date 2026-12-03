from unittest.mock import patch

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.modules.accounts.locking import lock_account_changes


def test_lock_account_changes_sqlite():
    engine = create_engine("sqlite:///:memory:")
    SessionLocal = sessionmaker(engine)
    with SessionLocal() as db:
        lock_account_changes(db)


def test_lock_account_changes_unsupported_dialect():
    engine = create_engine("sqlite:///:memory:")
    SessionLocal = sessionmaker(engine)

    with SessionLocal() as db:
        with patch.object(db.get_bind().dialect, "name", "mysql"):
            with pytest.raises(RuntimeError, match="Account controls require PostgreSQL"):
                lock_account_changes(db)
