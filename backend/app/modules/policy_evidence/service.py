"""Recording, retention, weekly bulletins and independent verification.

Network I/O never runs inside a database transaction. A job is claimed (attempt
counted) and committed first; the result is committed afterwards. A failed write,
read-back or retention check leaves the job pending with a stable error code, so a
later run retries it and the dashboard shows the failure.
"""

from datetime import UTC, date, datetime, time, timedelta
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.deadlines import SYDNEY
from app.core.errors import ApiError
from app.modules.accounts.models import User
from app.modules.allocations.locking import begin_write, lock_keys
from app.modules.audit.chain import verify_chain
from app.modules.policy_evidence import packages
from app.modules.policy_evidence.models import (
    PolicyBulletin,
    PolicyEvidenceJob,
    PolicyEvidenceProof,
    PolicyEvidenceVerification,
)
from app.modules.policy_evidence.store import (
    RetentionError,
    RetentionStore,
    assurance_for,
    open_store,
    retain_until,
)
from app.security.policies import require_capability, require_operations
from app.security.principal import Principal

BULLETIN_FORMAT = "donut-policy-bulletin-v1"
LATE_AFTER = timedelta(days=1)
PREFIXES = ("policy-evidence/", "policy-bulletins/")


def _utc(value: datetime) -> datetime:
    return (value if value.tzinfo else value.replace(tzinfo=UTC)).astimezone(UTC)


def _read_access(principal: Principal) -> None:
    if "account_admin" not in principal.capabilities:
        require_operations(principal)


# ---------------------------------------------------------------- recording


def _add_job(db: Session, kind: str, ref: str, key: str, body: bytes, now: datetime) -> None:
    db.add(
        PolicyEvidenceJob(
            subject_kind=kind,
            subject_ref=ref,
            object_key=key,
            body=body.decode(),
            content_sha256=packages.sha256(body),
            status="pending",
            attempts=0,
            created_at=now,
        )
    )


def record_pending(db: Session, now: datetime) -> int:
    """Queue an evidence package for every policy revision that has none yet."""
    begin_write(db)
    lock_keys(db, ["policy-evidence:record"])
    known = set(
        db.scalars(
            select(PolicyEvidenceJob.subject_ref).where(
                PolicyEvidenceJob.subject_kind == "policy_revision"
            )
        )
    )
    added = 0
    for kind, row in packages.revisions(db):
        ref = f"{kind}:{row.version}"  # type: ignore[attr-defined]
        if ref in known:
            continue
        body = packages.canonical(packages.revision_package(db, kind, row))
        _add_job(db, "policy_revision", ref, packages.revision_key(kind, row.version), body, now)  # type: ignore[attr-defined]
        added += 1
    db.commit()
    return added


# ---------------------------------------------------------------- retention


def deliver_pending(
    db: Session,
    settings: Settings,
    now: datetime,
    *,
    store: RetentionStore | None = None,
    limit: int = 100,
) -> dict[str, int]:
    """Try each pending job once; a failure does not stop later jobs.

    ``now`` is the recorded attempt time. Retain-until uses the wall clock, because
    the store enforces retention against real time.
    """
    if not 1 <= limit <= 1000:
        raise ValueError("Evidence delivery limit must be between 1 and 1000.")
    store = store or open_store(settings)
    retained = failed = 0
    tried: set[UUID] = set()
    for _ in range(limit):
        next_job = db.scalar(
            select(PolicyEvidenceJob.id)
            .where(PolicyEvidenceJob.status == "pending", PolicyEvidenceJob.id.not_in(tried))
            .order_by(PolicyEvidenceJob.created_at, PolicyEvidenceJob.object_key)
            .limit(1)
        )
        if next_job is None:
            break
        # Each job is tried once per run, so one failure cannot block the rest.
        tried.add(next_job)
        try:
            deliver_job(db, settings, store, now, next_job)
            retained += 1
        except RetentionError:
            failed += 1
    return {"retained": retained, "failed": failed}


def deliver_job(
    db: Session, settings: Settings, store: RetentionStore, now: datetime, job_id: UUID
) -> None:
    job = db.get(PolicyEvidenceJob, job_id)
    if job is None or job.status != "pending":
        return
    key, body = job.object_key, job.body.encode()
    job.attempts += 1
    job.last_attempt_at = now
    db.commit()
    try:
        retained = store.retain(key, body, retain_until(settings, datetime.now(UTC)))
    except RetentionError as exc:
        db.rollback()
        failed = db.get(PolicyEvidenceJob, job_id)
        if failed is not None:
            failed.last_error_code = exc.code[:64]
            db.commit()
        raise
    job = db.get(PolicyEvidenceJob, job_id)
    if job is None:
        raise RuntimeError("Evidence job disappeared during delivery.")
    db.add(
        PolicyEvidenceProof(
            job_id=job_id,
            object_key=key,
            object_version_id=retained.version_id,
            content_sha256=job.content_sha256,
            lock_mode=retained.lock_mode,
            retain_until=retained.retain_until,
            storage_mode=settings.evidence_storage_mode,
            assurance=retained.assurance,
            custodian=settings.evidence_custodian,
            verified_at=now,
        )
    )
    job.status = "retained"
    job.last_error_code = None
    db.commit()


# ---------------------------------------------------------------- bulletins


def period_of(day: date) -> tuple[str, date, date]:
    """ISO week in Sydney: Monday 00:00 to the next Monday 00:00 (end exclusive)."""
    start = day - timedelta(days=day.weekday())
    year, week, _ = start.isocalendar()
    return f"{year}-W{week:02d}", start, start + timedelta(days=7)


def _sydney_start(day: date) -> datetime:
    return datetime.combine(day, time(0), SYDNEY).astimezone(UTC)


def due_periods(settings: Settings, now: datetime) -> list[tuple[str, date, date]]:
    if settings.bulletin_start_date is None:
        return []
    today = _utc(now).astimezone(SYDNEY).date()
    _, current_start, _ = period_of(today)
    _, start, end = period_of(settings.bulletin_start_date)
    periods = []
    while end <= current_start:
        periods.append(period_of(start))
        start, end = end, end + timedelta(days=7)
    return periods


def _evidence_state(db: Session, ref: str) -> dict:
    job = db.scalar(
        select(PolicyEvidenceJob).where(
            PolicyEvidenceJob.subject_kind == "policy_revision",
            PolicyEvidenceJob.subject_ref == ref,
        )
    )
    if job is None:
        return {"status": "not_recorded", "assurance": "not_configured"}
    proof = db.scalar(select(PolicyEvidenceProof).where(PolicyEvidenceProof.job_id == job.id))
    if proof is None:
        return {
            "status": "pending",
            "assurance": "not_configured",
            "attempts": job.attempts,
            "last_error_code": job.last_error_code,
        }
    return {
        "status": "retained",
        "assurance": proof.assurance,
        "object_version_id": proof.object_version_id,
        "retain_until": packages.instant(proof.retain_until),
    }


def bulletin_content(
    db: Session, period_key: str, start: date, end: date, now: datetime, *, revision: int
) -> dict:
    begins, ends = _sydney_start(start), _sydney_start(end)
    changes = []
    for kind, row in packages.revisions(db):
        recorded = _utc(row.created_at)  # type: ignore[attr-defined]
        if not begins <= recorded < ends:
            continue
        package = packages.revision_package(db, kind, row)
        actor = db.get(User, row.changed_by_user_id)  # type: ignore[attr-defined]
        changes.append(
            {
                "policy_kind": kind,
                "version": package["version"],
                "previous_version": package["previous_version"],
                "old_values": package["previous_values"],
                "new_values": package["values"],
                "actor": {
                    "user_id": package["actor_user_id"],
                    "display_name": actor.display_name if actor else None,
                },
                "reason": package["reason"],
                "recorded_at": package["recorded_at"],
                "effective_at": package["effective_at"],
                "aggregate_impact": (package["publication"] or {}).get("aggregate_impact"),
                "verification": _evidence_state(db, f"{kind}:{package['version']}"),
            }
        )
    changes.sort(key=lambda item: (item["recorded_at"], item["policy_kind"], item["version"]))
    chain_valid, broken = verify_chain(db)
    return {
        "bulletin_format": BULLETIN_FORMAT,
        "period_key": period_key,
        "revision": revision,
        "period_start": start.isoformat(),
        "period_end_exclusive": end.isoformat(),
        "timezone": "Australia/Sydney",
        "status": "changes" if changes else "no_change",
        "change_count": len(changes),
        "changes": changes,
        "audit_chain": {"valid": chain_valid, "broken_sequence": broken},
        "generated_at": packages.instant(now),
        "generated_late": _utc(now) > ends + LATE_AFTER,
    }


def _bulletin_key(period_key: str, revision: int) -> str:
    return f"policy-bulletins/{period_key}/{revision:04d}.json"


def _insert_bulletin(
    db: Session,
    period: tuple[str, date, date],
    now: datetime,
    *,
    revision: int,
    supersedes: PolicyBulletin | None = None,
    reason: str | None = None,
    actor: UUID | None = None,
) -> PolicyBulletin:
    key, start, end = period
    content = bulletin_content(db, key, start, end, now, revision=revision)
    if supersedes is not None:
        content["supersedes"] = {
            "bulletin_id": str(supersedes.id),
            "revision": supersedes.revision,
            "content_sha256": supersedes.content_sha256,
        }
        content["correction_reason"] = reason
    body = packages.canonical(content)
    row = PolicyBulletin(
        period_key=key,
        revision=revision,
        supersedes_id=supersedes.id if supersedes else None,
        period_start=start,
        period_end=end,
        content=content,
        content_sha256=packages.sha256(body),
        correction_reason=reason,
        created_by_user_id=actor,
        created_at=now,
    )
    db.add(row)
    db.flush()
    _add_job(db, "bulletin", str(row.id), _bulletin_key(key, revision), body, now)
    return row


def generate_due(db: Session, settings: Settings, now: datetime) -> int:
    """Create one original bulletin per completed period, including missed ones.

    Retries and concurrent runs are idempotent: the period key and revision are
    unique, and a run that loses the race keeps the bulletin already published.
    """
    created = 0
    for period in due_periods(settings, now):
        if db.scalar(select(PolicyBulletin.id).where(PolicyBulletin.period_key == period[0])):
            continue
        try:
            begin_write(db)
            lock_keys(db, [f"policy-bulletin:{period[0]}"])
            if db.scalar(select(PolicyBulletin.id).where(PolicyBulletin.period_key == period[0])):
                db.rollback()
                continue
            _insert_bulletin(db, period, now, revision=1)
            db.commit()
            created += 1
        except IntegrityError:
            db.rollback()
    return created


def correct_bulletin(
    db: Session, principal: Principal, bulletin_id: UUID, reason: str, now: datetime
) -> PolicyBulletin:
    """Publish a new linked revision; the earlier snapshot stays unchanged."""
    require_capability(principal, "account_admin")
    reason = reason.strip()
    if not reason:
        raise ApiError(422, "VALIDATION_ERROR", "Explain why this bulletin is corrected.")
    try:
        begin_write(db)
        original = db.get(PolicyBulletin, bulletin_id)
        if original is None:
            raise ApiError(404, "NOT_FOUND", "The requested bulletin was not found.")
        lock_keys(db, [f"policy-bulletin:{original.period_key}"])
        latest = db.scalar(
            select(PolicyBulletin)
            .where(PolicyBulletin.period_key == original.period_key)
            .order_by(PolicyBulletin.revision.desc())
            .limit(1)
        )
        if latest is None or latest.id != original.id:
            raise ApiError(
                409, "BULLETIN_SUPERSEDED", "Correct the latest revision of this bulletin."
            )
        row = _insert_bulletin(
            db,
            (original.period_key, original.period_start, original.period_end),
            now,
            revision=original.revision + 1,
            supersedes=original,
            reason=reason,
            actor=principal.user_id,
        )
        db.commit()
        return row
    except Exception:
        db.rollback()
        raise


# ---------------------------------------------------------------- verification


def verify(
    db: Session, settings: Settings, now: datetime, *, store: RetentionStore | None = None
) -> PolicyEvidenceVerification:
    """Independent check of local history against the retained objects.

    Detects changed or removed local history, missing or overwritten retained
    objects, retention that is no longer COMPLIANCE, and a broken audit chain.
    """
    assurance = assurance_for(settings)
    findings: list[dict] = []
    status = "verified"
    if settings.evidence_storage_mode == "disabled":
        return _record(db, "not_configured", assurance, {"findings": []}, now)
    try:
        store = store or open_store(settings)
        inventory = [store.inventory(prefix) for prefix in PREFIXES]
    except RetentionError as exc:
        return _record(db, "unavailable", assurance, {"reason": exc.code, "findings": []}, now)
    versions = {key: ids for part in inventory for key, ids in part.versions.items()}
    markers = {key for part in inventory for key in part.delete_markers}

    chain_valid, broken = verify_chain(db)
    if not chain_valid:
        findings.append({"code": "audit_chain_broken", "broken_sequence": broken})

    jobs = {job.object_key: job for job in db.scalars(select(PolicyEvidenceJob))}
    proofs = {proof.object_key: proof for proof in db.scalars(select(PolicyEvidenceProof))}
    expected = {
        packages.revision_key(kind, row.version): packages.canonical(  # type: ignore[attr-defined]
            packages.revision_package(db, kind, row)
        )
        for kind, row in packages.revisions(db)
    }
    for row in db.scalars(select(PolicyBulletin)):
        expected[_bulletin_key(row.period_key, row.revision)] = packages.canonical(row.content)

    for key in sorted(set(versions) - set(jobs)):
        findings.append({"code": "local_history_missing", "object_key": key})
    for key in sorted(markers):
        findings.append({"code": "retained_object_delete_marker", "object_key": key})
    pending = 0
    for key, job in sorted(jobs.items()):
        body = expected.get(key)
        if body is None:
            findings.append({"code": "local_record_missing", "object_key": key})
        elif packages.sha256(body) != job.content_sha256:
            findings.append({"code": "local_history_changed", "object_key": key})
        proof = proofs.get(key)
        if proof is None:
            pending += 1
            continue
        if proof.content_sha256 != job.content_sha256:
            findings.append({"code": "proof_mismatch", "object_key": key})
            continue
        if versions.get(key, set()) != {proof.object_version_id}:
            findings.append({"code": "retained_versions_changed", "object_key": key})
        try:
            store.check(key, proof.object_version_id, job.body.encode())
        except RetentionError as exc:
            findings.append({"code": exc.code, "object_key": key})
    for key in sorted(set(expected) - set(jobs)):
        if key.startswith("policy-evidence/"):
            pending += 1  # recorded by the next worker run
    if findings:
        status = "conflict"
    elif pending:
        status = "pending"
    summary = {
        "findings": findings,
        "objects_checked": len(proofs),
        "pending": pending,
        "audit_chain_valid": chain_valid,
        "signature_evidence": "not_available",
    }
    return _record(db, status, assurance, summary, now)


def _record(
    db: Session, status: str, assurance: str, summary: dict, now: datetime
) -> PolicyEvidenceVerification:
    row = PolicyEvidenceVerification(
        status=status, assurance=assurance, summary=summary, verified_at=now
    )
    db.add(row)
    db.commit()
    return row


# ---------------------------------------------------------------- read model


def status(db: Session, principal: Principal, settings: Settings, now: datetime) -> dict:
    _read_access(principal)
    jobs = db.scalars(
        select(PolicyEvidenceJob)
        .where(PolicyEvidenceJob.status == "pending")
        .order_by(PolicyEvidenceJob.created_at)
    ).all()
    last = db.scalar(
        select(PolicyEvidenceVerification)
        .order_by(PolicyEvidenceVerification.verified_at.desc())
        .limit(1)
    )
    due = due_periods(settings, now)
    published = set(db.scalars(select(PolicyBulletin.period_key).distinct()))
    missing = [key for key, _, _ in due if key not in published]
    latest = db.scalar(
        select(PolicyBulletin)
        .order_by(PolicyBulletin.period_start.desc(), PolicyBulletin.revision.desc())
        .limit(1)
    )
    scheduled = []
    for kind, row in packages.revisions(db):
        at = _utc(row.effective_at or row.created_at)  # type: ignore[attr-defined]
        if at > _utc(now):
            state = _evidence_state(db, f"{kind}:{row.version}")  # type: ignore[attr-defined]
            scheduled.append(
                {
                    "policy_kind": kind,
                    "version": row.version,  # type: ignore[attr-defined]
                    "effective_at": packages.instant(at),
                    "evidence": state["status"],
                    "evidence_ready": state["status"] == "retained"
                    and state["assurance"] == "locked_retention_verified",
                }
            )
    return {
        "storage": {
            "mode": settings.evidence_storage_mode,
            "assurance": assurance_for(settings),
            "retention_days": settings.evidence_retention_days,
            "custodian": settings.evidence_custodian,
            "locked_retention_verified": assurance_for(settings) == "locked_retention_verified"
            and bool(last and last.status == "verified"),
        },
        "evidence": {
            "pending": len(jobs),
            "failing": [
                {
                    "subject_kind": job.subject_kind,
                    "subject_ref": job.subject_ref,
                    "attempts": job.attempts,
                    "last_error_code": job.last_error_code,
                    "last_attempt_at": packages.instant(job.last_attempt_at),
                }
                for job in jobs
                if job.last_error_code
            ],
            "retained": db.scalar(select(func.count()).select_from(PolicyEvidenceProof)) or 0,
        },
        "verification": None
        if last is None
        else {
            "status": last.status,
            "assurance": last.assurance,
            "verified_at": packages.instant(last.verified_at),
            "finding_count": len(last.summary.get("findings", [])),
        },
        "bulletins": {
            "schedule_configured": settings.bulletin_start_date is not None,
            "latest_period": latest.period_key if latest else None,
            "missing_periods": missing,
            "stale": bool(missing),
        },
        "scheduled_policies": scheduled,
        "decisions_pending": [
            name
            for name, unset in (
                ("storage_account_and_custodian", settings.evidence_custodian is None),
                ("retention_period", settings.evidence_retention_days is None),
                ("publication_schedule_start", settings.bulletin_start_date is None),
                ("personal_signature_identity", True),
            )
            if unset
        ],
    }


def list_bulletins(db: Session, principal: Principal, *, limit: int, offset: int) -> list:
    _read_access(principal)
    return list(
        db.scalars(
            select(PolicyBulletin)
            .order_by(PolicyBulletin.period_start.desc(), PolicyBulletin.revision.desc())
            .limit(limit)
            .offset(offset)
        )
    )


def read_bulletin(db: Session, principal: Principal, bulletin_id: UUID) -> PolicyBulletin:
    _read_access(principal)
    row = db.get(PolicyBulletin, bulletin_id)
    if row is None:
        raise ApiError(404, "NOT_FOUND", "The requested bulletin was not found.")
    return row
