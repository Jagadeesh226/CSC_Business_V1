# CSC Business CRM backend image (Phase 6.7 step 7.4).
# One image runs the API (default), the background worker and migrations:
#   API:         python -m app.serve
#   worker:      python -m app.workers.worker (also runs e-Challan checks)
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

# e-Challan checks (CHALLAN_PROVIDER=echallan, run by the worker): only
# Playwright's headless Chromium shell (not full Chromium, no Firefox or
# WebKit), at the build pinned by the playwright version in uv.lock, plus
# the system libraries it needs. About 110 MB of browser download plus the
# libraries; nothing is downloaded when the container runs. Playwright's
# bundled node needs libatomic1 before it can install anything.
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
RUN apt-get update \
    && apt-get install -y --no-install-recommends libatomic1 \
    && python -m playwright install --with-deps --only-shell chromium \
    && rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/*

WORKDIR /app
COPY alembic.ini ./
COPY migrations ./migrations
COPY app ./app

# Local OCR (OCR_PROVIDER=local): the model files come inside the rapidocr
# wheel, which uv installed from uv.lock with its hash checked. Check the
# models' own SHA-256 now, at build time, so a bad image fails to build;
# nothing is ever downloaded when the container runs.
RUN python -c "from app.services.integration import ocr_local; ocr_local.verify_models()"
# The same for the face model (customers' profile pictures), which is part of
# this repository.
RUN python -c "from app.services.integration import face_photo; face_photo.verify_model()"

# Run as an unprivileged user; documents live on a mounted volume.
RUN useradd --system --uid 10001 --no-create-home --home-dir /app crm \
    && mkdir -p /data/documents \
    && chown crm:crm /data/documents
USER crm

EXPOSE 8000
CMD ["python", "-m", "app.serve"]
