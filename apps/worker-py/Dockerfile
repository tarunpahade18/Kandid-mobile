# Kandid applying worker — Python + Browser Use + Chromium.
# Simulate mode needs no keys: docker run -e DATABASE_URL=... kandid-worker
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 \
    APPLY_MODE=simulate PORT=8080 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

# Chromium runtime deps (browser-use drives Chromium via Playwright/CDP)
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl fonts-liberation libasound2 libatk-bridge2.0-0 \
      libatk1.0-0 libcups2 libdbus-1-3 libdrm2 libgbm1 libgtk-3-0 \
      libnspr4 libnss3 libxcomposite1 libxdamage1 libxfixes3 libxkbcommon0 \
      libxrandr2 xdg-utils \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt \
    && python -m playwright install chromium --with-deps 2>/dev/null \
    || python -m playwright install chromium || true

COPY main.py otp.py ingest_jobs.py ./
RUN useradd -m worker && chown -R worker /app /ms-playwright 2>/dev/null || true
USER worker

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD curl -fs http://localhost:8080/health || exit 1
CMD ["python", "main.py"]
