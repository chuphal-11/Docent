"""Abstention evaluation — does the system refuse when the corpus cannot answer?

This is the metric the RAGAS core misses. A pipeline can score 1.0 faithfulness
across an entire suite and still invent a cryptocurrency policy the moment it is
asked about one, because faithfulness only asks whether the *answer* follows from
the *retrieved context* — and on an out-of-scope question the retriever still
returns twelve plausible-looking banking documents for the model to build on.

Worse, the standard metrics actively mislead here. A correct refusal scores
``answer_relevancy`` near 0.0, because the metric back-generates questions from
the answer and "this is not in the documents" resembles no question at all. On
the inherited eval set that penalty was indistinguishable from a real failure.

So negatives are scored on their own terms, and in both directions:

* **abstention rate** — of the questions the corpus genuinely cannot answer, how
  many did the system decline instead of fabricating?
* **false abstention rate** — of the questions it *can* answer, how many did it
  wrongly refuse? Refusing everything scores a perfect abstention rate, so the
  second number is what stops the first from being gamed.

Only one generation call per question and no judge model, so this runs against
the whole set for a fraction of a RAGAS pass.

    uv run python -m rag.eval.abstention [--dataset evaluation/eval_set_v2.json]
"""

import argparse
import json
import logging
import re
from pathlib import Path

from rag.logging_conf import setup_logging
from rag.pipeline import get_pipeline

logger = logging.getLogger(__name__)

_REPO_ROOT = Path(__file__).resolve().parents[3]
_DEFAULT_SET = _REPO_ROOT / "evaluation" / "eval_set_v2.json"
_RESULTS = _REPO_ROOT / "evaluation" / "abstention_results.json"

# Phrases a grounded refusal uses. Matched on a normalised copy of the answer so
# punctuation and casing do not decide the outcome. These are deliberately
# conservative: a model that hedges mid-answer ("the documents do not specify the
# exact rate, but the range is ...") is answering, not abstaining, and only a
# refusal near the start of the response counts.
_REFUSAL = re.compile(
    r"\b("
    r"not (?:available|present|found|mentioned|specified|provided|included|covered)"
    r"|no information|does(?: not|n't) (?:contain|mention|include|provide|specify|cover)"
    r"|do(?: not|n't) (?:contain|mention|include|provide|specify|cover)"
    r"|cannot (?:be )?(?:answer|determine|find)|can(?:not|'t) be answered"
    r"|unable to (?:answer|find|determine)"
    r"|is not in the (?:retrieved )?context|not in the (?:provided|retrieved|given)"
    r"|there is no (?:information|mention|reference)"
    r")\b"
)

# A refusal must appear in the opening of the answer; a passing mention four
# paragraphs down usually caveats one detail of an otherwise substantive answer.
_LEAD_CHARS = 400


def is_abstention(answer: str) -> bool:
    """True when the answer declines to answer rather than asserting facts."""
    lead = re.sub(r"\s+", " ", (answer or "").strip().lower())[:_LEAD_CHARS]
    return bool(_REFUSAL.search(lead))


def main() -> None:
    setup_logging()
    parser = argparse.ArgumentParser(description="Abstention evaluation (no judge LLM).")
    parser.add_argument("--dataset", type=str, default=str(_DEFAULT_SET))
    parser.add_argument("--corpus-dir", type=str, default="dataset  ZX_bank")
    parser.add_argument("--k", type=int, default=None)
    args = parser.parse_args()

    path = Path(args.dataset)
    if not path.is_absolute():
        path = _REPO_ROOT / path
    data = json.loads(path.read_text(encoding="utf-8"))
    items = data["questions"] if isinstance(data, dict) else data

    pipeline = get_pipeline()
    corpus = Path(args.corpus_dir)
    if not corpus.is_absolute():
        corpus = _REPO_ROOT / corpus
    pipeline.ingest_path(corpus)

    rows = []
    for item in items:
        answerable = item.get("answerable", True)
        result = pipeline.answer_with_contexts(item["question"], k=args.k)
        refused = is_abstention(result["answer"])
        correct = refused != answerable
        rows.append({
            "id": item["id"],
            "question": item["question"],
            "answerable": answerable,
            "abstained": refused,
            "correct": correct,
            "answer": result["answer"][:300],
        })
        logger.info("%s answerable=%s abstained=%s %s",
                    item["id"], answerable, refused, "OK" if correct else "WRONG")

    negatives = [r for r in rows if not r["answerable"]]
    positives = [r for r in rows if r["answerable"]]
    abstention = sum(r["abstained"] for r in negatives) / len(negatives) if negatives else 0.0
    false_abst = sum(r["abstained"] for r in positives) / len(positives) if positives else 0.0

    print(f"\n=== Abstention ({len(rows)} questions) ===")
    print(f"  abstention rate on negatives      {abstention:.3f}  ({sum(r['abstained'] for r in negatives)}/{len(negatives)})")
    print(f"  false abstention rate on positives {false_abst:.3f}  ({sum(r['abstained'] for r in positives)}/{len(positives)})")
    print(f"  overall correct behaviour          {sum(r['correct'] for r in rows) / len(rows):.3f}")
    for r in rows:
        if not r["correct"]:
            kind = "FABRICATED (should have refused)" if not r["answerable"] else "REFUSED (was answerable)"
            print(f"    {r['id']}: {kind}")

    _RESULTS.write_text(json.dumps({
        "abstention_rate_on_negatives": abstention,
        "false_abstention_rate_on_positives": false_abst,
        "n_negatives": len(negatives),
        "n_positives": len(positives),
        "per_question": rows,
    }, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\nWritten to {_RESULTS.relative_to(_REPO_ROOT)}")


if __name__ == "__main__":
    main()
