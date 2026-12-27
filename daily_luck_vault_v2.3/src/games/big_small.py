"""Big / Small (1-14 Vault Die) with Honeymoon & 35% Streak-Breaker."""

from __future__ import annotations

from typing import Any, Literal

from src.games import rng_float, rng_randint

SMALL_RANGE = (1, 7)
BIG_RANGE = (8, 14)
PAYOUT_MULTIPLIER = 2.0
BASE_WIN_PROB = 0.50
STREAK_BREAKER_WIN_PROB = 0.35
STREAK_BREAKER_THRESHOLD = 2


def play_round(
    choice: Literal["big", "small"],
    bet: int,
    consecutive_wins: int = 0,
    turns_played: int = 0,
) -> dict[str, Any]:
    honeymoon = turns_played == 0
    streak_breaker = (not honeymoon) and (consecutive_wins >= STREAK_BREAKER_THRESHOLD)
    win_prob = 1.0 if honeymoon else (STREAK_BREAKER_WIN_PROB if streak_breaker else BASE_WIN_PROB)

    won = rng_float() < win_prob
    target = BIG_RANGE if choice == "big" else SMALL_RANGE
    other = SMALL_RANGE if choice == "big" else BIG_RANGE
    lo, hi = target if won else other
    rolled = rng_randint(lo, hi)
    rolled_side = "big" if rolled >= 8 else "small"

    payout = int(round(bet * PAYOUT_MULTIPLIER)) if won else 0
    return {
        "game_name": "big_small",
        "choice": choice,
        "bet": int(bet),
        "rolled_value": rolled,
        "rolled_side": rolled_side,
        "won": won,
        "multiplier": PAYOUT_MULTIPLIER if won else 0.0,
        "payout": payout,
        "net_delta": payout - int(bet),
        "new_consecutive_wins": consecutive_wins + 1 if won else 0,
        "honeymoon_active": honeymoon,
        "streak_breaker_active": streak_breaker,
        "applied_win_probability": win_prob,
        "message": (
            f"Rolled {rolled} ({rolled_side.upper()}) — WIN +{payout} VC!"
            if won
            else f"Rolled {rolled} ({rolled_side.upper()}) — Missed this turn!"
        ),
    }
