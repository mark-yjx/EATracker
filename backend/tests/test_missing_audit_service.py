from decimal import Decimal
from unittest.mock import MagicMock, patch
from uuid import uuid4

import pytest

from app.modules.audit import service


def test_snapshot_invalid_cases():
    with pytest.raises(ValueError) as e:
        service._snapshot({"unknown": 1}, frozenset(["known"]))
    assert "unsupported fields" in str(e.value)

    with pytest.raises(ValueError) as e:
        service._snapshot({"num": Decimal("Infinity")}, frozenset(["num"]))
    assert "decimals must be finite" in str(e.value)

    with pytest.raises(ValueError) as e:
        service._snapshot({"num": []}, frozenset(["num"]))
    assert "scalar values" in str(e.value)

    with pytest.raises(ValueError) as e:
        service._snapshot({"num": "A" * 20000}, frozenset(["num"]))
    assert "too large" in str(e.value)


def test_scope_invalid_cases():
    mock_principal = MagicMock()

    with patch("app.modules.audit.service.require_capability"):
        with pytest.raises(ValueError) as e:
            service._scope(mock_principal, "case", None)
        assert "requires the case's trusted team ID" in str(e.value)

        with pytest.raises(ValueError) as e:
            service._scope(mock_principal, "account", uuid4())
        assert "has no case team scope" in str(e.value)

        with pytest.raises(ValueError) as e:
            service._scope(mock_principal, "unknown_kind", uuid4())
        assert "Unsupported audit entity kind" in str(e.value)


def test_list_events_invalid_pagination():
    mock_db = MagicMock()
    mock_principal = MagicMock()

    with patch("app.modules.audit.service._scope"):
        with pytest.raises(ValueError) as e:
            service.list_events(
                mock_db,
                mock_principal,
                entity_kind="case",
                entity_id="abc",
                operations_team_id=uuid4(),
                limit=0,
            )
        assert "Invalid history pagination" in str(e.value)


def test_append_event_invalid_entity_id():
    mock_db = MagicMock()
    mock_principal = MagicMock()
    mock_clock = MagicMock()

    with patch("app.modules.audit.service._scope"):
        with pytest.raises(ValueError) as e:
            service.append_event(
                mock_db,
                mock_principal,
                mock_clock,
                entity_kind="case",
                entity_id="  ",
                event_type="case.updated",
                before_values={},
                after_values={},
            )
        assert "Invalid audit entity ID" in str(e.value)


def test_append_event_invalid_event_type():
    mock_db = MagicMock()
    mock_principal = MagicMock()
    mock_clock = MagicMock()

    with patch("app.modules.audit.service._scope"):
        with pytest.raises(ValueError) as e:
            service.append_event(
                mock_db,
                mock_principal,
                mock_clock,
                entity_kind="case",
                entity_id="case-123",
                event_type="wrong_prefix",
                before_values={},
                after_values={},
            )
        assert "Invalid audit event type" in str(e.value)


def test_append_event_same_values():
    mock_db = MagicMock()
    mock_principal = MagicMock()
    mock_clock = MagicMock()

    with patch("app.modules.audit.service._scope"):
        with patch("app.modules.audit.service._snapshot", return_value={"a": 1}):
            with pytest.raises(ValueError) as e:
                service.append_event(
                    mock_db,
                    mock_principal,
                    mock_clock,
                    entity_kind="case",
                    entity_id="case-123",
                    event_type="case.updated",
                    before_values={"a": 1},
                    after_values={"a": 1},
                )
            assert "must contain different before/after values" in str(e.value)


def test_append_event_reason_too_long():
    mock_db = MagicMock()
    mock_principal = MagicMock()
    mock_clock = MagicMock()

    with patch("app.modules.audit.service._scope"):
        with patch("app.modules.audit.service._snapshot", side_effect=[{"a": 1}, {"a": 2}]):
            with pytest.raises(ValueError) as e:
                service.append_event(
                    mock_db,
                    mock_principal,
                    mock_clock,
                    entity_kind="case",
                    entity_id="case-123",
                    event_type="case.updated",
                    before_values={"a": 1},
                    after_values={"a": 2},
                    reason="A" * 2001,
                )
            assert "Audit reason is too long" in str(e.value)
