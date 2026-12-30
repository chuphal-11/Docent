"""RAGAS-based evaluation of the RAG pipeline.

For each question in the eval set we run the pipeline to get an answer and the
retrieved contexts, then score four RAGAS metrics using **Groq** as the judge
LLM and the same **local HuggingFace embeddings** the pipeline uses:

* **faithfulness** — is the answer grounded in the retrieved context?
* **answer_relevancy** — does the answer address the question?
* **context_precision** — are the retrieved chunks relevant (vs. reference)?
* **context_recall** — did retrieval cover the reference answer?
"""

import rag.eval._compat  # noqa: F401  # must precede any ragas import

import logging
import re
import time
from typing import Any

from langchain_groq import ChatGroq
from langchain_openai import ChatOpenAI
from ragas import EvaluationDataset, RunConfig, evaluate
from ragas.dataset_schema import SingleTurnSample
from ragas.embeddings import LangchainEmbeddingsWrapper
from ragas.llms import LangchainLLMWrapper
from ragas.metrics import (
    Faithfulness,
    LLMContextPrecisionWithReference,
    LLMContextRecall,
    ResponseRelevancy,
)

from rag.config import Settings
from rag.pipeline import RagPipeline

logger = logging.getLogger(__name__)


def build_samples(
    pipeline: RagPipeline, questions: list[dict[str, Any]], k: int | None = None
) -> list[SingleTurnSample]:
    """Run the pipeline over each question to build RAGAS samples.

    Answer generation is retried with exponential backoff so a transient rate
    limit throttles rather than crashes the whole run.
    """
    samples = []
    for i, item in enumerate(questions, start=1):
        result = _answer_with_retry(pipeline, item["question"], k)
        samples.append(
            SingleTurnSample(
                user_input=item["question"],
                response=result["answer"],
                retrieved_contexts=result["contexts"],
                reference=item["ground_truth"],
            )
        )
        logger.info("Prepared sample %d/%d: %s", i, len(questions), item["id"])
    return samples


# Groq states exactly how long to wait: "Please try again in 14m22.271s".
# Honouring it is the difference between clearing the window and burning every
# attempt inside it.
_RETRY_AFTER = re.compile(r"try again in (?:(\d+)m)?([\d.]+)s", re.I)


def _retry_delay(exc: Exception, attempt: int, cap: float) -> float:
    """Seconds to wait: the provider's own hint when it gives one, else backoff."""
    m = _RETRY_AFTER.search(str(exc))
    if m:
        return min(cap, int(m.group(1) or 0) * 60 + float(m.group(2)) + 5)
    return min(cap, 2 ** attempt)


def _answer_with_retry(
    pipeline: RagPipeline, question: str, k: int | None, attempts: int = 6, max_wait: float = 1200
):
    for attempt in range(attempts):
        try:
            return pipeline.answer_with_contexts(question, k=k)
        except Exception as exc:  # noqa: BLE001 - retry any transient failure (esp. 429)
            if attempt == attempts - 1:
                raise
            # Generation runs on llama-3.3-70b-versatile (TPM 12K, TPD 100K) at
            # ~3.8K tokens/question — about 26 questions before the daily cap.
            # Exhausting TPD asks for a ~15 minute wait, and the old exponential
            # ceiling (2**attempt, so 16s by attempt 5) never came close: all six
            # attempts finished inside 31s and the run died mid-batch. Default to
            # the provider's stated delay, bounded by ``max_wait``.
            wait = _retry_delay(exc, attempt, max_wait)
            logger.warning(
                "Answer generation failed (attempt %d/%d): %s — retrying in %.0fs",
                attempt + 1, attempts, exc, wait,
            )
            time.sleep(wait)


def run_evaluation(
    pipeline: RagPipeline,
    questions: list[dict[str, Any]],
    settings: Settings,
    k: int | None = None,
    max_workers: int = 1,
) -> Any:
    """Build samples and score them with RAGAS. Returns the RAGAS result."""
    # max_tokens must be generous or the judge's structured output gets cut off
    # (RAGAS raises LLMDidNotFinishException -> the metric becomes null).
    if settings.eval_judge_api_key:
        judge_model = ChatOpenAI(
            model=settings.eval_judge_model,
            api_key=settings.eval_judge_api_key,
            base_url=settings.eval_judge_base_url,
            max_tokens=4096,
            temperature=0.0,
            # This endpoint returns a random ~10% rate of HTTP 500s, unrelated
            # to prompt size or max_tokens. The SDK default of 2 retries is not
            # enough: context precision issues one call *per retrieved context*
            # (12 at RETRIEVAL_K=12) and a single unrecovered failure nulls the
            # whole metric — which is how the first batch lost 2 of 3 scores.
            max_retries=8,
            timeout=180.0,
            # Every RAGAS metric prompt asks for JSON matching a Pydantic
            # schema, but the model still emitted unparseable output often
            # enough to null a metric (RagasOutputParserException). Constraining
            # the decoder makes malformed JSON impossible. Verified compatible
            # with n>1, which ResponseRelevancy(strictness=3) relies on.
            model_kwargs={"response_format": {"type": "json_object"}},
        )
        # strictness=3 is RAGAS's default: it generates three questions from the
        # answer and averages their similarity to the real one. Groq rejects
        # n>1 so this was pinned to 1, which made answer_relevancy a single
        # sample — two identical refusals once scored 0.998 and 0.000. This
        # endpoint supports n>1, so the default is restored.
        strictness = 3
    else:
        judge_model = ChatGroq(
            model=settings.eval_judge_fallback_model,
            api_key=settings.groq_api_key,
            max_tokens=4096,
        )
        strictness = 1  # Groq: "'n' : number must be at most 1"

    logger.info("Judge: %s", getattr(judge_model, "model_name", settings.eval_judge_model))
    judge_llm = LangchainLLMWrapper(judge_model)
    judge_embeddings = LangchainEmbeddingsWrapper(pipeline._embeddings)

    metrics = [
        Faithfulness(),
        ResponseRelevancy(strictness=strictness),
        LLMContextPrecisionWithReference(),
        LLMContextRecall(),
    ]

    dataset = EvaluationDataset(samples=build_samples(pipeline, questions, k=k))

    # With the judge on its own endpoint, Groq's TPM no longer throttles the
    # scoring phase, so a little concurrency is useful again. Kept modest
    # because the provider's limits are unpublished — a 429 storm costs more
    # wall-clock than it saves.
    #
    # RunConfig.timeout is wall-clock *per job, including time spent queued*
    # behind other jobs — not per API call. Context precision issues one call
    # per retrieved document and each takes ~40s, so a batch runs ~30 min and a
    # job queued behind its siblings can exceed a 30-min budget and be killed,
    # nulling that metric. Budget generously: it is a safety net against a hung
    # request, not a throughput control.
    run_config = RunConfig(max_workers=max_workers, timeout=5400, max_retries=15, max_wait=120)

    logger.info("Running RAGAS over %d samples with %d metrics", len(dataset), len(metrics))
    return evaluate(
        dataset=dataset,
        metrics=metrics,
        llm=judge_llm,
        embeddings=judge_embeddings,
        run_config=run_config,
    )
