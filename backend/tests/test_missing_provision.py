from unittest.mock import patch

import pytest

from app.modules.accounts import provision


@pytest.fixture(autouse=True)
def explicit_development_environment(monkeypatch):
    # These CLI tests exercise development-only provisioning, independently of
    # the enclosing CI job's DONUT_ENVIRONMENT=test setting.
    monkeypatch.setenv("DONUT_ENVIRONMENT", "development")


def test_provision_environment_check(capsys):
    with patch(
        "sys.argv",
        [
            "provision.py",
            "--username",
            "qa-test",
            "--display-name",
            "QA",
            "--capability",
            "operations",
            "--team",
            "QA",
        ],
    ):
        with patch("app.modules.accounts.provision.Settings") as mock_settings:
            mock_settings.return_value.environment = "production"
            with pytest.raises(SystemExit):
                provision.main()
    captured = capsys.readouterr()
    assert "available only in the development environment" in captured.err


def test_provision_invalid_username(capsys):
    with patch(
        "sys.argv",
        [
            "provision.py",
            "--username",
            "invalid username!",
            "--display-name",
            "QA",
            "--capability",
            "operations",
            "--team",
            "QA",
        ],
    ):
        with pytest.raises(SystemExit):
            provision.main()
    captured = capsys.readouterr()
    assert "Use a username of" in captured.err


def test_provision_password_mismatch(capsys):
    with patch("getpass.getpass", side_effect=["password1234", "different"]):
        with patch(
            "sys.argv",
            [
                "provision.py",
                "--username",
                "qa-test",
                "--display-name",
                "QA Test",
                "--capability",
                "operations",
                "--team",
                "QA",
            ],
        ):
            with pytest.raises(SystemExit):
                provision.main()
    captured = capsys.readouterr()
    assert "Passwords must match" in captured.err


def test_provision_success():
    with patch("getpass.getpass", side_effect=["password1234", "password1234"]):
        with patch(
            "sys.argv",
            [
                "provision.py",
                "--username",
                "qa-test",
                "--display-name",
                "QA Test User",
                "--capability",
                "operations",
                "--team",
                "QA",
            ],
        ):
            with patch("app.modules.accounts.provision.make_engine"):
                with patch("app.modules.accounts.provision.make_session_factory") as mock_factory:
                    with patch("app.modules.accounts.provision.lock_account_changes"):
                        mock_db = mock_factory.return_value.return_value.__enter__.return_value
                        mock_db.scalar.side_effect = [None, None]
                        provision.main()


def test_provision_display_name_too_long(capsys):
    long_name = "A" * 161
    with patch(
        "sys.argv",
        [
            "provision.py",
            "--username",
            "qa-test",
            "--display-name",
            long_name,
            "--capability",
            "operations",
            "--team",
            "QA",
        ],
    ):
        with pytest.raises(SystemExit):
            provision.main()
    captured = capsys.readouterr()
    assert "Display name must contain" in captured.err


def test_provision_operations_without_team(capsys):
    with patch(
        "sys.argv",
        [
            "provision.py",
            "--username",
            "qa-test",
            "--display-name",
            "QA",
            "--capability",
            "operations",
        ],
    ):
        with pytest.raises(SystemExit):
            provision.main()
    captured = capsys.readouterr()
    assert "requires --team" in captured.err


def test_provision_team_name_too_long(capsys):
    long_team = "T" * 121
    with patch(
        "sys.argv",
        [
            "provision.py",
            "--username",
            "qa-test",
            "--display-name",
            "QA",
            "--capability",
            "operations",
            "--team",
            long_team,
        ],
    ):
        with pytest.raises(SystemExit):
            provision.main()
    captured = capsys.readouterr()
    assert "Team name must contain" in captured.err


def test_provision_account_already_exists(capsys):
    with patch("getpass.getpass", side_effect=["password1234", "password1234"]):
        with patch(
            "sys.argv",
            [
                "provision.py",
                "--username",
                "qa-test",
                "--display-name",
                "QA Test User",
                "--capability",
                "operations",
                "--team",
                "QA",
            ],
        ):
            with patch("app.modules.accounts.provision.make_engine"):
                with patch("app.modules.accounts.provision.make_session_factory") as mock_factory:
                    with patch("app.modules.accounts.provision.lock_account_changes"):
                        mock_db = mock_factory.return_value.return_value.__enter__.return_value
                        mock_db.scalar.return_value = object()

                        with pytest.raises(SystemExit):
                            provision.main()
    captured = capsys.readouterr()
    assert "Account already exists" in captured.err
