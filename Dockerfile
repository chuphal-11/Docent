#
# Docent API + ingestion worker image: CPU-only, uv-built, non-root (uid 1000).
#
#   docker build -t docent-api .
#   docker run --rm -p 7860:7860 --env-file .env docent-api
#
# Default command: `docent serve-all` = uvicorn on $PORT (7860, the Hugging Face
# Spaces default) plus a supervised `docent worker` subprocess. All durable
# state lives in Postgres (Supabase), Supabase Storage and Redis (Upstash), so
# the container's disk is scratch only and may be wiped at any restart.
# Run the API and worker as separate containers with `docent serve` / `docent worker`
# (see docker-compose.yml).
#
# Build args:
#   EXTRAS                  "" (default): slim image, ~0.5 GB, runs in 512 MB RAM
#                           (fastembed/ONNX embeddings, light parsers).
#                           "full": adds docling + PyTorch (+~2 GB image, needs a few GB
#                           RAM); then set PARSER_BACKEND=docling at runtime to use it.
#   EMBEDDING_MODEL         model baked into the image (must match runtime EMBEDDING_MODEL)

############################ builder ############################
FROM python:3.13-slim AS builder

COPY --from=ghcr.io/astral-sh/uv:0.11.28 /uv /uvx /bin/

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    UV_PROJECT_ENVIRONMENT=/app/.venv

WORKDIR /app

# Dependencies first (cached layer): runtime only, no dev/eval groups.
# (No BuildKit cache mounts, so the file also builds on the legacy builder;
# the builder stage and its uv cache are discarded anyway.)
# torch/torchvision resolve to the CPU wheel index via [tool.uv.sources].
ARG EXTRAS=""
COPY pyproject.toml uv.lock README.md ./
RUN uv sync --frozen --no-dev --no-group eval ${EXTRAS:+--extra $EXTRAS} --no-install-project

# Then the project itself, installed non-editable so /app/src is not needed at runtime.
COPY src ./src
RUN uv sync --frozen --no-dev --no-group eval ${EXTRAS:+--extra $EXTRAS} --no-editable

############################ runtime ############################
FROM python:3.13-slim AS runtime

ARG EXTRAS=""
# libgomp1: OpenMP for ONNX Runtime / torch. libgl1/libglib2.0-0: OpenCV, which
# only the full (docling) image pulls in.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgomp1 \
       $( [ "$EXTRAS" = "full" ] && echo libgl1 libglib2.0-0 ) \
    && rm -rf /var/lib/apt/lists/*

# uid 1000: Hugging Face Spaces runs containers as uid 1000, so every path the
# app writes (HF cache, scratch data) must be owned by it.
RUN useradd --create-home --uid 1000 --shell /usr/sbin/nologin docent \
    && mkdir -p /data /opt/hf /opt/models \
    && chown -R docent:docent /data /opt/hf /opt/models

# MALLOC_ARENA_MAX=2: fewer glibc malloc arenas, noticeably lower RSS for a threaded server.
ENV PATH="/app/.venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    HF_HOME=/opt/hf \
    EMBEDDING_CACHE_DIR=/opt/models \
    DATA_DIR=/data \
    PORT=7860 \
    MALLOC_ARENA_MAX=2

COPY --from=builder --chown=docent:docent /app/.venv /app/.venv

USER docent
WORKDIR /home/docent

# Bake the embedding model into the image so containers start without network
# access to the Hugging Face Hub and the first request is not a download.
ARG EMBEDDING_MODEL=BAAI/bge-small-en-v1.5
ENV EMBEDDING_MODEL=${EMBEDDING_MODEL}
RUN python -c "import os; from fastembed import TextEmbedding; TextEmbedding(os.environ['EMBEDDING_MODEL'], cache_dir=os.environ['EMBEDDING_CACHE_DIR'])"
RUN if [ "$EXTRAS" = "full" ]; then \
      python -c "import os; from sentence_transformers import SentenceTransformer; SentenceTransformer(os.environ['EMBEDDING_MODEL'])" \
      && docling-tools models download layout tableformer; \
    fi

EXPOSE 7860

# Liveness only (/health): it touches neither Postgres nor Redis, so the
# healthcheck does not spend the free-tier Upstash command budget. Use
# /health/ready from your platform's readiness probe if it has one.
HEALTHCHECK --interval=30s --timeout=5s --start-period=180s --retries=3 \
    CMD python -c "import os, urllib.request; urllib.request.urlopen(f'http://127.0.0.1:{os.environ.get(\"PORT\", \"7860\")}/health', timeout=4)" || exit 1

# serve-all: migrate (when AUTO_MIGRATE=true), then uvicorn on $PORT with the
# ingestion worker either as a thread (INGEST_INLINE=true: one copy of the model,
# for small hosts) or as a supervised subprocess (restarted with backoff; the
# container exits if it keeps crashing so the platform restarts it). One uvicorn process is enough:
# no state is held in-process, so extra replicas behind a load balancer are safe.
CMD ["docent", "serve-all"]
