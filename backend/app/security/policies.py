from uuid import UUID

from app.core.errors import ApiError
from app.security.principal import Principal


def require_capability(principal: Principal, capability: str) -> None:
    if capability not in principal.capabilities:
        raise ApiError(403, "FORBIDDEN", "You do not have access to this operation.")


def require_operations(principal: Principal) -> UUID:
    require_capability(principal, "operations")
    if principal.operations_team_id is None:
        raise ApiError(403, "FORBIDDEN", "Operations team access is required.")
    return principal.operations_team_id


def require_case_team(principal: Principal, operations_team_id: UUID) -> None:
    # Ownership is intentionally not part of this policy: colleagues share their team's cases.
    if require_operations(principal) != operations_team_id:
        raise ApiError(404, "NOT_FOUND", "The requested case was not found.")


def require_deprecated_case_view(principal: Principal, operations_team_id: UUID) -> None:
    """Shared read policy for 03/05: same-team Operations + Case Supervisor.

    Read policy only. Supervisor deprecation is separately checked by the mutation service;
    restoration remains unsupported.
    Apply to Deprecated lists, detail, evidence and audit routes in the Case-core change.
    """
    require_case_team(principal, operations_team_id)
    require_capability(principal, "case_supervisor")
