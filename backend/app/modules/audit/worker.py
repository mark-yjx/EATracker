"""One-shot delivery for durable audit checkpoint outbox entries."""

from app.core.config import Settings
from app.db.session import make_engine, make_session_factory
from app.modules.audit.checkpoints import deliver_pending


def main() -> None:
    settings = Settings()
    if settings.checkpoint_storage_mode == "disabled":
        raise SystemExit("Set explicit DONUT_CHECKPOINT_* settings before running the worker.")
    engine = make_engine(settings)
    try:
        delivered = deliver_pending(make_session_factory(engine), settings)
        print(f"Verified and anchored {delivered} audit checkpoint(s).")
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
