"""Read-only port used by import confirmation to include trusted email provenance."""

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.modules.audit.service import Snapshot
from app.modules.email_intake.models import EmailIntakeMessage, EmailIntakePreview


def import_audit_context(db: Session, import_id: UUID, team_id: UUID) -> Snapshot:
    result = db.execute(
        select(EmailIntakePreview, EmailIntakeMessage)
        .join(EmailIntakeMessage, EmailIntakeMessage.id == EmailIntakePreview.message_id)
        .where(
            EmailIntakePreview.import_id == import_id,
            EmailIntakeMessage.operations_team_id == team_id,
        )
    ).first()
    if result is None:
        return {}
    source, message = result
    return {
        "email_intake_id": message.id,
        "email_sha256": message.sha256,
        "email_part_id": source.part_id,
        "email_source_kind": source.source_kind,
    }
