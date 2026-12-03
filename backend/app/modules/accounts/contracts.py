from dataclasses import dataclass
from typing import Protocol
from uuid import UUID


@dataclass(frozen=True, slots=True)
class AccountAccess:
    user_id: UUID
    username: str
    display_name: str
    active: bool
    operations_team_id: UUID | None
    capabilities: frozenset[str]


@dataclass(frozen=True, slots=True, repr=False)
class AccountCredentials:
    user_id: UUID
    password_hash: str
    active: bool


class CredentialAccounts(Protocol):
    def find_credentials(self, username: str) -> AccountCredentials | None: ...
    def replace_password_hash(self, user_id: UUID, password_hash: str) -> None: ...
