"""Check local S3 behavior with synthetic checkpoints, not business audit data."""

import argparse
import json
from datetime import UTC, datetime
from importlib.metadata import version
from pathlib import Path
from uuid import uuid4

from botocore.exceptions import ClientError
from local_s3 import BUCKET, DEFAULT_ENDPOINT, local_client


def require(condition: bool, message: str) -> None:
    if not condition:
        raise RuntimeError(message)


def expect_error(action, codes: set[str]) -> str:
    try:
        action()
    except ClientError as error:
        code = error.response["Error"]["Code"]
        require(code in codes, f"Unexpected error: {code}; expected {codes}")
        return code
    raise RuntimeError(f"Expected one of {codes}, but the operation succeeded.")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--endpoint", default=DEFAULT_ENDPOINT)
    parser.add_argument("--report", type=Path)
    args = parser.parse_args()
    checks = []
    for forbidden in ("https://s3.amazonaws.com", "http://example.com:5517"):
        try:
            local_client(forbidden)
        except ValueError:
            pass
        else:
            raise RuntimeError("An external endpoint was accepted.")
    checks.append("External endpoints rejected before constructing an AWS client")

    client = local_client(args.endpoint)
    require(
        client.get_bucket_versioning(Bucket=BUCKET).get("Status") == "Enabled",
        "Versioning is not enabled",
    )
    lock_config = client.get_object_lock_configuration(Bucket=BUCKET)
    require(
        lock_config["ObjectLockConfiguration"]["ObjectLockEnabled"] == "Enabled",
        "Object Lock is not enabled",
    )
    checks.append("Fixture bucket versioning and Object Lock are enabled")

    key = f"smoke/{uuid4().hex}/000000000001.json"
    fixture = {
        "fixture_only": True,
        "chain_id": "synthetic-ea-rule-chain",
        "sequence": 1,
        "head_hash": "0" * 64,
        "encoding_version": "fixture-v1-unapproved",
        "hash_algorithm": "sha256",
        "checkpointed_at": datetime.now(UTC).isoformat(),
    }
    body = json.dumps(fixture, sort_keys=True, separators=(",", ":")).encode()
    first = client.put_object(
        Bucket=BUCKET,
        Key=key,
        Body=body,
        ContentType="application/json",
        IfNoneMatch="*",
    )
    first_version = first["VersionId"]
    fetched = client.get_object(Bucket=BUCKET, Key=key, VersionId=first_version)
    require(fetched["Body"].read() == body, "Stored bytes changed")
    require(fetched.get("ObjectLockMode") == "GOVERNANCE", "Default retention missing")
    checks.append("Synthetic JSON writes and reads by explicit version ID")

    expect_error(
        lambda: client.put_object(Bucket=BUCKET, Key=key, Body=body, IfNoneMatch="*"),
        {"PreconditionFailed", "412"},
    )
    checks.append(
        "Conditional create rejects an existing key; application retries still need design"
    )

    conflicting = json.dumps({**fixture, "head_hash": "1" * 64}).encode()
    later = client.put_object(Bucket=BUCKET, Key=key, Body=conflicting)
    require(later["VersionId"] != first_version, "Expected a new version")
    retained = client.get_object(Bucket=BUCKET, Key=key, VersionId=first_version)
    require(retained["Body"].read() == body, "Earlier version did not survive")
    checks.append(
        "A same-key PUT creates a new version and retains the earlier locked bytes"
    )

    expect_error(
        lambda: client.delete_object(Bucket=BUCKET, Key=key, VersionId=first_version),
        {"AccessDenied", "403"},
    )
    checks.append(
        "Moto rejects permanent deletion of the locked version without bypass"
    )

    marker = client.delete_object(Bucket=BUCKET, Key=key)
    require(marker.get("DeleteMarker") is True, "Expected a delete marker")
    expect_error(
        lambda: client.get_object(Bucket=BUCKET, Key=key), {"NoSuchKey", "404"}
    )
    retained = client.get_object(Bucket=BUCKET, Key=key, VersionId=first_version)
    require(retained["Body"].read() == body, "Delete marker lost the original version")
    versions = client.list_object_versions(Bucket=BUCKET, Prefix=key)
    require(
        first_version in {item["VersionId"] for item in versions.get("Versions", [])},
        "Original version is missing from history",
    )
    checks.append(
        "Delete markers hide current reads while explicit historical versions remain readable"
    )

    report = {
        "status": "passed",
        "checked_at": datetime.now(UTC).isoformat(),
        "endpoint": args.endpoint,
        "bucket": BUCKET,
        "moto_version": version("moto"),
        "boto3_version": version("boto3"),
        "checks": checks,
        "unverified": [
            "Real AWS IAM/account isolation and retention guarantees",
            "the rules maintainer's rule API, database transaction, hash chain and verifier",
            "Delivery outbox, timeout recovery, publication gating and production retention duration",
        ],
        "fixture": {"key": key, "original_version_id": first_version},
    }
    output = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
    if args.report:
        args.report.write_text(output, encoding="utf-8")
    print(output, end="")


if __name__ == "__main__":
    main()
