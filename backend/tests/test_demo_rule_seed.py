from decimal import Decimal

import pytest
from sqlalchemy import select

from app.modules.calculations.models import CalculationRuleVersion
from app.modules.calculations.seed_demo_rules import (
    DEMO_RATE,
    DEMO_VERSION,
    main,
    seed_demo_rule,
)


def test_demo_rule_seed_is_idempotent_and_does_not_overwrite(runtime):
    with runtime["factory"]() as db:
        assert seed_demo_rule(db) is True
        db.commit()
        original = db.scalar(
            select(CalculationRuleVersion).where(CalculationRuleVersion.version == DEMO_VERSION)
        )
        assert original is not None
        original_id = original.id

        assert seed_demo_rule(db) is False
        db.commit()
        saved = db.get(CalculationRuleVersion, original_id)
        assert saved is not None
        assert saved.ea_rate == DEMO_RATE == Decimal("45.0000")
        assert saved.business_validation_status == "demonstrator"


def test_demo_rule_command_refuses_non_development(monkeypatch):
    from types import SimpleNamespace

    monkeypatch.setattr(
        "app.modules.calculations.seed_demo_rules.Settings",
        lambda: SimpleNamespace(environment="production"),
    )
    with pytest.raises(SystemExit, match="only be seeded in development"):
        main()
