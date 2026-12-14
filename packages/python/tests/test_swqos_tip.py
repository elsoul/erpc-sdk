from __future__ import annotations

import random

from erpc_sdk.swqos import TIP_RECIPIENTS, tip_recipient


def test_tip_recipient_returns_a_listed_account() -> None:
    assert tip_recipient() in TIP_RECIPIENTS


def test_tip_recipient_spreads_across_the_accounts() -> None:
    # The list holds at least 2 accounts. If every pick were uniform over n accounts, all 200
    # picks would land on one account with probability n * (1/n)**200, under 1e-59 for n >= 2.
    picks = {tip_recipient() for _ in range(200)}

    assert len(picks) >= 2


def test_seeding_random_does_not_fix_the_recipient() -> None:
    def picks_after_seed() -> list[str]:
        random.seed(7)
        return [tip_recipient() for _ in range(200)]

    # Two independent runs of 200 uniform picks over n >= 2 accounts match with probability
    # (1/n)**200, under 1e-60.
    assert picks_after_seed() != picks_after_seed()
