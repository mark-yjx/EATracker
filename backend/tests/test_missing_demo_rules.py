from unittest.mock import MagicMock, patch

import pytest

from app.modules.calculations.seed_demo_rules import main, seed_demo_rule


def test_seed_demo_rule_conflict():
    mock_db = MagicMock()
    mock_existing = MagicMock(
        ea_rate=0, effective_from=None, effective_to=None, business_validation_status=""
    )
    mock_db.scalar.return_value = mock_existing

    with pytest.raises(ValueError) as exc:
        seed_demo_rule(mock_db)
    assert "The synthetic Demo rule version already exists with different data." in str(exc.value)


def test_main_production_env():
    with patch("app.modules.calculations.seed_demo_rules.Settings") as mock_settings:
        mock_settings.return_value.environment = "production"
        with pytest.raises(SystemExit):
            main()


def test_main_success():
    with patch("app.modules.calculations.seed_demo_rules.Settings") as mock_settings:
        mock_settings.return_value.environment = "development"
        with patch("app.modules.calculations.seed_demo_rules.make_engine"):
            with patch("app.modules.calculations.seed_demo_rules.Session") as mock_session:
                with patch("app.modules.calculations.seed_demo_rules.seed_demo_rule") as mock_seed:
                    mock_seed.return_value = True
                    main()
                    assert mock_session.return_value.__enter__.return_value.commit.called
