"""Scratch Card game module (5 free/day + up to 3 bonus cards via Watch Ad/day).

Weighted prize distribution (zero-budget sustainable, expected value ≈ 15.75 VC):
- 60%: +5 VC   (Common Silver)
- 25%: +15 VC  (Uncommon Emerald)
- 10%: +35 VC  (Rare Violet)
-  4%: +75 VC  (Epic Gold)
-  1%: +250 VC (Grand Diamond Jackpot)
"""

from __future__ import annotations

from typing import Any

from src.games import rng_float

PRIZE_TIERS: list[dict[str, Any]] = [
    {"tier": "common", "weight": 0.60, "coins": 5, "symbol": "🪙", "label": "Silver Coins"},
    {"tier": "uncommon", "weight": 0.25, "coins": 15, "symbol": "🍀", "label": "Lucky Clover"},
    {"tier": "rare", "weight": 0.10, "coins": 35, "symbol": "⭐", "label": "Gold Stars"},
    {"tier": "epic", "weight": 0.04, "coins": 75, "symbol": "👑", "label": "Royal Crown"},
    {"tier": "jackpot", "weight": 0.01, "coins": 250, "symbol": "💎", "label": "Vault Diamond"},
]


def scratch_card() -> dict[str, Any]:
    """Generate one authoritative Scratch Card outcome."""
    roll = rng_float()
    cum = 0.0
    chosen = PRIZE_TIERS[0]
    for tier in PRIZE_TIERS:
        cum += tier["weight"]
        if roll < cum:
            chosen = tier
            break

    coins = int(chosen["coins"])
    sym = str(chosen["symbol"])
    return {
        "game_name": "scratch",
        "tier": chosen["tier"],
        "label": chosen["label"],
        "symbol": sym,
        "symbols": [sym, sym, sym],
        "payout": coins,
        "net_delta": coins,
        "is_jackpot": chosen["tier"] == "jackpot",
        "message": (
            f"JACKPOT SCRATCH!! 3× {sym} — Won +{coins} VC!"
            if chosen["tier"] == "jackpot"
            else f"3× {sym} {chosen['label']} — Won +{coins} VC!"
        ),
    }
