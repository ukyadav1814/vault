"""Plinko Pyramid with center-gravity drift (85% dampening, 95% center zone)."""

from __future__ import annotations

from typing import Any

from src.games import rng_float

ROWS = 8
SLOTS: list[float] = [10.0, 5.0, 2.0, 0.5, 0.2, 0.5, 2.0, 5.0, 10.0]
CENTER_SLOTS = {3, 4, 5}
DAMPENING = 0.85

# Sums to 1.000; indices 3, 4, 5 sum to 0.950 (95%)
SLOT_PROBS: list[tuple[int, float]] = [
    (0, 0.0025),
    (1, 0.0065),
    (2, 0.0160),
    (3, 0.2000),
    (4, 0.5500),
    (5, 0.2000),
    (6, 0.0160),
    (7, 0.0065),
    (8, 0.0025),
]


def _pick_slot() -> int:
    roll = rng_float()
    cum = 0.0
    for idx, prob in SLOT_PROBS:
        cum += prob
        if roll < cum:
            return idx
    return 4


def _build_path(target_slot: int) -> list[str]:
    rights_left = target_slot
    pos = 0.0
    path: list[str] = []
    for row in range(ROWS):
        steps_left = ROWS - row
        lefts_left = steps_left - rights_left
        if rights_left <= 0:
            move = "L"
        elif lefts_left <= 0:
            move = "R"
        else:
            center = row / 2.0
            if pos > center:
                move = "L" if rng_float() < DAMPENING else "R"
            elif pos < center:
                move = "R" if rng_float() < DAMPENING else "L"
            else:
                move = "R" if rng_float() < (rights_left / steps_left) else "L"
        path.append(move)
        if move == "R":
            rights_left -= 1
            pos += 1.0
    return path


def drop(bet: int) -> dict[str, Any]:
    idx = _pick_slot()
    mult = SLOTS[idx]
    payout = int(round(bet * mult))
    return {
        "game_name": "plinko",
        "bet": int(bet),
        "rows": ROWS,
        "slots": SLOTS,
        "slot_index": idx,
        "path": _build_path(idx),
        "multiplier": mult,
        "payout": payout,
        "net_delta": payout - int(bet),
        "landed_center": idx in CENTER_SLOTS,
        "gravity_dampening": DAMPENING,
        "message": (
            f"Hit {mult}x slot — Won {payout} VC!"
            if mult >= 1.0
            else f"Landed in {mult}x center slot — Returned {payout} VC."
        ),
    }
