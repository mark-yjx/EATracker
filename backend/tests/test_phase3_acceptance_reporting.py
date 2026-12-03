"""Evidence aggregation must not promote partial, failed or skipped checks to a pass."""

import pytest

from scripts.phase3_acceptance import (
    baseline_revision,
    read_junit,
    safe_test_database,
    scenario_results,
)


def matrix():
    return {
        "scenarios": [
            {
                "id": f"A{value:02}",
                "implementation_owner": "06",
                "remaining_conditions": [],
                "requires_browser": False,
            }
            for value in range(1, 31)
        ]
    }


def test_slim_ci_without_git_records_the_exact_pipeline_revision(monkeypatch):
    monkeypatch.setattr("scripts.phase3_acceptance.shutil.which", lambda _: None)
    revision = "98cbc0ffc2770c1f207b7c1644fe1dcd02f2dd4f"
    monkeypatch.setenv("CI_COMMIT_SHA", revision)
    assert baseline_revision() == revision


@pytest.mark.parametrize("revision", ["", "98cbc0ff", "main", "g" * 40])
def test_missing_git_does_not_treat_an_invalid_ci_revision_as_evidence(monkeypatch, revision):
    monkeypatch.setattr("scripts.phase3_acceptance.shutil.which", lambda _: None)
    monkeypatch.setenv("CI_COMMIT_SHA", revision)
    assert baseline_revision() == "unavailable"


def test_evidence_parser_counts_nested_suites_once_and_maps_multiple_scenarios(tmp_path):
    path = tmp_path / "results.xml"
    path.write_text(
        '<testsuites><testsuite tests="3"><testcase name="test_a07_a10_retry"/>'
        '<testcase name="test_a09_race"><skipped/></testcase>'
        '<testcase name="A01/A29 browser"><failure/></testcase></testsuite></testsuites>'
    )
    result = read_junit(path)
    assert result["counts"] == dict(tests=3, passed=1, failures=1, errors=0, skipped=1)
    assert result["tests"][0]["scenarios"] == ["A07", "A10"]
    assert result["tests"][2]["scenarios"] == ["A01", "A29"]


def test_missing_and_partial_scenario_proof_never_passes():
    plan = matrix()
    plan["scenarios"][0]["remaining_conditions"] = ["Independent reviewer still needs verification"]
    results = scenario_results(
        plan, {"tests": [{"name": "check", "state": "passed", "scenarios": ["A01"]}]}, None
    )
    assert results[0]["state"] == "partial"
    assert results[1]["state"] == "blocked"
    with pytest.raises(ValueError, match="exactly once"):
        scenario_results({"scenarios": plan["scenarios"][:-1]}, {"tests": []}, None)


@pytest.mark.parametrize(
    "url",
    [
        "postgresql+psycopg://synthetic@127.0.0.1/donut",
        "postgresql://synthetic@remote.example/donut_test",
        "sqlite:///donut_test",
        "postgresql://synthetic@localhost/production",
    ],
)
def test_seed_and_runner_refuse_unintended_database_targets(url):
    assert safe_test_database(url) is False


def test_omitted_planned_backend_test_cannot_certify_a_scenario():
    plan = matrix()
    plan["scenarios"][0]["planned_backend_tests"] = ["tests/test_example.py::test_a01_required"]
    result = scenario_results(
        plan, {"tests": [{"name": "test_a01_other", "state": "passed", "scenarios": ["A01"]}]}, None
    )
    assert result[0]["state"] == "blocked"
    assert result[0]["missing_backend_checks"] == ["test_a01_required"]


def test_one_browser_project_cannot_stand_in_for_both_viewports():
    plan = matrix()
    plan["scenarios"][0].update(
        requires_browser=True, planned_browser_tests=["e2e/example.spec.ts::A01 browser"]
    )
    result = scenario_results(
        plan,
        {"tests": []},
        {
            "tests": [
                {
                    "name": "A01 browser",
                    "state": "passed",
                    "scenarios": ["A01"],
                    "project": "desktop-sydney",
                }
            ]
        },
    )
    assert result[0]["state"] == "partial"
    assert result[0]["missing_browser_checks"] == ["mobile-shanghai: A01 browser"]
