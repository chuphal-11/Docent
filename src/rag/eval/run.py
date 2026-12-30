"""Run the evaluation harness end to end — resumable.

    uv run python -m rag.eval.run [--dataset PATH] [--corpus-dir DIR] [options]

Supports two dataset schemas:

* **eval_set.json** — ``{"corpus": [...], "questions": [{"question","ground_truth"}]}``
* **eval_dataset.json** — a list of ``{"question","expected_answer","category",
  "difficulty",...}`` items. Pair it with ``--corpus-dir``.

**Resumable:** questions are scored in batches and each batch is appended to a
checkpoint (``evaluation/eval_checkpoint.jsonl``). If the process is killed, a
re-run skips everything already checkpointed and continues — so a long eval that
can't finish in one go still completes across several runs. Use ``--fresh`` to
start over. The final overall + per-category / per-difficulty report is computed
from the checkpoint each run (partial or complete).
"""

import argparse
import json
import logging
from pathlib import Path
from typing import Any

import pandas as pd

from rag.config import get_settings
from rag.eval.harness import run_evaluation
from rag.logging_conf import setup_logging
from rag.pipeline import get_pipeline

logger = logging.getLogger(__name__)

_REPO_ROOT = Path(__file__).resolve().parents[3]
_RESULTS = _REPO_ROOT / "evaluation" / "results.json"
_CHECKPOINT = _REPO_ROOT / "evaluation" / "eval_checkpoint.jsonl"
_ANSWERABILITY = _REPO_ROOT / "evaluation" / "answerability.json"

_METRIC_KEYS = [
    "faithfulness",
    "answer_relevancy",
    "llm_context_precision_with_reference",
    "context_recall",
]
_SHORT = {
    "faithfulness": "faith",
    "answer_relevancy": "ans_rel",
    "llm_context_precision_with_reference": "ctx_prec",
    "context_recall": "ctx_rec",
}


def _load_dataset(path: Path) -> list[dict[str, Any]]:
    data = json.loads(path.read_text(encoding="utf-8"))
    items = data if isinstance(data, list) else data["questions"]
    out = []
    for i, item in enumerate(items):
        out.append(
            {
                "id": str(item.get("id", i)),
                "question": item["question"],
                "ground_truth": item.get("expected_answer") or item.get("ground_truth") or "",
                "category": item.get("category"),
                "difficulty": item.get("difficulty"),
            }
        )
    return out


def _ingest_corpus(pipeline, dataset_path: Path, corpus_dir: str | None) -> None:
    if corpus_dir:
        d = Path(corpus_dir)
        if not d.is_absolute():
            d = _REPO_ROOT / d
        summary = pipeline.ingest_path(d)
        logger.info("Corpus dir ingested: %d files (%d new, %d dup)", summary.get("total", 0), summary.get("ingested", 0), summary.get("duplicates", 0))
        return
    data = json.loads(dataset_path.read_text(encoding="utf-8"))
    corpus = data.get("corpus", []) if isinstance(data, dict) else []
    for rel in corpus:
        p = _REPO_ROOT / rel
        if p.exists():
            pipeline.ingest_file(p)
        else:
            logger.warning("Corpus file missing, skipping: %s", rel)


def _load_answerability() -> dict[str, str]:
    """Map question id -> answerability label, or ``{}`` if the audit is absent.

    The eval set was authored against a richer corpus than the one indexed: its
    ``expected_retrieval_documents`` name files that do not exist here, and many
    ground-truth answers cite figures no document contains. Scoring those with
    ``context_recall`` charges a dataset defect to the retriever. The audit in
    ``evaluation/answerability.json`` records, per question, whether the corpus
    can support the answer at all — see that file's ``_comment`` for the labels.
    """
    if not _ANSWERABILITY.exists():
        return {}
    data = json.loads(_ANSWERABILITY.read_text(encoding="utf-8"))
    return {q["id"]: q["label"] for q in data["questions"]}


def _load_checkpoint() -> dict[str, dict]:
    done: dict[str, dict] = {}
    if _CHECKPOINT.exists():
        for line in _CHECKPOINT.read_text(encoding="utf-8").splitlines():
            if line.strip():
                rec = json.loads(line)
                done[str(rec["id"])] = rec
    return done


def _append_checkpoint(rec: dict) -> None:
    with _CHECKPOINT.open("a", encoding="utf-8") as f:
        f.write(json.dumps(rec) + "\n")


def _score_batch(pipeline, batch, settings, k, max_workers) -> None:
    result = run_evaluation(pipeline, batch, settings, k=k, max_workers=max_workers)
    df = result.to_pandas().reset_index(drop=True)
    for i, q in enumerate(batch):
        rec = {"id": q["id"], "question": q["question"], "category": q.get("category"), "difficulty": q.get("difficulty")}
        if q.get("answerability"):
            rec["answerability"] = q["answerability"]
        for mk in _METRIC_KEYS:
            if mk in df.columns:
                val = df.loc[i, mk]
                rec[mk] = float(val) if pd.notna(val) else None
        _append_checkpoint(rec)


def _print_group(df: pd.DataFrame, by: str, metric_cols: list[str]) -> None:
    if by not in df.columns or df[by].isna().all():
        return
    print(f"\n=== By {by} ===")
    print("  " + f"{by:16s} n   " + "  ".join(f"{_SHORT.get(m, m[:8]):>8s}" for m in metric_cols))
    for name, g in df.groupby(by, dropna=True):
        cells = "  ".join(f"{g[m].mean(skipna=True):8.2f}" for m in metric_cols)
        print(f"  {str(name):16s} {len(g):<3d} {cells}")


def _report(total: int) -> None:
    done = _load_checkpoint()
    if not done:
        print("No results checkpointed yet.")
        return
    df = pd.DataFrame(list(done.values()))
    metric_cols = [m for m in _METRIC_KEYS if m in df.columns]

    print(f"\n=== Overall ({len(df)}/{total} questions scored) ===")
    for m in metric_cols:
        # ``n`` is not len(df): a judge failure nulls a single metric, and
        # averaging with skipna alone would silently report the mean of fewer
        # questions than the header claims.
        print(f"  {m:38s} {df[m].mean(skipna=True):.3f}   (n={int(df[m].notna().sum())})")
    _print_group(df, "answerability", metric_cols)
    _print_group(df, "difficulty", metric_cols)
    _print_group(df, "category", metric_cols)

    _RESULTS.write_text(df.to_json(orient="records", indent=2), encoding="utf-8")
    print(f"\nResults written to {_RESULTS.relative_to(_REPO_ROOT)}")


def main() -> None:
    setup_logging()
    parser = argparse.ArgumentParser(description="Resumable RAGAS evaluation of the RAG pipeline.")
    parser.add_argument("--dataset", type=str, default="evaluation/eval_dataset.json")
    parser.add_argument("--corpus-dir", type=str, default=None)
    parser.add_argument("--limit", type=int, default=None)
    # The dataset is ordered by difficulty, so --limit alone only ever reaches
    # the easy end. Filter first to sample a specific band.
    parser.add_argument(
        "--difficulty",
        type=str,
        default=None,
        help="Only score questions of this difficulty (Easy | Medium | Hard).",
    )
    # Restrict to questions the corpus can actually support. Without this the
    # aggregate mixes retrieval quality with the dataset's own gaps.
    parser.add_argument(
        "--answerability",
        type=str,
        default=None,
        help="Comma-separated labels from evaluation/answerability.json "
        "(answerable | partial | unanswerable | unanswerable_by_design).",
    )
    parser.add_argument("--ids", type=str, default=None, help="Comma-separated question ids to score.")
    parser.add_argument("--k", type=int, default=None)
    # Modest: the judge now runs on its own endpoint (not Groq's TPM cap), but
    # that provider's limits are unpublished, so avoid oversubscribing it.
    parser.add_argument("--max-workers", type=int, default=2)
    parser.add_argument("--batch-size", type=int, default=5, help="Questions per checkpointed batch.")
    parser.add_argument("--fresh", action="store_true", help="Delete the checkpoint and start over.")
    # A separate eval set needs a separate checkpoint, or two sets' rows average
    # together in the report and neither number means anything.
    parser.add_argument("--checkpoint", type=str, default=None, help="Override the checkpoint path.")
    args = parser.parse_args()

    if args.checkpoint:
        global _CHECKPOINT
        _CHECKPOINT = Path(args.checkpoint)
        if not _CHECKPOINT.is_absolute():
            _CHECKPOINT = _REPO_ROOT / _CHECKPOINT

    if args.fresh and _CHECKPOINT.exists():
        _CHECKPOINT.unlink()
        logger.info("Cleared checkpoint (--fresh).")

    dataset_path = Path(args.dataset)
    if not dataset_path.is_absolute():
        dataset_path = _REPO_ROOT / dataset_path

    questions = _load_dataset(dataset_path)

    labels = _load_answerability()
    for q in questions:
        q["answerability"] = labels.get(q["id"])
    if args.answerability:
        wanted = {s.strip().lower() for s in args.answerability.split(",") if s.strip()}
        questions = [q for q in questions if (q.get("answerability") or "") in wanted]
        logger.info("Filtered to answerability=%s: %d questions", sorted(wanted), len(questions))
    if args.ids:
        wanted_ids = {s.strip() for s in args.ids.split(",") if s.strip()}
        questions = [q for q in questions if q["id"] in wanted_ids]
        logger.info("Filtered to ids=%s: %d questions", sorted(wanted_ids), len(questions))

    if args.difficulty:
        wanted = args.difficulty.strip().lower()
        questions = [q for q in questions if (q.get("difficulty") or "").lower() == wanted]
        logger.info("Filtered to difficulty=%s: %d questions", args.difficulty, len(questions))
    if args.limit is not None:
        questions = questions[: args.limit]

    settings = get_settings()
    pipeline = get_pipeline()
    _ingest_corpus(pipeline, dataset_path, args.corpus_dir)

    done = _load_checkpoint()
    remaining = [q for q in questions if q["id"] not in done]
    logger.info("Checkpoint: %d done, %d remaining (of %d)", len(done), len(remaining), len(questions))

    for start in range(0, len(remaining), args.batch_size):
        batch = remaining[start : start + args.batch_size]
        logger.info("Scoring batch %s (ids %s)...", start // args.batch_size + 1, [q["id"] for q in batch])
        _score_batch(pipeline, batch, settings, args.k, args.max_workers)
        logger.info("Batch checkpointed. Total scored: %d/%d", len(_load_checkpoint()), len(questions))

    _report(len(questions))


if __name__ == "__main__":
    main()
