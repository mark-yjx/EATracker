"""Restricted Markdown is stored as text; HTML is never accepted as editor content."""

import re


def validate_note(note: str | None, note_format: str) -> None:
    if note is None:
        return
    if "\x00" in note:
        raise ValueError("Notes cannot contain null characters.")
    if note_format == "markdown" and re.search(r"</?[A-Za-z][^>]*>|<!--", note):
        raise ValueError("Raw HTML is not supported. Use the editor formatting controls.")


def validate_reference(reference: str | None) -> str | None:
    if reference is not None and "\x00" in reference:
        raise ValueError("Evidence references cannot contain null characters.")
    return reference
