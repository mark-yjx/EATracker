"""Start an ephemeral Moto S3 fixture, optionally inside a local container."""

import argparse
import json
import logging
import signal
import socket
import threading

from local_s3 import BUCKET, REGION, ensure_fixture_bucket, local_client
from moto.server import ThreadedMotoServer


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=5517)
    parser.add_argument(
        "--host",
        choices=("127.0.0.1", "0.0.0.0"),
        default="127.0.0.1",
        help="Use 0.0.0.0 only inside the Compose container with a loopback host port.",
    )
    args = parser.parse_args()
    if not 1024 <= args.port <= 65535:
        parser.error("Use a local development port between 1024 and 65535.")
    endpoint = f"http://127.0.0.1:{args.port}"
    logging.getLogger("werkzeug").setLevel(logging.ERROR)
    # Fail promptly on a forbidden/occupied port before Moto starts its thread.
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind((args.host, args.port))
    stop = threading.Event()
    server = ThreadedMotoServer(ip_address=args.host, port=args.port, verbose=False)
    server.start()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    try:
        ensure_fixture_bucket(local_client(endpoint))
        print(
            json.dumps(
                {
                    "status": "ready",
                    "endpoint": endpoint,
                    "listen_address": args.host,
                    "bucket": BUCKET,
                    "region_fixture": REGION,
                    "credentials": "mock-only",
                    "storage": "ephemeral in-process Moto state",
                    "retention_fixture": "GOVERNANCE / 1 day; not a production decision",
                }
            ),
            flush=True,
        )
        stop.wait()
    finally:
        server.stop()


if __name__ == "__main__":
    main()
