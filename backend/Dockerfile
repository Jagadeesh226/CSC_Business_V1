# CSC Business CRM backend image (Phase 6.7 step 7.4).
# One image runs the API (default), the background worker and migrations:
#   API:         python -m app.serve
#   worker:      python -m app.workers.worker
#   migrations:  alembic upgrade head
#   first admin: python -m app.cli create-admin ... --password-env NAME

# --- build: install the locked dependencies with uv ---
FROM python:3.11-slim-bookworm AS build
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    UV_PROJECT_ENVIRONMENT=/opt/venv
COPY --from=ghcr.io/astral-sh/uv:0.13.1 /uv /usr/local/bin/uv
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project

# --- run: only Python, the virtualenv and the app (no uv, no build tools) ---
FROM python:3.11-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PATH=/opt/venv/bin:$PATH \
    APP_ENV=production \
    DOCUMENT_STORAGE_DIR=/data/documents

COPY --from=build /opt/venv /opt/venv
WORKDIR /app
COPY alembic.ini ./
COPY migrations ./migrations
COPY app ./app

# Local OCR (OCR_PROVIDER=local): the model files come inside the rapidocr
# wheel, which uv installed from uv.lock with its hash checked. Check the
# models' own SHA-256 now, at build time, so a bad image fails to build;
# nothing is ever downloaded when the container runs.
RUN python -c "from app.services.integration import ocr_local; ocr_local.verify_models()"

# Run as an unprivileged user; documents live on a mounted volume.
RUN useradd --system --uid 10001 --no-create-home --home-dir /app crm \
    && mkdir -p /data/documents \
    && chown crm:crm /data/documents
USER crm

EXPOSE 8000
CMD ["python", "-m", "app.serve"]
