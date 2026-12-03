"""Make the engagement or SOW reference of a case optional.

For the first Demo a case is created from its subject and description alone;
the reference is completed later (EA-22, EA-27). Existing cases
and their references are kept unchanged.
"""

import sqlalchemy as sa

from alembic import op

revision = "0004_optional_business_reference"
down_revision = "0003_cases"
branch_labels = None
depends_on = None

INDEX = "ix_cases_business_reference"


def _replace_column_sqlite(*, nullable: bool) -> None:
    # SQLite cannot change NOT NULL in place. Rebuilding `cases` would drop a table
    # that blockers reference, so the column is replaced instead: add, copy, drop, rename.
    op.drop_index(INDEX, table_name="cases")
    op.add_column(
        "cases",
        sa.Column(
            "business_reference_new",
            sa.String(100),
            nullable=nullable,
            server_default=None if nullable else "",
        ),
    )
    op.execute("UPDATE cases SET business_reference_new = business_reference")
    op.drop_column("cases", "business_reference")
    op.alter_column("cases", "business_reference_new", new_column_name="business_reference")
    op.create_index(INDEX, "cases", ["business_reference"])


def upgrade() -> None:
    dialect = op.get_bind().dialect.name
    if dialect == "postgresql":
        op.alter_column("cases", "business_reference", existing_type=sa.String(100), nullable=True)
    elif dialect == "sqlite":
        _replace_column_sqlite(nullable=True)
    else:
        raise RuntimeError("This migration supports PostgreSQL and SQLite only.")


def downgrade() -> None:
    # A case without a reference cannot go back to a schema that requires one, and
    # inventing a value would falsify the record. Complete or remove those cases first.
    bind = op.get_bind()
    missing = bind.scalar(sa.text("SELECT count(*) FROM cases WHERE business_reference IS NULL"))
    if missing:
        raise RuntimeError(
            f"{missing} case(s) have no business reference; the column cannot be made required."
        )
    if bind.dialect.name == "postgresql":
        op.alter_column("cases", "business_reference", existing_type=sa.String(100), nullable=False)
    else:
        _replace_column_sqlite(nullable=False)
