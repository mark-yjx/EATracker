from datetime import date
from unittest.mock import MagicMock, patch

import pytest
from sqlalchemy.exc import IntegrityError

from app.core.errors import ApiError
from app.modules.cases.schemas import CaseCreate
from app.modules.cases.service import create_case
from app.security.principal import Principal

SYNTHETIC_REQUEST_ID = "request-00000001"


def test_create_case_invalid_dates(runtime):
    SessionLocal = runtime["factory"]
    with SessionLocal() as db:
        principal = Principal(
            user_id=runtime["users"]["ops-a"],
            operations_team_id=runtime["team_id"],
            capabilities=frozenset({"operations"}),
        )
        data = CaseCreate(
            subject="Invalid Dates Test",
            description="Testing date validation logic",
            work_start_date=date(2026, 1, 2),
            work_end_date=date(2026, 1, 1),
        )

        with pytest.raises(ApiError):
            create_case(
                db=db,
                principal=principal,
                data=data,
                idempotency_key=SYNTHETIC_REQUEST_ID,
                now=runtime["clock"](),
                payment_id_prefix="AEA",
            )


def test_create_case_integrity_error_reraise(runtime):
    SessionLocal = runtime["factory"]
    with SessionLocal() as db:
        principal = Principal(
            user_id=runtime["users"]["ops-a"],
            operations_team_id=runtime["team_id"],
            capabilities=frozenset({"operations"}),
        )
        data = CaseCreate(subject="Test", description="Testing reraise")
        with patch.object(
            db, "commit", side_effect=IntegrityError("stmt", "params", Exception("orig"))
        ):
            with patch.object(db, "rollback") as mock_rollback:
                with patch("app.modules.cases.queries.find_idempotency_key") as mock_find:
                    mock_find.return_value = None
                    with pytest.raises(IntegrityError):
                        create_case(
                            db=db,
                            principal=principal,
                            data=data,
                            idempotency_key=SYNTHETIC_REQUEST_ID,
                            now=runtime["clock"](),
                            payment_id_prefix="AEA",
                        )
                    assert mock_rollback.called
                    assert mock_find.called


def test_create_case_unexpected_exception_rollback(runtime):
    SessionLocal = runtime["factory"]
    with SessionLocal() as db:
        principal = Principal(
            user_id=runtime["users"]["ops-a"],
            operations_team_id=runtime["team_id"],
            capabilities=frozenset({"operations"}),
        )
        data = CaseCreate(subject="Crash Test", description="Testing unexpected exception rollback")

        with patch.object(db, "commit", side_effect=RuntimeError("Simulated DB crash")):
            with patch.object(db, "rollback") as mock_rollback:
                with pytest.raises(RuntimeError, match="Simulated DB crash"):
                    create_case(
                        db=db,
                        principal=principal,
                        data=data,
                        idempotency_key=SYNTHETIC_REQUEST_ID,
                        now=runtime["clock"](),
                        payment_id_prefix="AEA",
                    )
                assert mock_rollback.called


def test_create_case_replay_not_found(runtime):
    SessionLocal = runtime["factory"]
    with SessionLocal() as db:
        principal = Principal(
            user_id=runtime["users"]["ops-a"],
            operations_team_id=runtime["team_id"],
            capabilities=frozenset({"operations"}),
        )
        data = CaseCreate(subject="Test", description="Testing missing case in replay")

        with patch.object(
            db, "commit", side_effect=IntegrityError("stmt", "params", Exception("orig"))
        ):
            with patch.object(db, "rollback"):
                with patch("app.modules.cases.queries.find_idempotency_key") as mock_find:
                    mock_find.return_value = MagicMock(request_hash="fake_hash", resource_id=1)

                    with patch("app.modules.cases.service._request_hash", return_value="fake_hash"):
                        with patch("app.modules.cases.queries.get_case", return_value=None):
                            with pytest.raises(ApiError):
                                create_case(
                                    db=db,
                                    principal=principal,
                                    data=data,
                                    idempotency_key=SYNTHETIC_REQUEST_ID,
                                    now=runtime["clock"](),
                                    payment_id_prefix="AEA",
                                )


def test_create_case_integrity_error_replay_branch(runtime):
    SessionLocal = runtime["factory"]
    with SessionLocal() as db:
        principal = Principal(
            user_id=runtime["users"]["ops-a"],
            operations_team_id=runtime["team_id"],
            capabilities=frozenset({"operations"}),
        )
        data = CaseCreate(subject="Replay Test", description="Testing replay branch")
        with patch.object(
            db, "commit", side_effect=[IntegrityError("stmt", "params", Exception("orig")), None]
        ):
            with patch.object(db, "rollback") as mock_rollback:
                with patch("app.modules.cases.queries.find_idempotency_key") as mock_find:
                    mock_find.return_value = MagicMock(request_hash="fake_hash", resource_id=1)

                    with patch("app.modules.cases.service._request_hash", return_value="fake_hash"):
                        with patch("app.modules.cases.queries.get_case", return_value=MagicMock()):
                            with patch(
                                "app.modules.cases.service.case_out", return_value=MagicMock()
                            ):
                                create_case(
                                    db=db,
                                    principal=principal,
                                    data=data,
                                    idempotency_key=SYNTHETIC_REQUEST_ID,
                                    now=runtime["clock"](),
                                    payment_id_prefix="AEA",
                                )

                                assert mock_rollback.called
