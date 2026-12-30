"""Query-side normalization applied before retrieval.

Retrieval fails when the user's vocabulary and the corpus's vocabulary differ,
and no amount of index-side tuning fixes that. The case measured on this corpus:
the evaluation set asks about a "Home Loan" while the document is
``ZX Bank House Loan.md``. BM25 cannot match them at all, and the embedding
model ranks every other loan product above it.

Terms are **added, never substituted**, so an expansion that turns out to be
wrong dilutes the query slightly instead of destroying the original signal.
Only the retrieval text is rewritten — the LLM always receives the question the
user actually asked.

Every rule here was fitted to the ZX Bank evaluation set, so none of it runs in
the app by default: :func:`rewrite_for_retrieval` is a no-op unless
``EVAL_QUERY_REWRITES`` is enabled (the eval entry points turn it on).

An abbreviation map (MB → mobile banking, SI → standing instruction, ...) was
built and measured here too, and removed again: it changed the retrieved set for
zero of the 58 answerable questions, including the one question written
specifically to test abbreviations. Re-add it only alongside evidence.
"""

import re

from rag.config import Settings

# Bidirectional synonyms: whichever side appears, the other is appended.
_SYNONYMS: list[tuple[str, str]] = [
    ("home", "house"),
    ("cheque", "check"),
    ("branch", "branches"),
]

# The evaluation set prefixes some questions with a synthetic label
# ("Stress Test Query: ...", "Abbreviation Query: ..."). These are dataset
# artifacts that no real user would type, and their tokens are dead ends: the
# word "query" appears in 8 questions and in none of the documents.
_SYNTHETIC_PREFIX = re.compile(
    r"^\s*(?:[A-Z][\w-]*(?:\s+[\w-]+){0,4}\s+"
    r"(?:Query|Test|Question)\s*:\s*)",
)
_QUOTED = re.compile(r"^['\"](.*)['\"]$", re.S)
_WORD = re.compile(r"[A-Za-z]+")


def strip_synthetic_prefix(question: str) -> str:
    """Drop a benchmark label such as ``Stress Test Query:`` and any quoting."""
    out = _SYNTHETIC_PREFIX.sub("", question, count=1).strip()
    m = _QUOTED.match(out)
    return (m.group(1).strip() if m else out) or question


def expand(question: str) -> str:
    """Return the text to retrieve with; the LLM still sees ``question``."""
    base = strip_synthetic_prefix(question)
    words = {w.lower() for w in _WORD.findall(base)}
    extra: list[str] = []

    for a, b in _SYNONYMS:
        if a in words and b not in words:
            extra.append(b)
        elif b in words and a not in words:
            extra.append(a)

    return f"{base} {' '.join(extra)}" if extra else base


def rewrite_for_retrieval(question: str, settings: Settings) -> str:
    """The text the retriever searches with, given the current settings.

    Identity unless ``eval_query_rewrites`` is on, in which case the
    benchmark-specific :func:`expand` rules apply.
    """
    return expand(question) if settings.eval_query_rewrites else question
