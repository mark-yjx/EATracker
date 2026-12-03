"""Deployment-controlled retirement of the old immediate policy writes."""

from app.core.errors import ApiError


def require_legacy_write_allowed(publication_required: bool) -> None:
    if publication_required:
        raise ApiError(
            409,
            "POLICY_PREVIEW_REQUIRED",
            "Review the change in Settings & Policies and confirm its preview before publishing.",
            details={"settings_path": "/api/settings/policies"},
        )
