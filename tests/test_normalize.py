"""Unit tests for text normalization helpers."""

from rag.normalize import _clean


def test_collapses_excess_blank_lines():
    assert _clean("a\n\n\n\n\nb") == "a\n\nb"


def test_strips_trailing_whitespace_and_edges():
    assert _clean("  a   \n   b  \n\n") == "a\n   b"


def test_idempotent_on_clean_text():
    text = "line one\n\nline two"
    assert _clean(text) == text
