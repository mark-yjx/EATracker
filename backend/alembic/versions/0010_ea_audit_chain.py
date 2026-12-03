"""Add hash-linked audit history and transactional checkpoint outbox (EA-7)."""

import hashlib
import json
from datetime import UTC, datetime
from uuid import UUID, uuid4

import sqlalchemy as sa

from alembic import op

revision = "0010_ea_audit_chain"
down_revision = "0009_comment_reactions"
branch_labels = None
depends_on = None

GENESIS_HASH = "0" * 64
ENCODING_VERSION = "donut-audit-jcs-v1"


def _canonical(row: sa.Row, chain_id: str, sequence: int, previous_hash: str) -> str:
    occurred_at = row.occurred_at
    if isinstance(occurred_at, str):
        occurred_at = datetime.fromisoformat(occurred_at)
    if occurred_at.tzinfo is None:
        occurred_at = occurred_at.replace(tzinfo=UTC)
    before_values = row.before_values
    after_values = row.after_values
    if isinstance(before_values, str):
        before_values = json.loads(before_values)
    if isinstance(after_values, str):
        after_values = json.loads(after_values)
    payload = {
        "actor_user_id": _uuid_string(row.actor_user_id),
        "after_values": after_values,
        "before_values": before_values,
        "chain_id": chain_id,
        "encoding_version": ENCODING_VERSION,
        "entity_id": row.entity_id,
        "entity_kind": row.entity_kind,
        "event_id": _uuid_string(row.id),
        "event_type": row.event_type,
        "occurred_at": occurred_at.astimezone(UTC).isoformat(timespec="microseconds"),
        "operations_team_id": _uuid_string(row.operations_team_id)
        if row.operations_team_id
        else None,
        "previous_hash": previous_hash,
        "reason": row.reason,
        "sequence": sequence,
    }
    return json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _digest(payload: str) -> str:
    return hashlib.sha256(b"DONUT-AUDIT-EVENT\0v1\0" + payload.encode("utf-8")).hexdigest()


def _uuid_string(value: object) -> str:
    return str(value if isinstance(value, UUID) else UUID(str(value)))


def upgrade() -> None:
    conn = op.get_bind()
    if conn.dialect.name == "postgresql":
        op.drop_constraint("ck_audit_entity_kind", "audit_events", type_="check")
        op.create_check_constraint(
            "ck_audit_entity_kind",
            "audit_events",
            "entity_kind IN ('case', 'account', 'ea_rule')",
        )
        op.drop_constraint("ck_audit_team_scope", "audit_events", type_="check")
        op.create_check_constraint(
            "ck_audit_team_scope",
            "audit_events",
            "(entity_kind = 'case' AND operations_team_id IS NOT NULL) OR "
            "(entity_kind = 'account' AND operations_team_id IS NULL) OR entity_kind = 'ea_rule'",
        )
    elif conn.dialect.name == "sqlite":
        # Preserve the pre-existing append-only triggers around SQLite's table rebuild.
        op.execute("DROP TRIGGER audit_no_update")
        op.execute("DROP TRIGGER audit_no_delete")
        with op.batch_alter_table("audit_events", recreate="always") as batch:
            batch.drop_constraint("ck_audit_entity_kind", type_="check")
            batch.drop_constraint("ck_audit_team_scope", type_="check")
            batch.create_check_constraint(
                "ck_audit_entity_kind", "entity_kind IN ('case', 'account', 'ea_rule')"
            )
            batch.create_check_constraint(
                "ck_audit_team_scope",
                "(entity_kind = 'case' AND operations_team_id IS NOT NULL) OR "
                "(entity_kind = 'account' AND operations_team_id IS NULL) OR "
                "entity_kind = 'ea_rule'",
            )
        for operation in ("UPDATE", "DELETE"):
            op.execute(
                f"CREATE TRIGGER audit_no_{operation.lower()} BEFORE {operation} ON audit_events "
                "BEGIN SELECT RAISE(ABORT, 'audit history is append-only'); END"
            )
    with op.batch_alter_table(
        "user_capabilities", recreate="always" if conn.dialect.name == "sqlite" else "auto"
    ) as batch:
        batch.drop_constraint("ck_user_capabilities_known", type_="check")
        batch.create_check_constraint(
            "ck_user_capabilities_known",
            "capability IN ('operations', 'account_admin', 'ea_rule_admin')",
        )

    op.create_table(
        "audit_chain_metadata",
        sa.Column("singleton_id", sa.Integer(), primary_key=True),
        sa.Column("chain_id", sa.Uuid(), nullable=False, unique=True),
        sa.Column("encoding_version", sa.String(32), nullable=False),
        sa.CheckConstraint("singleton_id = 1", name="ck_audit_chain_metadata_singleton"),
    )
    op.create_table(
        "audit_chain_entries",
        sa.Column("sequence", sa.Integer(), primary_key=True, autoincrement=False),
        sa.Column("chain_id", sa.Uuid(), nullable=False),
        sa.Column(
            "audit_event_id",
            sa.Uuid(),
            sa.ForeignKey("audit_events.id", ondelete="RESTRICT"),
            nullable=False,
            unique=True,
        ),
        sa.Column("previous_hash", sa.String(64), nullable=False),
        sa.Column("event_hash", sa.String(64), nullable=False, unique=True),
        sa.Column("canonical_payload", sa.String(65536), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("sequence > 0", name="ck_audit_chain_sequence_positive"),
        sa.CheckConstraint("length(previous_hash) = 64", name="ck_audit_chain_previous_hash"),
        sa.CheckConstraint("length(event_hash) = 64", name="ck_audit_chain_event_hash"),
    )
    op.create_index("ix_audit_chain_event", "audit_chain_entries", ["audit_event_id"])
    op.create_table(
        "audit_checkpoint_outbox",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "chain_sequence",
            sa.Integer(),
            sa.ForeignKey("audit_chain_entries.sequence", ondelete="RESTRICT"),
            nullable=False,
            unique=True,
        ),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("delivered_at", sa.DateTime(timezone=True)),
        sa.Column("object_key", sa.String(512)),
        sa.Column("object_version_id", sa.String(256)),
        sa.Column("last_error_code", sa.String(64)),
        sa.CheckConstraint(
            "status IN ('pending', 'anchored', 'failed')", name="ck_checkpoint_outbox_status"
        ),
        sa.CheckConstraint("attempts >= 0", name="ck_checkpoint_outbox_attempts"),
    )
    op.create_index(
        "ix_checkpoint_outbox_status_created",
        "audit_checkpoint_outbox",
        ["status", "created_at"],
    )
    chain_id = uuid4()
    chain_id_value = str(chain_id) if conn.dialect.name == "sqlite" else chain_id
    conn.execute(
        sa.text(
            "INSERT INTO audit_chain_metadata (singleton_id, chain_id, encoding_version) "
            "VALUES (1, :chain_id, :encoding)"
        ),
        {"chain_id": chain_id_value, "encoding": ENCODING_VERSION},
    )

    # Establish a verifiable baseline for pre-existing audit history before adding
    # the append-only guards to the new chain tables.
    previous_hash = GENESIS_HASH
    rows = conn.execute(
        sa.text(
            "SELECT id, entity_kind, entity_id, event_type, actor_user_id, operations_team_id, "
            "occurred_at, before_values, after_values, reason FROM audit_events "
            "ORDER BY occurred_at, id"
        )
    )
    for sequence, row in enumerate(rows, start=1):
        payload = _canonical(row, str(chain_id), sequence, previous_hash)
        digest = _digest(payload)
        conn.execute(
            sa.text(
                "INSERT INTO audit_chain_entries "
                "(sequence, chain_id, audit_event_id, previous_hash, event_hash, "
                "canonical_payload, created_at) "
                "VALUES (:sequence, :chain_id, :event_id, :previous_hash, "
                ":event_hash, :payload, :created_at)"
            ),
            {
                "sequence": sequence,
                "chain_id": chain_id_value,
                "event_id": row.id,
                "previous_hash": previous_hash,
                "event_hash": digest,
                "payload": payload,
                "created_at": row.occurred_at,
            },
        )
        conn.execute(
            sa.text(
                "INSERT INTO audit_checkpoint_outbox "
                "(id, chain_sequence, status, attempts, created_at) "
                "VALUES (:id, :sequence, 'pending', 0, :created_at)"
            ),
            {
                "id": str(uuid4()) if conn.dialect.name == "sqlite" else uuid4(),
                "sequence": sequence,
                "created_at": row.occurred_at,
            },
        )
        previous_hash = digest

    if conn.dialect.name == "postgresql":
        op.execute("REVOKE ALL ON audit_chain_entries, audit_chain_metadata FROM PUBLIC")
        op.execute(
            "CREATE TRIGGER audit_chain_no_mutation BEFORE UPDATE OR DELETE ON audit_chain_entries "
            "FOR EACH ROW EXECUTE FUNCTION reject_audit_mutation()"
        )
        op.execute(
            "CREATE TRIGGER audit_chain_no_truncate BEFORE TRUNCATE ON audit_chain_entries "
            "FOR EACH STATEMENT EXECUTE FUNCTION reject_audit_mutation()"
        )
        op.execute(
            "CREATE TRIGGER audit_chain_metadata_no_mutation BEFORE UPDATE OR DELETE "
            "ON audit_chain_metadata FOR EACH ROW EXECUTE FUNCTION reject_audit_mutation()"
        )
        op.execute(
            "CREATE TRIGGER audit_chain_metadata_no_truncate BEFORE TRUNCATE "
            "ON audit_chain_metadata FOR EACH STATEMENT EXECUTE FUNCTION reject_audit_mutation()"
        )
        op.execute("REVOKE ALL ON audit_checkpoint_outbox FROM PUBLIC")
    elif conn.dialect.name == "sqlite":
        for table in ("audit_chain_entries", "audit_chain_metadata"):
            for operation in ("UPDATE", "DELETE"):
                op.execute(
                    f"CREATE TRIGGER {table}_no_{operation.lower()} BEFORE {operation} ON {table} "
                    "BEGIN SELECT RAISE(ABORT, 'audit chain is append-only'); END"
                )
    else:
        raise RuntimeError("Audit-chain migrations support PostgreSQL and SQLite only.")


def downgrade() -> None:
    op.drop_table("audit_checkpoint_outbox")
    op.drop_table("audit_chain_entries")
    op.drop_table("audit_chain_metadata")
