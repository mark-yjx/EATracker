"""Prepare two Supervisor and four Operations identities in an existing demo team.

Preview is the default. Creation requires --create in development, an explicit
existing team, and hidden per-account password entry. Never resets existing users.
"""

import argparse
import json

from app.core.config import Settings
from app.db.session import make_engine
from scripts.prepare_multi_user_demo import _prompt_password, seed_accounts


def profiles(team_name: str):
    return tuple(
        (
            f"{role}_{index}",
            f"staff-e2e-{role}-{index}",
            f"Staff E2E {role.title()} {index}",
            team_name,
            ("operations", "case_supervisor") if role == "supervisor" else ("operations",),
        )
        for role, count in (("supervisor", 2), ("operations", 4))
        for index in range(1, count + 1)
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--team-name", required=True, help="Existing synthetic demo team")
    parser.add_argument("--create", action="store_true", help="Create missing accounts")
    args = parser.parse_args()
    settings = Settings()
    if settings.environment != "development":
        parser.error("Staff E2E account preparation is available only in development.")
    planned = profiles(args.team_name)
    if not args.create:
        print(
            json.dumps(
                {
                    "mode": "preview",
                    "team": args.team_name,
                    "accounts": [{"username": row[1], "capabilities": row[4]} for row in planned],
                },
                indent=2,
            )
        )
        return
    engine = make_engine(settings)
    try:
        users = seed_accounts(
            engine, _prompt_password, profiles=planned, require_existing_teams=True
        )
        print(
            json.dumps(
                {
                    "accounts": [
                        {
                            "username": user.username,
                            "active": user.active,
                            "capabilities": sorted(user.capabilities),
                        }
                        for user in users.values()
                    ]
                },
                indent=2,
            )
        )
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
