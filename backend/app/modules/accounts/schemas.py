from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator


class AccountStatusRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    active: bool = Field(strict=True)
    expected_version: int = Field(ge=1, strict=True)
    reason: str = Field(min_length=1, max_length=2000)

    @field_validator("reason")
    @classmethod
    def meaningful_reason(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("A reason is required.")
        return value


class AccountOut(BaseModel):
    id: UUID
    username: str
    display_name: str
    active: bool
    version: int
    operations_team_id: UUID | None
    capabilities: list[str]


class CaseOwnerOut(BaseModel):
    id: UUID
    display_name: str
    active: bool
