from unittest.mock import MagicMock

from app.modules.comments.queries import reactions


def test_reactions_empty_comment_ids():
    mock_db = MagicMock()
    result = reactions(db=mock_db, comment_ids=[], viewer=None)
    assert result == {}
    assert not mock_db.execute.called
