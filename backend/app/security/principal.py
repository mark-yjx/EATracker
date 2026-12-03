from dataclasses import dataclass
from uuid import UUID


@dataclass(frozen=True, slots=True)
class Principal:
    user_id: UUID
    operations_team_id: UUID | None
    capabilities: frozenset[str]
