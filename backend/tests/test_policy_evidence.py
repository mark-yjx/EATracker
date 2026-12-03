"""EA-68: independently retained policy evidence and weekly bulletins.

Storage tests run against the local Moto fixture (CHECKPOINT_TEST_ENDPOINT), each
with its own Object Lock bucket. Moto exercises the S3 calls only: every result is
labelled ``mock_only`` and never claims real locked retention.
"""

import json
import os
from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.exc import DBAPIError
from test_policy_publication import LATE, PS, preview, publish

from app.core.config import Settings
from app.modules.policy_evidence import service
from app.modules.policy_evidence.models import (
    PolicyBulletin,
    PolicyEvidenceJob,
    PolicyEvidenceProof,
)
from app.modules.policy_evidence.store import RetentionError, S3ObjectLockStore
from app.modules.review_policy.models import PsCodePolicyRevision

STATUS = "/api/policy-evidence/status"
BULLETINS = "/api/policy-evidence/bulletins"
NOW = datetime(2026, 10, 7, 0, 30, tzinfo=UTC)  # Wednesday of ISO week 2026-W41


def _settings(runtime, **values) -> Settings:
    base = runtime["settings"].model_dump()
    return Settings(**{**base, **values})


@pytest.fixture
def evidence(runtime):
    """Settings for a fresh Moto Object Lock bucket, wired into the running app."""
    endpoint = os.environ.get("CHECKPOINT_TEST_ENDPOINT")
    if not endpoint:
        pytest.skip("Set CHECKPOINT_TEST_ENDPOINT to run against the local Moto fixture.")
    settings = _settings(
        runtime,
        evidence_storage_mode="moto",
        evidence_endpoint_url=endpoint,
        evidence_bucket=f"donut-evidence-{uuid4().hex[:20]}",
        evidence_region="ap-southeast-2",
        evidence_access_key_id="mock-only",
        evidence_secret_access_key="mock-only",
        evidence_session_token="mock-only",
        evidence_retention_days=1,
        bulletin_start_date=date(2026, 9, 21),
    )
    client = S3ObjectLockStore._client(settings)
    client.create_bucket(
        Bucket=settings.evidence_bucket,
        CreateBucketConfiguration={"LocationConstraint": "ap-southeast-2"},
        ObjectLockEnabledForBucket=True,
    )
    runtime["app"].state.settings = settings
    yield settings
    runtime["app"].state.settings = runtime["settings"]


def _publish(admin, values=None, version=0):
    frozen = preview(admin, values or PS, expected_policy_version=version)
    assert frozen.status_code == 201, frozen.text
    published = publish(admin, frozen.json())
    assert published.status_code == 200, published.text
    return published.json()


def _run(runtime, settings, now=NOW, store=None):
    with runtime["factory"]() as db:
        service.record_pending(db, now)
        delivery = service.deliver_pending(db, settings, now, store=store)
        return delivery


def _verify(runtime, settings, now=NOW):
    with runtime["factory"]() as db:
        row = service.verify(db, settings, now)
        return row.status, row.summary


def _codes(summary):
    return {finding["code"] for finding in summary["findings"]}


# --------------------------------------------------------------------- configuration


def test_evidence_storage_needs_explicit_separate_configuration(runtime):
    common = {
        "evidence_storage_mode": "moto",
        "evidence_endpoint_url": "http://127.0.0.1:5517",
        "evidence_bucket": "donut-policy-evidence-local",
        "evidence_region": "ap-southeast-2",
        "evidence_access_key_id": "mock-only",
        "evidence_secret_access_key": "mock-only",
        "evidence_session_token": "mock-only",
    }
    with pytest.raises(ValueError, match="explicit retention period"):
        _settings(runtime, **common)
    with pytest.raises(ValueError, match="separately controlled bucket"):
        _settings(
            runtime,
            **common,
            evidence_retention_days=1,
            checkpoint_storage_mode="moto",
            checkpoint_endpoint_url="http://127.0.0.1:5517",
            checkpoint_bucket="donut-policy-evidence-local",
            checkpoint_region="ap-southeast-2",
            checkpoint_access_key_id="mock-only",
            checkpoint_secret_access_key="mock-only",
            checkpoint_session_token="mock-only",
        )
    with pytest.raises(ValueError, match="local mock endpoint"):
        _settings(runtime, **{**common, "evidence_endpoint_url": "https://s3.amazonaws.com"})
    with pytest.raises(ValueError, match="not a custom URL"):
        _settings(runtime, **{**common, "evidence_storage_mode": "s3"}, evidence_retention_days=1)


def test_disabled_storage_never_claims_retention(admin, ops_a, runtime):
    _publish(admin)
    with runtime["factory"]() as db:
        assert service.record_pending(db, NOW) == 1
        assert service.verify(db, runtime["settings"], NOW).status == "not_configured"
    body = ops_a.get(STATUS).json()
    assert body["storage"] == {
        "mode": "disabled",
        "assurance": "not_configured",
        "retention_days": None,
        "custodian": None,
        "locked_retention_verified": False,
    }
    assert body["evidence"]["pending"] == 1 and body["evidence"]["retained"] == 0
    assert body["verification"]["status"] == "not_configured"
    assert body["bulletins"] == {
        "schedule_configured": False,
        "latest_period": None,
        "missing_periods": [],
        "stale": False,
    }
    assert set(body["decisions_pending"]) == {
        "storage_account_and_custodian",
        "retention_period",
        "publication_schedule_start",
        "personal_signature_identity",
    }


# --------------------------------------------------------------------- AC1 retained proof


def test_proof_identifies_content_version_and_compliance_retention(admin, ops_a, runtime, evidence):
    receipt = _publish(admin)
    assert _run(runtime, evidence) == {"retained": 1, "failed": 0}
    with runtime["factory"]() as db:
        job = db.scalar(select(PolicyEvidenceJob))
        proof = db.scalar(select(PolicyEvidenceProof))
        assert job is not None and proof is not None
        package = json.loads(job.body)
        assert (job.subject_ref, job.object_key) == (
            "ps_code:1",
            "policy-evidence/ps_code/0000000001.json",
        )
        assert package["values"]["required_from_stage"] == PS["required_from_stage"]
        assert package["previous_values"]["required_from_stage"] is None
        assert package["publication"]["submission_id"] == receipt["submission_id"]
        assert package["audit"]["event_type"] == "ps_policy.published"
        assert package["audit"]["event_hash"]
        assert package["signature"] == {"status": "not_available"}
        assert "case_id" not in job.body  # aggregate impact only
        assert proof.content_sha256 == job.content_sha256
        assert proof.object_version_id and proof.lock_mode == "COMPLIANCE"
        until = proof.retain_until
        until = until if until.tzinfo else until.replace(tzinfo=UTC)
        assert until > datetime.now(UTC) + timedelta(hours=23)  # store enforces real time
        assert (proof.storage_mode, proof.assurance) == ("moto", "mock_only")
        head = S3ObjectLockStore._client(evidence).head_object(
            Bucket=evidence.evidence_bucket, Key=job.object_key, VersionId=proof.object_version_id
        )
        assert head["ObjectLockMode"] == "COMPLIANCE"
    assert _verify(runtime, evidence)[0] == "verified"
    body = ops_a.get(STATUS).json()
    # A passing verification on the mock never becomes a locked-retention claim.
    assert body["storage"]["assurance"] == "mock_only"
    assert body["storage"]["locked_retention_verified"] is False
    assert body["verification"]["status"] == "verified"
    assert body["evidence"] == {"pending": 0, "failing": [], "retained": 1}


def test_the_database_cannot_label_a_mock_proof_as_locked_retention(admin, runtime, evidence):
    _publish(admin)
    _run(runtime, evidence)
    with runtime["factory"]() as db:
        with pytest.raises(DBAPIError):
            db.execute(update(PolicyEvidenceProof).values(assurance="locked_retention_verified"))
        db.rollback()


def test_retry_after_success_is_idempotent(admin, runtime, evidence):
    _publish(admin)
    _run(runtime, evidence)
    with runtime["factory"]() as db:
        job = db.scalar(select(PolicyEvidenceJob))
        proof = db.scalar(select(PolicyEvidenceProof))
        assert job is not None and proof is not None
        again = S3ObjectLockStore(evidence).retain(
            job.object_key, job.body.encode(), proof.retain_until
        )
    assert again.version_id == proof.object_version_id
    with pytest.raises(RetentionError) as conflict:
        S3ObjectLockStore(evidence).retain(job.object_key, b"{}", proof.retain_until)
    assert conflict.value.code == "content_mismatch"


# --------------------------------------------------------------------- AC2 tamper detection


def test_overwritten_or_deleted_retained_objects_are_detected(admin, runtime, evidence):
    _publish(admin)
    _publish(admin, {**PS, "required_from_stage": "Approved"}, version=1)
    _run(runtime, evidence)
    client = S3ObjectLockStore._client(evidence)
    first, second = (
        "policy-evidence/ps_code/0000000001.json",
        "policy-evidence/ps_code/0000000002.json",
    )
    client.put_object(
        Bucket=evidence.evidence_bucket,
        Key=first,
        Body=b'{"replaced":true}',
        ObjectLockMode="COMPLIANCE",
        ObjectLockRetainUntilDate=NOW + timedelta(days=2),
    )
    client.delete_object(Bucket=evidence.evidence_bucket, Key=second)  # adds a delete marker
    status, summary = _verify(runtime, evidence)
    assert status == "conflict"
    assert {"retained_versions_changed", "retained_object_delete_marker"} <= _codes(summary)


def test_changed_local_history_is_detected_by_an_independent_run(admin, runtime, evidence):
    _publish(admin)
    _run(runtime, evidence)
    assert _verify(runtime, evidence)[0] == "verified"
    with runtime["engine"].begin() as connection:
        if connection.dialect.name == "sqlite":
            connection.exec_driver_sql('DROP TRIGGER "ps_code_policy_revisions_no_update"')
        else:
            connection.exec_driver_sql(
                "ALTER TABLE ps_code_policy_revisions "
                "DISABLE TRIGGER ps_code_policy_revisions_no_mutation"
            )
        connection.execute(
            update(PsCodePolicyRevision).values(reason="Rewritten after the decision")
        )
    status, summary = _verify(runtime, evidence)
    assert status == "conflict"
    assert {"local_history_changed"} <= _codes(summary)


def test_removed_local_evidence_record_is_detected(admin, runtime, evidence):
    _publish(admin)
    _run(runtime, evidence)
    with runtime["engine"].begin() as connection:
        if connection.dialect.name == "sqlite":
            for trigger in (
                "policy_evidence_proofs_no_delete",
                "policy_evidence_jobs_no_delete",
            ):
                connection.exec_driver_sql(f'DROP TRIGGER "{trigger}"')
        else:
            connection.exec_driver_sql(
                "ALTER TABLE policy_evidence_proofs "
                "DISABLE TRIGGER policy_evidence_proofs_no_mutation"
            )
            connection.exec_driver_sql(
                "ALTER TABLE policy_evidence_jobs "
                "DISABLE TRIGGER policy_evidence_jobs_fixed_content"
            )
        connection.execute(delete(PolicyEvidenceProof))
        connection.execute(delete(PolicyEvidenceJob))
    status, summary = _verify(runtime, evidence)
    assert status == "conflict"
    assert "local_history_missing" in _codes(summary)


# --------------------------------------------------------------------- AC3 failures


class _FailingStore:
    assurance = "mock_only"

    def __init__(self, code):
        self.code = code

    def retain(self, *_):
        raise RetentionError(self.code)

    def check(self, *_):
        raise RetentionError(self.code)

    def inventory(self, *_):
        raise RetentionError("inventory_unavailable")


@pytest.mark.parametrize("code", ["write_failed", "content_mismatch", "retention_not_compliance"])
def test_failed_write_or_read_back_is_visible_and_retried(admin, ops_a, runtime, evidence, code):
    _publish(admin, LATE)
    assert _run(runtime, evidence, store=_FailingStore(code)) == {"retained": 0, "failed": 1}
    failing = ops_a.get(STATUS).json()["evidence"]
    assert failing["pending"] == 1 and failing["retained"] == 0
    assert failing["failing"][0]["last_error_code"] == code
    assert failing["failing"][0]["attempts"] == 1
    with runtime["factory"]() as db:
        assert db.scalar(select(func.count()).select_from(PolicyEvidenceProof)) == 0
    assert _run(runtime, evidence) == {"retained": 1, "failed": 0}
    recovered = ops_a.get(STATUS).json()["evidence"]
    assert recovered == {"pending": 0, "failing": [], "retained": 1}


def test_a_bucket_without_object_lock_is_refused(admin, runtime, evidence):
    plain = f"donut-plain-{uuid4().hex[:20]}"
    S3ObjectLockStore._client(evidence).create_bucket(
        Bucket=plain, CreateBucketConfiguration={"LocationConstraint": "ap-southeast-2"}
    )
    settings = evidence.model_copy(update={"evidence_bucket": plain})
    _publish(admin)
    assert _run(runtime, settings) == {"retained": 0, "failed": 1}
    with runtime["factory"]() as db:
        job = db.scalar(select(PolicyEvidenceJob))
        assert job is not None
        assert (job.status, job.last_error_code) == ("pending", "object_lock_not_enabled")


def test_unreadable_store_makes_verification_unavailable(admin, runtime, evidence):
    _publish(admin)
    with runtime["factory"]() as db:
        row = service.verify(db, evidence, NOW, store=_FailingStore("x"))
    assert (row.status, row.summary["reason"]) == ("unavailable", "inventory_unavailable")


def test_scheduled_policy_is_not_ready_without_locked_retention(admin, ops_a, runtime, evidence):
    at = (runtime["clock"]() + timedelta(days=2)).isoformat()
    frozen = preview(admin, LATE, effective_at=at).json()
    assert publish(admin, frozen).status_code == 200
    [pending] = ops_a.get(STATUS).json()["scheduled_policies"]
    assert (pending["policy_kind"], pending["evidence"], pending["evidence_ready"]) == (
        "late_payment",
        "not_recorded",
        False,
    )
    _run(runtime, evidence)
    [retained] = ops_a.get(STATUS).json()["scheduled_policies"]
    # Retained on the mock store: recorded, but still not locked-retention ready.
    assert (retained["evidence"], retained["evidence_ready"]) == ("retained", False)


# --------------------------------------------------------------------- AC4 bulletins


def test_one_bulletin_per_completed_week_including_missed_and_empty(admin, runtime, evidence):
    _publish(admin)  # recorded on Wednesday 7 Oct 2026 (week 2026-W41)
    later = datetime(2026, 10, 19, 3, tzinfo=UTC)  # Monday 14:00 of 2026-W43 in Sydney
    with runtime["factory"]() as db:
        service.record_pending(db, NOW)  # recorded, not yet retained
        assert service.generate_due(db, evidence, later) == 4
        assert service.generate_due(db, evidence, later) == 0  # retried run
        rows = db.scalars(select(PolicyBulletin).order_by(PolicyBulletin.period_start)).all()
    assert [row.period_key for row in rows] == ["2026-W39", "2026-W40", "2026-W41", "2026-W42"]
    assert [row.content["status"] for row in rows] == [
        "no_change",
        "no_change",
        "changes",
        "no_change",
    ]
    assert all(row.revision == 1 for row in rows)
    # Earlier weeks were published only by this later run: accounted for as late.
    assert [row.content["generated_late"] for row in rows] == [True, True, True, False]
    [change] = rows[2].content["changes"]
    assert (change["policy_kind"], change["version"], change["previous_version"]) == (
        "ps_code",
        1,
        0,
    )
    assert change["old_values"]["required_from_stage"] is None
    assert change["new_values"]["required_from_stage"] == PS["required_from_stage"]
    assert change["actor"]["display_name"] and change["reason"]
    assert change["effective_at"] and change["verification"]["status"] == "pending"
    assert set(change["aggregate_impact"]) == {
        "basis",
        "evaluated_open_cases",
        "affected_open_cases",
        "evaluated_at",
    }
    assert rows[2].content["audit_chain"]["valid"] is True
    with runtime["factory"]() as db:
        # Bulletins are retained like policy evidence.
        assert {
            job.object_key
            for job in db.scalars(
                select(PolicyEvidenceJob).where(PolicyEvidenceJob.subject_kind == "bulletin")
            )
        } == {f"policy-bulletins/{row.period_key}/0001.json" for row in rows}


def test_week_boundary_is_monday_midnight_in_sydney(runtime, evidence):
    sunday_late = datetime(2026, 10, 18, 12, 59, tzinfo=UTC)  # 23:59 Sunday in Sydney
    monday = datetime(2026, 10, 18, 13, 0, tzinfo=UTC)  # 00:00 Monday in Sydney
    assert [key for key, *_ in service.due_periods(evidence, sunday_late)][-1] == "2026-W41"
    assert [key for key, *_ in service.due_periods(evidence, monday)][-1] == "2026-W42"


def test_status_shows_missed_periods_until_published(ops_a, runtime, evidence):
    runtime["clock"].current = datetime(2026, 10, 7, 0, 5, tzinfo=UTC)
    body = ops_a.get(STATUS).json()["bulletins"]
    assert body["missing_periods"] == ["2026-W39", "2026-W40"]
    assert body["stale"] is True
    with runtime["factory"]() as db:
        service.generate_due(db, evidence, runtime["clock"]())
    body = ops_a.get(STATUS).json()["bulletins"]
    assert (body["stale"], body["latest_period"]) == (False, "2026-W40")


# --------------------------------------------------------------------- AC5 immutability


def _first_bulletin(runtime, evidence):
    with runtime["factory"]() as db:
        service.generate_due(db, evidence, datetime(2026, 10, 7, tzinfo=UTC))
        return db.scalar(select(PolicyBulletin).order_by(PolicyBulletin.period_start).limit(1))


@pytest.mark.parametrize("operation", ["update", "delete", "truncate"])
def test_published_bulletins_cannot_be_edited_or_removed(runtime, evidence, operation):
    if operation == "truncate" and runtime["engine"].dialect.name != "postgresql":
        pytest.skip("TRUNCATE is a PostgreSQL guarantee.")
    _first_bulletin(runtime, evidence)
    with runtime["factory"]() as db:
        statement = (
            update(PolicyBulletin).values(content={"status": "rewritten"})
            if operation == "update"
            else delete(PolicyBulletin)
            if operation == "delete"
            else text("TRUNCATE policy_bulletins CASCADE")
        )
        with pytest.raises(DBAPIError):
            db.execute(statement)
        db.rollback()


def test_correction_is_a_new_linked_bulletin(admin, ops_a, runtime, evidence):
    original = _first_bulletin(runtime, evidence)
    assert original is not None
    path = f"{BULLETINS}/{original.id}/corrections"
    assert ops_a.post(path, json={"reason": "Wrong"}).status_code == 403
    assert admin.post(path, json={"reason": "  "}).status_code == 422
    corrected = admin.post(path, json={"reason": "Verification state was stale"})
    assert corrected.status_code == 201, corrected.text
    body = corrected.json()
    assert (body["period_key"], body["revision"], body["supersedes_id"]) == (
        original.period_key,
        2,
        str(original.id),
    )
    assert body["content"]["supersedes"]["content_sha256"] == original.content_sha256
    assert body["content"]["correction_reason"] == "Verification state was stale"
    again = admin.post(path, json={"reason": "Correct the old one again"})
    assert (again.status_code, again.json()["error"]["code"]) == (409, "BULLETIN_SUPERSEDED")
    unchanged = ops_a.get(f"{BULLETINS}/{original.id}").json()
    assert unchanged["content_sha256"] == original.content_sha256
    assert unchanged["revision"] == 1
    listed = ops_a.get(BULLETINS).json()
    assert [(item["period_key"], item["revision"]) for item in listed] == [
        ("2026-W40", 1),
        ("2026-W39", 2),
        ("2026-W39", 1),
    ]


def test_bulletins_exclude_case_data(admin, ops_a, runtime, evidence):
    from case_helpers import MINIMAL, create

    create(ops_a, MINIMAL)
    _publish(admin)
    with runtime["factory"]() as db:
        service.generate_due(db, evidence, datetime(2026, 10, 13, tzinfo=UTC))
        rows = db.scalars(select(PolicyBulletin)).all()
    text_ = json.dumps([row.content for row in rows])
    assert "case_id" not in text_ and "case_version" not in text_
    assert MINIMAL.get("employee_name", "\0") not in text_


def test_bulletin_and_status_reads_need_policy_read_access(sign_in, runtime, evidence):
    _first_bulletin(runtime, evidence)
    supervisor = sign_in("supervisor")
    assert supervisor.get(STATUS).status_code == 403
    assert supervisor.get(BULLETINS).status_code == 403


def test_migration_downgrade_refuses_to_discard_evidence(tmp_path):
    from test_cases_migration import database_at

    from alembic import command

    before, after = "0033_policy_publication", "0034_policy_evidence_bulletins"
    with database_at(tmp_path, before) as (engine, migrate):
        migrate(command.upgrade, after)
        migrate(command.downgrade, before)
        migrate(command.upgrade, after)
        with engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO policy_evidence_verifications "
                    "(id, status, assurance, summary, verified_at) VALUES "
                    "(:id, 'not_configured', 'not_configured', '{}', :at)"
                ),
                {"id": uuid4().hex, "at": NOW.isoformat()},
            )
        with pytest.raises(RuntimeError, match="Retain policy evidence"):
            migrate(command.downgrade, before)
