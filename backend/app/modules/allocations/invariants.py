from collections.abc import Iterable, Sequence
from decimal import Decimal, InvalidOperation, localcontext

from app.core.errors import ApiError
from app.modules.allocations.contracts import AllocationLine, SourceSnapshot


def total(lines: Iterable[AllocationLine]) -> Decimal:
    with localcontext() as context:
        context.prec = 120
        return sum((line.amount for line in lines), Decimal("0.00"))


def changed_cases(
    before: Iterable[AllocationLine], after: Iterable[AllocationLine]
) -> tuple[int, ...]:
    old = {line.case_id: (line.amount, line.attribution) for line in before}
    new = {line.case_id: (line.amount, line.attribution) for line in after}
    return tuple(sorted(case for case in old.keys() | new.keys() if old.get(case) != new.get(case)))


def require_balance(source: SourceSnapshot, currency: str, lines: Iterable[AllocationLine]) -> None:
    if not source.usable or source.amount is None:
        raise ApiError(
            409,
            "ALLOCATION_SOURCE_UNUSABLE",
            "Resolve the source payment issues before allocation.",
        )
    if source.currency != currency:
        raise ApiError(
            409, "ALLOCATION_CURRENCY_CONFLICT", "Allocation currency differs from source."
        )
    if total(lines) > source.amount:
        raise ApiError(
            409,
            "ALLOCATION_BALANCE_CONFLICT",
            "The complete allocation exceeds the source payment amount.",
        )


ROUTINE_ALLOCATION_REASON = "Allocate retained payment evidence to the selected Cases."


def _entered(line: object) -> tuple[object, object, object]:
    if isinstance(line, dict):
        return line.get("case_id"), line.get("amount"), line.get("attribution")
    return (
        getattr(line, "case_id", None),
        getattr(line, "amount", None),
        getattr(line, "attribution", None),
    )


def is_correction(current_lines: Sequence[AllocationLine], entered_lines: Sequence[object]) -> bool:
    """True when entered lines change or remove a retained effective allocation line."""
    entered = {}
    for line in entered_lines:
        case_id, amount, attribution = _entered(line)
        if isinstance(case_id, int) and not isinstance(case_id, bool):
            entered[case_id] = (amount, attribution)
    try:
        return any(
            line.case_id not in entered
            or Decimal(str(entered[line.case_id][0])) != line.amount
            or entered[line.case_id][1] != line.attribution
            for line in current_lines
        )
    except (InvalidOperation, ValueError):
        return True


def require_correction_reason(
    current_lines: Sequence[AllocationLine], entered_lines: Sequence[object], reason: str
) -> None:
    """A correction needs a person's explanation; the automatic routine note is not one."""
    if is_correction(current_lines, entered_lines) and reason.strip() in {
        "",
        ROUTINE_ALLOCATION_REASON,
    }:
        raise ApiError(
            422,
            "CORRECTION_REASON_REQUIRED",
            "Explain why an existing allocation is being changed or removed.",
        )
