from datetime import UTC, datetime
from unittest.mock import MagicMock, patch
from uuid import uuid4

import pytest
from sqlalchemy.exc import IntegrityError

from app.core.errors import ApiError
from app.modules.comments.schemas import CommentCreate
from app.modules.comments.service import add_comment


def test_add_comment_integrity_error(runtime):
    SessionLocal = runtime["factory"]
    with SessionLocal() as db:
        principal = MagicMock()
        principal.user_id = uuid4()
        principal.operations_team_id = uuid4()
        principal.capabilities = ["operations"]
        with patch("app.modules.comments.service.cases.get_case") as mock_case:
            mock_case.return_value = MagicMock(id=1)

            with patch("app.modules.comments.service.queries.get_comment") as mock_get_comment:
                mock_replaced = MagicMock(
                    id=123, author_user_id=principal.user_id, withdrawn_at=datetime.now(UTC)
                )
                mock_get_comment.return_value = mock_replaced

                with patch("app.modules.comments.service.queries.replacements", return_value=[]):
                    with patch.object(
                        db,
                        "commit",
                        side_effect=IntegrityError("stmt", "params", Exception("orig")),
                    ):
                        with (
                            patch.object(db, "rollback") as mock_rollback,
                            patch.object(db, "add"),
                            patch.object(db, "flush"),
                            patch("app.modules.comments.service._record_version"),
                            patch("app.modules.comments.service.comment_out"),
                        ):
                            with pytest.raises(ApiError) as conflict:
                                add_comment(
                                    db=db,
                                    principal=principal,
                                    case_id=1,
                                    data=CommentCreate(body="Test", replaces_comment_id=123),
                                    now=runtime["clock"](),
                                )
                            assert conflict.value.code == "COMMENT_ALREADY_REPLACED"
                            assert mock_rollback.called


def test_add_comment_integrity_error_reraise(runtime):
    SessionLocal = runtime["factory"]
    with SessionLocal() as db:
        principal = MagicMock()
        principal.user_id = uuid4()
        data = CommentCreate(body="Test", replaces_comment_id=None)

        with patch("app.modules.comments.service.comment_out"):
            with patch.object(db, "add"), patch.object(db, "flush"):
                with patch.object(
                    db, "commit", side_effect=IntegrityError("stmt", "params", Exception("orig"))
                ):
                    with patch.object(db, "rollback") as mock_rollback:
                        with patch("app.modules.comments.service.cases.get_case") as mock_get_case:
                            mock_case = MagicMock()
                            mock_case.id = uuid4()
                            mock_get_case.return_value = mock_case
                            with pytest.raises(IntegrityError):
                                add_comment(
                                    db=db,
                                    principal=principal,
                                    case_id=1,
                                    data=data,
                                    now=runtime["clock"](),
                                )
                            assert mock_rollback.called
