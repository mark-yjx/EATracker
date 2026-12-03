"""SMTP opt-in, team boundary, stable private identity and durable delivery retry."""

import json
from email import message_from_bytes
from email.policy import default
from uuid import uuid4

import pytest
from pydantic import SecretStr
from sqlalchemy import select

from app.core.config import Settings
from app.core.smtp_mailbox import MailboxConfig, read_config, write_config
from app.modules.accounts.models import User, UserCapability
from app.modules.email_intake import router, smtp_samples
from scripts import mailpit_worker
from scripts.setup_smtp_mailbox import USERNAME, provision


@pytest.fixture
def config():
    return MailboxConfig(
        receiver_token=SecretStr("synthetic-" + "a" * 32),
        user_id=uuid4(),
        team_id=uuid4(),
        recipient="payments@donut.test",
    )


def test_private_configuration_loads_receiver_without_disclosing_secret(tmp_path, config):
    path = tmp_path / "config.json"
    write_config(path, config)
    assert path.stat().st_mode & 0o077 == 0
    assert read_config(path) == config
    settings = Settings(environment="test", smtp_mailbox_config_file=str(path))
    assert settings.email_intake_enabled
    assert settings.email_intake_team_id == config.team_id
    assert config.receiver_token.get_secret_value() not in repr(settings)
    path.write_text('{"receiver_token":"do-not-leak"}')
    with pytest.raises(ValueError, match="missing or invalid") as failure:
        read_config(path)
    assert "do-not-leak" not in str(failure.value)


def test_setup_is_additive_repeatable_and_refuses_changed_identity(runtime, tmp_path):
    path = tmp_path / "config.json"
    with runtime["factory"]() as db:
        first = provision(db, "ops-a", path)
    before = path.read_bytes()
    with runtime["factory"]() as db:
        second = provision(db, "ops-b", path)
        user = db.scalar(select(User).where(User.username == USERNAME))
        assert user.id == first.user_id == second.user_id
        assert list(
            db.scalars(select(UserCapability.capability).where(UserCapability.user_id == user.id))
        ) == ["operations"]
        user.active = False
        db.commit()
    assert before == path.read_bytes()
    with runtime["factory"]() as db, pytest.raises(ValueError, match="refusing to reset"):
        provision(db, "ops-a", path)


def test_setup_rejects_missing_or_non_operations_owner(runtime, tmp_path):
    for username in ("absent", "admin", "inactive"):
        with runtime["factory"]() as db, pytest.raises(ValueError, match="active Operations"):
            provision(db, username, tmp_path / "config.json")
    assert not (tmp_path / "config.json").exists()


def test_smtp_actions_require_opt_in_team_and_csrf(runtime, ops_a, foreign_ops, admin, monkeypatch):
    endpoint = "/api/email-intake/smtp-samples"
    assert ops_a.post(endpoint, json={"kind": "csv"}).status_code == 403
    settings = runtime["settings"]
    settings.smtp_mailbox_config_file = "/synthetic/config.json"
    settings.email_intake_team_id = runtime["team_id"]
    settings.email_intake_recipient = "payments@donut.test"
    sent = []
    monkeypatch.setattr(
        router, "send_sample", lambda kind, recipient: sent.append((kind, recipient)) or 1
    )
    assert ops_a.get("/api/email-intake/smtp-mailbox-access").status_code == 204
    assert foreign_ops.get("/api/email-intake/smtp-mailbox-access").status_code == 403
    assert admin.get("/api/email-intake/smtp-mailbox-access").status_code == 403
    assert (
        foreign_ops.get("/api/email-intake/configuration").json()["smtp_mailbox_enabled"] is False
    )
    assert foreign_ops.post(endpoint, json={"kind": "csv"}).status_code == 403
    assert ops_a.client.post(endpoint, json={"kind": "csv"}).status_code == 403
    assert ops_a.post(endpoint, json={"kind": "arbitrary"}).status_code == 422
    assert not sent
    assert ops_a.post(endpoint, json={"kind": "xlsx"}).status_code == 202
    assert sent == [("xlsx", "payments@donut.test")]

    def unavailable(*_):
        raise OSError("private server detail")

    monkeypatch.setattr(router, "send_sample", unavailable)
    failed = ops_a.post(endpoint, json={"kind": "csv"})
    assert failed.status_code == 503 and "private server detail" not in failed.text


@pytest.mark.parametrize(
    "kind,attachment",
    [
        ("csv", "payment-request.csv"),
        ("xlsx", "payment-request.xlsx"),
        ("text", None),
        ("duplicate", "payment-request.csv"),
    ],
)
def test_samples_keep_fictional_identity_and_expected_attachment(kind, attachment):
    message = message_from_bytes(
        smtp_samples.sample_bytes(kind, "payments@donut.test"), policy=default
    )
    assert message["To"] == "payments@donut.test"
    assert "DEMO-SMTP-" in message["Subject"]
    attachments = list(message.iter_attachments())
    assert [part.get_filename() for part in attachments] == ([attachment] if attachment else [])


def test_worker_retries_same_raw_delivery_after_restart_and_skips_acknowledged(
    tmp_path, config, monkeypatch
):
    raw, receipt = b"Subject: Test\r\n\r\nSynthetic", str(uuid4())
    requests = []
    fail = True

    def exchange(url, data=None, headers=None, **_):
        nonlocal fail
        if "/messages?" in url:
            return json.dumps({"messages": [{"ID": "mail-1"}], "total": 1}).encode()
        if url.endswith("/raw"):
            return raw
        requests.append((data, headers["X-Delivery-ID"]))
        if fail:
            fail = False
            # Represents acknowledgement loss after the receiver has committed.
            raise TimeoutError("do not log sensitive response")
        return json.dumps({"message_id": receipt, "duplicate": True}).encode()

    monkeypatch.setattr(mailpit_worker, "request", exchange)
    monkeypatch.setattr(mailpit_worker.time, "time", lambda: 100)
    path = tmp_path / "worker.sqlite3"
    worker = mailpit_worker.Forwarder(config, path)
    worker.poll_once()
    assert worker.summary()["counts"] == {"retrying": 1}
    worker.poll_once()
    assert len(requests) == 1  # Backoff survives another poll.
    monkeypatch.setattr(mailpit_worker.time, "time", lambda: 140)
    restarted = mailpit_worker.Forwarder(config, path)
    restarted.poll_once()
    restarted.poll_once()
    assert requests == [(raw, "mailpit-mail-1"), (raw, "mailpit-mail-1")]
    assert restarted.summary()["counts"] == {"delivered": 1}
    assert b"do not log" not in path.read_bytes()


def test_worker_paginates_and_rejects_invalid_ack(tmp_path, config, monkeypatch):
    pages = []

    def exchange(url, data=None, headers=None, **_):
        if "/messages?" in url:
            pages.append(url)
            index = len(pages)
            return json.dumps({"messages": [{"ID": f"mail-{index}"}], "total": 2}).encode()
        if url.endswith("/raw"):
            return b"Subject: Test\r\n\r\nSynthetic"
        return b'{"message_id":"not-a-valid-receipt"}'

    monkeypatch.setattr(mailpit_worker, "request", exchange)
    worker = mailpit_worker.Forwarder(config, tmp_path / "worker.sqlite3")
    worker.poll_once()
    assert len(pages) == 2 and "start=1" in pages[1]
    assert worker.summary()["counts"] == {"retrying": 2}
