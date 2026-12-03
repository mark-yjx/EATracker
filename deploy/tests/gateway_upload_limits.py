"""Run python3 deploy/tests/gateway_upload_limits.py to exercise the packaged NGINX limits."""

import http.client
import json
import subprocess
import tempfile
import time
from pathlib import Path


MIB = 1024 * 1024
CONFIG = Path(__file__).resolve().parents[1] / "gateway" / "nginx.conf"
IMAGE = "nginx:1.29-alpine"
UPSTREAM = """pid /tmp/test-upstream.pid;
events {} http { server { listen 8000; client_max_body_size 64m; return 204; } }
"""


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True).strip()


def request(port, path, size):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=20)
    try:
        try:
            conn.request("POST", path, b"a" * size)
        except BrokenPipeError:
            # NGINX may already have sent its 413 while this client was writing.
            pass
        response = conn.getresponse()
        response.read()
        return response.status
    finally:
        conn.close()


def main():
    # A 204 means the gateway forwarded the body. Application validation is
    # covered separately by the real Case/file API tests. All data is synthetic.
    with tempfile.TemporaryDirectory() as tmp:
        upstream = Path(tmp) / "upstream.conf"
        upstream.write_text(UPSTREAM)
        container = docker(
            "run", "--rm", "-d", "-p", "127.0.0.1::8080", "--add-host", "api:127.0.0.1",
            "-v", f"{CONFIG}:/etc/nginx/nginx.conf:ro", "-v", f"{upstream}:/tmp/upstream.conf:ro",
            "--entrypoint", "sh", IMAGE, "-c", "nginx -c /tmp/upstream.conf && exec nginx -g 'daemon off;'",
        )
        try:
            port = int(docker("port", container, "8080/tcp").rsplit(":", 1)[1])
            for i in range(30):
                try:
                    if request(port, "/api/test", 1) == 204:
                        break
                except OSError:
                    if i == 29:
                        raise
                time.sleep(0.1)
            tests = [
                ("/api/cases/1/evidence", 10 * MIB, 204),
                ("/api/cases/1/evidence", 10 * MIB + 1, 413),
                ("/api/file-comparison/inspect", 4 * ((MIB + 2) // 3) + 600, 204),
                ("/api/payment-intake/inspect", 4 * ((MIB + 2) // 3) + 600, 204),
                ("/api/payment-intake/previews", 4 * ((MIB + 2) // 3) + 600, 204),
                ("/api/file-comparison/inspect", 2 * MIB + 1, 413),
                ("/api/file-comparison/compare", 2 * MIB + 1, 204),
                ("/api/case-imports/preview", MIB, 204),
                ("/api/cases/1", MIB + 1, 413),
            ]
            for path, size, expected in tests:
                actual = request(port, path, size)
                if actual != expected:
                    raise AssertionError((path, size, expected, actual))
                print(json.dumps({"path":path,"bytes":size,"http":actual}),flush=True)
        finally:
            docker("rm", "-f", container)


if __name__ == "__main__":
    main()
