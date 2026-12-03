FROM ghcr.io/astral-sh/uv:0.12.17 AS uv
FROM python:3.12-slim
COPY --from=uv /uv /uvx /bin/
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev
COPY app ./app
COPY alembic ./alembic
COPY alembic.ini ./
COPY sql ./sql
COPY scripts/prepare_demo_a.py ./scripts/prepare_demo_a.py
COPY scripts/prepare_multi_user_demo.py ./scripts/prepare_multi_user_demo.py
COPY scripts/forward_email.py ./scripts/forward_email.py
COPY scripts/setup_smtp_mailbox.py scripts/mailpit_worker.py scripts/smoke_smtp_mailbox.py ./scripts/
RUN useradd --uid 10001 --create-home appuser && mkdir -p /run/donut-mailbox /var/lib/donut-mail-worker && chown appuser:appuser /run/donut-mailbox /var/lib/donut-mail-worker
USER appuser
EXPOSE 8000
CMD ["/app/.venv/bin/uvicorn", "app.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]
