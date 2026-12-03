# EA-5 — Above EA calculation API

The calculation module creates immutable, explainable snapshots. It never
changes a Case version and never overwrites an earlier calculation.

## Endpoints

The signed-in Case page consumes these endpoints directly. It displays saved inputs,
rule business status, exact decimal amounts, validation issues, rounding steps and all
result versions. `Calculate from saved case` sends only the current `expected_version`.
The browser does not calculate money or choose an arbitrary rule. A 409 or uncertain
write outcome requires reading and reviewing the latest Case and result history first.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/calculation-rules` | List the server-managed EA rule versions |
| `POST` | `/api/cases/{case_id}/calculations` | Append a calculation for the expected Case version |
| `GET` | `/api/cases/{case_id}/calculations` | List calculation history, newest version first |

All endpoints require a current session, the `operations` capability and an
Operations team. Case endpoints return 404 for a Case belonging to another
team. POST also requires the normal allowed Origin and session-bound CSRF
proof.

## Create a calculation

```http
POST /api/cases/1/calculations
Content-Type: application/json
X-CSRF-Token: <session proof>

{"expected_version": 3}
```

`expected_version` is the Case version shown to the user. A stale value returns
`409 CASE_VERSION_CONFLICT` with the current Case in `error.current` and saves
nothing.

Each accepted request appends a calculation version, including an invalid or
review-required attempt. The snapshot contains:

- approved hours, agreed rate and work dates;
- the selected rule ID, public version, EA rate, inclusive effective dates and
  business validation status;
- Agreed Amount, Base EA and Above EA;
- formula version, ordered calculation steps and rounding metadata;
- validation status and structured issues;
- source Case version, server actor and server time.

## Formula and rounding

Version `above-ea-v1` uses Decimal arithmetic only:

```text
Agreed Amount = ROUND_HALF_UP(approved_hours × agreed_rate, 2 places)
Base EA       = ROUND_HALF_UP(approved_hours × EA rate, 2 places)
Above EA      = Agreed Amount − Base EA
```

The two products are rounded separately before subtraction. API amounts are
decimal strings. Rule rates use four decimal places; money and Case hours/rates
use two.

## Rule selection and validation

Rule effective dates are inclusive. Exactly one rule must intersect and cover
the complete work period. Any additional partially overlapping or nested rule
requires review instead of silently choosing the covering rule. There is no API
to create, edit or delete a rule; rules are provisioned separately as new
immutable versions.

Every rule has an explicit `business_validation_status`: `confirmed`,
`demonstrator` or `pending`. This status is copied into each calculation's rule
snapshot and must be displayed as supplied; it is separate from the calculation
`validation.status` and must not be inferred from the rule version string. For
historical calculations created before this field existed, the snapshot value
is `null` because the status was not recorded at calculation time.

Statuses:

- `valid`: all required inputs exist, exactly one rule applies and Above EA is positive;
- `review_required`: the work crosses rule boundaries, rules conflict, or Above EA is zero/negative;
- `invalid`: hours/rates/dates are missing or invalid, or no EA rate covers the period.

An amount that cannot be calculated is `null`. Validation issues use stable
codes such as `MISSING_HOURS`, `MISSING_AGREED_RATE`, `MISSING_EA_RATE`,
`CROSS_RULE_PERIOD`, `RULE_CONFLICT` and `NON_POSITIVE_ABOVE_EA`.

## History guarantees

`calculation_results` has a unique `(case_id, calculation_version)` and stores
input and rule snapshots, so a later Case or rule version cannot rewrite an old
result. The API exposes no update/delete endpoint, and PostgreSQL/SQLite
triggers reject UPDATE and DELETE. PostgreSQL also rejects TRUNCATE. PostgreSQL
stores amounts as `NUMERIC(20, 2)`; SQLite stores them as exact decimal text
because SQLite's NUMERIC affinity can coerce large amounts to imprecise binary
floating-point values.
Recalculation of the same Case version is allowed and appends another
calculation version.

## Production database permissions

Run migrations with a separate owner identity. After migrations, the database
owner applies both grant scripts to the existing application login:

```bash
psql "$OWNER_DATABASE_URL" -v runtime_role=donut_runtime \
  -f sql/audit-writer-grants.sql
psql "$OWNER_DATABASE_URL" -v runtime_role=donut_runtime \
  -f sql/calculation-writer-grants.sql
```

The calculation grant script gives the runtime role read-only access to rule
versions and SELECT/INSERT access to results. It revokes table- and
column-level mutation privileges and prevents sequence reset. Verify the exact
runtime login before starting the production application:

```bash
DONUT_DATABASE_URL="$RUNTIME_DATABASE_URL" \
  uv run python -m app.preflight_permissions
```

The default `all` scope checks both audit and calculation storage. Use
`--scope calculations` only when diagnosing the calculation grant in
isolation. The check reads PostgreSQL catalogs in a read-only transaction and
does not grant privileges or modify data. Production startup runs the same
combined check and refuses an owner, elevated role, switched role, mutable
history tables, writable rule table, or unsafe result sequence.

No production EA rate is included in EA-5. Tests use explicitly
synthetic rules; confirmed Demo rules must be provisioned separately.

For a local development database only, after migrations, the optional
`uv run python -m app.modules.calculations.seed_demo_rules` command inserts the
synthetic `EA-DEMO-SYNTHETIC-2026` rule (EA rate 45.0000, effective in 2026).
This is a demonstrator fixture, not a confirmed business rate; it is never
automatically seeded and must not be run against a shared Demo or production
database. The command is idempotent and refuses to overwrite a different rule
using the same version.
