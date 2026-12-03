#!/bin/sh
set -eu

echo "Running pre-deployment environment checks..."
uv run python -m scripts.pre_deployment

echo "Applying database migrations..."
uv run alembic upgrade head

echo "Seeding initial administrator..."
uv run python -m database.seed

HOST="${HOST:-0.0.0.0}"
PORT="${PORT:-8000}"

echo "Starting FastAPI with Uvicorn on ${HOST}:${PORT}..."
exec uv run uvicorn main:app --host "$HOST" --port "$PORT"
