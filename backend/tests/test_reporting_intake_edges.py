"""Calendar/reporting and original-source parsing edge cases preserve uncertainty."""

from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace as NS
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from case_helpers import MINIMAL, create, fetch
from test_client_feedback import assign, cycle, settings
from test_client_feedback import team_admin as team_admin  # noqa: F401
from test_file_comparison import upload

from app.core.errors import ApiError
from app.modules.cases import attention, insights
from app.modules.email_intake import extraction
from app.modules.file_comparison import parsing
from app.modules.imports import confirmation, template
from app.modules.payment_intake import service as intake
from app.security.principal import Principal

NOW = datetime(2026, 11, 14, tzinfo=UTC)


def test_file_inspect_endpoint_preserves_columns_rows_and_source_identity(ops_a):
    data = upload(b"Payment ID,Amount\nP-1,10.00\n", "csv")
    response = ops_a.post("/api/file-comparison/inspect", json=data.model_dump(mode="json"))
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["tables"][0]["rows"][0]["cells"] == ["P-1", "10.00"]


def test_pdf_markdown_separator_is_not_a_payment_row():
    tables, _ = parsing.read_pdf_pages(["Payment ID | Amount\n--- | ---: \nP-1 | 10.00"])
    assert len(tables) == 1 and len(tables[0].rows) == 1
    assert tables[0].rows[0].cells == ["P-1", "10.00"]


def test_missing_xlsx_sheet_part_never_creates_a_numeric_literal(monkeypatch):
    reader = MagicMock()
    reader.parser.find_sheets.return_value = [
        (NS(name="Missing"), NS(target="xl/worksheets/missing.xml"))
    ]
    reader.valid_files = []
    monkeypatch.setattr("openpyxl.reader.excel.ExcelReader", lambda *a, **kw: reader)
    assert extraction._numeric_literals(b"synthetic") == {}
    reader.archive.read.assert_not_called()
    reader.archive.close.assert_called_once()


def test_duplicate_normalized_import_references_fail_under_confirmation_lock(monkeypatch):
    db = MagicMock()
    principal = Principal(uuid4(), uuid4(), frozenset({"operations"}))
    batch = NS(
        id=uuid4(),
        preview_version=1,
        status=confirmation.PREVIEWED,
        canonical_version=template.CANONICAL_VERSION,
        expires_at=NOW + timedelta(hours=1),
    )
    rows = [NS(id=uuid4(), payment_reference="Ref-A"), NS(id=uuid4(), payment_reference="ref-a")]
    monkeypatch.setattr(confirmation.service, "load_batch", lambda *a, **kw: batch)
    monkeypatch.setattr(confirmation.service, "load_rows", lambda *a: rows)
    monkeypatch.setattr(confirmation, "selected_rows", lambda *a: {r.id for r in rows})
    monkeypatch.setattr(confirmation, "_case_data", lambda *a: None)
    with pytest.raises(ApiError) as error:
        confirmation.confirm(
            db, principal, batch.id, NS(preview_version=1), now=NOW, payment_id_prefix="AEA"
        )
    assert error.value.status == 409
    db.rollback.assert_called_once()
    db.add.assert_not_called()


def test_oversized_transaction_identifier_is_reported_and_never_truncated_into_valid_identity(
    monkeypatch,
):
    db = MagicMock()
    principal = Principal(uuid4(), uuid4(), frozenset({"operations"}))
    context = NS(
        source_name="Synthetic",
        source_context="Ledger",
        source_kind="synthetic",
        amount_basis="above_ea_supplement",
        currency="AUD",
        period_start=None,
        period_end=None,
        cutoff_at=None,
        coverage_status="partial",
    )
    row = NS(
        number=2,
        location="Row 2",
        original={},
        values={},
        normalizations=[],
        errors={},
        issues=[],
        provenance={},
    )
    monkeypatch.setattr(intake, "_identity", lambda *a: ("x" * 201, True))
    monkeypatch.setattr(intake, "_classify", MagicMock())
    monkeypatch.setattr(intake, "append_event", MagicMock(), raising=False)
    intake._store(
        db,
        principal,
        context,
        [row],
        file_name="synthetic.csv",
        file_format="csv",
        source_sha256="a" * 64,
        seed="file",
        now=NOW,
    )
    assert "too long" in row.errors["transaction_id"]
    stored = db.add_all.call_args.args[0][0]
    assert stored.content_sha256 is None and len(stored.external_row_id) == 200


def test_payroll_assignment_same_cycle_is_noop_and_changed_cycle_replaces_existing_link(
    ops_a, team_admin
):
    case = create(ops_a, MINIMAL).json()
    first = cycle(team_admin)
    second = cycle(team_admin, label="Synthetic fortnight 2")
    assert assign(ops_a, case, first["id"]).status_code == 200
    updated = fetch(ops_a, case["id"])
    same = assign(ops_a, updated, first["id"])
    assert same.status_code == 400 and same.json()["error"]["code"] == "NO_CHANGES"
    result = assign(ops_a, updated, second["id"])
    assert result.status_code == 200, result.text
    assert result.json()["cycle"]["id"] == second["id"]


def test_team_deadline_is_visible_but_risk_waits_for_configured_reminder(
    ops_a, team_admin, runtime
):
    case = create(ops_a, MINIMAL).json()
    now = runtime["clock"]()
    due = now + timedelta(days=1, minutes=1)
    response = settings(
        team_admin,
        warning_days=1,
        escalation_contact="Payroll duty desk",
        special_deadline=due.isoformat(),
        special_label="Special payroll run",
        special_source="Synthetic payroll memo",
    )
    assert response.status_code == 200, response.text
    response = ops_a.get("/api/cases/attention", params={"include": "all"})
    assert response.status_code == 200, response.text
    row = next(x for x in response.json()["items"] if x["case_id"] == case["id"])
    assert row["payroll_deadline_label"] == "Special payroll run"
    assert row["deadline_priority"] == "due_soon"
    assert not any(reason["code"] == "payroll_risk" for reason in row["reasons"])
    runtime["clock"].advance(60)
    row = ops_a.get("/api/cases/attention?kind=payroll_risk").json()["items"][0]
    assert row["case_id"] == case["id"]
    assert row["follow_up_contacts"] == [
        {"label": "Payroll escalation", "value": "Payroll duty desk"}
    ]


def test_attention_rejects_missing_timed_payment_assessment(ops_a, monkeypatch):
    create(ops_a, MINIMAL)
    monkeypatch.setattr(attention, "get_reconciliation", lambda *a, **kw: NS(assessment=None))
    with pytest.raises(RuntimeError, match="timed reconciliation"):
        ops_a.get("/api/cases/attention")


def test_insights_normalizes_legacy_utc_but_excludes_future_creation_age(monkeypatch):
    principal = Principal(uuid4(), uuid4(), frozenset({"operations"}))
    db = MagicMock()
    db.scalar.return_value = 2
    base = dict(
        owner_user_id=str(principal.user_id),
        owner="Synthetic",
        owner_active=True,
        stage="Requested",
        age_bucket="0-7",
        reasons=[],
        next_action_due_state=None,
    )
    page = dict(
        items=[
            {**base, "created_at": (NOW - timedelta(days=1)).replace(tzinfo=None).isoformat()},
            {**base, "created_at": (NOW + timedelta(days=1)).isoformat()},
        ],
        evaluated_on="2026-11-14",
        evaluated_at=NOW.isoformat(),
        timezone="Australia/Sydney",
        matching_cases=2,
        needs_attention=0,
        counts={},
        stage_counts={},
        unknown_payroll=0,
        unknown_payment=0,
    )
    monkeypatch.setattr(insights, "read_attention", lambda *a, **kw: page)
    monkeypatch.setattr(insights, "read_activity", lambda *a, **kw: {})
    monkeypatch.setattr(insights, "read_completion", lambda *a, **kw: {})
    result = insights.read_insights(db, principal, NOW)
    assert (
        result["average_open_age_seconds"] == 86400
        and result["open_age_sample_count"] == 1
        and result["open_age_excluded_count"] == 1
    )


def test_activity_retains_legacy_utc_events_but_ignores_rows_outside_requested_days(monkeypatch):
    db = MagicMock()
    actor = uuid4()
    db.scalars.return_value = [
        NS(actor_user_id=actor, event_type="case.created", occurred_at=NOW.replace(tzinfo=None)),
        NS(actor_user_id=actor, event_type="case.created", occurred_at=NOW - timedelta(days=40)),
    ]
    monkeypatch.setattr(insights, "AccountReader", lambda _: NS(display_names=lambda _: {}))
    result = insights.read_activity(
        db, uuid4(), NOW, cycle_id=None, start=date(2026, 11, 14), end=date(2026, 11, 14)
    )
    assert result["totals"]["created"] == 1


@pytest.mark.parametrize("previous", [None, "Reconciled", "unknown"])
def test_completion_requires_a_real_transition_not_a_repeated_snapshot(previous):
    db = MagicMock()
    db.execute.return_value = [
        NS(id=12, stage="Reconciled", created_at=NOW - timedelta(days=1), owner_user_id=uuid4())
    ]
    db.scalars.return_value = [NS(before_values={"stage": previous}, entity_id="12")]
    result = insights.read_completion(
        db, uuid4(), NOW, cycle_id=None, start=date(2026, 11, 1), end=date(2026, 11, 14)
    )
    assert result["sample_count"] == 0 and result["missing_history_count"] == 1
