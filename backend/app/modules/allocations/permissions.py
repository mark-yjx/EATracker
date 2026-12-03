from collections.abc import Iterable
from uuid import UUID

from app.core.errors import ApiError
from app.security.policies import require_capability, require_case_team
from app.security.principal import Principal


def require_independent_reviewer(
    principal: Principal,
    team_id: UUID,
    *,
    submitter_id: UUID,
    material_editor_ids: Iterable[UUID],
) -> None:
    require_case_team(principal, team_id)
    require_capability(principal, "case_supervisor")
    if principal.user_id in {submitter_id, *material_editor_ids}:
        raise ApiError(
            403,
            "ALLOCATION_SELF_REVIEW_FORBIDDEN",
            "The submitter and material editors cannot review this proposal version.",
        )
