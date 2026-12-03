"""Add the case_supervisor capability (EA-48).

Supervisor transfer authority is represented explicitly. The migration only
widens the list of known capabilities: no existing account is granted it.
Grant it to a named account with `python -m app.modules.accounts.grant`.
"""

from alembic import op

revision = "0013_case_supervisor_capability"
down_revision = "0012_merge_imports_ea"
branch_labels = None
depends_on = None

BEFORE = "capability IN ('operations', 'account_admin', 'ea_rule_admin')"
AFTER = "capability IN ('operations', 'account_admin', 'ea_rule_admin', 'case_supervisor')"


def _replace(condition: str) -> None:
    recreate = "always" if op.get_bind().dialect.name == "sqlite" else "auto"
    with op.batch_alter_table("user_capabilities", recreate=recreate) as batch:
        batch.drop_constraint("ck_user_capabilities_known", type_="check")
        batch.create_check_constraint("ck_user_capabilities_known", condition)


def upgrade() -> None:
    _replace(AFTER)


def downgrade() -> None:
    # Refuses (constraint violation) while any account still holds case_supervisor:
    # removing access is an explicit administrative decision, not a side effect.
    _replace(BEFORE)
