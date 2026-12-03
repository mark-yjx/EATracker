from sqlalchemy import create_engine

from app.preflight_permissions import check_runtime_connection


def test_preflight_permissions_non_postgres():
    engine = create_engine("sqlite:///:memory:")
    with engine.connect() as connection:
        report, exit_code = check_runtime_connection(connection)
        assert exit_code == 1
        assert report["status"] == "failed"
        assert len(report["checks"]) > 0
        assert report["checks"][0]["name"] == "runtime_identity"
