"""Relay one authorised dedicated-mailbox delivery, without accessing any mailbox.

The receiving MTA/provider supplies a stable delivery ID and raw .eml on stdin.
Credentials come only from the environment; output contains no message or secret.
"""

import argparse
import json
import os
import sys
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from app.modules.email_intake.parsing import MAX_MESSAGE_BYTES


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", required=True, help="Exact /api/email-intake/receive HTTPS URL")
    parser.add_argument("--recipient", required=True, help="Dedicated envelope recipient")
    parser.add_argument("--delivery-id", required=True, help="Stable provider delivery ID")
    parser.add_argument("--allow-local-http", action="store_true")
    args = parser.parse_args(argv)
    url = urlsplit(args.url)
    local = (
        args.allow_local_http
        and url.scheme == "http"
        and url.hostname in {"localhost", "127.0.0.1"}
    )
    if (
        (url.scheme != "https" and not local)
        or not url.hostname
        or url.username
        or url.password
        or url.query
        or url.fragment
        or url.path != "/api/email-intake/receive"
    ):
        parser.error(
            "Use the exact HTTPS receiving endpoint (local HTTP requires explicit opt-in)."
        )
    token = os.environ.get("DONUT_EMAIL_INTAKE_TOKEN", "")
    if len(token) < 32:
        print("Dedicated receiving credential is missing.", file=sys.stderr)
        return 2
    raw = sys.stdin.buffer.read(MAX_MESSAGE_BYTES + 1)
    if not raw or len(raw) > MAX_MESSAGE_BYTES:
        print("Original .eml must be non-empty and at most 15 MiB.", file=sys.stderr)
        return 2
    request = Request(  # noqa: S310 - exact HTTPS/loopback scheme checked above
        args.url,
        data=raw,
        method="POST",
        headers={
            "Authorization": "Bearer " + token,
            "Content-Type": "message/rfc822",
            "X-Envelope-To": args.recipient,
            "X-Delivery-ID": args.delivery_id,
        },
    )
    try:
        with build_opener(NoRedirect()).open(request, timeout=30) as response:
            receipt = json.loads(response.read(4096))
        print(json.dumps({"message_id": receipt["message_id"], "duplicate": receipt["duplicate"]}))
        return 0
    except HTTPError as error:
        # The receiver response may include source details; report only the status.
        print(
            f"Receiver returned HTTP {error.code}. Retain the delivery for review/retry.",
            file=sys.stderr,
        )
        return 1
    except (URLError, TimeoutError, ValueError, KeyError, OSError):
        print("Delivery not confirmed. Retry the same bytes and delivery ID.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
