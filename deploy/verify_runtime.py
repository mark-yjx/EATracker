"""Exercise the real production preflight and app lifespan in the CD database."""

import asyncio
import sys

from app.core.config import Settings
from app.main import create_app
from app.preflight_permissions import run_checks


async def verify_startup(expect_unsafe: bool) -> None:
    settings = Settings()
    if settings.environment != "production":
        raise AssertionError("CD permission validation requires production settings.")
    report, code = run_checks(settings.database_url.get_secret_value())
    if expect_unsafe:
        failed = any(
            item.get("name") == "calculations" and item.get("status") == "failed"
            for item in report.get("checks", [])
        )
        if code != 1 or report.get("status") != "failed" or not failed:
            raise AssertionError("The calculation permission verifier accepted unsafe grants.")
        app = create_app(settings)
        try:
            async with app.router.lifespan_context(app):
                raise AssertionError("Production API started with unsafe calculation grants.")
        except RuntimeError as error:
            if str(error) != "Runtime database permissions are not ready.":
                raise
        print("Calculation verifier and production startup rejected unsafe grants")
        return

    if code or report.get("status") != "passed":
        raise AssertionError("Production runtime permission checks did not pass.")
    app = create_app(settings)
    async with app.router.lifespan_context(app):
        pass
    print("Production runtime verifier and app startup passed")


def main() -> None:
    if sys.argv[1:] not in ([], ["unsafe"]):
        raise SystemExit("Usage: verify_runtime.py [unsafe]")
    asyncio.run(verify_startup(expect_unsafe=bool(sys.argv[1:])))


if __name__ == "__main__":
    main()
