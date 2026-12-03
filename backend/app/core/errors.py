from typing import Any

from fastapi import Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse


class ApiError(Exception):
    """An error returned to the client as {"error": {...}, "request_id": ...}.

    `fields` maps a request location (for example "body.approved_hours") to a
    message for that field. `details` adds extra members to the error object,
    such as the current case on a version conflict. Callers must never put
    request input or credentials in either.
    """

    def __init__(
        self,
        status: int,
        code: str,
        message: str,
        *,
        fields: dict[str, str] | None = None,
        details: dict[str, Any] | None = None,
    ):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.fields = fields
        self.details = details


async def api_error_handler(request: Request, error: ApiError) -> JSONResponse:
    body: dict[str, Any] = dict(error.details or {})
    body["code"] = error.code
    body["message"] = error.message
    if error.fields:
        body["fields"] = error.fields
    return JSONResponse(
        status_code=error.status,
        content={"error": body, "request_id": request.state.request_id},
    )


FALLBACK_MESSAGE = "Invalid value"

# Messages are chosen by error type and filled only with limits declared in the
# schema. The submitted value is never used, so credentials cannot be reflected.
_SAFE_MESSAGES = {
    "missing": "This field is required.",
    "extra_forbidden": "This field is not accepted.",
    "string_type": "Enter text.",
    "string_too_short": "Enter at least {min_length} character(s).",
    "string_too_long": "Enter at most {max_length} character(s).",
    "int_type": "Enter a whole number.",
    "int_parsing": "Enter a whole number.",
    "bool_type": "Enter true or false.",
    "bool_parsing": "Enter true or false.",
    "decimal_type": "Enter a number.",
    "decimal_parsing": "Enter a number.",
    "finite_number": "Enter a number.",
    "decimal_max_digits": "Enter at most {max_digits} digits in total.",
    "decimal_max_places": "Enter at most {decimal_places} decimal place(s).",
    "decimal_whole_digits": "Enter at most {whole_digits} digit(s) before the decimal point.",
    "greater_than_equal": "Enter a value of {ge} or more.",
    "less_than_equal": "Enter a value of {le} or less.",
    "date_type": "Enter a date as YYYY-MM-DD.",
    "date_parsing": "Enter a date as YYYY-MM-DD.",
    "date_from_datetime_parsing": "Enter a date as YYYY-MM-DD.",
    "date_from_datetime_inexact": "Enter a date as YYYY-MM-DD.",
    "uuid_type": "Enter a valid identifier.",
    "uuid_parsing": "Enter a valid identifier.",
    "enum": "Choose one of the allowed values.",
    "literal_error": "Choose one of the allowed values.",
}
_LIMIT_KEYS = (
    "min_length",
    "max_length",
    "max_digits",
    "decimal_places",
    "whole_digits",
    "ge",
    "le",
)


def _safe_message(item: dict[str, Any]) -> str:
    template = _SAFE_MESSAGES.get(item.get("type", ""))
    if template is None:
        return FALLBACK_MESSAGE
    context = item.get("ctx") or {}
    limits = {key: context[key] for key in _LIMIT_KEYS if key in context}
    try:
        return template.format(**limits)
    except (KeyError, IndexError):
        return FALLBACK_MESSAGE


async def validation_error_handler(request: Request, error: RequestValidationError) -> JSONResponse:
    # FastAPI's default errors include input values. Never reflect credentials in an error body.
    fields = {
        ".".join(str(part) for part in item["loc"]): _safe_message(item) for item in error.errors()
    }
    return JSONResponse(
        status_code=422,
        content={
            "error": {
                "code": "VALIDATION_ERROR",
                "message": "Check the request fields.",
                "fields": fields,
            },
            "request_id": request.state.request_id,
        },
    )
