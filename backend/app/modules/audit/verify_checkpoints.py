"""Read-only checkpoint verification command for operators."""

import json

from app.core.config import Settings
from app.db.session import make_engine, make_session_factory
from app.modules.audit.checkpoints import verify_checkpoint_history


def main() -> int:
    settings = Settings()
    if settings.checkpoint_storage_mode == "disabled":
        raise SystemExit("Set explicit DONUT_CHECKPOINT_* settings before verification.")
    engine = make_engine(settings)
    try:
        with make_session_factory(engine)() as db:
            report = verify_checkpoint_history(db, settings)
        print(json.dumps(report, sort_keys=True))
        return 0 if report["status"] == "anchored" else 1
    finally:
        engine.dispose()


if __name__ == "__main__":
    raise SystemExit(main())
