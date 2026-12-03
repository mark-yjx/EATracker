from uuid import UUID, uuid4

from sqlalchemy import Boolean, CheckConstraint, ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class OperationsTeam(Base):
    __tablename__ = "operations_teams"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    name: Mapped[str] = mapped_column(String(120), unique=True)


class User(Base):
    __tablename__ = "users"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    username: Mapped[str] = mapped_column(String(120), unique=True)
    display_name: Mapped[str] = mapped_column(String(160))
    password_hash: Mapped[str] = mapped_column(String(255))
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    operations_team_id: Mapped[UUID | None] = mapped_column(ForeignKey("operations_teams.id"))
    version: Mapped[int] = mapped_column(default=1)
    __table_args__ = (CheckConstraint("version >= 1", name="ck_users_version"),)


class UserCapability(Base):
    __tablename__ = "user_capabilities"

    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"), primary_key=True)
    capability: Mapped[str] = mapped_column(String(32), primary_key=True)
    __table_args__ = (
        CheckConstraint(
            "capability IN ('operations', 'account_admin', 'ea_rule_admin', 'case_supervisor', "
            "'case_deprecator')",
            name="ck_user_capabilities_known",
        ),
    )
