"""Retrieval-layer evaluation — deterministic, offline, no judge model.

RAGAS answers "was the answer good?", which conflates two failures that are
fixed by unrelated work: retrieval never surfaced the passage, or generation
mishandled a passage it did have. Retrieval is also the cheaper layer to
iterate on, because scoring it needs no LLM at all — only a label saying which
document *should* have come back. That makes these metrics free, instant and
free of run-to-run variance, so retrieval config can be swept here and judge
tokens spent only once it has stopped moving.

Recall@k is reported first because it is the ceiling on everything downstream:
if the supporting document is not in the context, no generator can recover it.

    uv run python -m rag.eval.retrieval [--k 1,3,5,8,12,16,24]

Ground truth comes from ``evaluation/retrieval_ground_truth.json`` rather than
the eval set's own ``expected_retrieval_documents`` field, which names files
that do not exist in this corpus for 56 of 60 questions.
"""

import argparse
import json
import logging
from pathlib import Path
from typing import Any

from rag.config import get_settings
from rag.logging_conf import setup_logging
from rag.pipeline import get_pipeline

logger = logging.getLogger(__name__)

_REPO_ROOT = Path(__file__).resolve().parents[3]
_GROUND_TRUTH = _REPO_ROOT / "evaluation" / "retrieval_ground_truth.json"
_RESULTS = _REPO_ROOT / "evaluation" / "retrieval_results.json"


def _sources(docs: list) -> list[str]:
    """Source file of each retrieved document, in rank order, *not* deduplicated.

    Deduplicating here would silently redefine k. ``retrieval_k`` counts the
    documents handed to the LLM, and several of them routinely come from the
    same file — a request for 12 returned 12 documents drawn from just 9
    distinct sources on this corpus. Scoring recall@12 against a deduplicated
    list therefore measured "within the first 12 distinct files", which reaches
    deeper into the ranking than the context window actually does and made the
    reported number depend on how deep the harness happened to retrieve.
    """
    return [d.metadata.get("source") for d in docs if d.metadata.get("source")]


def score_question(
    retrieved: list[str], relevant: set[str], ks: list[int], cutoff: int
) -> dict[str, Any]:
    """Recall@k, hit@k and reciprocal rank for one question.

    ``recall`` is the share of that question's supporting documents present in
    the top k; ``hit`` is whether *any* of them is. They differ only on
    multi-document questions, which is exactly where a retriever that finds one
    easy source and stops looks deceptively good under hit alone.
    """
    out: dict[str, Any] = {}
    for k in ks:
        found = relevant.intersection(retrieved[:k])
        out[f"recall@{k}"] = len(found) / len(relevant)
        out[f"hit@{k}"] = 1.0 if found else 0.0
    # Reciprocal rank is taken over a fixed cutoff rather than the whole
    # retrieved list. Scanning the full list would make MRR a function of how
    # deep the harness retrieved — a deeper run finds a relevant document at
    # rank 20 that a shallow one never saw and scores higher for it — which
    # makes ablation rows incomparable unless every row used identical depth.
    rr = 0.0
    for rank, src in enumerate(retrieved[:cutoff], start=1):
        if src in relevant:
            rr = 1.0 / rank
            break
    out["mrr"] = rr
    out["first_rank"] = int(round(1 / rr)) if rr else None
    return out


def main() -> None:
    setup_logging()
    parser = argparse.ArgumentParser(description="Offline retrieval evaluation (no judge LLM).")
    parser.add_argument("--k", type=str, default="1,3,5,8,12,16,24")
    # Retrieval depth is fixed and independent of the metric cutoffs, so
    # changing --k reports different slices of the same ranking rather than
    # changing the ranking itself.
    parser.add_argument("--depth", type=int, default=24, help="Documents retrieved per question.")
    parser.add_argument("--corpus-dir", type=str, default="dataset  ZX_bank")
    # A corpus-derived set carries its own supporting_documents, verified by
    # evaluation/build_eval_set.py, so no separate ground-truth file is needed.
    parser.add_argument(
        "--dataset", type=str, default=None,
        help="Eval set with per-question supporting_documents (e.g. evaluation/eval_set_v2.json).",
    )
    args = parser.parse_args()

    ks = sorted(int(x) for x in args.k.split(",") if x.strip())
    if args.dataset:
        path = Path(args.dataset)
        if not path.is_absolute():
            path = _REPO_ROOT / path
        data = json.loads(path.read_text(encoding="utf-8"))
        items = data["questions"] if isinstance(data, dict) else data
        # Negatives have no supporting document, so a retrieval metric is
        # undefined for them; they are scored on abstention by the RAGAS run.
        ground_truth = {
            q["id"]: q["supporting_documents"]
            for q in items
            if q.get("answerable", True) and q.get("supporting_documents")
        }
        _QUESTIONS.update({q["id"]: q["question"] for q in items})
    else:
        ground_truth = json.loads(_GROUND_TRUTH.read_text(encoding="utf-8"))["ground_truth"]

    settings = get_settings()
    pipeline = get_pipeline()
    corpus = Path(args.corpus_dir)
    if not corpus.is_absolute():
        corpus = _REPO_ROOT / corpus
    pipeline.ingest_path(corpus)

    depth = max(args.depth, max(ks))
    rows = []
    for qid, relevant in ground_truth.items():
        question = _question_text(qid)
        docs = pipeline._retrieve(question, depth)
        retrieved = _sources(docs)
        row = {"id": qid, "question": question, "n_relevant": len(relevant)}
        row.update(score_question(retrieved, set(relevant), ks, cutoff=depth))
        row["retrieved"] = retrieved[:depth]
        rows.append(row)
        logger.info("%s  mrr=%.2f  first_rank=%s", qid, row["mrr"], row["first_rank"])

    _report(rows, ks, settings, depth)


_QUESTIONS: dict[str, str] = {}


def _question_text(qid: str) -> str:
    if qid in _QUESTIONS:
        return _QUESTIONS[qid]
    data = json.loads((_REPO_ROOT / "evaluation" / "eval_dataset.json").read_text(encoding="utf-8"))
    for item in data:
        if item.get("id") == qid:
            return item["question"]
    raise KeyError(qid)


def _report(rows: list[dict], ks: list[int], settings, depth: int) -> None:
    n = len(rows)
    print(f"\n=== Retrieval ({n} questions, mode={settings.retrieval_mode}, rerank={settings.rerank}) ===")
    print(f"  {'k':>4}  {'recall@k':>9}  {'hit@k':>7}")
    for k in ks:
        rec = sum(r[f"recall@{k}"] for r in rows) / n
        hit = sum(r[f"hit@{k}"] for r in rows) / n
        print(f"  {k:>4}  {rec:>9.3f}  {hit:>7.3f}")
    mrr = sum(r["mrr"] for r in rows) / n
    print(f"\n  MRR@{depth} {mrr:.3f}")
    ranks = [r["first_rank"] for r in rows if r["first_rank"]]
    if ranks:
        print(f"  first relevant document at rank: median {sorted(ranks)[len(ranks) // 2]}, worst {max(ranks)}")
    misses = [r["id"] for r in rows if r[f"hit@{max(ks)}"] == 0.0]
    if misses:
        print(f"  never retrieved within k={max(ks)}: {', '.join(misses)}")

    payload = {
        "config": {
            "retrieval_mode": settings.retrieval_mode,
            "rerank": settings.rerank,
            "dense_weight": settings.dense_weight,
            "rrf_c": settings.rrf_c,
            "child_fetch_k": settings.child_fetch_k,
            "fetch_k": settings.fetch_k,
            "embedding_model": settings.embedding_model,
        },
        "n_questions": n,
        "retrieval_depth": depth,
        "aggregate": {
            **{f"recall@{k}": sum(r[f"recall@{k}"] for r in rows) / n for k in ks},
            **{f"hit@{k}": sum(r[f"hit@{k}"] for r in rows) / n for k in ks},
            "mrr": mrr,
            "mrr_cutoff": depth,
        },
        "per_question": rows,
    }
    _RESULTS.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\nWritten to {_RESULTS.relative_to(_REPO_ROOT)}")


if __name__ == "__main__":
    main()
