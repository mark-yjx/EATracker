"""Exact identifier matching and exact decimal comparison of explicitly reviewed files.

No Case lookup, payment insertion, allocation, or lifecycle transition occurs here.
Every input row appears exactly once. Duplicate keys never get arbitrarily paired.
"""

import re
from collections import defaultdict
from decimal import Decimal

from app.core.errors import ApiError
from app.modules.file_comparison.schemas import (
    Compare,
    Comparison,
    ComparisonRow,
    FieldName,
    ReviewedFile,
    ReviewedRow,
)

LABELS: dict[FieldName, str] = {
    "payment_id": "Payment ID",
    "reference": "Payment reference",
    "employee_id": "Employee ID",
    "name": "Name",
    "program": "Program",
    "ps_code": "PS Code",
    "chartfield": "Chartfield",
    "currency": "Currency",
    "amount_basis": "Amount basis",
    "period_start": "Period start",
    "period_end": "Period end",
}
# Attribution and amount comparability must be known on both sides before a match.
REQUIRED_FIELDS = frozenset({"ps_code", "chartfield", "currency", "amount_basis"})


def invalid(message: str) -> ApiError:
    return ApiError(422, "FILE_COMPARISON_INVALID", message)


def amount(value: str) -> Decimal | None:
    value = value.strip()
    # A currency symbol does not establish a currency. That is a separate checked field.
    value = value.removeprefix("$").strip()
    if value.startswith("(") and value.endswith(")"):
        value = "-" + value[1:-1]
    if not re.fullmatch(r"[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?", value):
        return None
    number = Decimal(value.replace(",", ""))
    return number if abs(number) < Decimal("10000000000") else None


def _sum(rows: list[ReviewedRow]) -> str | None:
    values = [amount(row.values.get("amount", "")) for row in rows]
    if not rows or any(value is None for value in values):
        return None
    return format(sum((v for v in values if v is not None), Decimal(0)), ".2f")


def _actual_scope_findings(rows: list[ReviewedRow]) -> list[str]:
    scopes = {row.amount_scope for row in rows}
    findings = []
    if "summary" in scopes:
        findings.append(
            "The actual source includes a summary total. Supply individual payment rows."
        )
    if "unconfirmed" in scopes:
        findings.append("Confirm that the actual amount belongs to an individual payment.")
    return findings


def _basis(value: str) -> str:
    normalized = "_".join(value.lower().split())
    return "above_ea" if normalized == "above_ea_supplement" else normalized


def _pair(
    expected: list[ReviewedRow], actual: list[ReviewedRow], method: str, reason: str = ""
) -> ComparisonRow:
    reasons = _actual_scope_findings(actual)
    ea, aa = _sum(expected), _sum(actual)
    payment_amount = None if reasons else aa
    fields: dict[str, dict[str, list[str]]] = {}
    missing = bool(reasons)
    conflict = False
    for field, label in LABELS.items():
        left = sorted({r.values.get(field, "").strip() for r in expected})
        right = sorted({r.values.get(field, "").strip() for r in actual})
        if left == [""] and right == [""] and field not in REQUIRED_FIELDS:
            continue
        fields[field] = {"expected": left, "actual": right}
        if field not in REQUIRED_FIELDS and (left == [""] or right == [""]):
            # Sources export different columns (CView has names, Payroll may not).
            # A descriptive column absent from one whole side is shown, not a gap.
            continue
        if "" in left or "" in right:
            missing = True
            reasons.append(f"{label} is missing on one or both sides.")
        elif (
            {_basis(value) for value in left} != {_basis(value) for value in right}
            if field == "amount_basis"
            else left != right
        ):
            conflict = True
            reasons.append(
                f"{label} differs: expected {', '.join(left)}; actual {', '.join(right)}."
            )
    currency_values = fields["currency"]
    currencies = currency_values["expected"]
    currency = (
        currencies[0]
        if len(currencies) == 1
        and re.fullmatch(r"[A-Z]{3}", currencies[0])
        and currencies == currency_values["actual"]
        else None
    )
    if currency is None:
        missing = True
        reasons.append(
            "Choose the same single currency (three-letter code) before comparing totals."
        )
    bases = fields["amount_basis"]
    basis_values = {_basis(value) for side in bases.values() for value in side}
    comparable_basis = len(basis_values) == 1 and basis_values <= {
        "above_ea",
        "base_ea",
        "total_pay",
    }
    if not comparable_basis:
        missing = True
        reasons.append(
            "Choose a single verified amount basis shared by the expected and actual rows."
        )
    delta = (
        format(Decimal(payment_amount) - Decimal(ea), ".2f")
        if ea is not None and payment_amount is not None and currency and comparable_basis
        else None
    )
    if ea is None or aa is None:
        missing = True
        reasons.append(
            "Amount is missing or invalid; enter exact decimals with at most two decimal places."
        )
    if delta is not None and Decimal(delta) != 0:
        conflict = True
        direction = "more" if Decimal(delta) > 0 else "less"
        reasons.append(f"Actual is {abs(Decimal(delta)):.2f} {currency} {direction} than expected.")
    # A manual group checks totals; it cannot establish each row's split/attribution.
    if len(expected) != 1 or len(actual) != 1:
        missing = True
        reasons.append(
            "Grouped totals only; confirm instalments or the split between individual obligations."
        )
    status = "difference" if conflict else "needs_review" if missing else "matched"
    if not reasons:
        reasons.append("Reviewed fields and exact amounts agree.")
    return ComparisonRow(
        id="",
        status=status,
        expected_ids=[r.id for r in expected],
        actual_ids=[r.id for r in actual],
        expected_amount=ea,
        actual_amount=payment_amount,
        difference=delta,
        currency=currency,
        reasons=reasons,
        fields=fields,
        method=method,
        reason=reason,
    )


def source_rows(source: ReviewedFile | list[ReviewedFile]) -> list[ReviewedRow]:
    if isinstance(source, ReviewedFile):
        return source.rows
    return [
        row.model_copy(update={"id": f"f{index}:{row.id}"})
        for index, file in enumerate(source)
        for row in file.rows
    ]


def compare(data: Compare) -> Comparison:
    sources = (source_rows(data.expected), source_rows(data.actual))
    indexes = [{row.id: row for row in rows} for rows in sources]
    if any(len(index) != len(rows) for index, rows in zip(indexes, sources, strict=True)):
        raise invalid("Each source row must have a unique ID.")
    if len(set(data.match_fields)) != len(data.match_fields):
        raise invalid("Choose each matching field once.")
    used: list[set[str]] = [set(), set()]
    results: list[ComparisonRow] = []
    for group in data.manual_groups:
        if not group.reason.strip():
            raise invalid("Explain why the selected rows belong together.")
        sides = [group.expected_ids, group.actual_ids]
        for side, ids in enumerate(sides):
            if (
                len(set(ids)) != len(ids)
                or set(ids) - indexes[side].keys()
                or used[side].intersection(ids)
            ):
                raise invalid(
                    "A row can belong to only one manual group, and must exist in its file."
                )
            used[side].update(ids)
        results.append(
            _pair(
                [indexes[0][i] for i in sides[0]],
                [indexes[1][i] for i in sides[1]],
                "manual",
                group.reason.strip(),
            )
        )

    def keys(row: ReviewedRow) -> list[tuple[str, ...]]:
        values = tuple(row.values.get(field, "").strip() for field in data.match_fields)
        if data.match_mode == "any_unique":
            return [
                (field, value)
                for field, value in zip(data.match_fields, values, strict=True)
                if value
            ]
        return [values] if values and all(values) else []

    def identifiers_disagree(left: ReviewedRow, right: ReviewedRow) -> bool:
        for field in data.match_fields:
            a = left.values.get(field, "").strip()
            b = right.values.get(field, "").strip()
            if a and b and a != b:
                return True
        return False

    # Index original rows, including manual groups. Resolving one duplicate must
    # never make the remaining duplicate look like a uniquely identified payment.
    buckets: list[dict[tuple[str, ...], list[ReviewedRow]]] = [defaultdict(list), defaultdict(list)]
    for side, rows in enumerate(sources):
        for row in rows:
            for key in keys(row):
                buckets[side][key].append(row)

    ambiguous_ids: list[set[str]] = [set(), set()]
    partners: list[dict[str, str]] = [{}, {}]
    for side, rows in enumerate(sources):
        for row in rows:
            row_keys = keys(row)
            if any(len(bucket[key]) > 1 for key in row_keys for bucket in buckets):
                ambiguous_ids[side].add(row.id)
            candidates = {other.id for key in row_keys for other in buckets[1 - side][key]}
            if len(candidates) == 1:
                partners[side][row.id] = candidates.pop()
            elif candidates:
                ambiguous_ids[side].add(row.id)

    for row in sources[0]:
        other_id = partners[0].get(row.id)
        if other_id is None:
            continue
        other = indexes[1][other_id]
        if (
            partners[1].get(other_id) != row.id
            or row.id in ambiguous_ids[0]
            or other_id in ambiguous_ids[1]
            or (data.match_mode == "any_unique" and identifiers_disagree(row, other))
        ):
            ambiguous_ids[0].add(row.id)
            ambiguous_ids[1].add(other_id)
            continue
        if row.id not in used[0] and other_id not in used[1]:
            results.append(_pair([row], [other], "identifier"))
            used[0].add(row.id)
            used[1].add(other_id)

    for side, rows in enumerate(sources):
        for row in rows:
            if row.id in used[side]:
                continue
            other_id = partners[side].get(row.id)
            ambiguous = row.id in ambiguous_ids[side] or other_id in ambiguous_ids[1 - side]
            status = (
                "ambiguous" if ambiguous else "missing_actual" if side == 0 else "unexpected_actual"
            )
            explanation = (
                "Repeated or conflicting identifiers; check the references before pairing."
                if ambiguous
                else "No unique counterpart. Review the matching fields or pair rows manually."
            )
            results.append(
                ComparisonRow(
                    id="",
                    status=status,
                    expected_ids=[row.id] if side == 0 else [],
                    actual_ids=[row.id] if side == 1 else [],
                    expected_amount=_sum([row]) if side == 0 else None,
                    actual_amount=_sum([row])
                    if side == 1 and row.amount_scope == "payment"
                    else None,
                    difference=None,
                    currency=row.values.get("currency") or None,
                    reasons=[explanation, *(_actual_scope_findings([row]) if side == 1 else [])],
                    fields={},
                    method="unpaired",
                )
            )
    order = {
        "difference": 0,
        "ambiguous": 1,
        "missing_actual": 2,
        "unexpected_actual": 3,
        "needs_review": 4,
        "matched": 5,
    }
    results.sort(key=lambda row: order[row.status])
    summary = dict.fromkeys(order, 0)
    for index, result in enumerate(results):
        result.id = f"comparison-{index + 1}"
        summary[result.status] += 1
    return Comparison(
        rows=results,
        summary=summary,
        expected_count=len(sources[0]),
        actual_count=len(sources[1]),
    )
