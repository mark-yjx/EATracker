# Local S3 fixture for audit checkpoints

Run this disposable object store to test checkpoint delivery and verification with synthetic data.

## Start and check with Docker Compose

From the repository root:

```sh
cd dev/checkpoint-mock
docker compose up --build --detach --wait
docker compose exec -T checkpoint-mock python smoke.py > verification-container.json
```

The host endpoint is `http://127.0.0.1:5527`. Compose publishes only a loopback
port and uses its own Compose network. The container runs without cloud credentials,
host directory mounts or the Docker socket. Dependencies are pinned in
`requirements.txt`, exported from `uv.lock`, and checked by package hashes.

`docker compose stop` stops this fixture. `docker compose start --wait` starts it
again. Moto keeps its state in memory: stopping/restarting the container resets
all synthetic checkpoint history, even though the container still exists. The
future application verifier must report missing history; it must not silently
trust a newly generated anchor for an existing business chain.

Use `CHECKPOINT_MOCK_HOST_PORT=5537 docker compose up --detach --wait` to choose a
different host port. Inside the container the service listens on port 5517;
the smoke check uses `http://127.0.0.1:5517`. When connected to the application Compose stack, the backend can reach `http://checkpoint-mock:5517`
on their shared development network through its own configurable storage adapter.
The guarded standalone `local_client()` intentionally accepts loopback only.

The service name resolves only on the mock's Docker network. If the API runs in
another Compose project, attach its `api` service to the existing
`donut-ea-checkpoint-mock_default` network, or incorporate the mock service into
the application's development Compose configuration. Do not use `127.0.0.1:5527`
from inside a separate API container: that address refers to the API container.

For a separate development Compose project, this fragment adds the mock network
while retaining the API's default network:

```yaml
services:
  api:
    networks: [default, checkpoint-dev]

networks:
  checkpoint-dev:
    external: true
    name: donut-ea-checkpoint-mock_default
```

To remove this fixture container and network after use:

```sh
docker compose down
```

## Optional Python-only start

Use Python 3.12 or 3.13 and uv. From this directory:

```sh
UV_CACHE_DIR="$PWD/.uv-cache" uv sync --locked --python 3.12
.venv/bin/python serve.py
```

The service listens only on `http://127.0.0.1:5517`. Stop it with Ctrl+C. State is
in memory and is lost when the service stops. This is an alternative to Compose.

From a second terminal in the same directory:

```sh
.venv/bin/python smoke.py --report verification.json
```

Use `serve.py --port <port>` and `smoke.py --endpoint http://127.0.0.1:<port>` if
the default port is occupied. The client rejects non-loopback destinations and
uses explicit dummy credentials, so the fixture does not use your AWS account.

## Connection settings for the storage adapter

| Setting | Fixture value |
| --- | --- |
| Host S3 endpoint | `http://127.0.0.1:5527` with Compose; `:5517` with Python-only mode |
| Container endpoint | `http://checkpoint-mock:5517` on the shared development network |
| Bucket | `donut-ea-checkpoints-local` |
| Region | `ap-southeast-2` (local label, not proof of cloud residency) |
| Access key / secret / session token | `mock-only` |
| Addressing style | `path` |
| Fixture retention | `GOVERNANCE`, 1 day, purely for local tests |

`local_s3.local_client()` is a guarded local connection example. It is not a
production storage adapter or a finalized checkpoint protocol. The JSON shape
and dummy hash in `smoke.py` are synthetic fixtures, not approved event encoding.
Production region, account, IAM, retention mode and period are deferred to deployment.

For the backend's **mock-only** adapter, these are the equivalent SDK settings:

```python
import boto3
from botocore.config import Config

client = boto3.client(
    "s3",
    endpoint_url="http://127.0.0.1:5527",  # Or http://checkpoint-mock:5517 on Docker's shared network.
    region_name="ap-southeast-2",
    aws_access_key_id="mock-only",
    aws_secret_access_key="mock-only",
    aws_session_token="mock-only",
    config=Config(s3={"addressing_style": "path"}, proxies={}),
)
```

The bucket is created automatically when the mock starts. The EA-7
backend adapter uses explicit Moto mode, validates the allowed endpoint, and
rejects missing settings instead of falling back to a real AWS endpoint or a
developer's AWS credentials.

## GitLab CI verification

The `checkpoint-mock-checks` job runs for merge-request and default-branch
pipelines when this directory or `.gitlab-ci.yml` changes. It installs the same
hash-pinned dependencies in a temporary Python 3.12 job container, then runs
`ci_smoke.py`. That script starts a fresh loopback mock, waits for readiness,
runs the storage checks and stops its server in cleanup, including on failure.
This needs no Docker daemon, privileged runner, cloud account or credentials.

The ordinary `backend-checks` job also starts an ephemeral Moto server in its
job container and runs backend delivery, outage/recovery and database-truncation
regressions against its disposable PostgreSQL service. It needs no Docker
daemon, privileged runner, cloud account or credentials.

GitLab retains `evidence/verification.json`, `evidence/server.log` and the JUnit
report for one week. A failed check fails the job. The standalone mock job
validates fixture scripts and dependencies; it does not build the Compose image
or establish real-cloud retention guarantees.

To run the same lifecycle check after the optional Python setup below:

```sh
.venv/bin/python ci_smoke.py
```

Use `--port 5538` if a Python-only fixture already occupies 5517. Generated
evidence, logs and local smoke reports are ignored by Git.

## What the smoke check verifies

- Loopback endpoint enforcement, bucket versioning and Object Lock configuration.
- JSON byte preservation and retrieval using an explicit version ID.
- Conditional create rejecting an existing key.
- A same-key PUT creating a new version while the original version remains.
- Moto rejecting permanent deletion of a locked version without a bypass.
- A simple DELETE adding a marker while old versions remain discoverable/readable.

That last distinction matters: S3 Object Lock protects object **versions**. It
does not forbid a new version at the same key or a delete marker. The production
verifier must use trusted checkpoint identities and retained version history,
detect conflicts and missing history, and not trust a mutable latest object.

## Backend integration status and local use

The EA-7 branch contains versioned audit-chain rows, a transactional
outbox, explicit Moto S3 configuration, an idempotent delivery worker, a
read-only checkpoint verifier, supervisor rule lifecycle routes, a
pending/anchored status API, and checkpoint-gated publication. See
`docs/supervisor-ea-rules-and-checkpoint-contract.md` for open production and
business decisions.

To exercise the backend against this fixture, from the repository root:

```sh
cd dev/checkpoint-mock && docker compose up --build --detach --wait
cd ../..
docker compose -f deploy/compose.dev.yaml -f deploy/compose.checkpoint.yaml up --build --detach --wait
docker compose -f deploy/compose.dev.yaml -f deploy/compose.checkpoint.yaml exec api /app/.venv/bin/python -m app.modules.audit.worker
docker compose -f deploy/compose.dev.yaml -f deploy/compose.checkpoint.yaml exec api /app/.venv/bin/python -m app.modules.audit.verify_checkpoints
```

The worker is one-shot and processes up to 100 oldest pending records. Run it
again to drain a larger backlog. The verifier reports the local hash chain,
checks the exact external object version plus the latest key version, and
compares independently retained external sequence identities with the local
chain to detect truncated/reset databases. These
commands validate against Moto, not cloud IAM, Object Lock enforcement,
independent administration, production retention, a shared Demo, or complete
Story acceptance. Keep the fixture and API on the documented private Docker
network; never pass business data to the fixture.

Local integrated acceptance still needs broader recovery, concurrency, and
database-tamper tests against real PostgreSQL plus the live UI. Smoke checks
alone do not close the Story. Publication gating and outage behavior require a
design decision before those business controls can be implemented.

Real independent-storage assurance is deferred to deployment. A separate container
on one host does not establish independent administration. Future cloud tests must
establish separated administration, limited writer/verifier roles and protected
retention. No customer credentials or business records belong in this fixture.

Moto's documentation lists incomplete IAM/bucket-policy behavior and missing
APIs, including `get_object_retention`. Mock results do not prove cloud IAM or WORM
retention guarantees; those checks belong to future deployment validation.

## References

- [Moto server mode](https://docs.getmoto.org/en/latest/docs/server_mode.html)
- [Moto S3 support and limitations](https://docs.getmoto.org/en/latest/docs/services/s3.html)
- [S3 Object Lock and version behavior](https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-lock.html)
