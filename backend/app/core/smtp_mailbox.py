"""Private credentials shared by the opt-in Docker SMTP demonstration services."""

import json
import os
from pathlib import Path
from uuid import UUID

from pydantic import BaseModel, Field, SecretStr


class MailboxConfig(BaseModel):
    receiver_token: SecretStr = Field(min_length=32)
    user_id: UUID
    team_id: UUID
    recipient: str = Field(pattern=r"^payments@donut\.test$")


def read_config(path: str | Path) -> MailboxConfig:
    # Do not include malformed file contents or credentials in startup errors.
    try:
        return MailboxConfig.model_validate_json(Path(path).read_bytes())
    except (OSError, ValueError):
        raise ValueError("SMTP mailbox configuration is missing or invalid") from None


def write_config(path: Path, config: MailboxConfig) -> None:
    temporary = path.with_suffix(".tmp")
    payload = config.model_dump(mode="json")
    payload["receiver_token"] = config.receiver_token.get_secret_value()
    with open(temporary, "w", opener=lambda name, flags: os.open(name, flags, 0o600)) as stream:
        json.dump(payload, stream)
        stream.flush()
        os.fsync(stream.fileno())
    temporary.replace(path)
