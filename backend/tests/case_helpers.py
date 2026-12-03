"""Request helpers shared by the case tests. `api` is a signed-in conftest.Api."""

import uuid

VALID = {
    "subject": "Leadership short course - delivery",
    "description": "Facilitation of the two-day programme",
    "business_reference": "SOW-2026-014",
}

# The least a case needs. Everything else can be completed later.
MINIMAL = {"subject": "Marking - term 3", "description": "Assessment marking for the short course"}

OPTIONAL_FIELDS = (
    "business_reference",
    "approved_hours",
    "agreed_rate",
    "work_start_date",
    "work_end_date",
    "expected_pay_cycle",
    "ps_code",
    "chartfield",
)


def new_key() -> str:
    return str(uuid.uuid4())


def create(api, payload=None, key=None):
    return api.post(
        "/api/cases",
        json=VALID if payload is None else payload,
        headers={"Idempotency-Key": key or new_key()},
    )


def fetch(api, case_id):
    return api.get(f"/api/cases/{case_id}").json()


STAGE_ORDER = (
    "Requested",
    "Approved",
    "Submitted to HR",
    "Payroll Processing",
    "Paid",
    "Reconciled",
)
# What a forward stage move must carry: where the confirmation came from and how to find it.
CONFIRMATION = {"source": "Synthetic approver", "reference": "SYN-REF-1"}


def patch(api, case, body):
    """PATCH a case using the version the caller last saw.

    A forward stage move is sent with a synthetic confirmation unless the test supplies
    its own `outcome` (use `"outcome": None` to send the move without one).
    """
    body = dict(body)
    target, current = body.get("stage"), case.get("stage")
    if (
        "outcome" not in body
        and target in STAGE_ORDER
        and current in STAGE_ORDER
        and STAGE_ORDER.index(target) > STAGE_ORDER.index(current)
    ):
        body["outcome"] = CONFIRMATION
    if body.get("outcome", ...) is None:
        del body["outcome"]
    return api.patch(f"/api/cases/{case['id']}", json={"expected_version": case["version"], **body})


def history(api, case_id):
    return api.get(f"/api/cases/{case_id}/history").json()


def add_blocker(api, case_id, description="Waiting for HR"):
    return api.post(f"/api/cases/{case_id}/blockers", json={"description": description})


def edit_blocker(api, case_id, blocker_id, body):
    if body.get("resolved") is True:
        body = {
            "expected_version": body.get("expected_version")
            or fetch(api, case_id).get("version", 1),
            "submission_id": new_key(),
            "resolution_note": "The requested synthetic evidence was received.",
            "evidence_reference": "Synthetic evidence HR-1",
            **body,
        }
    return api.patch(f"/api/cases/{case_id}/blockers/{blocker_id}", json=body)


def error_of(response) -> dict:
    return response.json()["error"]
