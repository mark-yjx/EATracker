"""EA-3 Payment workspace - backend subtask EA-25 (case list)."""

from case_helpers import MINIMAL, VALID, create


def _setup(ops_a, ops_b):
    a = create(ops_a, {**VALID, "subject": "Delivery"}).json()
    b = create(ops_b, {**VALID, "subject": "Workshop", "business_reference": "SOW-2026-021"}).json()
    c = create(ops_b, {**VALID, "subject": "Marking", "business_reference": "SOW-2026-021"}).json()
    return a, b, c


def ids(api, query=""):
    body = api.get(f"/api/cases{query}").json()
    return {c["id"] for c in body["items"]}, body["total"]


def test_list_shows_workspace_fields_to_every_colleague_in_the_team(ops_a, ops_b):
    _setup(ops_a, ops_b)
    for api in (ops_a, ops_b):  # shared access: ownership does not limit visibility
        body = api.get("/api/cases").json()
        assert body["total"] == 3
    row = body["items"][0]
    for field in (
        "payment_id",
        "stage",
        "owner_user_id",
        "owner_display_name",
        "updated_at",
        "expected_pay_cycle",
        "version",
    ):
        assert field in row
    assert row["owner_display_name"] == "ops-b"


def test_search_and_filters(ops_a, ops_b):
    a, b, c = _setup(ops_a, ops_b)
    assert ids(ops_a, f"?owner_user_id={ops_b.user_id}") == ({b["id"], c["id"]}, 2)
    assert ids(ops_a, f"?owner_user_id={ops_a.user_id}") == ({a["id"]}, 1)
    assert ids(ops_a, f"?q={a['payment_id'].lower()}") == ({a["id"]}, 1)
    assert ids(ops_a, "?q=sow-2026-021") == ({b["id"], c["id"]}, 2)
    assert ids(ops_a, "?q=workshop") == ({b["id"]}, 1)
    assert ids(ops_a, "?q=nothing-matches") == (set(), 0)
    assert ids(ops_a, "?stage=Requested") == ({a["id"], b["id"], c["id"]}, 3)
    assert ids(ops_a, "?stage=Paid") == (set(), 0)
    assert ids(ops_a, f"?stage=Requested&owner_user_id={ops_b.user_id}&q=marking") == (
        {c["id"]},
        1,
    )


def test_search_text_is_matched_literally(ops_a):
    create(ops_a, {**VALID, "subject": "100% delivery"})
    create(ops_a, {**VALID, "subject": "Standard delivery"})
    assert ids(ops_a, "?q=100%25")[1] == 1  # "%" is not a wildcard
    assert ids(ops_a, "?q=_")[1] == 0  # "_" is not a wildcard


def test_newest_first_and_pagination(ops_a, ops_b):
    a, b, c = _setup(ops_a, ops_b)
    body = ops_a.get("/api/cases?limit=2").json()
    assert [x["id"] for x in body["items"]] == [c["id"], b["id"]]
    assert (body["total"], body["limit"], body["offset"]) == (3, 2, 0)
    page2 = ops_a.get("/api/cases?limit=2&offset=2").json()
    assert [x["id"] for x in page2["items"]] == [a["id"]]


def test_list_and_detail_return_the_same_case(ops_a, ops_b):
    cases = _setup(ops_a, ops_b)
    listed = {x["id"]: x for x in ops_a.get("/api/cases").json()["items"]}
    for case in cases:
        assert ops_a.get(f"/api/cases/{case['id']}").json() == listed[case["id"]]


def test_empty_list(ops_a):
    assert ops_a.get("/api/cases").json() == {"items": [], "total": 0, "limit": 50, "offset": 0}


def test_invalid_filter_values_are_rejected(ops_a):
    for query in ("?stage=Nope", "?limit=0", "?limit=201", "?offset=-1", "?owner_user_id=7"):
        r = ops_a.get(f"/api/cases{query}")
        assert r.status_code == 422, query
        assert r.json()["error"]["code"] == "VALIDATION_ERROR"


# Review of the 21 Oct client demo: lists label Cases "#12", so "#12" must find Case 12.
def test_search_by_case_number_as_shown_in_lists(ops_a, foreign_ops):
    first = create(ops_a, MINIMAL).json()
    second = create(ops_a, {**MINIMAL, "subject": "Another subject"}).json()
    theirs = create(foreign_ops, MINIMAL).json()

    def found(api, q):
        return {item["id"] for item in api.get("/api/cases", params={"q": q}).json()["items"]}

    assert first["id"] in found(ops_a, f"#{first['id']}")
    assert first["id"] in found(ops_a, f"# {first['id']}")
    assert second["id"] not in found(ops_a, f"#{first['id']}")
    assert theirs["id"] not in found(ops_a, f"#{theirs['id']}")  # other teams stay invisible
    assert found(ops_a, "#0") == set()
    assert found(ops_a, "#99999999999999999999") == set()
