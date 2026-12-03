from collections.abc import Collection
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.modules.accounts.contracts import AccountAccess, AccountCredentials
from app.modules.accounts.models import User, UserCapability


class AccountReader:
    def __init__(self, db: Session):
        self.db = db

    def find_credentials(self, username: str) -> AccountCredentials | None:
        user = self.db.scalar(select(User).where(User.username == username).with_for_update())
        return AccountCredentials(user.id, user.password_hash, user.active) if user else None

    def replace_password_hash(self, user_id: UUID, password_hash: str) -> None:
        user = self.db.get(User, user_id)
        if user is not None:
            user.password_hash = password_hash

    def read_access(self, user_id: UUID, *, lock: bool = False) -> AccountAccess | None:
        query = select(User).where(User.id == user_id).execution_options(populate_existing=True)
        if lock:
            query = query.with_for_update()
        user = self.db.scalar(query)
        if user is None:
            return None
        capabilities = frozenset(
            self.db.scalars(
                select(UserCapability.capability).where(UserCapability.user_id == user_id)
            )
        )
        return AccountAccess(
            user.id,
            user.username,
            user.display_name,
            user.active,
            user.operations_team_id,
            capabilities,
        )

    def display_names(self, user_ids: Collection[UUID]) -> dict[UUID, str]:
        """Names to show beside user IDs, for example a case owner. Unknown IDs are omitted."""
        if not user_ids:
            return {}
        rows = self.db.execute(select(User.id, User.display_name).where(User.id.in_(user_ids)))
        return {user_id: display_name for user_id, display_name in rows}

    def active_states(self, user_ids: Collection[UUID]) -> dict[UUID, bool]:
        """Minimal current owner status for authorised Case responses; no admin data."""
        if not user_ids:
            return {}
        rows = self.db.execute(select(User.id, User.active).where(User.id.in_(user_ids)))
        return {user_id: active for user_id, active in rows}

    def operations_colleagues(self, team_id: UUID) -> list[tuple[UUID, str]]:
        """Only the names/IDs needed by a same-team handover picker."""
        return list(
            self.db.execute(
                select(User.id, User.display_name)
                .join(UserCapability, UserCapability.user_id == User.id)
                .where(
                    User.operations_team_id == team_id,
                    User.active.is_(True),
                    UserCapability.capability == "operations",
                )
                .order_by(User.display_name, User.id)
            ).tuples()
        )
