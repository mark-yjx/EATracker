"""Keep Payment Reference letter case; refuse case-only variants (Phase 3 package 03, R05).

Earlier imports stored upper-cased references (canonical version 1). From now on a
reference keeps its case and punctuation. Existing rows are not rewritten: they are
already unique when upper-cased, so the new case-insensitive unique index holds for
them. The index stops a later import from creating a second obligation whose
reference differs only by letter case from an existing one.
"""

import sqlalchemy as sa

from alembic import op

revision = "0027_payment_reference_identity"
down_revision = "0026_allocation_foundations"
branch_labels = None
depends_on = None

INDEX = "uq_case_import_references_team_reference_ci"


def upgrade() -> None:
    op.create_index(
        INDEX,
        "case_import_references",
        ["operations_team_id", sa.text("lower(payment_reference)")],
        unique=True,
    )


def downgrade() -> None:
    # Version 1 code upper-cases references and compares them exactly. Refuse to go
    # back while a stored reference would no longer match that rule.
    mixed = op.get_bind().scalar(
        sa.text(
            "SELECT count(*) FROM case_import_references "
            "WHERE payment_reference <> upper(payment_reference)"
        )
    )
    if mixed:
        raise RuntimeError("Cannot downgrade while Payment References keep lower-case letters.")
    op.drop_index(INDEX, table_name="case_import_references")
