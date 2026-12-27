"""Lucky Spin Wheel (8 slices: 70% small, 20% medium, 8% ad-spin, 2% jackpot)."""

from __future__ import annotations

from typing import Any

from src.games import rng_choice, rng_float

SLICES: list[dict[str, Any]] = [
    {"index": 0, "tier": "small", "label": "+5 VC", "coins": 5},
    {"index": 1, "tier": "medium", "label": "+25 VC", "coins": 25},
    {"index": 2, "tier": "small", "label": "+5 VC", "coins": 5},
    {"index": 3, "tier": "ad_spin", "label": "AD SPIN", "coins": 0},
    {"index": 4, "tier": "small", "label": "+5 VC", "coins": 5},
    {"index": 5, "tier": "medium", "label": "+25 VC", "coins": 25},
    {"index": 6, "tier": "small", "label": "+5 VC", "coins": 5},
    {"index": 7, "tier": "jackpot", "label": "1000 VC", "coins": 1000},
]

WEIGHTS: list[tuple[str, float]] = [
    ("small", 0.70),
    ("medium", 0.20),
    ("ad_spin", 0.08),
    ("jackpot", 0.02),
]


def spin() -> dict[str, Any]:
    roll = rng_float()
    cum = 0.0
    chosen = "small"
    for tier, weight in WEIGHTS:
        cum += weight
        if roll < cum:
            chosen = tier
            break

    pick = rng_choice([s for s in SLICES if s["tier"] == chosen])
    coins = int(pick["coins"])
    grants_ad_spin = chosen == "ad_spin"
    msg = (
        "JACKPOT!! +1,000 VC won on the Vault Wheel!"
        if chosen == "jackpot"
        else ("Bonus slice! Watch a short ad for a FREE Spin Again!" if grants_ad_spin else f"Landed on {pick['label']} (+{coins} VC)!")
    )
    return {
        "game_name": "spin_wheel",
        "slice_index": pick["index"],
        "tier": chosen,
        "label": pick["label"],
        "payout": coins,
        "net_delta": coins,
        "grants_ad_spin": grants_ad_spin,
        "is_jackpot": chosen == "jackpot",
        "slices": SLICES,
        "message": msg,
    }
