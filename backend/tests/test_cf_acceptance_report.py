"""Evidence integrity: absent, skipped and unrelated checks cannot become passes."""

import json
from copy import deepcopy

import pytest

from scripts.cf08_acceptance import (
    MATRIX,
    baseline_status,
    database_kind,
    evaluate,
    read_junit,
    validate_matrix,
)


def test_matrix_accounts_for_every_requirement_and_keeps_both_results_separate():
    rows = validate_matrix(json.loads(MATRIX.read_text(encoding="utf-8")))
    assert len(rows) == 42
    assert {row["scope"] for row in rows} == {"core", "governance"}
    # Even passing baseline checks cannot close any delivery gate.
    records = [
        {"node": node, "state": "passed"}
        for node in {node for row in rows for node in row["baseline_checks"]}
    ]
    results = evaluate(rows, records)
    assert all(row["baseline_state"] == "passed" for row in results)
    assert all(row["acceptance_state"] == "blocked" for row in results)


@pytest.mark.parametrize("change", ["duplicate", "missing", "closed-gate", "empty-gate"])
def test_invalid_or_self_certified_matrix_is_rejected(change):
    matrix = deepcopy(json.loads(MATRIX.read_text(encoding="utf-8")))
    if change == "duplicate":
        matrix["requirements"][-1] = matrix["requirements"][0]
    elif change == "missing":
        matrix["requirements"].pop()
    elif change == "closed-gate":
        matrix["requirements"][0]["gate_status"] = "passed"
    else:
        matrix["requirements"][0]["delivery_gate"] = " "
    with pytest.raises(ValueError):
        validate_matrix(matrix)


def test_junit_uses_case_results_not_suite_summary_and_preserves_parameters(tmp_path):
    path = tmp_path / "junit.xml"
    path.write_text(
        '<testsuites><testsuite tests="999" failures="0">'
        '<testcase classname="tests.test_cf" name="normal[one-cent]" />'
        '<testcase classname="tests.test_cf" name="not_run"><skipped /></testcase>'
        '<testcase classname="tests.test_cf" name="broken"><failure /></testcase>'
        '<testcase classname="tests.test_cf" name="setup"><error /></testcase>'
        "</testsuite></testsuites>",
        encoding="utf-8",
    )
    records = read_junit(path)
    assert len(records) == 4
    assert records[0] == {"node": "tests/test_cf.py::normal[one-cent]", "state": "passed"}
    assert [row["state"] for row in records] == ["passed", "skipped", "failed", "error"]
    assert baseline_status(records, 0, []) == "failed"


def test_missing_skipped_and_nonzero_runner_results_never_pass():
    assert baseline_status([], 0, []) == "incomplete"
    assert baseline_status([{"state": "skipped"}], 0, []) == "incomplete"
    assert baseline_status([{"state": "passed"}], 0, ["missing"]) == "incomplete"
    assert baseline_status([{"state": "passed"}], 1, []) == "failed"


def test_test_name_from_another_module_cannot_satisfy_requirement():
    row = {"id": "CF-01-AC1", "baseline_checks": ["tests/test_expected.py::test_same_name"]}
    result = evaluate([row], [{"node": "tests/test_other.py::test_same_name", "state": "passed"}])
    assert result[0]["baseline_state"] == "incomplete"
    assert result[0]["missing_baseline_checks"] == row["baseline_checks"]


@pytest.mark.parametrize(
    "url",
    [
        "postgresql+psycopg://user:secret@remote.example/donut_test",
        "postgresql+psycopg://user:secret@localhost/donut_production",
        "sqlite:///existing.db",
    ],
)
def test_runner_refuses_non_disposable_database_without_echoing_credentials(url):
    with pytest.raises(ValueError) as caught:
        database_kind(url)
    assert "secret" not in str(caught.value)


def test_runner_accepts_only_explicit_local_test_postgres_or_implicit_temp_sqlite():
    assert database_kind(None) == "sqlite"
    assert database_kind("postgresql+psycopg://postgres/donut_ci") == "postgresql"


def test_exported_copy_has_provenance_without_git(tmp_path):
    from scripts.cf08_acceptance import source_reference, source_snapshot

    path = tmp_path / "backend/app/example.py"
    path.parent.mkdir(parents=True)
    path.write_text("version = 1", encoding="utf-8")
    manifest = tmp_path / "MR97-source-manifest.json"
    manifest.write_text(json.dumps({"source_commit": "a" * 40}), encoding="utf-8")
    assert source_reference(tmp_path) == {"commit": "a" * 40, "kind": "exported_reference"}
    first = source_snapshot(tmp_path)
    path.write_text("version = 2", encoding="utf-8")
    assert source_snapshot(tmp_path)["sha256"] != first["sha256"]
    assert source_reference(tmp_path)["commit"] == "a" * 40


def test_git_unavailable_or_non_repository_does_not_crash(monkeypatch):
    from scripts.cf08_acceptance import git

    monkeypatch.setattr("scripts.cf08_acceptance.shutil.which", lambda _: None)
    assert git("rev-parse", "HEAD") is None


def test_delivery_evidence_is_bound_to_exact_node_and_cannot_close_browser_gate():
    row = {
        "id": "CF-01-AC1",
        "baseline_checks": [],
        "delivery_checks": ["tests/test_delivery.py::test_check"],
    }
    passed = [{"node": "tests/test_delivery.py::test_check", "state": "passed"}]
    result = evaluate([row], [], passed)[0]
    assert result["delivery_state"] == "passed"
    assert result["acceptance_state"] == "partial"
    failed = [{"node": "tests/test_delivery.py::test_check", "state": "failed"}]
    assert evaluate([row], [], failed)[0]["acceptance_state"] == "failed"
    skipped = [{"node": "tests/test_delivery.py::test_check", "state": "skipped"}]
    assert evaluate([row], [], skipped)[0]["acceptance_state"] == "blocked"
    assert evaluate([row], [], [])[0]["acceptance_state"] == "blocked"
