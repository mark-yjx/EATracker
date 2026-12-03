"""Add the case_deprecator capability (EA-57).

Who may mark a Case as Deprecated is still an open business decision, so the
authority is a separate capability that no role implies. The migration only
widens the list of known capabilities: no existing account is granted it.
Grant it to a named account with `python -m app.modules.accounts.grant`.
"""

from alembic import op

revision = "0021_case_deprecator_capability"
down_revision = "0020_case_evidence"
branch_labels = None
depends_on = None

BEFORE = "capability IN ('operations', 'account_admin', 'ea_rule_admin', 'case_supervisor')"
AFTER = (
    "capability IN ('operations', 'account_admin', 'ea_rule_admin', 'case_supervisor', "
    "'case_deprecator')"
)


def _replace(condition: str) -> None:
    recreate = "always" if op.get_bind().dialect.name == "sqlite" else "auto"
    with op.batch_alter_table("user_capabilities", recreate=recreate) as batch:
        batch.drop_constraint("ck_user_capabilities_known", type_="check")
        batch.create_check_constraint("ck_user_capabilities_known", condition)


def upgrade() -> None:
    _replace(AFTER)


def downgrade() -> None:
    # Refuses (constraint violation) while any account still holds case_deprecator:
    # removing access is an explicit administrative decision, not a side effect.
    _replace(BEFORE)
