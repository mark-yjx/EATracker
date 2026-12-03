"""Allow import batches whose rows came from a forwarded email (EA-57).

Only widens the accepted `file_format` values. Existing CSV/XLSX batches are
unchanged; the email intake itself is delivered by EA-55.
"""

from alembic import op

revision = "0023_import_email_format"
down_revision = "0022_case_deprecation"
branch_labels = None
depends_on = None

BEFORE = "file_format IN ('csv', 'xlsx')"
AFTER = "file_format IN ('csv', 'xlsx', 'email')"


def _replace(condition: str) -> None:
    connection = op.get_bind()
    sqlite = connection.dialect.name == "sqlite"
    if sqlite:
        # Rebuilding the table must not trip the rows' reference to their batch.
        if not connection.connection.driver_connection.in_transaction:
            connection.exec_driver_sql("BEGIN")
        op.execute("PRAGMA defer_foreign_keys=ON")
    with op.batch_alter_table(
        "case_import_batches", recreate="always" if sqlite else "auto"
    ) as batch:
        batch.drop_constraint("ck_case_import_file_format", type_="check")
        batch.create_check_constraint("ck_case_import_file_format", condition)
    if sqlite:
        if connection.exec_driver_sql("PRAGMA foreign_key_check").all():
            raise RuntimeError("Import format migration would break existing foreign keys.")
        op.execute("PRAGMA defer_foreign_keys=OFF")


def upgrade() -> None:
    _replace(AFTER)


def downgrade() -> None:
    # Refused (constraint violation) while an email batch exists: dropping support
    # must not silently invalidate retained intake records.
    _replace(BEFORE)
