"""Database types whose SQLite representation must avoid binary floats."""

from decimal import Decimal

from sqlalchemy import Numeric, String
from sqlalchemy.engine import Dialect
from sqlalchemy.types import TypeDecorator


class ExactMoney(TypeDecorator[Decimal]):
    """Store cents as exact text on SQLite and NUMERIC on PostgreSQL."""

    impl = Numeric
    cache_ok = True

    def load_dialect_impl(self, dialect: Dialect):
        if dialect.name == "sqlite":
            # SQLite NUMERIC affinity converts large decimal strings to REAL, losing cents.
            return dialect.type_descriptor(String(32))
        return dialect.type_descriptor(Numeric(20, 2))

    def process_bind_param(self, value: Decimal | None, dialect: Dialect) -> str | Decimal | None:
        if value is None:
            return None
        if not isinstance(value, Decimal):
            value = Decimal(value)
        if dialect.name == "sqlite":
            return format(value, ".2f")
        return value

    def process_result_value(self, value: str | Decimal | None, dialect: Dialect) -> Decimal | None:
        if value is None:
            return None
        return value if isinstance(value, Decimal) else Decimal(str(value))
