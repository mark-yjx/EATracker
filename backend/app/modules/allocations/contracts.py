"""Versioned commands shared by payment services, import adapters and clients.

Amounts use AUD cents for the demonstrator. Unknown currencies require an explicit
precision contract; callers must not round or perform FX conversion here.
"""

import json
from decimal import Decimal
from enum import StrEnum
from typing import Annotated
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, JsonValue, field_validator, model_validator


class ProposalStatus(StrEnum):
    READY = "ready"
    PENDING_REVIEW = "pending_review"
    APPLIED = "applied"
    RETURNED = "returned"
    REJECTED_ISSUE_REMAINS = "rejected_issue_remains"
    REJECTED_ORIGINAL_PRESERVED = "rejected_original_preserved"
    WITHDRAWN = "withdrawn"
    NEEDS_UPDATE = "needs_update"


class ReviewOutcome(StrEnum):
    RETURNED = "returned"
    REJECTED_ISSUE_REMAINS = "rejected_issue_remains"
    REJECTED_ORIGINAL_PRESERVED = "rejected_original_preserved"
    WITHDRAWN = "withdrawn"


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class AllocationLine(Contract):
    case_id: int = Field(gt=0)
    amount: Decimal = Field(gt=0, max_digits=18, decimal_places=2)
    attribution: str = Field(min_length=1, max_length=2000)

    @field_validator("amount", mode="before")
    @classmethod
    def exact_decimal(cls, value):
        if not isinstance(value, (str, Decimal)):
            raise ValueError("Supply an exact decimal string, not a floating-point amount.")
        return value

    @field_validator("attribution")
    @classmethod
    def nonempty_attribution(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Explain the attribution.")
        return value.strip()


class DraftContent(Contract):
    payment_id: UUID
    source_token: str = Field(pattern=r"^[0-9a-f]{64}$")
    allocation_version: int = Field(ge=0)
    currency: str = "AUD"
    lines: tuple[AllocationLine, ...] = Field(max_length=500)
    reason: str = Field(min_length=1, max_length=2000)

    @field_validator("currency")
    @classmethod
    def known_precision(cls, value: str) -> str:
        if value != "AUD":
            raise ValueError("A supported currency precision contract is required.")
        return value

    @field_validator("reason")
    @classmethod
    def nonempty_reason(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Explain the proposed change.")
        return value.strip()

    @model_validator(mode="after")
    def unique_cases(self) -> "DraftContent":
        if len({line.case_id for line in self.lines}) != len(self.lines):
            raise ValueError("Each Case appears once in the complete allocation snapshot.")
        return self


class DraftPayload(Contract):
    """Bounded, unfinished form state. Submission performs strict validation later."""

    payment_id: UUID
    fields: dict[str, JsonValue]

    @field_validator("fields")
    @classmethod
    def bounded_form(cls, value: dict[str, JsonValue]) -> dict[str, JsonValue]:
        if set(value) - {"source_token", "allocation_version", "currency", "lines", "reason"}:
            raise ValueError("Unsupported draft field.")
        if len(json.dumps(value, allow_nan=False).encode()) > 65536:
            raise ValueError("The draft is too large.")
        lines = value.get("lines")
        if isinstance(lines, list) and len(lines) > 500:
            raise ValueError("A draft supports at most 500 rows.")
        return value


class SourceSnapshot(Contract):
    payment_id: UUID
    semantic_token: str
    amount: Decimal | None
    currency: str | None
    amount_basis: str
    usable: bool
    issues: tuple[str, ...]


class AllocationSnapshot(Contract):
    payment_id: UUID
    version: int
    source: SourceSnapshot
    lines: tuple[AllocationLine, ...]
    allocated: Decimal
    remaining: Decimal | None


class OperationResult(Contract):
    operation_id: str
    kind: str
    resource_id: UUID
    version: int
    changed_case_ids: tuple[int, ...] = ()


OperationId = Annotated[str, Field(min_length=1, max_length=100)]
