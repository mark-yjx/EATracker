"""Run CF-08 baseline regressions and publish explicit, separate delivery gates.

Exit 0 means the baseline run succeeded, not that CF-01..07 were accepted.
--strict returns 2 while any independent delivery gate remains unverified.
"""

import argparse
import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path

from defusedxml import ElementTree
from sqlalchemy.engine import make_url

ROOT = Path(__file__).resolve().parents[2]
BACKEND = ROOT / "backend"
MATRIX = ROOT / "docs/client-feedback-2026-11-06/acceptance-matrix.json"
BASELINE_FILES = [
    "tests/test_cf_acceptance_report.py",
    "tests/test_cf_acceptance_regression.py",
    "tests/test_payment_workflow_api.py",
    "tests/test_client_feedback.py",
    "tests/test_review_policy.py",
    "tests/test_late_payment_follow_up.py",
    "tests/test_actual_payment_imports_api.py",
    "tests/test_audit_checkpoints.py",
    "tests/test_payment_assessment.py",
    "tests/test_routine_payment_commands.py",
    "tests/test_payment_file_inspection.py",
    "tests/test_policy_history_protection.py",
    "tests/test_policy_publication.py",
    "tests/test_staff_e2e_accounts.py",
    "tests/test_cf08_staff_access.py",
]


def validate_matrix(matrix: dict) -> list[dict]:
    rows = matrix["requirements"]
    expected = {f"CF-{cf:02}-AC{ac}" for cf in range(1, 8) for ac in range(1, 7)}
    if len(rows) != 42 or {row["id"] for row in rows} != expected:
        raise ValueError("Matrix must contain every CF-01..07 AC1..6 exactly once")
    for row in rows:
        if (
            row["scope"] not in {"core", "governance"}
            or not row["requirement"].strip()
            or not row["delivery_gate"].strip()
            or not row["baseline_checks"]
        ):
            raise ValueError(f"Incomplete check/gate for {row['id']}")
        # This runner supplies baseline evidence only. Gate closure requires a
        # reviewed implementation of the independent integrated check, not a flag.
        if row["gate_status"] != "pending":
            raise ValueError("Delivery gates need independent checks before they can be closed")
    return rows


def database_kind(url: str | None) -> str:
    if not url:
        return "sqlite"
    parsed = make_url(url)
    if (
        parsed.get_backend_name() != "postgresql"
        or parsed.host not in {"localhost", "127.0.0.1", "::1", "postgres"}
        or not (
            (parsed.database or "").endswith(("_test", "_ci")) or parsed.database == "donut_e2e"
        )
    ):
        raise ValueError("Use disposable loopback/CI PostgreSQL ending in _test or _ci")
    return "postgresql"


def read_junit(path: Path) -> list[dict]:
    records = []
    for case in ElementTree.parse(path).getroot().iter("testcase"):
        state = "passed"
        for tag in ("failure", "error", "skipped"):
            if case.find(tag) is not None:
                state = {"failure": "failed", "error": "error", "skipped": "skipped"}[tag]
                break
        module = case.get("classname", "").replace(".", "/") + ".py"
        records.append({"node": module + "::" + case.get("name", ""), "state": state})
    return records


def baseline_status(records: list[dict], exit_code: int, missing: list[str]) -> str:
    if exit_code or any(row["state"] in {"failed", "error"} for row in records):
        return "failed"
    if not records or missing or any(row["state"] == "skipped" for row in records):
        return "incomplete"
    return "passed"


def evaluate(
    rows: list[dict], records: list[dict], delivery: list[dict] | None = None
) -> list[dict]:
    results = []
    for row in rows:
        evidence = [
            record
            for record in records
            if record["node"].split("[", 1)[0] in row["baseline_checks"]
        ]
        missing = [
            node
            for node in row["baseline_checks"]
            if not any(record["node"].split("[", 1)[0] == node for record in evidence)
        ]
        delivery_nodes = row.get("delivery_checks", [])
        delivered = [r for r in (delivery or []) if r["node"].split("[", 1)[0] in delivery_nodes]
        observed = {r["node"].split("[", 1)[0] for r in delivered}
        delivery_state = baseline_status(
            delivered, 0, [n for n in delivery_nodes if n not in observed]
        )
        acceptance = (
            "failed"
            if delivery_state == "failed"
            else "partial"
            if delivery_state == "passed"
            else "blocked"
        )
        results.append(
            {
                **row,
                "baseline_state": baseline_status(evidence, 0, missing),
                "baseline_evidence": evidence,
                "missing_baseline_checks": missing,
                "delivery_state": delivery_state,
                "delivery_evidence": delivered,
                "acceptance_state": acceptance,
            }
        )
    return results


def git(*args: str) -> str | None:
    executable = shutil.which("git")
    if not executable:
        return None
    result = subprocess.run(  # noqa: S603
        [executable, *args], cwd=ROOT, text=True, capture_output=True, check=False
    )
    return result.stdout.strip() if result.returncode == 0 else None


def source_snapshot(root: Path) -> dict:
    """Hash tested source even in an exported copy with no Git metadata."""
    patterns = [
        "backend/app/**/*.py",
        "backend/alembic/**/*.py",
        "backend/scripts/**/*.py",
        "backend/tests/**/*.py",
        "backend/tests/fixtures/**/*.json",
        "backend/sql/**/*.sql",
        "frontend/src/**/*.ts",
        "frontend/src/**/*.tsx",
        "frontend/e2e/**/*.ts",
        "frontend/playwright.cf08.config.ts",
        "frontend/package.json",
        "frontend/pnpm-lock.yaml",
        "backend/pyproject.toml",
        "backend/uv.lock",
        "backend/alembic.ini",
        "docs/client-feedback-2026-11-06/acceptance-matrix.json",
    ]
    files = {
        p.relative_to(root).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
        for pattern in patterns
        for p in sorted(root.glob(pattern))
        if p.is_file()
    }
    digest = hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()
    return {"sha256": digest, "files": files}


def source_reference(root: Path) -> dict:
    manifest = root / "MR97-source-manifest.json"
    if not manifest.is_file():
        return {"commit": None, "kind": "unversioned_copy"}
    data = json.loads(manifest.read_text(encoding="utf-8"))
    commit = data.get("source_commit", "")
    if len(commit) != 40 or any(char not in "0123456789abcdef" for char in commit):
        raise ValueError("Source manifest requires a full hexadecimal commit")
    return {"commit": commit, "kind": "exported_reference"}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--strict", action="store_true")
    parser.add_argument(
        "--delivery", action="store_true", help="Also expose known delivery blockers"
    )
    parser.add_argument("--output", type=Path, default=BACKEND / "test-results/cf08")
    args = parser.parse_args()
    matrix_bytes = MATRIX.read_bytes()
    rows = validate_matrix(json.loads(matrix_bytes))
    dialect = database_kind(os.environ.get("TEST_DATABASE_URL"))
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    # Unique run directories prevent stale XML from a previous successful run.
    run = output / datetime.now(UTC).strftime("%Y%m%dT%H%M%S%fZ")
    run.mkdir()
    (run / "matrix-snapshot.json").write_bytes(matrix_bytes)
    source_before = source_snapshot(ROOT)
    reference = source_reference(ROOT)
    head = git("rev-parse", "HEAD")
    command = [
        sys.executable,
        "-m",
        "pytest",
        *BASELINE_FILES,
        "-q",
        "--tb=short",
        f"--junitxml={run / 'junit.xml'}",
        f"--basetemp={run / 'tmp'}",
    ]
    environment = os.environ.copy()
    started = datetime.now(UTC).isoformat()
    # A fixed argument list; neither shell execution nor a production target.
    result = subprocess.run(command, cwd=BACKEND, env=environment, check=False)  # noqa: S603
    records = read_junit(run / "junit.xml") if (run / "junit.xml").is_file() else []
    delivery = {"state": "not_run", "records": []}
    delivery_exit = 0
    if args.delivery:
        environment["CF08_CHECK_DELIVERY"] = "1"
        delivery_command = [
            sys.executable,
            "-m",
            "pytest",
            "tests/test_cf_acceptance_delivery.py",
            "-q",
            "--tb=short",
            f"--junitxml={run / 'delivery-junit.xml'}",
            f"--basetemp={run / 'delivery-tmp'}",
        ]
        delivery_result = subprocess.run(  # noqa: S603
            delivery_command, cwd=BACKEND, env=environment, check=False
        )
        delivery_records = (
            read_junit(run / "delivery-junit.xml") if (run / "delivery-junit.xml").is_file() else []
        )
        delivery_exit = delivery_result.returncode or (0 if delivery_records else 1)
        delivery = {
            "state": baseline_status(delivery_records, delivery_exit, []),
            "records": delivery_records,
            "command": delivery_command,
        }
    missing_files = [
        file
        for file in BASELINE_FILES
        if not any(record["node"].startswith(file + "::") for record in records)
    ]
    checks = evaluate(rows, records, delivery["records"])
    status = baseline_status(records, result.returncode, missing_files)
    source_after = source_snapshot(ROOT)
    source_changed = source_before["sha256"] != source_after["sha256"]
    (run / "source-snapshot.json").write_text(
        json.dumps(source_before, indent=2) + "\n", encoding="utf-8"
    )
    report = {
        "schema_version": 1,
        "commit": head or reference["commit"],
        "source_kind": "git_worktree" if head else reference["kind"],
        "working_tree": git("status", "--porcelain") if head else None,
        "source_sha256": source_before["sha256"],
        "source_changed_during_run": source_changed,
        "evidence_valid": not source_changed,
        "matrix_sha256": hashlib.sha256(matrix_bytes).hexdigest(),
        "matrix_changed_during_run": MATRIX.read_bytes() != matrix_bytes,
        "started_utc": started,
        "finished_utc": datetime.now(UTC).isoformat(),
        "environment": {
            "level": "ci" if os.environ.get("CI") else "local",
            "python": platform.python_version(),
            "os": platform.system(),
            "database": dialect,
            "external_storage": (
                "mock" if os.environ.get("CHECKPOINT_TEST_ENDPOINT") else "disabled"
            ),
            "independent_worm_verified": False,
        },
        "command": command,
        "baseline": {
            "state": status,
            "exit_code": result.returncode,
            "counts": {
                state: sum(r["state"] == state for r in records)
                for state in ("passed", "failed", "error", "skipped")
            },
            "missing_files": missing_files,
        },
        "core_acceptance": "blocked",
        "governance_acceptance": "blocked",
        "delivery_checks": delivery,
        "browser": {"state": "not_run", "reason": "Use the recorded real-application trial gates"},
        "deployed": {"state": "not_run"},
        "client": {"state": "not_run"},
        "requirements": checks,
    }
    (run / "report.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    lines = [
        "# CF-08 acceptance evidence",
        "",
        f"Commit: `{report['commit']}`",
        f"Source: {report['source_kind']} / SHA-256 `{report['source_sha256']}`",
        f"Source unchanged during tests: **{not source_changed}**",
        f"Environment: {report['environment']['level']} / {dialect}",
        f"Baseline: **{status}** — {report['baseline']['counts']}",
        "",
        "Core refactor acceptance: **BLOCKED**. Governance acceptance: **BLOCKED**.",
        "Browser, deployed and client checks: **NOT RUN**. Independent WORM: **NOT VERIFIED**.",
        "Baseline success does not establish delivery. Skips are never acceptance passes.",
        f"Opt-in delivery checks: **{delivery['state']}** (separate from baseline).",
        "",
        "| Requirement | Baseline | Acceptance | Remaining gate |",
        "| --- | --- | --- | --- |",
    ]
    for check in checks:
        lines.append(
            f"| {check['id']} | {check['baseline_state']} | {check['acceptance_state']} | "
            + check["delivery_gate"].replace("|", "\\|")
            + " |"
        )
    (run / "report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"Baseline: {status}; core: blocked; governance: blocked. Report: {run / 'report.md'}")
    if result.returncode or delivery_exit or not records or missing_files or source_changed:
        return 1
    return 2 if args.strict else 0


if __name__ == "__main__":
    raise SystemExit(main())
