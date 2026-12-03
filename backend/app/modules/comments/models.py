"""SQLAlchemy mappings for case comments (EA-12).

A comment row holds the current state. Every text the comment has ever had,
and its withdrawal, is a row in `case_comment_versions`, which is append-only:
the database rejects UPDATE and DELETE on it.
"""

from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base

CREATED, EDITED, WITHDRAWN = "created", "edited", "withdrawn"
# Reactions use names, not raw emoji, so storage and validation stay plain ASCII.
REACTIONS = ("+1", "-1", "laugh", "hooray", "confused", "heart", "rocket", "eyes")


class CaseComment(Base):
    """One comment on a case, written by one Operations colleague."""

    __tablename__ = "case_comments"

    id: Mapped[int] = mapped_column(primary_key=True)
    case_id: Mapped[int] = mapped_column(ForeignKey("cases.id"), index=True)
    author_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    # The current text. It stays on the row after a withdrawal, but the API stops
    # returning it; the earlier text is read through the version history.
    body: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    withdrawn_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # A replacement for a withdrawn comment is a new comment that links back to it.
    replaces_comment_id: Mapped[int | None] = mapped_column(
        ForeignKey("case_comments.id"), unique=True
    )

    # Optimistic locking, as for cases: UPDATE ... WHERE version = <loaded version>.
    version: Mapped[int] = mapped_column(Integer)
    __mapper_args__ = {"version_id_col": version}
    __table_args__ = (CheckConstraint("version >= 1", name="ck_case_comments_version"),)


class CaseCommentVersion(Base):
    """One retained state of a comment: its first text, a correction or the withdrawal."""

    __tablename__ = "case_comment_versions"
    __table_args__ = (
        UniqueConstraint("comment_id", "version", name="uq_case_comment_versions_comment_version"),
        CheckConstraint(
            "kind IN ('created', 'edited', 'withdrawn')", name="ck_case_comment_versions_kind"
        ),
        CheckConstraint(
            "(kind = 'withdrawn') = (body IS NULL)", name="ck_case_comment_versions_body"
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    comment_id: Mapped[int] = mapped_column(ForeignKey("case_comments.id"), index=True)
    version: Mapped[int] = mapped_column(Integer)
    kind: Mapped[str] = mapped_column(String(16))
    body: Mapped[str | None] = mapped_column(Text)  # None for a withdrawal marker
    actor_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class CaseCommentReaction(Base):
    """One colleague's reaction to one comment. Each person can give each reaction once."""

    __tablename__ = "case_comment_reactions"
    __table_args__ = (
        UniqueConstraint(
            "comment_id", "user_id", "reaction", name="uq_case_comment_reactions_once"
        ),
        CheckConstraint(
            "reaction IN ('+1', '-1', 'laugh', 'hooray', 'confused', 'heart', 'rocket', 'eyes')",
            name="ck_case_comment_reactions_reaction",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    comment_id: Mapped[int] = mapped_column(ForeignKey("case_comments.id"), index=True)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    reaction: Mapped[str] = mapped_column(String(16))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
