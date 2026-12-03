from uuid import uuid4

from app.modules.accounts.access import AccountReader
from app.modules.accounts.models import User


def test_replace_password_hash(runtime):
    SessionLocal = runtime["factory"]
    with SessionLocal() as db:
        user = User(
            id=uuid4(),
            username="pwd_test_user",
            display_name="QA Test User",
            password_hash="old_hash",
            active=True,
        )
        db.add(user)
        db.commit()
        reader = AccountReader(db)
        reader.replace_password_hash(user.id, "new_fake_hash")
        db.commit()
        db.refresh(user)
        assert user.password_hash == "new_fake_hash"


def test_read_access_with_lock_and_missing_user(runtime):
    SessionLocal = runtime["factory"]
    with SessionLocal() as db:
        reader = AccountReader(db)
        fake_user_id = uuid4()
        result = reader.read_access(fake_user_id, lock=True)
        assert result is None
