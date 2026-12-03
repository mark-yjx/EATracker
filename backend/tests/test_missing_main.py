from unittest.mock import patch

from sqlalchemy.exc import SQLAlchemyError


def test_handles_database_error(client):
    with patch("sqlalchemy.orm.Session.scalar") as mock_scalar:
        mock_scalar.side_effect = SQLAlchemyError("Simulated DB connection failure")
        response = client.get("/health/ready")
        assert response.status_code == 503
        body = response.json()
        assert body["error"]["code"] == "NOT_READY"
        assert "Database is not ready" in body["error"]["message"]
