from app.core.errors import FALLBACK_MESSAGE, _safe_message


def test_safe_message_missing_key():
    item = {"type": "string_too_short", "ctx": {}}
    result = _safe_message(item)
    assert result == FALLBACK_MESSAGE
