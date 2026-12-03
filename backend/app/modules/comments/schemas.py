"""Pydantic request and response models for case comments.

Comment text is plain text. The API stores and returns it exactly as typed and
never interprets it as markup; clients must render it as text.
"""

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_serializer, field_validator

from app.modules.cases.schemas import iso_utc

MAX_BODY_LENGTH = 4000


def _clean_body(value: str) -> str:
    # Tabs and line breaks are part of a comment; other control characters are not text.
    if any(ord(ch) < 32 and ch not in "\t\n\r" for ch in value) or "\x7f" in value:
        raise ValueError("control characters are not accepted")
    return value


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class CommentCreate(_StrictModel):
    body: str = Field(min_length=1, max_length=MAX_BODY_LENGTH)
    # Set only when this comment replaces one of the author's own withdrawn comments.
    replaces_comment_id: int | None = None

    _body = field_validator("body")(_clean_body)


class CommentUpdate(_StrictModel):
    """Versioned change by the author: send a corrected `body`, or `withdrawn: true`."""

    expected_version: int
    body: str | None = Field(default=None, min_length=1, max_length=MAX_BODY_LENGTH)
    withdrawn: bool | None = None

    @field_validator("body")
    @classmethod
    def _body(cls, value: str | None) -> str | None:
        return None if value is None else _clean_body(value)


class ReactionOut(BaseModel):
    reaction: str
    count: int
    reacted: bool  # whether the signed-in colleague gave this reaction


class CommentOut(BaseModel):
    id: int
    case_id: int
    body: str | None  # null once the comment is withdrawn
    author_user_id: UUID
    author_display_name: str | None
    created_at: datetime
    updated_at: datetime
    version: int
    is_edited: bool
    is_withdrawn: bool
    withdrawn_at: datetime | None
    replaces_comment_id: int | None
    replaced_by_comment_id: int | None
    reactions: list[ReactionOut] = []

    @field_serializer("created_at", "updated_at", "withdrawn_at")
    def _dt(self, v):
        return iso_utc(v)


class CommentListOut(BaseModel):
    items: list[CommentOut]
    total: int
    limit: int
    offset: int


class CommentVersionOut(BaseModel):
    version: int
    kind: str  # created, edited or withdrawn
    body: str | None  # null for the withdrawal marker
    actor_user_id: UUID
    actor_display_name: str | None
    occurred_at: datetime

    @field_serializer("occurred_at")
    def _dt(self, v):
        return iso_utc(v)
