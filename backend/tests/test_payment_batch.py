"""Batch reconciliation: exceptions first, with reasons (client feedback 13 Nov 2026)."""

from uuid import uuid4

from case_helpers import VALID, create, fetch, patch
from test_actual_payment_imports_api import calculated_case, payload
from test_payment_intake import confirm, csv_bytes, ok, preview
from test_phase3_lifecycle_repairs import processing

HEADER = (
    "Transaction ID,Amount,Currency,Payment Date,Payment Completion,"
    "Internal Payment ID,SOW Reference,Chartfield"
)
TERMS = {
    "approved_hours": "20.00",
    "agreed_rate": "300.00",
    "work_start_date": "2026-02-01",
    "work_end_date": "2026-02-28",
}


def priced(ops, **fields):
    """A Case whose expected Above EA amount is 2000.00 under the test rule."""
    case = create(ops, {**VALID, **TERMS, **fields}).json()
    calculated = ops.post(
        f"/api/cases/{case['id']}/calculations", json={"expected_version": case["version"]}
    )
    assert calculated.status_code == 201, calculated.text
    return case


def deliver(ops, *lines, **context):
    batch = ok(
        preview(
            ops,
            csv_bytes(*lines, header=HEADER),
            currency="AUD",
            coverage_status="complete",
            period_start="2026-02-01",
            period_end="2026-02-28",
            cutoff_at="2026-10-06T00:00:00Z",
            **context,
        )
    )
    return {
        row["external_row_id"]: row["actual_payment_id"]
        for row in ok(confirm(ops, batch), 200)["rows"]
    }


def overview(ops):
    response = ops.get("/api/payment-batch")
    assert response.status_code == 200, response.text
    return response.json()


def scenario(ops, runtime):
    clean, _ = calculated_case(ops, runtime, str(uuid4()))
    clean = processing(ops, clean)
    short = processing(ops, priced(ops))
    unapproved = priced(ops)
    elsewhere = processing(ops, priced(ops, chartfield="CF-OPS-1"))
    unpaid = processing(ops, priced(ops))
    rows = deliver(
        ops,
        f"TX-CLEAN,2000.00,AUD,2026-10-05,final,{clean['payment_id']},SOW-2026-014,",
        f"TX-SHORT,1500.00,AUD,2026-10-05,final,{short['payment_id']},SOW-2026-014,",
        f"TX-EARLY,2000.00,AUD,2026-10-05,final,{unapproved['payment_id']},SOW-2026-014,",
        f"TX-ELSEWHERE,2000.00,AUD,2026-10-05,final,{elsewhere['payment_id']},SOW-2026-014,CF-OTHER-9",
        "TX-NOID,750.00,AUD,2026-10-05,final,,,",
        "TX-UNKNOWN,900.00,AUD,2026-10-05,final,AEA-2026-999999,,",
    )
    cases = {
        "clean": clean,
        "short": short,
        "unapproved": unapproved,
        "elsewhere": elsewhere,
        "unpaid": unpaid,
    }
    return cases, rows


def test_overview_lists_exceptions_first_with_specific_reasons(ops_a, ops_b, foreign_ops, runtime):
    cases, _ = scenario(ops_a, runtime)
    result = overview(ops_b)  # a colleague in the team sees the same picture
    by_row = {row["row"]: row for row in result["payments"]}
    assert {key: row["status"] for key, row in by_row.items()} == {
        "TX-CLEAN": "ready",
        "TX-SHORT": "ready",
        "TX-EARLY": "needs_review",
        "TX-ELSEWHERE": "needs_review",
        "TX-NOID": "unmatched",
        "TX-UNKNOWN": "unmatched",
    }
    statuses = [row["status"] for row in result["payments"]]
    assert statuses == sorted(statuses, key=["unmatched", "needs_review", "ready"].index)
    assert "no Payment ID or payment reference" in by_row["TX-NOID"]["reasons"][0]
    assert "AEA-2026-999999" in by_row["TX-UNKNOWN"]["reasons"][0]
    assert "before the Above EA amount was approved" in by_row["TX-EARLY"]["reasons"][0]
    assert by_row["TX-ELSEWHERE"]["reasons"] == [
        "Chartfield / project differs: Case CF-OPS-1, payment CF-OTHER-9"
    ]
    assert by_row["TX-CLEAN"]["reasons"] == []
    assert by_row["TX-CLEAN"]["match_case_id"] == cases["clean"]["id"]
    assert by_row["TX-SHORT"]["reasons"] == ["Paid $500.00 less than the expected Above EA amount."]
    assert by_row["TX-SHORT"]["cases"][0]["difference"] == "-500.00"
    assert result["summary"]["unmatched"] == {"count": 2, "amount": "1650.00"}
    assert result["summary"]["ready"] == {"count": 2, "amount": "3500.00"}
    assert result["investigate_count"] == 4
    # Cases Payroll already has, with nothing received yet. A Case named by a payment
    # that is still waiting to be matched or reviewed is not one of them.
    assert [item["case_id"] for item in result["cases_without_payment"]] == [cases["unpaid"]["id"]]
    assert result["cases_without_payment_expected"] == "2000.00"
    # Another team sees none of it.
    other = overview(foreign_ops)
    assert other["payments"] == [] and other["cases_without_payment"] == []


def test_batch_match_allocates_only_identified_payments_then_completes_clean_cases(ops_a, runtime):
    cases, rows = scenario(ops_a, runtime)
    body = {"operation_id": str(uuid4()), "payment_ids": list(rows.values())}
    matched = ops_a.post("/api/payment-batch/match", json=body)
    assert matched.status_code == 200, matched.text
    outcome = {item["payment_id"]: item for item in matched.json()["results"]}
    assert outcome[rows["TX-CLEAN"]]["outcome"] == "compared"
    assert outcome[rows["TX-SHORT"]]["outcome"] == "compared"
    for name in ("TX-EARLY", "TX-ELSEWHERE", "TX-NOID", "TX-UNKNOWN"):
        assert outcome[rows[name]]["outcome"] == "skipped" and outcome[rows[name]]["message"]
    assert (matched.json()["allocated"], matched.json()["skipped"]) == (2, 4)
    # Repeating the same batch changes nothing.
    again = ops_a.post("/api/payment-batch/match", json=body).json()
    assert again["allocated"] == 0

    result = overview(ops_a)
    by_row = {row["row"]: row for row in result["payments"]}
    assert by_row["TX-CLEAN"]["status"] == "matched", by_row["TX-CLEAN"]["reasons"]
    assert by_row["TX-SHORT"]["status"] == "difference"
    assert by_row["TX-SHORT"]["reasons"] == ["Paid $500.00 less than the expected Above EA amount."]
    assert by_row["TX-SHORT"]["cases"][0]["difference"] == "-500.00"
    assert by_row["TX-NOID"]["status"] == "unmatched"
    assert ops_a.get(f"/api/actual-payments/{rows['TX-EARLY']}/allocation").json()["lines"] == []
    assert [item["case_id"] for item in result["cases_without_payment"]] == [cases["unpaid"]["id"]]

    completed = ops_a.post(
        "/api/payment-batch/complete",
        json={
            "operation_id": str(uuid4()),
            "case_ids": [cases["clean"]["id"], cases["short"]["id"], cases["unpaid"]["id"]],
        },
    )
    assert completed.status_code == 200, completed.text
    done = {item["case_id"]: item for item in completed.json()["results"]}
    assert done[cases["clean"]["id"]]["outcome"] == "reconciled"
    assert done[cases["short"]["id"]]["outcome"] == "skipped"
    assert done[cases["unpaid"]["id"]]["outcome"] == "skipped"
    assert fetch(ops_a, cases["clean"]["id"])["stage"] == "Reconciled"
    # A difference is never completed in bulk; it stays for a person to resolve.
    assert fetch(ops_a, cases["short"]["id"])["stage"] == "Payroll Processing"
    assert overview(ops_a)["summary"]["reconciled"]["count"] == 1
    history = ops_a.get(f"/api/cases/{cases['clean']['id']}/history").json()
    assert [event["event_type"] for event in history[:2]] == [
        "case.reconciliation_completed",
        "case.payment_confirmed",
    ]


def test_batch_commands_need_operations_access_and_bounded_input(ops_a, admin):
    assert admin.get("/api/payment-batch").status_code == 403
    empty = ops_a.post(
        "/api/payment-batch/match", json={"operation_id": "x" * 8, "payment_ids": []}
    )
    assert empty.status_code == 422
    unknown = ops_a.post(
        "/api/payment-batch/match",
        json={"operation_id": str(uuid4()), "payment_ids": [str(uuid4())]},
    )
    assert unknown.status_code == 200
    assert unknown.json()["results"][0]["outcome"] == "skipped"


def test_wrong_ps_code_is_visible_and_cannot_be_matched_or_completed(ops_a, runtime):
    case, _ = calculated_case(ops_a, runtime, str(uuid4()))
    case = processing(ops_a, patch(ops_a, case, {"ps_code": "PS76710"}).json())
    batch = ok(
        preview(
            ops_a,
            csv_bytes(
                f"TX-WRONG-PS,2000.00,AUD,2026-10-05,final,{case['payment_id']},SOW-2026-014,,PS76738",
                header=HEADER + ",PS Code",
            ),
        )
    )
    assert (
        "ps_code: source PS76738; Case PS76710." in batch["rows"][0]["case_matches"][0]["conflicts"]
    )
    payment_id = ok(confirm(ops_a, batch), 200)["rows"][0]["actual_payment_id"]
    row = overview(ops_a)["payments"][0]
    assert row["status"] == "needs_review"
    assert row["references"]["ps_code"] == "PS76738"
    assert row["reasons"] == ["PS code differs: Case PS76710, payment PS76738"]
    result = ops_a.post(
        "/api/payment-batch/match", json={"operation_id": str(uuid4()), "payment_ids": [payment_id]}
    ).json()
    assert result["allocated"] == 0 and result["skipped"] == 1
    result = ops_a.post(
        "/api/payment-batch/complete", json={"operation_id": str(uuid4()), "case_ids": [case["id"]]}
    ).json()
    assert result["reconciled"] == 0
    assert fetch(ops_a, case["id"])["stage"] == "Payroll Processing"


def test_ps_change_reopens_a_completed_case_and_blocks_the_new_comparison(ops_a, runtime):
    case, _ = calculated_case(ops_a, runtime, str(uuid4()))
    case = processing(ops_a, patch(ops_a, case, {"ps_code": "PS76710"}).json())
    batch = ok(
        preview(
            ops_a,
            csv_bytes(
                f"TX-GOOD-PS,2000.00,AUD,2026-10-05,final,{case['payment_id']},SOW-2026-014,,PS76710",
                header=HEADER + ",PS Code",
            ),
            coverage_status="complete",
            period_start="2026-02-01",
            period_end="2026-02-28",
            cutoff_at="2026-10-06T00:00:00Z",
        )
    )
    payment_id = ok(confirm(ops_a, batch), 200)["rows"][0]["actual_payment_id"]
    assert (
        ops_a.post(
            "/api/payment-batch/match",
            json={"operation_id": str(uuid4()), "payment_ids": [payment_id]},
        ).json()["allocated"]
        == 1
    )
    assert (
        ops_a.post(
            "/api/payment-batch/complete",
            json={"operation_id": str(uuid4()), "case_ids": [case["id"]]},
        ).json()["reconciled"]
        == 1
    )
    case = fetch(ops_a, case["id"])
    changed = patch(ops_a, case, {"ps_code": "PS76738"})
    assert changed.status_code == 200, changed.text
    assert changed.json()["stage"] != "Reconciled"
    assert overview(ops_a)["payments"][0]["status"] != "reconciled"
    assert (
        ops_a.post(
            "/api/payment-batch/complete",
            json={"operation_id": str(uuid4()), "case_ids": [case["id"]]},
        ).json()["reconciled"]
        == 0
    )


def test_batch_cannot_write_another_teams_payments_or_cases(ops_a, foreign_ops, runtime):
    cases, rows = scenario(ops_a, runtime)
    result = foreign_ops.post(
        "/api/payment-batch/match",
        json={"operation_id": str(uuid4()), "payment_ids": list(rows.values())},
    ).json()
    assert result["allocated"] == 0 and result["skipped"] == len(rows)
    result = foreign_ops.post(
        "/api/payment-batch/complete",
        json={"operation_id": str(uuid4()), "case_ids": [cases["clean"]["id"]]},
    ).json()
    assert result["reconciled"] == 0
    assert fetch(ops_a, cases["clean"]["id"])["stage"] == "Payroll Processing"


def test_batch_processes_more_than_one_hundred_payments_without_duplicate_allocations(
    ops_a, runtime
):
    case, _ = calculated_case(ops_a, runtime, str(uuid4()))
    case = processing(ops_a, case)
    rows = deliver(
        ops_a,
        *[
            f"BULK-{i},{'10.00' if i < 119 else '810.00'},AUD,2026-10-05,"
            f"{'instalment' if i < 119 else 'final'},{case['payment_id']},SOW-2026-014,"
            for i in range(120)
        ],
    )
    body = {"operation_id": str(uuid4()), "payment_ids": list(rows.values())}
    result = ops_a.post("/api/payment-batch/reconcile", json=body)
    assert result.status_code == 200, result.text
    assert (result.json()["matching"]["allocated"], result.json()["matching"]["skipped"]) == (
        120,
        0,
    )
    assert result.json()["completion"]["reconciled"] == 1
    current = overview(ops_a)
    assert len(current["payments"]) == 120
    assert current["summary"]["reconciled"] == {"count": 120, "amount": "2000.00"}
    again = ops_a.post("/api/payment-batch/reconcile", json=body).json()
    assert again["matching"]["allocated"] == 0
    assert again["already_reconciled"] == [case["id"]]
    assert overview(ops_a)["summary"]["reconciled"]["amount"] == "2000.00"


def test_total_pay_file_offers_no_above_ea_difference_before_matching(ops_a, runtime):
    """A total-pay amount is not an Above EA amount, so no variance is offered before matching."""
    case, _ = calculated_case(ops_a, runtime, str(uuid4()))
    case = processing(ops_a, case)
    deliver(
        ops_a,
        f"TX-TOTAL,2450.00,AUD,2026-10-05,final,{case['payment_id']},SOW-2026-014,",
        amount_basis="total_pay",
    )
    row = overview(ops_a)["payments"][0]
    assert row["status"] == "ready"
    assert row["reasons"] == [
        "The file gives total pay, not the Above EA supplement, so the amount cannot be "
        "checked against the calculation yet."
    ]
    assert row["cases"][0]["expected"] == "2000.00"
    assert row["cases"][0]["allocated"] is None and row["cases"][0]["difference"] is None


def test_possible_full_repeat_is_advisory_even_after_first_receipt_is_allocated(
    ops_a, foreign_ops, runtime
):
    case, _ = calculated_case(ops_a, runtime, str(uuid4()))
    case = processing(ops_a, case)
    other = processing(ops_a, priced(ops_a))
    part = processing(ops_a, priced(ops_a))

    def line(label, amount, target):
        return f"{label},{amount},AUD,2026-10-05,final,{target['payment_id']},SOW-2026-014,"

    pay = deliver(
        ops_a,
        line("DUP-A", 2000, case),
        line("DUP-B", 2000, case),
        line("UNRELATED", 2000, other),
        line("PART-1", 1200, part),
        line("PART-2", 800, part),
        line("SHORT", 900, case),
    )
    deliver(ops_a, line("TOTAL", 2000, other), amount_basis="total_pay")
    # One receipt in a non-comparable currency must not make the AUD receipt on
    # the otherwise-single Case look like a second full payment.
    dollars_us = payload(amount="2000.00", row_id="FOREIGN-CURRENCY")
    dollars_us["currency"] = "USD"
    dollars_us["rows"][0].update(
        currency="USD",
        payment_reference=other["payment_id"],
        payment_reference_type="internal_payment_id",
    )
    response = ops_a.post(
        "/api/actual-payment-imports", headers={"Idempotency-Key": str(uuid4())}, json=dollars_us
    )
    assert response.status_code == 201, response.text

    def observed():
        return {r["row"]: r for r in overview(ops_a)["payments"]}

    before = observed()
    flagged = {k for k, v in before.items() if v.get("duplicate_warning")}
    assert flagged == {"DUP-A", "DUP-B"}
    assert before["DUP-A"]["duplicate_warning"] == before["DUP-B"]["duplicate_warning"]
    assert "2 distinct receipts" in before["DUP-A"]["duplicate_warning"]
    assert case["payment_id"] in before["DUP-A"]["duplicate_warning"]
    assert all(
        before[k]["status"] == "ready" and before[k]["cases"][0]["difference"] == "0.00"
        for k in flagged
    )
    assert overview(foreign_ops)["payments"] == []

    def apply(name):
        return ops_a.post(
            "/api/payment-batch/match",
            json={"operation_id": str(uuid4()), "payment_ids": [pay[name]]},
        ).json()["allocated"]

    assert apply("DUP-A") == 1
    snapshot = observed()
    assert "duplicate_warning" not in snapshot["DUP-A"]
    assert "2 distinct receipts" in snapshot["DUP-B"]["duplicate_warning"]
    assert apply("DUP-B") == 1
    assert observed()["DUP-B"]["cases"][0]["difference"] == "2000.00"


def test_historical_allocations_need_full_attribution_and_consistent_typed_identifiers():
    from decimal import Decimal
    from types import SimpleNamespace

    from app.modules.payments.batch import _full_receipt_case

    row = {
        "currency": "AUD",
        "amount": "400.00",
        "cases": [{"case_id": 10, "payment_id": "ONE", "expected": "400.00"}],
    }
    receipt = SimpleNamespace(
        amount_basis="above_ea_supplement",
        source_payload={"business": {"payment_reference": "SRC-1"}},
        payment_reference=None,
    )
    line = SimpleNamespace(amount=Decimal("400"))
    snapshot = SimpleNamespace(
        source=SimpleNamespace(usable=True, amount=Decimal("400")), lines=[line]
    )
    assert _full_receipt_case(row, receipt, snapshot, {"SRC-1": 10}) == 10
    # Equal cash and an old manual association do not resolve a different external identifier.
    assert _full_receipt_case(row, receipt, snapshot, {"SRC-1": 11}) is None
    receipt.source_payload = {"business": {"internal_payment_id": "TWO"}}
    assert _full_receipt_case(row, receipt, snapshot, {}) is None
    receipt.source_payload = {}
    assert _full_receipt_case(row, receipt, snapshot, {}) is None
    receipt.source_payload = {"business": {"internal_payment_id": "ONE"}}
    line.amount = Decimal("150")
    assert _full_receipt_case(row, receipt, snapshot, {}) is None
    snapshot.lines.append(SimpleNamespace(amount=Decimal("250")))
    assert _full_receipt_case(row, receipt, snapshot, {}) is None
