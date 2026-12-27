"""Crash Rocket with weighted curve (35% <1.2x, 50% 1.2-1.99x, 15% >5x)."""

from __future__ import annotations

import math
import secrets
from datetime import datetime, timezone
from typing import Any, Optional

from src.games import rng_float, rng_uniform

GROWTH_RATE = 0.18
INSTANT_BUST_PROB = 0.35
NORMAL_FLIGHT_PROB = 0.50
NEAR_MISS_OFFSET = 0.05
CASHOUT_GRACE_SECONDS = 0.45


def generate_crash_point() -> tuple[float, str]:
    roll = rng_float()
    if roll < INSTANT_BUST_PROB:
        return round(rng_uniform(1.01, 1.15), 2), "instant_bust"
    if roll < INSTANT_BUST_PROB + NORMAL_FLIGHT_PROB:
        return round(rng_uniform(1.20, 1.99), 2), "normal"
    tail = rng_float() ** 1.65
    return round(5.01 + tail * (15.00 - 5.01), 2), "mega_flight"


def mult_at(elapsed_s: float, growth_rate: float = GROWTH_RATE) -> float:
    return 1.00 if elapsed_s <= 0 else round(max(1.00, math.exp(growth_rate * elapsed_s)), 2)


def elapsed_for(multiplier: float, growth_rate: float = GROWTH_RATE) -> float:
    return 0.0 if multiplier <= 1.0 else math.log(multiplier) / growth_rate


def near_miss_tip(crash_point: float) -> float:
    return round(max(1.01, crash_point - NEAR_MISS_OFFSET), 2)


def start_round(bet: int) -> dict[str, Any]:
    cp, tier = generate_crash_point()
    return {
        "round_id": secrets.token_hex(8),
        "status": "active",
        "bet": int(bet),
        "crash_point": cp,
        "tier": tier,
        "started_at": datetime.now(timezone.utc).isoformat(),
        "growth_rate": GROWTH_RATE,
    }


def evaluate_tick(state: dict[str, Any], now: Optional[datetime] = None) -> dict[str, Any]:
    ref = now or datetime.now(timezone.utc)
    started = datetime.fromisoformat(state["started_at"])
    if started.tzinfo is None:
        started = started.replace(tzinfo=timezone.utc)
    elapsed = max(0.0, (ref - started).total_seconds())
    current = mult_at(elapsed, state.get("growth_rate", GROWTH_RATE))
    cp = float(state["crash_point"])
    if current >= cp:
        tip = near_miss_tip(cp)
        return {
            "crashed": True,
            "multiplier": cp,
            "crash_point": cp,
            "tier": state.get("tier"),
            "elapsed_seconds": round(elapsed, 2),
            "near_miss_tip": tip,
            "near_miss_message": f"Crashed at {cp:.2f}x! Optimal cashout tip was {tip:.2f}x.",
        }
    return {"crashed": False, "multiplier": current, "elapsed_seconds": round(elapsed, 2)}


def play_instant(bet: int, auto_cashout: float) -> dict[str, Any]:
    cp, tier = generate_crash_point()
    target = round(max(1.01, float(auto_cashout)), 2)
    won = target < cp
    payout = round(bet * target) if won else 0
    tip = near_miss_tip(cp)
    return {
        "game_name": "crash",
        "bet": int(bet),
        "target_cashout": target,
        "crash_point": cp,
        "tier": tier,
        "won": won,
        "multiplier": target if won else 0.0,
        "payout": payout,
        "net_delta": payout - int(bet),
        "near_miss_tip": None if won else tip,
        "message": (
            f"Ejected at {target:.2f}x before {cp:.2f}x — WIN +{payout} VC!"
            if won
            else f"Rocket busted at {cp:.2f}x! Tip: cash out at {tip:.2f}x."
        ),
    }
