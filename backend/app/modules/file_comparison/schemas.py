from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

FieldName = Literal[
    "payment_id",
    "reference",
    "employee_id",
    "name",
    "program",
    "ps_code",
    "chartfield",
    "amount",
    "currency",
    "amount_basis",
    "period_start",
    "period_end",
]
Text = Annotated[str, Field(max_length=500)]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Upload(StrictModel):
    file_name: str = Field(min_length=1, max_length=255)
    file_format: Literal["csv", "xlsx", "pdf"]
    content_base64: str = Field(min_length=1, max_length=1_500_000)


class SourceRow(StrictModel):
    id: str
    location: str
    cells: list[str]
    issues: list[str] = Field(default_factory=list)


class Table(StrictModel):
    name: str
    headers: list[str]
    suggested_mapping: dict[FieldName, int]
    rows: list[SourceRow]


class Inspection(StrictModel):
    file_name: str
    sha256: str
    tables: list[Table]
    warnings: list[str]
    page_text: list[str] = Field(default_factory=list)


class ReviewedRow(StrictModel):
    id: str = Field(min_length=1, max_length=100)
    location: str = Field(min_length=1, max_length=200)
    values: dict[FieldName, Text] = Field(max_length=12)
    amount_scope: Literal["payment", "summary", "unconfirmed"] = "unconfirmed"


class ReviewedFile(StrictModel):
    file_name: str = Field(min_length=1, max_length=255)
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    reviewed: Literal[True]
    rows: list[ReviewedRow] = Field(min_length=1, max_length=500)


class ManualGroup(StrictModel):
    expected_ids: list[str] = Field(min_length=1, max_length=500)
    actual_ids: list[str] = Field(min_length=1, max_length=500)
    reason: str = Field(min_length=1, max_length=1000)


class Compare(StrictModel):
    expected: ReviewedFile | Annotated[list[ReviewedFile], Field(min_length=1, max_length=5)]
    actual: ReviewedFile | Annotated[list[ReviewedFile], Field(min_length=1, max_length=5)]
    match_fields: list[Literal["payment_id", "reference"]] = Field(max_length=2)
    match_mode: Literal["all", "any_unique"] = "all"
    manual_groups: list[ManualGroup] = Field(default_factory=list, max_length=500)

    @field_validator("expected", "actual")
    @classmethod
    def bounded_sources(cls, value):
        if isinstance(value, list):
            if sum(len(source.rows) for source in value) > 500:
                raise ValueError("Use at most 500 included rows across the files on each side.")
            if len({source.sha256 for source in value}) != len(value):
                raise ValueError("The same source file cannot be included twice on one side.")
        return value


class ComparisonRow(StrictModel):
    id: str
    status: Literal[
        "matched", "difference", "needs_review", "ambiguous", "missing_actual", "unexpected_actual"
    ]
    expected_ids: list[str]
    actual_ids: list[str]
    expected_amount: str | None
    actual_amount: str | None
    difference: str | None
    currency: str | None
    reasons: list[str]
    fields: dict[str, dict[str, list[str]]]
    method: str
    reason: str = ""


class Comparison(StrictModel):
    rows: list[ComparisonRow]
    summary: dict[str, int]
    expected_count: int
    actual_count: int
