from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

from alembic.config import Config
from alembic.script import ScriptDirectory
from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from sqlalchemy import Engine, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from starlette.exceptions import HTTPException

from app.core.config import Settings
from app.core.dependencies import get_db
from app.core.errors import ApiError, api_error_handler, validation_error_handler
from app.db.session import make_engine, make_session_factory
from app.modules.accounts.router import router as accounts_router
from app.modules.auth.ports import Clock
from app.modules.auth.router import router as auth_router
from app.modules.calculations.router import calculation_router, rule_router
from app.modules.calculations.supervisor_router import router as supervisor_ea_rules_router
from app.modules.cases.financial import router as financial_router
from app.modules.cases.router import late_policy_router
from app.modules.cases.router import router as cases_router
from app.modules.comments.router import router as comments_router
from app.modules.email_intake.router import router as email_intake_router
from app.modules.evidence.router import router as evidence_router
from app.modules.file_comparison.router import router as file_comparison_router
from app.modules.imports.router import router as imports_router
from app.modules.payment_intake.router import router as payment_intake_router
from app.modules.payments.batch import router as payment_batch_router
from app.modules.payments.router import (
    allocation_router,
    reconciliation_router,
)
from app.modules.payments.router import (
    router as actual_payments_router,
)
from app.modules.payroll.router import router as payroll_router
from app.modules.policy_evidence.router import router as policy_evidence_router
from app.modules.review_policy.governance_router import router as policy_governance_router
from app.modules.review_policy.router import case_review_router, policy_router
from app.preflight_permissions import check_runtime_connection


def create_app(
    settings: Settings | None = None, *, engine: Engine | None = None, clock: Clock | None = None
) -> FastAPI:
    settings = settings or Settings()
    engine = engine or make_engine(settings)

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        try:
            if settings.environment == "production":
                try:
                    with engine.connect() as connection:
                        _report, code = check_runtime_connection(connection)
                except SQLAlchemyError:
                    raise RuntimeError(
                        "Runtime database permissions could not be checked."
                    ) from None
                if code:
                    raise RuntimeError("Runtime database permissions are not ready.")
            yield
        finally:
            engine.dispose()

    application = FastAPI(
        title="DONUT API",
        version="0.1.0",
        lifespan=lifespan,
        docs_url="/docs" if settings.environment != "production" else None,
        redoc_url=None,
    )
    application.state.settings = settings
    application.state.session_factory = make_session_factory(engine)
    application.state.clock = clock or (lambda: datetime.now(UTC))
    application.add_exception_handler(ApiError, api_error_handler)  # type: ignore[arg-type]
    application.add_exception_handler(RequestValidationError, validation_error_handler)  # type: ignore[arg-type]

    @application.middleware("http")
    async def request_context(request: Request, call_next):
        request.state.request_id = str(uuid4())
        response = await call_next(request)
        response.headers["X-Request-ID"] = request.state.request_id
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    @application.exception_handler(HTTPException)
    async def http_error(request: Request, exc: HTTPException):
        return await api_error_handler(
            request, ApiError(exc.status_code, "HTTP_ERROR", "Request failed.")
        )

    @application.exception_handler(SQLAlchemyError)
    async def database_error(request: Request, _exc: SQLAlchemyError):
        # Database exceptions can contain bound credentials: never log/reflect the exception.
        return await api_error_handler(
            request, ApiError(503, "SERVICE_UNAVAILABLE", "Try again later.")
        )

    @application.get("/health/live", tags=["Health"])
    def live() -> dict[str, str]:
        return {"status": "ok"}

    @application.get("/health/ready", tags=["Health"])
    def ready(db: Session = Depends(get_db)) -> dict[str, str]:
        try:
            config_path = Path(__file__).resolve().parents[1] / "alembic.ini"
            expected = ScriptDirectory.from_config(Config(str(config_path))).get_current_head()
            current = db.scalar(text("SELECT version_num FROM alembic_version"))
            if current != expected:
                raise ApiError(503, "NOT_READY", "Database migration is not ready.")
            db.execute(text("SELECT 1"))
        except SQLAlchemyError:
            raise ApiError(503, "NOT_READY", "Database is not ready.") from None
        return {"status": "ok"}

    application.include_router(auth_router)
    application.include_router(accounts_router)
    application.include_router(cases_router)
    application.include_router(financial_router)
    application.include_router(late_policy_router)
    application.include_router(comments_router)
    application.include_router(rule_router)
    application.include_router(calculation_router)
    application.include_router(imports_router)
    application.include_router(email_intake_router)
    application.include_router(evidence_router)
    application.include_router(actual_payments_router)
    application.include_router(payment_intake_router)
    application.include_router(file_comparison_router)
    application.include_router(reconciliation_router)
    application.include_router(allocation_router)
    application.include_router(payment_batch_router)
    application.include_router(payroll_router)
    application.include_router(supervisor_ea_rules_router)
    application.include_router(policy_router)
    application.include_router(policy_governance_router)
    application.include_router(policy_evidence_router)
    application.include_router(case_review_router)
    return application
