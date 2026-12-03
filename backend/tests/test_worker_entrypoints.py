"""Exercise worker commands and fail-closed boundaries without changing process limits.

The existing subprocess integration tests keep enforcing real Linux resource limits.
These tests replace only OS limits/external adapters so command paths can be measured
inside pytest without imposing a worker's memory limit on the whole test process.
"""

import io
import json
import resource
import runpy
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from app.core import config
from app.db import session
from app.modules.audit import checkpoints
from app.modules.policy_evidence import service as evidence


@pytest.fixture
def command_runtime(monkeypatch):
    settings = SimpleNamespace(checkpoint_storage_mode="s3", evidence_storage_mode="s3")
    engine = Mock()
    db = object()
    context = Mock()
    context.__enter__ = Mock(return_value=db)
    context.__exit__ = Mock(return_value=False)
    factory = Mock(return_value=context)
    monkeypatch.setattr(config, "Settings", lambda: settings)
    monkeypatch.setattr(session, "make_engine", Mock(return_value=engine))
    monkeypatch.setattr(session, "make_session_factory", Mock(return_value=factory))
    return settings, engine, db, factory


@pytest.mark.parametrize("command", ["worker", "verify_checkpoints"])
def test_audit_commands_require_explicit_storage(command_runtime, monkeypatch, command):
    settings, _, _, _ = command_runtime
    settings.checkpoint_storage_mode = "disabled"
    with pytest.raises(SystemExit, match="Set explicit DONUT_CHECKPOINT"):
        runpy.run_module(f"app.modules.audit.{command}", run_name="__main__")
    session.make_engine.assert_not_called()


def test_audit_delivery_reports_verified_count_and_disposes(command_runtime, monkeypatch, capsys):
    settings, engine, _, factory = command_runtime
    deliver = Mock(return_value=3)
    monkeypatch.setattr(checkpoints, "deliver_pending", deliver)
    runpy.run_module("app.modules.audit.worker", run_name="__main__")
    deliver.assert_called_once_with(factory, settings)
    assert capsys.readouterr().out.strip() == "Verified and anchored 3 audit checkpoint(s)."
    engine.dispose.assert_called_once_with()


def test_audit_delivery_failure_disposes_without_claiming_success(
    command_runtime, monkeypatch, capsys
):
    _, engine, _, _ = command_runtime
    monkeypatch.setattr(checkpoints, "deliver_pending", Mock(side_effect=OSError("offline")))
    with pytest.raises(OSError, match="offline"):
        runpy.run_module("app.modules.audit.worker", run_name="__main__")
    assert capsys.readouterr().out == ""
    engine.dispose.assert_called_once_with()


@pytest.mark.parametrize("status,exit_code", [("anchored", 0), ("conflict", 1)])
def test_checkpoint_verification_returns_the_report_status(
    command_runtime, monkeypatch, capsys, status, exit_code
):
    settings, engine, db, _ = command_runtime
    report = {"status": status, "checked": 2}
    verify = Mock(return_value=report)
    monkeypatch.setattr(checkpoints, "verify_checkpoint_history", verify)
    with pytest.raises(SystemExit) as stopped:
        runpy.run_module("app.modules.audit.verify_checkpoints", run_name="__main__")
    assert stopped.value.code == exit_code
    assert json.loads(capsys.readouterr().out) == report
    verify.assert_called_once_with(db, settings)
    engine.dispose.assert_called_once_with()


@pytest.mark.parametrize("verify_only", [True, False])
@pytest.mark.parametrize("status", ["verified", "conflict", "unavailable"])
def test_policy_worker_orders_actions_and_fails_on_unverified_storage(
    command_runtime, monkeypatch, capsys, verify_only, status
):
    _, engine, _, _ = command_runtime
    monkeypatch.setattr("sys.argv", ["policy-worker", *(["--verify-only"] if verify_only else [])])
    calls = []
    for name, result in [
        ("record_pending", 2),
        ("generate_due", 1),
        ("deliver_pending", {"delivered": 3}),
    ]:
        monkeypatch.setattr(
            evidence, name, lambda *args, name=name, result=result: (calls.append(name), result)[1]
        )
    monkeypatch.setattr(
        evidence,
        "verify",
        lambda *args: (calls.append("verify"), SimpleNamespace(status=status, assurance="checked"))[
            1
        ],
    )
    if status == "verified":
        runpy.run_module("app.modules.policy_evidence.worker", run_name="__main__")
    else:
        with pytest.raises(SystemExit) as stopped:
            runpy.run_module("app.modules.policy_evidence.worker", run_name="__main__")
        assert stopped.value.code == 1
    assert calls == (
        ["verify"]
        if verify_only
        else ["record_pending", "generate_due", "deliver_pending", "verify"]
    )
    report = json.loads(capsys.readouterr().out)
    assert report["verification"] == {"status": status, "assurance": "checked"}
    assert ("delivery" in report) is not verify_only
    engine.dispose.assert_called_once_with()


def test_policy_worker_refuses_disabled_storage_before_opening_database(
    command_runtime, monkeypatch
):
    settings, _, _, _ = command_runtime
    settings.evidence_storage_mode = "disabled"
    monkeypatch.setattr("sys.argv", ["policy-worker"])
    with pytest.raises(SystemExit, match="Set explicit DONUT_EVIDENCE"):
        runpy.run_module("app.modules.policy_evidence.worker", run_name="__main__")
    session.make_engine.assert_not_called()


@pytest.fixture
def pdf_runtime(monkeypatch):
    limits = Mock()
    monkeypatch.setattr(resource, "setrlimit", limits)
    monkeypatch.setattr("sys.stdin", SimpleNamespace(buffer=io.BytesIO(b"%PDF-synthetic")))
    return limits


@pytest.mark.parametrize("module", ["file_comparison.pdf_worker", "email_intake.pdf_text"])
def test_pdf_workers_extract_real_digital_and_scanned_pages(
    pdf_runtime, monkeypatch, capsys, module
):
    from test_email_extraction import pdf_bytes

    for blank in [False, True]:
        monkeypatch.setattr("sys.stdin", SimpleNamespace(buffer=io.BytesIO(pdf_bytes(blank=blank))))
        with pytest.raises(SystemExit) as stopped:
            runpy.run_module(f"app.modules.{module}", run_name="__main__")
        assert stopped.value.code == 0
        result = json.loads(capsys.readouterr().out)
        pages = result if isinstance(result, list) else result["pages"]
        assert len(pages) == 1
        assert (pages[0] == "") is blank
    assert pdf_runtime.call_args_list[0].args == (resource.RLIMIT_CPU, (5, 5))
    assert pdf_runtime.call_args_list[1].args == (
        resource.RLIMIT_AS,
        (512 * 1024 * 1024, 512 * 1024 * 1024),
    )


@pytest.mark.parametrize("module", ["file_comparison.pdf_worker", "email_intake.pdf_text"])
def test_pdf_workers_refuse_unsupported_memory_bound(pdf_runtime, monkeypatch, capsys, module):
    pdf_runtime.side_effect = [None, OSError("memory bound unavailable")]
    with pytest.raises(SystemExit) as stopped:
        runpy.run_module(f"app.modules.{module}", run_name="__main__")
    assert stopped.value.code == 1
    assert capsys.readouterr().out == ""


@pytest.mark.parametrize("content", [b"not a pdf", b"%PDF-" + b"x" * (1024 * 1024)])
def test_comparison_pdf_worker_refuses_invalid_or_oversized_input(
    pdf_runtime, monkeypatch, capsys, content
):
    monkeypatch.setattr("sys.stdin", SimpleNamespace(buffer=io.BytesIO(content)))
    with pytest.raises(SystemExit) as stopped:
        runpy.run_module("app.modules.file_comparison.pdf_worker", run_name="__main__")
    assert stopped.value.code == 1
    assert capsys.readouterr().out == ""


@pytest.mark.parametrize(
    "encrypted,count,text",
    [(True, 1, "x"), (False, 0, ""), (False, 51, "x"), (False, 1, "x" * 250_001)],
)
def test_comparison_pdf_worker_refuses_encryption_page_and_text_limits(
    pdf_runtime, monkeypatch, capsys, encrypted, count, text
):
    monkeypatch.setattr(
        "pypdf.PdfReader",
        Mock(
            return_value=SimpleNamespace(
                is_encrypted=encrypted,
                pages=[SimpleNamespace(extract_text=lambda **kwargs: text)] * count,
            )
        ),
    )
    with pytest.raises(SystemExit) as stopped:
        runpy.run_module("app.modules.file_comparison.pdf_worker", run_name="__main__")
    assert stopped.value.code == 1
    assert capsys.readouterr().out == ""


@pytest.mark.parametrize("count,text", [(51, "x"), (1, "x" * 64_000)])
def test_email_pdf_worker_never_reports_partial_extraction_as_complete(
    pdf_runtime, monkeypatch, capsys, count, text
):
    monkeypatch.setattr("app.modules.evidence.service.validate_file", Mock())
    monkeypatch.setattr(
        "pypdf.PdfReader",
        Mock(
            return_value=SimpleNamespace(pages=[SimpleNamespace(extract_text=lambda: text)] * count)
        ),
    )
    with pytest.raises(SystemExit) as stopped:
        runpy.run_module("app.modules.email_intake.pdf_text", run_name="__main__")
    assert stopped.value.code == 1
    assert capsys.readouterr().out == ""


@pytest.mark.parametrize("module", ["file_comparison.pdf_worker", "email_intake.pdf_text"])
def test_pdf_parser_errors_return_failure_without_extracted_content(
    pdf_runtime, monkeypatch, capsys, module
):
    monkeypatch.setattr("pypdf.PdfReader", Mock(side_effect=ValueError("invalid document")))
    monkeypatch.setattr("app.modules.evidence.service.validate_file", Mock())
    with pytest.raises(SystemExit) as stopped:
        runpy.run_module(f"app.modules.{module}", run_name="__main__")
    assert stopped.value.code == 1
    assert capsys.readouterr().out == ""
