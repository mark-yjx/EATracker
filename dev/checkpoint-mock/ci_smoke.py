"""Run the storage smoke check with a disposable local server and saved evidence."""

import argparse
import json
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path
from xml.etree import ElementTree

from botocore.exceptions import BotoCoreError, ClientError
from local_s3 import BUCKET, local_client


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=5517)
    parser.add_argument("--evidence-dir", type=Path, default=Path("evidence"))
    args = parser.parse_args()
    if not 1024 <= args.port <= 65535:
        parser.error("Use a local development port between 1024 and 65535.")
    evidence = args.evidence_dir.resolve()
    evidence.mkdir(parents=True, exist_ok=True)
    root = Path(__file__).resolve().parent
    endpoint = f"http://127.0.0.1:{args.port}"
    suite = ElementTree.Element("testsuite", name="checkpoint-mock", tests="1")
    case = ElementTree.SubElement(suite, "testcase", name="storage-smoke")
    started = time.monotonic()
    server = None
    result = 0

    def stop_on_signal(signum, _frame):
        raise InterruptedError(f"Interrupted by signal {signum}")

    signal.signal(signal.SIGTERM, stop_on_signal)
    try:
        # Do not accidentally test another server when the intended port is busy.
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            probe.bind(("127.0.0.1", args.port))
        with (evidence / "server.log").open("w", encoding="utf-8") as log:
            server = subprocess.Popen(
                [sys.executable, "serve.py", "--port", str(args.port)],
                cwd=root,
                stdout=log,
                stderr=subprocess.STDOUT,
            )
            client = local_client(endpoint)
            deadline = time.monotonic() + 30
            while True:
                if server.poll() is not None:
                    raise RuntimeError(
                        f"Mock exited during startup: {server.returncode}"
                    )
                try:
                    client.head_bucket(Bucket=BUCKET)
                    break
                except (BotoCoreError, ClientError):
                    if time.monotonic() >= deadline:
                        raise TimeoutError(
                            "Mock did not become ready within 30 seconds"
                        ) from None
                    time.sleep(0.2)
            subprocess.run(
                [
                    sys.executable,
                    "smoke.py",
                    "--endpoint",
                    endpoint,
                    "--report",
                    str(evidence / "verification.json"),
                ],
                cwd=root,
                check=True,
                timeout=90,
            )
            report = json.loads((evidence / "verification.json").read_text())
            ElementTree.SubElement(case, "system-out").text = "\n".join(
                report["checks"]
            )
    except (Exception, KeyboardInterrupt) as error:  # noqa: BLE001 - Report any runner failure in JUnit.
        result = 1
        suite.set("failures", "1")
        ElementTree.SubElement(case, "failure", message=str(error)).text = repr(error)
        print(f"Checkpoint mock failed: {error}", file=sys.stderr)
    finally:
        if server is not None and server.poll() is None:
            server.terminate()
            try:
                server.wait(timeout=10)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait(timeout=5)
        suite.set("time", f"{time.monotonic() - started:.3f}")
        ElementTree.ElementTree(suite).write(
            evidence / "junit.xml", encoding="utf-8", xml_declaration=True
        )
    return result


if __name__ == "__main__":
    raise SystemExit(main())
