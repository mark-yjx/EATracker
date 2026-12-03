"""The homepage read reuses policy rows and loaded Cases instead of re-reading per Case."""

from datetime import UTC, datetime

from case_helpers import MINIMAL, create
from sqlalchemy import event

from app.modules.cases.models import LatePaymentPolicy
from app.modules.review_policy.effective import cached_policy_reads, effective_row

POLICY_TABLES = ("late_payment_policies", "ps_code_policy_revisions", "review_policy_revisions")


def _statements(api, engine):
    seen: list[str] = []

    def record(conn, cursor, statement, *args):
        seen.append(statement)

    event.listen(engine, "before_cursor_execute", record)
    try:
        assert api.get("/api/cases/attention?include=all").status_code == 200
    finally:
        event.remove(engine, "before_cursor_execute", record)
    return seen


def test_policy_and_case_reads_do_not_grow_with_the_number_of_cases(ops_a, engine):
    create(ops_a, MINIMAL)
    few = _statements(ops_a, engine)
    for index in range(5):
        create(ops_a, {**MINIMAL, "subject": f"Synthetic case {index}"})
    many = _statements(ops_a, engine)

    def count(statements, table):
        return sum(f"FROM {table}" in statement for statement in statements)

    for table in (*POLICY_TABLES, "cases", "case_blockers"):
        assert count(many, table) == count(few, table), table


def test_policy_cache_is_scoped_to_the_read_and_nested_use_keeps_the_outer_cache(runtime):
    now = datetime(2026, 11, 14, tzinfo=UTC)
    with runtime["factory"]() as db:
        assert "effective_policy_rows" not in db.info
        with cached_policy_reads(db):
            first = effective_row(db, LatePaymentPolicy, now)
            with cached_policy_reads(db):
                assert effective_row(db, LatePaymentPolicy, now) is first
            assert "effective_policy_rows" in db.info
        assert "effective_policy_rows" not in db.info
