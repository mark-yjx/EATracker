# Forwarded email intake — EA-55

Owner: the access maintainer. Reviewer: the case maintainer. UI integration: the interface developer / EA-59.

The dedicated receiving adapter retains an original RFC822 message and its decoded
parts for Operations review. Receipt creates no Case. An Operations reviewer selects
a CSV/XLSX attachment, or maps the source to a reviewed CSV, then uses the existing
Case import preview and explicit confirmation. The original source is never edited.

This implements the backend and relay contract. A real receiving address/provider,
the inbox UI, a deployed revision and a customer walkthrough remain separate delivery
steps. No mailbox is scanned. The endpoint is disabled by default.

## Receiving service

`POST /api/email-intake/receive` takes the original bytes as `message/rfc822`.
It requires all three headers:

- `Authorization: Bearer <dedicated receiving secret>`
- `X-Envelope-To: <configured dedicated recipient>`
- `X-Delivery-ID: <stable provider delivery ID, 1–128 ASCII letters/digits/_.:->`

The credential only authorises this receiving route. Browser cookies do not authorise
it; requests with an Origin header are rejected. Normal review APIs still require an
Operations session and CSRF on writes. The configured integration account must be
active, hold Operations capability and still belong to the configured team. Each
receipt rechecks those conditions. Never reuse a human's login as the integration
identity in a deployed environment.

The trusted team and recipient come from server configuration. From, To, Message-ID,
Subject, message dates and extracted text are unverified source data, never permission
or payment authority. A forged To header cannot redirect an intake to another team.

Response: HTTP 202, `{ "message_id": "UUID", "duplicate": false }`. This is a retained
intake acknowledgement, not a Case creation or proof of upstream email delivery.

The same delivery ID and bytes return the original ID. Reusing an ID with different
bytes returns 409. Exact bytes under another delivery ID link to the existing intake;
the alias is also retained, so a later conflicting reuse of that alias is rejected.
Deduplication is scoped to the team. Message-ID alone never suppresses a message.
Reforwarded messages with different MIME bytes still use existing canonical payment
reference/content deduplication during import review and confirmation.

Errors: 401 missing/incorrect receiver credential; 503 disabled or unavailable
integration identity; 422 wrong envelope recipient, missing delivery ID or empty
body; 413 over 15 MiB; 415 other HTTP content type; 409 conflicting delivery ID.
Malformed MIME within the size limit is retained with actionable review issues.

## Review API for 05

All routes below use the current Operations team's scope. Account admin or EA rule
admin capability alone grants no access. Cross-team source IDs return 404.

| Route | Result |
| --- | --- |
| `GET /api/email-intake?limit=25&offset=0` | Message metadata, newest first; limit 1–100 |
| `GET /api/email-intake/{id}` | Metadata, parts, extraction issues and the latest 100 linked previews |
| `GET /api/email-intake/{id}/original` | Exact original `.eml`, download only |
| `GET /api/email-intake/{id}/parts/{part_id}/content` | Exact decoded part, download only |
| `GET /api/email-intake/{id}/history?limit=100&offset=0` | Team-scoped immutable receipt/preview audit events |
| `POST /api/email-intake/{id}/previews` | Existing `ImportBatchOut`; creates no Case |
| `GET /api/case-imports/{import_id}` | Authoritative current preview, expiry and confirmation result |
| `POST /api/case-imports/{import_id}/confirm` | Existing explicit selection/confirmation contract |

Select an importable attachment:

```json
{"part_id": "UUID"}
```

For text, PDF, unsupported sources or corrections, the reviewer supplies the existing
CSV template and a note. `part_id` is optional when mapping the whole message:

```json
{
  "part_id": "UUID",
  "reviewed_csv": "Payment Reference,Title,Description\nMAIL-001,Marking,Checked against the forwarded source\n",
  "review_note": "Checked the payment reference and fields against the original attachment."
}
```

The existing confirmation body is unchanged:

```json
{"preview_version": 1, "excluded_row_ids": [], "group_choices": []}
```

Render extracted content as plain text. `review_required` means there is no confirmed
linked batch in the returned history; `has_confirmed_imports` means at least one batch
was confirmed. It does not mean every attachment or row was accepted. Show each batch's
row outcomes, duplicates, invalid rows and conflicts. Resolve or exclude them explicitly.
Do not auto-confirm on receipt, preview success, refresh or navigation.

## Formats and bounds

- Original email: 15 MiB, at most 100 MIME nodes traversed; the full original remains
  downloadable if traversal stops. Attached RFC822 messages are traversed within the
  same limit. Body and decoded parts have hashes and stable source IDs.
- CSV/XLSX: the existing template, 1 MiB and 100 records. Readers validate actual file
  contents; extension recognition is only a preview candidate. Existing row validation,
  canonicalisation, conflict choices and duplicate detection are reused.
- Plain text: decoded for review, at most 64,000 displayed characters. Unknown encoding
  or truncation is flagged. Values are not inferred into a Case automatically.
- Digital PDF: strict PDF safety validation and embedded-text extraction in an isolated
  Linux subprocess. Limits: 10 MiB, 50 pages, 64,000 characters, 512 MiB address space,
  5 CPU seconds and 10 seconds wall time. At most three PDFs are extracted per email.
  Encryption, active/embedded payloads, exceeded limits and extraction errors require
  manual review. Platforms unable to enforce the memory bound also use manual review.
- Scans/images/HTML/other attachments: retained for manual review. HTML is not rendered,
  remote content is not fetched, archives/macros are not executed, and OCR is not run.
  Any externally obtained OCR text must be checked before entering the CSV template.

Downloads use attachment disposition, octet-stream, no-store, nosniff and a sandbox
content policy. Filenames are display labels, never filesystem paths.

## Transactions and permanent provenance

Migration `0024_merge_intake_deprecation` joins the `0021_email_intake` and
`0023_import_email_format` histories without rewriting either migration.
Migration `0021_email_intake` adds messages, delivery aliases, parts and preview source
links. All four tables reject UPDATE/DELETE and PostgreSQL TRUNCATE; runtime grants are
SELECT/INSERT only. A downgrade refuses to erase retained sources. There is no purge job.

`imports.service.preview_in_transaction` stages a preview without committing; its caller
owns commit/rollback. The email adapter commits the batch, immutable source link, corrected
CSV bytes (when supplied) and hash-chain audit event together. Failure rolls all of them
back. The existing standalone upload wrapper retains its previous transaction boundary.

Case confirmation still uses the existing atomic, idempotent import service. Its
`case.created` audit contains `email_intake_id`, `email_sha256`, `email_part_id` and
`email_source_kind` alongside the import/row IDs. The Case actor is the human confirming
the batch; the receipt actor remains the dedicated receiver. The Case's
`source=email_import` identifies an email origin, while `file_format` still records CSV/XLSX or parsed email rows.

The integrated [Deprecated contract](deprecated-audit-contract.md) restricts an email
source and linked import batches to same-team Supervisors whenever any linked Case
is Deprecated. This includes mixed sources with active Cases and covers lists, detail,
original/part downloads, history, preview and confirmation replay. Sources remain
immutable; active Cases remain accessible through their own Case APIs. A receiver
retry returns only its normal acknowledgement and never discloses review contents.

## Verification and environment handoff

### Mock mailbox (owner decision, 29 October 2026)

Until a formal receiving service is available, `DONUT_EMAIL_INTAKE_MOCK_ENABLED=true`
enables an authenticated synthetic sample in Imports → Email review. The default is
false. Shared deployment reads this optional boolean from the existing private
environment file and passes it to the API. The owner-requested shared development Demo
explicitly uses `deploy --mock-mailbox`; the enabled state is recorded in deployment
evidence and restored on compatible rollback. Other installations remain opt-in.
Browser CI enables it in its disposable database. It does not activate the
credential-protected `/receive` adapter or send mail.

`GET /api/email-intake/configuration` returns the mock flag and only the signed-in
Operations team's formal receiving status/address. `POST /api/email-intake/mock-deliveries`
accepts `{delivery_id: UUID}` with normal session/CSRF protection. It derives the team
from the authenticated account, generates deterministic synthetic RFC822 bytes and a
CSV attachment, and uses the same receipt/deduplication/audit transaction as real mail.
Retry the same UUID after a lost response. Preview and explicit confirmation remain
separate actions; no Case is created on receipt.

The review UI supports original/part downloads, source text, attachment preview and
reviewed field/CSV correction with a required reason. Linked preview and Case records
provide provenance. Local backend and browser checks cover this mock journey; a
real public email address, provider delivery and customer acceptance are still pending.

Run from `backend` with Python 3.12 and a disposable PostgreSQL database:

```sh
uv sync --locked --python 3.12
uv run ruff format --check .
uv run ruff check .
uv run pyright
uv run alembic upgrade head
uv run alembic check
uv run pytest -q tests/test_email_intake.py tests/test_email_intake_migration.py tests/test_forward_email_relay.py tests/test_runtime_permissions.py tests/test_preflight_permissions.py
```

Set `DONUT_DATABASE_URL` and `TEST_DATABASE_URL` privately before running. The tests
exercise real session auth, manual confirmation, retry/content deduplication, concurrent
delivery, immutable storage, preserved pre-upgrade audit chains, cross-team/role denial,
atomic rollback and a real restricted PostgreSQL runtime login. Linux runs also exercise
digital PDF extraction. SQLite skips the PostgreSQL-only concurrency/runtime checks.

For the receiving MTA/provider, run `uv run python -m scripts.forward_email --url
https://<test-host>/api/email-intake/receive --recipient <dedicated-address>
--delivery-id <provider-id> < original.eml`. The secret comes from
`DONUT_EMAIL_INTAKE_TOKEN`, never a CLI argument. The relay sends exact bytes, rejects
redirects, reports only receipt metadata and exits nonzero on unconfirmed delivery.
The provider must retain unsuccessful deliveries and retry identical bytes/IDs; it
must not acknowledge, delete or mark mail delivered before the relay succeeds.

Enable only after configuring `DONUT_EMAIL_INTAKE_ENABLED`, `DONUT_EMAIL_INTAKE_TOKEN`,
`DONUT_EMAIL_INTAKE_USER_ID`, `DONUT_EMAIL_INTAKE_TEAM_ID` and
`DONUT_EMAIL_INTAKE_RECIPIENT` as described in `backend/.env.example`. Supply them to
the API container through a private deployment override, or use the opt-in Docker
SMTP mailbox below. Apply normal runtime grants after migration. The gateway has a specific
15 MiB limit for this API path; upstream receiving proxies must support that bound too.

Historical Phase 2 handoff (before the Docker SMTP integration below):

- Dedicated public test email address/provider: **not configured**. `intake@synthetic.example`
  is a test fixture, not a deliverable mailbox.
- Deployed Phase 2 revision: **not deployed**. Record a successful deployment job and
  the matching `/__version` before changing this statement.
- Role access: automated fixtures cover receiver, Operations reviewer, foreign-team
  Operations, account admin and EA admin. Stable external trial accounts remain 06's
  task; no live account password is included here.
- Completed backend journey: synthetic RFC822 receipt → retained review → preview →
  explicit confirmation → Case/source audit link. Real mailbox forwarding, inbox UI,
  customer trial and acceptance require their own evidence.

## Docker SMTP test mailbox

The shared Demo can opt into a real SMTP test path: **Send via SMTP → Mailpit →
durable forwarding worker → `/api/email-intake/receive` → Email review → explicit
import confirmation**. SMTP acceptance is shown separately from DONUT receipt;
neither creates a Case. CSV, XLSX, plain text, and two copies of one request are
available from the existing Email review page.

Mailpit is pinned to `axllent/mailpit:v1.33.0` and packaged with the release using
an immutable image ID. SMTP port 1025 and the worker's health endpoint stay on an
internal Docker network; no host port, external relay, public MX, or external
mail account is configured. The recipient is `payments@donut.test`.

`/test-mailbox/` requires an active Operations session in the configured team.
The gateway authenticates every request before proxying Mailpit, strips DONUT
cookies, and permits read-only access. Mailpit may display controls for marking
or deleting mail, but writes are refused so unforwarded source mail is retained.
Use Email review for decisions and Case confirmation. The sender API
`POST /api/email-intake/smtp-samples` uses the existing session, team and CSRF
checks. Accepted kinds are `csv`, `xlsx`, `text`, and `duplicate`.

Deployment uses `--smtp-mailbox --smtp-team-user <existing-operations-username>`.
Setup verifies that user's active team, adds a dedicated Operations-only service
identity, and generates credentials inside a private named volume. Repeated
setup preserves identity and credentials; it refuses to reset a deactivated,
changed, or reassigned service identity. Existing users and business data are
preserved. Credentials are not committed or included in deployment reports.

Mailpit messages, forwarding state, and receiving configuration use separate
persistent named volumes. The worker polls all pages and records successful
DONUT receipts in SQLite. Failed deliveries retry with bounded backoff and the
same Mailpit delivery ID and raw MIME bytes, including after container restart.
An acknowledgement lost after receipt is safe to replay. Two separate SMTP
submissions may have different transport headers and therefore two retained
messages; the existing Payment Reference comparison prevents duplicate Cases.

The isolated CD validation sends all four sample types through SMTP, rejects an
unconfigured envelope recipient, compares retained MIME, replays a receipt,
confirms one import, and checks duplicate prevention and mailbox access. The
shared deployment starts only after this exact release passes validation.
Rollback stops optional mailbox services when returning to a release without
SMTP; retained volumes are preserved.
