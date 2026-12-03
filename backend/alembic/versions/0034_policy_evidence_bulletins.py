"""Policy evidence jobs, insert-only proofs/verifications and weekly bulletins (EA-68)."""

import sqlalchemy as sa

from alembic import op

revision = "0034_policy_evidence_bulletins"
down_revision = "0033_policy_publication"
branch_labels = None
depends_on = None

INSERT_ONLY = ("policy_evidence_proofs", "policy_evidence_verifications", "policy_bulletins")


def upgrade() -> None:
    op.create_table(
        "policy_evidence_jobs",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("subject_kind", sa.String(20), nullable=False),
        sa.Column("subject_ref", sa.String(80), nullable=False),
        sa.Column("object_key", sa.String(300), nullable=False, unique=True),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("content_sha256", sa.String(64), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("last_error_code", sa.String(64)),
        sa.Column("last_attempt_at", sa.DateTime(timezone=True)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "subject_kind IN ('policy_revision', 'bulletin')", name="ck_evidence_job_subject"
        ),
        sa.CheckConstraint("status IN ('pending', 'retained')", name="ck_evidence_job_status"),
        sa.CheckConstraint("length(content_sha256) = 64", name="ck_evidence_job_hash"),
        sa.UniqueConstraint("subject_kind", "subject_ref", name="uq_evidence_job_subject"),
    )
    op.create_table(
        "policy_evidence_proofs",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "job_id",
            sa.Uuid(),
            sa.ForeignKey("policy_evidence_jobs.id"),
            nullable=False,
            unique=True,
        ),
        sa.Column("object_key", sa.String(300), nullable=False),
        sa.Column("object_version_id", sa.String(200), nullable=False),
        sa.Column("content_sha256", sa.String(64), nullable=False),
        sa.Column("lock_mode", sa.String(20), nullable=False),
        sa.Column("retain_until", sa.DateTime(timezone=True), nullable=False),
        sa.Column("storage_mode", sa.String(20), nullable=False),
        sa.Column("assurance", sa.String(40), nullable=False),
        sa.Column("custodian", sa.String(200)),
        sa.Column("verified_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("storage_mode IN ('moto', 's3')", name="ck_evidence_proof_storage"),
        sa.CheckConstraint(
            "(storage_mode = 's3' AND assurance = 'locked_retention_verified') OR "
            "(storage_mode = 'moto' AND assurance = 'mock_only')",
            name="ck_evidence_proof_assurance",
        ),
    )
    op.create_table(
        "policy_evidence_verifications",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("assurance", sa.String(40), nullable=False),
        sa.Column("summary", sa.JSON(), nullable=False),
        sa.Column("verified_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "status IN ('verified', 'pending', 'conflict', 'unavailable', 'not_configured')",
            name="ck_evidence_verification_status",
        ),
    )
    op.create_table(
        "policy_bulletins",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("period_key", sa.String(10), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("supersedes_id", sa.Uuid(), sa.ForeignKey("policy_bulletins.id")),
        sa.Column("period_start", sa.Date(), nullable=False),
        sa.Column("period_end", sa.Date(), nullable=False),
        sa.Column("content", sa.JSON(), nullable=False),
        sa.Column("content_sha256", sa.String(64), nullable=False),
        sa.Column("correction_reason", sa.String(1000)),
        sa.Column("created_by_user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="RESTRICT")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("period_key", "revision", name="uq_policy_bulletin_period_revision"),
        sa.CheckConstraint("revision >= 1", name="ck_policy_bulletin_revision"),
        sa.CheckConstraint(
            "(revision = 1 AND supersedes_id IS NULL AND correction_reason IS NULL) OR "
            "(revision > 1 AND supersedes_id IS NOT NULL "
            "AND length(trim(correction_reason)) > 0)",
            name="ck_policy_bulletin_correction",
        ),
        sa.CheckConstraint("length(content_sha256) = 64", name="ck_policy_bulletin_hash"),
    )
    sqlite = op.get_bind().dialect.name == "sqlite"
    if not sqlite:
        op.execute(
            "CREATE FUNCTION reject_policy_evidence_mutation() RETURNS trigger "
            "LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'policy evidence is append-only' "
            "USING ERRCODE = '42501'; END; $$"
        )
        op.execute("REVOKE ALL ON policy_evidence_jobs FROM PUBLIC")
    for table in INSERT_ONLY:
        if sqlite:
            for action in ("UPDATE", "DELETE"):
                op.execute(
                    f"CREATE TRIGGER {table}_no_{action.lower()} BEFORE {action} ON {table} "
                    "BEGIN SELECT RAISE(ABORT, 'policy evidence is append-only'); END"
                )
        else:
            op.execute(f"REVOKE ALL ON {table} FROM PUBLIC")
            op.execute(
                f"CREATE TRIGGER {table}_no_mutation BEFORE UPDATE OR DELETE ON {table} "
                "FOR EACH ROW EXECUTE FUNCTION reject_policy_evidence_mutation()"
            )
            op.execute(
                f"CREATE TRIGGER {table}_no_truncate BEFORE TRUNCATE ON {table} "
                "FOR EACH STATEMENT EXECUTE FUNCTION reject_policy_evidence_mutation()"
            )
    # Jobs keep their bytes: only status, attempts and error metadata may change.
    if sqlite:
        op.execute(
            "CREATE TRIGGER policy_evidence_jobs_no_delete BEFORE DELETE ON policy_evidence_jobs "
            "BEGIN SELECT RAISE(ABORT, 'policy evidence is append-only'); END"
        )
        op.execute(
            "CREATE TRIGGER policy_evidence_jobs_fixed_content BEFORE UPDATE OF id, subject_kind, "
            "subject_ref, object_key, body, content_sha256, created_at ON policy_evidence_jobs "
            "BEGIN SELECT RAISE(ABORT, 'policy evidence is append-only'); END"
        )
    else:
        op.execute(
            "CREATE FUNCTION reject_policy_evidence_job_rewrite() RETURNS trigger "
            "LANGUAGE plpgsql AS $$ BEGIN "
            "IF TG_OP = 'DELETE' OR NEW.id IS DISTINCT FROM OLD.id "
            "OR NEW.subject_kind IS DISTINCT FROM OLD.subject_kind "
            "OR NEW.subject_ref IS DISTINCT FROM OLD.subject_ref "
            "OR NEW.object_key IS DISTINCT FROM OLD.object_key "
            "OR NEW.body IS DISTINCT FROM OLD.body "
            "OR NEW.content_sha256 IS DISTINCT FROM OLD.content_sha256 "
            "OR NEW.created_at IS DISTINCT FROM OLD.created_at "
            "OR (OLD.status = 'retained' AND NEW.status IS DISTINCT FROM OLD.status) THEN "
            "RAISE EXCEPTION 'policy evidence is append-only' USING ERRCODE = '42501'; "
            "END IF; IF TG_OP = 'DELETE' THEN RETURN OLD; END IF; RETURN NEW; END; $$"
        )
        op.execute(
            "CREATE TRIGGER policy_evidence_jobs_fixed_content BEFORE UPDATE OR DELETE "
            "ON policy_evidence_jobs FOR EACH ROW "
            "EXECUTE FUNCTION reject_policy_evidence_job_rewrite()"
        )
        op.execute(
            "CREATE TRIGGER policy_evidence_jobs_no_truncate BEFORE TRUNCATE "
            "ON policy_evidence_jobs FOR EACH STATEMENT "
            "EXECUTE FUNCTION reject_policy_evidence_mutation()"
        )


def downgrade() -> None:
    connection = op.get_bind()
    for table in ("policy_evidence_jobs", *INSERT_ONLY):
        if connection.scalar(sa.select(sa.func.count()).select_from(sa.table(table))):
            raise RuntimeError("Retain policy evidence and bulletins; use a forward migration.")
    for table in ("policy_bulletins", "policy_evidence_verifications", "policy_evidence_proofs"):
        op.drop_table(table)
    op.drop_table("policy_evidence_jobs")
    if connection.dialect.name != "sqlite":
        op.execute("DROP FUNCTION reject_policy_evidence_job_rewrite()")
        op.execute("DROP FUNCTION reject_policy_evidence_mutation()")
