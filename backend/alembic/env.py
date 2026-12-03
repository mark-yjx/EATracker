from alembic import context
from app.core.config import Settings
from app.db.base import Base
from app.db.migrations import sqlite_migration_checkpoint, sqlite_migration_transaction
from app.db.session import make_engine
from app.modules.accounts.models import OperationsTeam, User, UserCapability  # noqa: F401
from app.modules.allocations.models import (  # noqa: F401
    AllocationDraftRevision,
    AllocationLedgerEntry,
    AllocationOperation,
    AllocationProposal,
    AllocationProposalEvent,
    AllocationProposalLine,
    AllocationProtection,
)
from app.modules.audit.models import (  # noqa: F401
    AuditChainEntry,
    AuditChainMetadata,
    AuditEvent,
    CheckpointOutbox,
)
from app.modules.auth.models import AuthSession  # noqa: F401
from app.modules.calculations.models import (  # noqa: F401
    CalculationResult,
    CalculationRuleVersion,
)
from app.modules.cases.models import (  # noqa: F401
    Case,
    CaseAction,
    CaseBlocker,
    IdempotencyKey,
    PaymentIdSequence,
)
from app.modules.comments.models import CaseComment, CaseCommentVersion  # noqa: F401
from app.modules.email_intake.models import (  # noqa: F401
    EmailIntakeDelivery,
    EmailIntakeMessage,
    EmailIntakePart,
    EmailIntakePreview,
)
from app.modules.evidence.models import CaseEvidence  # noqa: F401
from app.modules.imports.models import (  # noqa: F401
    CaseImportBatch,
    CaseImportReference,
    CaseImportRow,
)
from app.modules.payment_intake.models import (  # noqa: F401
    PaymentIntakeBatch,
    PaymentIntakeRow,
)
from app.modules.payments.models import (  # noqa: F401
    ActualPayment,
    ActualPaymentImport,
    ActualPaymentImportRow,
    CaseReconciliationRun,
    ReconciliationInvestigationEntry,
    ReconciliationPayment,
)
from app.modules.payroll.models import CasePayrollCycle, PayrollCycle, PayrollSettings  # noqa: F401
from app.modules.policy_evidence.models import PolicyBulletin  # noqa: F401
from app.modules.review_policy.models import ReviewPolicyRevision  # noqa: F401

config = context.config
target_metadata = Base.metadata


def run_online(connection) -> None:
    if connection.dialect.name == "sqlite":
        with sqlite_migration_transaction(connection):
            context.configure(
                connection=connection,
                target_metadata=target_metadata,
                transactional_ddl=True,
                on_version_apply=lambda **_: sqlite_migration_checkpoint(connection),
            )
            with context.begin_transaction():
                context.run_migrations()
    else:
        context.configure(connection=connection, target_metadata=target_metadata)
        with context.begin_transaction():
            context.run_migrations()


def run_migrations() -> None:
    settings = Settings()
    if context.is_offline_mode():
        context.configure(
            url=settings.database_url.get_secret_value(),
            target_metadata=target_metadata,
            literal_binds=True,
        )
        with context.begin_transaction():
            context.run_migrations()
        return
    # Tests can supply a connection scoped to a disposable PostgreSQL schema.
    connection = config.attributes.get("connection")
    if connection is not None:
        run_online(connection)
        return
    engine = make_engine(settings)
    try:
        with engine.connect() as connection:
            run_online(connection)
    finally:
        engine.dispose()


run_migrations()
