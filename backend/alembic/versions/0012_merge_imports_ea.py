"""Join import and EA-rule migration histories without rewriting either branch."""

revision = "0012_merge_imports_ea"
down_revision = ("0010_case_imports", "0011_ea_rule_lifecycle")
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
