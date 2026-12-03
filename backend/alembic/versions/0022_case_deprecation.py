"""Soft-delete marker and paid date for Cases (EA-57).

Adds nullable columns only, so every existing Case stays as it is and none is
deprecated. `paid_at` is back-filled from audit history for Cases that are now
Paid or Reconciled: the latest recorded move into Paid. A Case with no such
event (for example one seeded directly at a late stage) keeps `paid_at` empty,
which the history query reports as "paid date unknown" instead of guessing.
"""

from datetime import UTC, datetime

import sqlalchemy as sa

from alembic import op

revision = "0022_case_deprecation"
down_revision = "0021_case_deprecator_capability"
branch_labels = None
depends_on = None

PAID, RECONCILED = "Paid", "Reconciled"


def _utc(value) -> datetime:
    if isinstance(value, str):
        value = datetime.fromisoformat(value)
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def _backfill_paid_at(connection) -> None:
    cases = sa.table("cases", sa.column("id"), sa.column("stage"), sa.column("paid_at"))
    events = sa.table(
        "audit_events",
        sa.column("entity_kind"),
        sa.column("entity_id"),
        sa.column("occurred_at"),
        sa.column("before_values", sa.JSON),
        sa.column("after_values", sa.JSON),
    )
    completed = {
        str(row.id)
        for row in connection.execute(
            sa.select(cases.c.id).where(cases.c.stage.in_([PAID, RECONCILED]))
        )
    }
    if not completed:
        return
    latest: dict[str, datetime] = {}
    rows = connection.execute(
        sa.select(
            events.c.entity_id,
            events.c.occurred_at,
            events.c.before_values,
            events.c.after_values,
        ).where(events.c.entity_kind == "case", events.c.entity_id.in_(completed))
    )
    for entity_id, occurred_at, before, after in rows:
        if (after or {}).get("stage") != PAID or (before or {}).get("stage") in (None, PAID):
            continue  # only a recorded transition into Paid counts
        when = _utc(occurred_at)
        if entity_id not in latest or when > latest[entity_id]:
            latest[entity_id] = when
    postgres = connection.dialect.name == "postgresql"
    for entity_id, when in latest.items():
        connection.execute(
            cases.update()
            .where(cases.c.id == int(entity_id))
            .values(paid_at=when if postgres else when.replace(tzinfo=None))
        )


def upgrade() -> None:
    op.add_column("cases", sa.Column("deprecated_at", sa.DateTime(timezone=True)))
    if op.get_bind().dialect.name == "sqlite":
        # SQLite can add a nullable column with an inline reference without
        # rebuilding `cases`, which many tables reference.
        op.execute(
            "ALTER TABLE cases ADD COLUMN deprecated_by_user_id CHAR(32) REFERENCES users (id)"
        )
    else:
        op.add_column(
            "cases",
            sa.Column("deprecated_by_user_id", sa.Uuid(), sa.ForeignKey("users.id")),
        )
    op.add_column("cases", sa.Column("deprecation_reason", sa.String(1000)))
    op.add_column("cases", sa.Column("paid_at", sa.DateTime(timezone=True)))
    op.create_index("ix_cases_deprecated_at", "cases", ["deprecated_at"])
    op.create_index("ix_cases_paid_at", "cases", ["paid_at"])
    _backfill_paid_at(op.get_bind())


def downgrade() -> None:
    # Refused while any Case is deprecated: dropping the marker would silently put
    # deprecated Cases back into ordinary work lists.
    deprecated = op.get_bind().scalar(
        sa.text("SELECT count(*) FROM cases WHERE deprecated_at IS NOT NULL")
    )
    if deprecated:
        raise RuntimeError("Cannot downgrade while Cases are deprecated.")
    op.drop_index("ix_cases_paid_at", table_name="cases")
    op.drop_index("ix_cases_deprecated_at", table_name="cases")
    connection = op.get_bind()
    sqlite = connection.dialect.name == "sqlite"
    if sqlite:
        if not connection.connection.driver_connection.in_transaction:
            connection.exec_driver_sql("BEGIN")
        op.execute("PRAGMA defer_foreign_keys=ON")
    with op.batch_alter_table("cases") as batch:
        batch.drop_column("paid_at")
        batch.drop_column("deprecation_reason")
        batch.drop_column("deprecated_by_user_id")
        batch.drop_column("deprecated_at")
    if sqlite:
        if connection.exec_driver_sql("PRAGMA foreign_key_check").all():
            raise RuntimeError("Case deprecation downgrade would break existing foreign keys.")
        op.execute("PRAGMA defer_foreign_keys=OFF")
