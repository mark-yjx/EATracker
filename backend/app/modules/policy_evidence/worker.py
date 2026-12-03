"""One-shot policy-evidence run: record, retain, publish due bulletins, verify.

    uv run python -m app.modules.policy_evidence.worker [--verify-only]

Run it from the deployment scheduler. The schedule itself is a deployment decision.
"""

import argparse
import json
from datetime import UTC, datetime

from app.core.config import Settings
from app.db.session import make_engine, make_session_factory
from app.modules.policy_evidence import service


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify-only", action="store_true")
    args = parser.parse_args()
    settings = Settings()
    if settings.evidence_storage_mode == "disabled":
        raise SystemExit("Set explicit DONUT_EVIDENCE_* settings before running the worker.")
    engine = make_engine(settings)
    report: dict[str, object] = {}
    try:
        with make_session_factory(engine)() as db:
            now = datetime.now(UTC)
            if not args.verify_only:
                report["recorded"] = service.record_pending(db, now)
                report["bulletins_created"] = service.generate_due(db, settings, now)
                report["delivery"] = service.deliver_pending(db, settings, now)
            result = service.verify(db, settings, datetime.now(UTC))
            report["verification"] = {"status": result.status, "assurance": result.assurance}
    finally:
        engine.dispose()
    print(json.dumps(report, sort_keys=True))
    if report["verification"]["status"] in {"conflict", "unavailable"}:  # type: ignore[index]
        raise SystemExit(1)


if __name__ == "__main__":
    main()
