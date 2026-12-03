"""The CI service alias is allowed only for the explicit disposable test target."""

import pytest
from sqlalchemy.engine import make_url

from scripts.seed_cf08_staff import allowed_test_database


@pytest.mark.parametrize(
    "environment,host,database,ci,expected",
    [
        ("test", "127.0.0.1", "donut_e2e", False, True),
        ("test", "localhost", "donut_e2e", False, True),
        ("test", "postgres", "donut_e2e", True, True),
        ("test", "postgres", "donut_e2e", False, False),
        ("test", "remote.example", "donut_e2e", True, False),
        ("production", "postgres", "donut_e2e", True, False),
        ("test", "postgres", "shared_demo", True, False),
    ],
)
def test_staff_seed_target_isolation(environment, host, database, ci, expected):
    url = make_url(f"postgresql+psycopg://test@{host}/{database}")
    assert allowed_test_database(environment, url, ci=ci) is expected
