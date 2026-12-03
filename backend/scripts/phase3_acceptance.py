"""Run reproducible Phase 3 checks; strict mode refuses incomplete A01-A30 evidence."""

import argparse
import hashlib
import json
import os
import platform
import re
import shutil
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path

from defusedxml import ElementTree
from sqlalchemy.engine import make_url

ROOT = Path(__file__).resolve().parents[2]
BACKEND = ROOT / "backend"
MATRIX = ROOT / "docs/phase3/acceptance-matrix.json"


def read_junit(path: Path) -> dict:
    tree = ElementTree.parse(path)
    projects = {
        case: suite.get("hostname", "")
        for suite in tree.getroot().iter("testsuite")
        for case in suite.findall("testcase")
    }
    records = []
    counts = dict(tests=0, passed=0, failures=0, errors=0, skipped=0)
    for case in tree.getroot().iter("testcase"):
        state = "passed"
        for tag, label in (("failure", "failures"), ("error", "errors"), ("skipped", "skipped")):
            if case.find(tag) is not None:
                state = label
                break
        counts["tests"] += 1
        counts[state] += 1
        name = case.get("name", "")
        ids = sorted(set(re.findall(r"(?i)(?:^|[_/\s])a(\d{2})(?=[_/\s]|$)", name)))
        records.append(
            {
                "name": name,
                "classname": case.get("classname", ""),
                "project": projects.get(case, ""),
                "state": state,
                "scenarios": ["A" + value for value in ids],
            }
        )
    return {"counts": counts, "tests": records}


def scenario_results(matrix: dict, backend: dict, browser: dict | None) -> list[dict]:
    rows = matrix["scenarios"]
    expected = {f"A{number:02}" for number in range(1, 31)}
    if len(rows) != 30 or {row["id"] for row in rows} != expected:
        raise ValueError("Acceptance matrix must contain every A01-A30 exactly once")
    records = backend["tests"] + (browser["tests"] if browser else [])
    result = []
    for row in rows:
        bound_names = {
            name.rsplit("::", 1)[-1]
            for name in row.get("planned_backend_tests", []) + row.get("planned_browser_tests", [])
        }
        checks = [
            record
            for record in records
            if row["id"] in record["scenarios"] or record["name"].split("[", 1)[0] in bound_names
        ]
        expected_backend = [
            name.rsplit("::", 1)[-1] for name in row.get("planned_backend_tests", [])
        ]
        observed_backend = {item["name"].split("[", 1)[0] for item in backend["tests"]}
        missing_backend = [name for name in expected_backend if name not in observed_backend]
        browser_records = browser["tests"] if browser else []
        expected_browser = [
            name.split("::", 1)[-1] for name in row.get("planned_browser_tests", [])
        ]
        missing_browser = []
        if row.get("requires_browser", True):
            if not expected_browser:
                missing_browser.append("No real browser check bound to this scenario")
            for name in expected_browser:
                for project in ("desktop-sydney", "mobile-shanghai"):
                    if not any(
                        item["name"] == name and item.get("project") == project
                        for item in browser_records
                    ):
                        missing_browser.append(f"{project}: {name}")
        remaining = row.get("remaining_conditions", ["Complete scenario checklist not recorded"])
        if any(check["state"] in {"failures", "errors"} for check in checks):
            state = "failed"
        elif missing_backend or not checks or any(check["state"] == "skipped" for check in checks):
            state = "blocked"
        elif (
            missing_browser
            or remaining
            or (
                row.get("requires_browser", True)
                and not any(
                    row["id"] in item["scenarios"] for item in (browser["tests"] if browser else [])
                )
            )
        ):
            state = "partial"
        else:
            state = "passed"
        result.append(
            {
                "id": row["id"],
                "implementation_owner": row["implementation_owner"],
                "state": state,
                "checks": checks,
                "remaining_conditions": remaining,
                "missing_backend_checks": missing_backend,
                "missing_browser_checks": missing_browser,
            }
        )
    return result


def safe_test_database(url: str) -> bool:
    parsed = make_url(url)
    return (
        parsed.get_backend_name() == "postgresql"
        and parsed.host in {"localhost", "127.0.0.1", "::1", "postgres"}
        and ((parsed.database or "").endswith(("_test", "_ci")) or parsed.database == "donut_e2e")
    )


def baseline_revision() -> str:
    """Retain exact source identity in slim CI images that do not ship git."""
    git = shutil.which("git")
    if git:
        revision = subprocess.run(  # noqa: S603
            [git, "rev-parse", "HEAD"], cwd=ROOT, capture_output=True, text=True, check=False
        )
        if revision.returncode == 0 and re.fullmatch(r"[0-9a-f]{40}", revision.stdout.strip()):
            return revision.stdout.strip()
    ci_revision = os.environ.get("CI_COMMIT_SHA", "")
    return ci_revision if re.fullmatch(r"[0-9a-f]{40}", ci_revision) else "unavailable"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--smoke", action="store_true", help="SQLite only; never full acceptance")
    parser.add_argument(
        "--strict", action="store_true", help="Run known delivery gates; require A01-A30"
    )
    parser.add_argument(
        "--browser-junit",
        type=Path,
        nargs="+",
        help="JUnit from the same integrated source baseline",
    )
    parser.add_argument(
        "--typecheck-exit-code", type=int, help="Actual frontend typecheck exit code"
    )
    args = parser.parse_args()
    url = os.environ.get("TEST_DATABASE_URL")
    if args.smoke and (url or args.strict):
        parser.error(
            "SQLite smoke requires no TEST_DATABASE_URL and cannot certify strict acceptance"
        )
    if not args.smoke and (not url or not safe_test_database(url)):
        parser.error("Use an isolated local PostgreSQL database ending in _test/_ci, or donut_e2e")
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%S%fZ")
    output = BACKEND / "test-results" / "phase3" / stamp
    output.mkdir(parents=True)
    modules = sorted((BACKEND / "tests").glob("test_phase3_acceptance_*.py"))
    modules.append(BACKEND / "tests/test_phase3_lifecycle_repairs.py")
    if not args.strict:
        modules = [path for path in modules if path.name != "test_phase3_acceptance_gates.py"]
    command = [
        sys.executable,
        "-m",
        "pytest",
        *[str(path.relative_to(BACKEND)) for path in modules],
        "-q",
        f"--basetemp={output / 'temp'}",
        f"--junitxml={output / 'junit.xml'}",
    ]
    environment = os.environ.copy()
    if args.strict:
        environment["PHASE3_CHECK_DELIVERY"] = "1"
    executed = subprocess.run(command, cwd=BACKEND, env=environment, check=False)  # noqa: S603
    backend = (
        read_junit(output / "junit.xml")
        if (output / "junit.xml").exists()
        else {
            "counts": {"tests": 0, "passed": 0, "failures": 0, "errors": 1, "skipped": 0},
            "tests": [],
        }
    )
    browser = None
    if args.browser_junit:
        reports = [read_junit(path) for path in args.browser_junit]
        browser = {
            "counts": {
                key: sum(report["counts"][key] for report in reports)
                for key in reports[0]["counts"]
            },
            "tests": [test for report in reports for test in report["tests"]],
        }
    scenarios = scenario_results(json.loads(MATRIX.read_text(encoding="utf-8")), backend, browser)
    browser_ok = bool(
        browser
        and browser["counts"]["tests"]
        and {"desktop-sydney", "mobile-shanghai"}
        <= {item.get("project") for item in browser["tests"]}
        and not any(browser["counts"][key] for key in ("failures", "errors", "skipped"))
    )
    revision = baseline_revision()
    full = bool(
        args.strict
        and revision != "unavailable"
        and platform.system() == "Linux"
        and executed.returncode == 0
        and browser_ok
        and args.typecheck_exit_code == 0
        and backend["counts"]["skipped"] == 0
        and all(row["state"] == "passed" for row in scenarios)
    )
    result_code = executed.returncode or (1 if args.strict and not full else 0)
    files = [
        *modules,
        *sorted((BACKEND / "app").rglob("*.py")),
        *sorted((ROOT / "frontend/src").rglob("*.ts*")),
        *sorted((ROOT / "frontend/e2e/fixtures").glob("phase3-*")),
        ROOT / "frontend/e2e/phase3-release-helpers.ts",
        BACKEND / "scripts/serve_phase3.py",
        BACKEND / "tests/phase3_acceptance_helpers.py",
        Path(__file__),
        MATRIX,
        *sorted((BACKEND / "tests/fixtures/phase3").glob("*")),
        *sorted((ROOT / "frontend/e2e").glob("phase3-acceptance*.spec.ts")),
        ROOT / "frontend/playwright.phase3.config.ts",
        ROOT / ".gitlab-ci.yml",
        ROOT / "frontend/package.json",
        ROOT / "frontend/pnpm-lock.yaml",
        BACKEND / "pyproject.toml",
        BACKEND / "uv.lock",
    ]
    manifest = {
        "recorded_at_utc": datetime.now(UTC).isoformat(),
        "baseline_commit": revision,
        "working_tree_changes_included": True,
        "python": platform.python_version(),
        "platform": platform.system(),
        "pdf_resource_limited_extraction": platform.system() == "Linux",
        "database": "sqlite-smoke" if args.smoke else "postgresql",
        "command": ["python", *command[1:]],
        "pytest_exit_code": executed.returncode,
        "exit_code": result_code,
        "strict": args.strict,
        "counts": backend["counts"],
        "browser": browser,
        "frontend_typecheck_exit_code": args.typecheck_exit_code,
        "scenario_results": scenarios,
        "sha256": {
            path.relative_to(ROOT).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
            for path in files
            if path.is_file()
        },
        "full_a01_a30_acceptance": full,
        "remote_ci": "not inferred from local results",
        "deployment": "not inferred from test results",
    }
    (output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"Evidence: {output / 'manifest.json'}")
    print(f"Complete A01-A30 acceptance: {full}")
    return result_code


if __name__ == "__main__":
    raise SystemExit(main())
