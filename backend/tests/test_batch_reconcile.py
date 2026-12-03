"""One requested reconciliation closes exact matches, leaving exceptions visible."""

from uuid import uuid4

from case_helpers import fetch
from test_actual_payment_imports_api import calculated_case
from test_payment_batch import deliver, priced, scenario
from test_phase3_lifecycle_repairs import processing

from app.core.errors import ApiError
from app.modules.cases import financial


def test_reconcile_finishes_only_clean_cases_and_replay_keeps_one_history(ops_a, runtime):
    cases, rows = scenario(ops_a, runtime)
    body = {"operation_id": str(uuid4()), "payment_ids": list(rows.values())}
    response = ops_a.post("/api/payment-batch/reconcile", json=body)
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["matching"]["allocated"] == 2
    assert result["completion"]["reconciled"] == 1
    assert fetch(ops_a, cases["clean"]["id"])["stage"] == "Reconciled"
    assert fetch(ops_a, cases["short"]["id"])["stage"] == "Payroll Processing"
    skipped = [item for item in result["completion"]["results"] if item["outcome"] == "skipped"]
    assert skipped[0]["message"] == "Paid $500.00 less than the expected Above EA amount."
    again = ops_a.post("/api/payment-batch/reconcile", json=body).json()
    assert again["already_reconciled"] == [cases["clean"]["id"]]
    history = ops_a.get(f"/api/cases/{cases['clean']['id']}/history").json()
    for kind in ("case.payment_confirmed", "case.reconciliation_completed"):
        assert sum(event["event_type"] == kind for event in history) == 1


def test_reconcile_recovers_after_comparison_and_paid_but_before_completion(
    ops_a, runtime, monkeypatch
):
    case, _ = calculated_case(ops_a, runtime, str(uuid4()))
    case = processing(ops_a, case)
    rows = deliver(
        ops_a, f"RECOVER,2000.00,AUD,2026-10-05,final,{case['payment_id']},SOW-2026-014,"
    )
    body = {"operation_id": str(uuid4()), "payment_ids": list(rows.values())}
    original = financial.perform
    failed = False

    def fail_once(db, principal, case_id, kind, data, now):
        nonlocal failed
        if kind == "reconciliation_completed" and not failed:
            failed = True
            raise ApiError(409, "CASE_VERSION_CONFLICT", "Refresh the Case before confirming.")
        return original(db, principal, case_id, kind, data, now)

    monkeypatch.setattr(financial, "perform", fail_once)
    first = ops_a.post("/api/payment-batch/reconcile", json=body).json()
    assert first["completion"]["results"][0]["outcome"] == "paid"
    assert first["completion"]["results"][0]["message"]
    assert fetch(ops_a, case["id"])["stage"] == "Paid"
    second = ops_a.post("/api/payment-batch/reconcile", json=body).json()
    assert second["completion"]["reconciled"] == 1
    assert fetch(ops_a, case["id"])["stage"] == "Reconciled"
    history = ops_a.get(f"/api/cases/{case['id']}/history").json()
    assert sum(item["event_type"] == "case.payment_confirmed" for item in history) == 1


def test_reconcile_leaves_even_one_cent_and_incomplete_payment_evidence_open(ops_a, runtime):
    case, _ = calculated_case(ops_a, runtime, str(uuid4()))
    cases = [processing(ops_a, case), processing(ops_a, priced(ops_a))]
    rows = deliver(
        ops_a,
        f"CENT,1999.99,AUD,2026-10-05,final,{cases[0]['payment_id']},SOW-2026-014,",
        f"PART,2000.00,AUD,2026-10-05,instalment,{cases[1]['payment_id']},SOW-2026-014,",
    )
    response = ops_a.post(
        "/api/payment-batch/reconcile",
        json={"operation_id": str(uuid4()), "payment_ids": list(rows.values())},
    )
    assert response.status_code == 200, response.text
    assert response.json()["completion"]["reconciled"] == 0
    assert all(fetch(ops_a, case["id"])["stage"] == "Payroll Processing" for case in cases)
    messages = [item["message"] for item in response.json()["completion"]["results"]]
    assert "Paid $0.01 less than the expected Above EA amount." in messages
    assert any("final payment" in message for message in messages)
    overview = ops_a.get("/api/payment-batch").json()
    by_row = {row["row"]: row for row in overview["payments"]}
    assert by_row["CENT"]["status"] == "difference"
    assert by_row["PART"]["status"] == "needs_review"
    assert "final payment" in by_row["PART"]["reasons"][0]
    assert overview["investigate_count"] == 2


def test_reconcile_keeps_team_access_and_input_limits(ops_a, foreign_ops, admin, runtime):
    cases, rows = scenario(ops_a, runtime)
    body = {"operation_id": str(uuid4()), "payment_ids": list(rows.values())}
    assert admin.post("/api/payment-batch/reconcile", json=body).status_code == 403
    result = foreign_ops.post("/api/payment-batch/reconcile", json=body).json()
    assert result["matching"]["allocated"] == result["completion"]["reconciled"] == 0
    assert fetch(ops_a, cases["clean"]["id"])["stage"] == "Payroll Processing"
    for ids in ([], [str(uuid4()) for _ in range(501)]):
        assert (
            ops_a.post(
                "/api/payment-batch/reconcile",
                json={"operation_id": str(uuid4()), "payment_ids": ids},
            ).status_code
            == 422
        )


def test_all_known_differences_stay_visible_together(ops_a, runtime):
    case, _ = calculated_case(ops_a, runtime, str(uuid4()))
    case = processing(ops_a, case)
    wrong_project = processing(ops_a, priced(ops_a, chartfield="CF-OPS-1"))
    rows = deliver(
        ops_a,
        f"PARTIAL-SHORT,1999.99,AUD,2026-10-05,instalment,{case['payment_id']},SOW-2026-014,",
        f"PROJECT-SHORT,1999.99,AUD,2026-10-05,final,{wrong_project['payment_id']},SOW-2026-014,CF-OTHER-9",
    )
    result = ops_a.post(
        "/api/payment-batch/reconcile",
        json={"operation_id": str(uuid4()), "payment_ids": list(rows.values())},
    )
    assert result.status_code == 200, result.text
    by_row = {row["row"]: row for row in ops_a.get("/api/payment-batch").json()["payments"]}
    partial = by_row["PARTIAL-SHORT"]
    assert partial["status"] == "difference"
    assert "Paid $0.01 less than the expected Above EA amount." in partial["reasons"]
    assert any("final payment" in message for message in partial["reasons"])
    project = by_row["PROJECT-SHORT"]
    assert project["status"] == "needs_review"
    assert "Paid $0.01 less than the expected Above EA amount." in project["reasons"]
    assert any("CF-OPS-1" in message and "CF-OTHER-9" in message for message in project["reasons"])
