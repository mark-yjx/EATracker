"""Evidence migration preserves earlier resolutions and cannot discard retained files."""

from uuid import uuid4

import pytest
import sqlalchemy as sa
from sqlalchemy.exc import DBAPIError
from test_cases_migration import NOW, _case_row, _seed_existing_case, _sql, database_at

from alembic import command


def test_evidence_upgrade_preserves_legacy_resolution_without_inventing_attachments(tmp_path):
    with database_at(tmp_path, "0019_minute_deadlines") as (engine, migrate):
        team, user = _seed_existing_case(engine)
        before = _case_row(engine)
        with engine.begin() as connection:
            connection.execute(
                _sql(
                    "INSERT INTO case_blocker_resolutions "
                    "(id, blocker_id, operations_team_id, submission_id, request_sha256, status, "
                    "note, note_format, evidence_reference, blocker_description, "
                    "actor_user_id, case_version, created_at) VALUES "
                    "(:id, 1, :team, 'legacy-resolution', :hash, 'resolved', "
                    "'Original note', 'plain', 'Original reference', 'Waiting for HR', "
                    ":user, 3, :now)"
                ),
                {"id": user, "team": team, "user": user, "now": NOW, "hash": "0" * 64},
            )
        migrate(command.upgrade, "0020_case_evidence")
        assert _case_row(engine) == before
        table = sa.Table("case_blocker_resolutions", sa.MetaData(), autoload_with=engine)
        with engine.connect() as connection:
            row = connection.execute(sa.select(table)).mappings().one()
            assert (
                row["note"] == "Original note" and row["evidence_reference"] == "Original reference"
            )
            assert row["evidence_ids"] == []
            assert connection.scalar(sa.text("SELECT count(*) FROM case_evidence")) == 0
        with pytest.raises(DBAPIError), engine.begin() as connection:
            connection.execute(sa.text("UPDATE case_blocker_resolutions SET evidence_ids = '[]'"))
        evidence = sa.Table("case_evidence", sa.MetaData(), autoload_with=engine)

        def reflected_uuid(value):
            # SQLite reflects UUID columns as CHAR(32), losing SQLAlchemy's UUID
            # bind processor; PostgreSQL reflection retains the native UUID type.
            return value.hex if engine.dialect.name == "sqlite" else value

        with engine.begin() as connection:
            connection.execute(
                evidence.insert().values(
                    id=reflected_uuid(uuid4()),
                    case_id=1,
                    operations_team_id=reflected_uuid(team),
                    version=1,
                    filename="retained.png",
                    media_type="image/png",
                    size_bytes=9,
                    sha256="1" * 64,
                    uploaded_by_user_id=reflected_uuid(user),
                    uploaded_at=NOW,
                    content=b"immutable",
                )
            )
        with pytest.raises(RuntimeError, match="must be preserved"):
            migrate(command.downgrade, "0019_minute_deadlines")
        with engine.connect() as connection:
            assert connection.scalar(sa.select(table.c.note)) == "Original note"
            assert connection.scalar(sa.select(evidence.c.content)) == b"immutable"
