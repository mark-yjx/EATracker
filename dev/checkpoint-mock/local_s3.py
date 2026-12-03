"""Only local Moto access: this module is not a production storage adapter."""

import os
from urllib.parse import urlsplit

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError

DEFAULT_ENDPOINT = "http://127.0.0.1:5517"
BUCKET = "donut-ea-checkpoints-local"
REGION = "ap-southeast-2"


def local_client(endpoint: str | None = None):
    endpoint = endpoint or os.environ.get("CHECKPOINT_S3_ENDPOINT", DEFAULT_ENDPOINT)
    parsed = urlsplit(endpoint)
    if (
        parsed.scheme != "http"
        or parsed.hostname != "127.0.0.1"
        or not parsed.port
        or parsed.username
        or parsed.password
        or parsed.path not in ("", "/")
        or parsed.query
        or parsed.fragment
    ):
        raise ValueError("This fixture only accepts http://127.0.0.1:<port>.")
    # Explicit dummy credentials avoid consulting a developer's AWS credentials.
    return boto3.client(
        "s3",
        endpoint_url=endpoint,
        region_name=REGION,
        aws_access_key_id="mock-only",
        aws_secret_access_key="mock-only",
        aws_session_token="mock-only",
        config=Config(
            s3={"addressing_style": "path"},
            proxies={},
            connect_timeout=2,
            read_timeout=2,
            retries={"max_attempts": 1, "mode": "standard"},
        ),
    )


def ensure_fixture_bucket(client) -> None:
    try:
        client.head_bucket(Bucket=BUCKET)
    except ClientError as error:
        if error.response["Error"]["Code"] not in ("404", "NoSuchBucket", "NotFound"):
            raise
        client.create_bucket(
            Bucket=BUCKET,
            CreateBucketConfiguration={"LocationConstraint": REGION},
            ObjectLockEnabledForBucket=True,
        )
        client.put_object_lock_configuration(
            Bucket=BUCKET,
            ObjectLockConfiguration={
                "ObjectLockEnabled": "Enabled",
                "Rule": {"DefaultRetention": {"Mode": "GOVERNANCE", "Days": 1}},
            },
        )
    config = client.get_object_lock_configuration(Bucket=BUCKET)
    if config["ObjectLockConfiguration"].get("ObjectLockEnabled") != "Enabled":
        raise RuntimeError("The local fixture bucket must have Object Lock enabled.")
