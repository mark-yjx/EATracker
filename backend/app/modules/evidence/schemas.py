from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, field_serializer

from app.core.deadlines import utc_string


class EvidenceOut(BaseModel):
    id: UUID
    case_id: int
    version: int
    filename: str
    media_type: str
    size_bytes: int
    sha256: str
    uploaded_by_user_id: UUID
    uploaded_by_name: str
    uploaded_at: datetime

    @field_serializer("uploaded_at")
    def time(self, value):
        return utc_string(value)
