from decimal import Decimal

from sqlalchemy.dialects import sqlite

from app.db.types import ExactMoney


def test_exact_money_sqlite():
    exact_money = ExactMoney()
    dialect = sqlite.dialect()
    impl = exact_money.load_dialect_impl(dialect)
    assert str(impl) == "VARCHAR(32)"


def test_exact_money_sqlite_process():
    exact_money = ExactMoney()
    dialect = sqlite.dialect()
    value = Decimal("123.456")
    result = exact_money.process_bind_param(value, dialect)
    assert result == "123.46"
