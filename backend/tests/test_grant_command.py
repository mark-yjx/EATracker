"""The maintainer CLI must be explicit, development-only, and release its engine."""

import runpy
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from app.modules.accounts import grant


@pytest.fixture
def command(monkeypatch):
    monkeypatch.setattr(
        "sys.argv", ["grant", "--username", "synthetic-user", "--capability", "case_supervisor"]
    )
    engine = MagicMock()
    factory = MagicMock()
    operation = MagicMock(return_value=True)
    monkeypatch.setattr(grant, "Settings", lambda: SimpleNamespace(environment="development"))
    monkeypatch.setattr(grant, "make_engine", MagicMock(return_value=engine))
    monkeypatch.setattr(grant, "make_session_factory", MagicMock(return_value=factory))
    monkeypatch.setattr(grant, "grant_capability", operation)
    return engine, factory, operation


@pytest.mark.parametrize("created", [True, False])
def test_cli_reports_grant_or_existing_capability(command, capsys, created):
    engine, factory, operation = command
    operation.return_value = created
    grant.main()
    operation.assert_called_once_with(factory().__enter__(), "synthetic-user", "case_supervisor")
    assert capsys.readouterr().out.strip() == (
        "Capability granted." if created else "The account already has this capability."
    )
    engine.dispose.assert_called_once_with()


def test_cli_refuses_non_development_environment_before_connecting(command, monkeypatch, capsys):
    monkeypatch.setattr(grant, "Settings", lambda: SimpleNamespace(environment="production"))
    with pytest.raises(SystemExit) as stopped:
        grant.main()
    assert stopped.value.code == 2
    assert "only in the development environment" in capsys.readouterr().err
    grant.make_engine.assert_not_called()


def test_cli_surfaces_account_validation_and_disposes_engine(command, capsys):
    engine, _, operation = command
    operation.side_effect = grant.GrantError("Account not found; nothing was changed")
    with pytest.raises(SystemExit) as stopped:
        grant.main()
    assert stopped.value.code == 2
    assert "Account not found; nothing was changed" in capsys.readouterr().err
    engine.dispose.assert_called_once_with()


def test_module_entrypoint_exposes_cli_help_without_database(monkeypatch, capsys):
    monkeypatch.setattr("sys.argv", ["grant", "--help"])
    with pytest.raises(SystemExit) as stopped:
        runpy.run_module("app.modules.accounts.grant", run_name="__main__")
    assert stopped.value.code == 0
    assert "--username" in capsys.readouterr().out
