"""Mines 5x5 with strictly increasing multipliers, Honeymoon, Near-Miss, and Ad Rescue."""

from __future__ import annotations

import secrets
from typing import Any, Optional

from src.games import rng_choice, rng_sample

GRID = 5
TOTAL_TILES = 25
MIN_MINES = 1
MAX_MINES = 5
HONEYMOON_SAFE_CLICKS = 3
NEAR_MISS_JACKPOT_VC = 1000
HOUSE_CURVE = 0.92


def multiplier_for(mines_count: int, safe_clicks: int) -> float:
    """Strictly increasing cumulative fair multiplier adjusted with mild house curve."""
    if safe_clicks <= 0:
        return 1.0
    max_safe = TOTAL_TILES - mines_count
    safe_clicks = min(safe_clicks, max_safe)
    fair = 1.0
    for i in range(safe_clicks):
        fair *= (TOTAL_TILES - i) / (TOTAL_TILES - mines_count - i)
    return round(max(1.01, 1.0 + (fair - 1.0) * HOUSE_CURVE), 2)


def adjacent_tiles(tile_index: int) -> list[int]:
    r, c = divmod(tile_index, GRID)
    orth: list[int] = []
    diag: list[int] = []
    for dr in (-1, 0, 1):
        for dc in (-1, 0, 1):
            if dr == 0 and dc == 0:
                continue
            nr, nc = r + dr, c + dc
            if 0 <= nr < GRID and 0 <= nc < GRID:
                idx = nr * GRID + nc
                (orth if (dr == 0 or dc == 0) else diag).append(idx)
    return orth + diag


def pick_near_miss_tile(bomb_tile: int, mines: list[int], revealed: list[int]) -> Optional[int]:
    mine_set, rev_set = set(mines), set(revealed)
    neighbors = adjacent_tiles(bomb_tile)
    for group in (
        [t for t in neighbors if t not in mine_set and t not in rev_set],
        [t for t in neighbors if t not in rev_set],
        neighbors,
    ):
        if group:
            return group[0]
    return None


def start_round(bet: int, mines_count: int, turns_played: int = 0) -> dict[str, Any]:
    mc = max(MIN_MINES, min(MAX_MINES, int(mines_count)))
    return {
        "round_id": secrets.token_hex(8),
        "status": "active",
        "bet": int(bet),
        "mines_count": mc,
        "mine_positions": sorted(rng_sample(range(TOTAL_TILES), mc)),
        "revealed_tiles": [],
        "defused_tiles": [],
        "safe_clicks": 0,
        "current_multiplier": 1.0,
        "next_multiplier": multiplier_for(mc, 1),
        "rescue_used": False,
        "honeymoon_active": turns_played == 0,
        "pending_bomb_tile": None,
        "near_miss_jackpot_tile": None,
    }


def reveal_tile(state: dict[str, Any], tile_index: int) -> tuple[dict[str, Any], dict[str, Any]]:
    if state.get("status") != "active":
        raise ValueError("Round is not accepting tile reveals.")
    if not (0 <= tile_index < TOTAL_TILES):
        raise ValueError("Tile index must be 0–24.")

    revealed = list(state.get("revealed_tiles", []))
    defused = list(state.get("defused_tiles", []))
    if tile_index in revealed or tile_index in defused:
        raise ValueError("Tile already revealed.")

    mines = list(state["mine_positions"])
    click_num = state.get("safe_clicks", 0) + 1

    # Honeymoon shield: protect first 3 clicks on the player's first Mines round
    if state.get("honeymoon_active") and click_num <= HONEYMOON_SAFE_CLICKS and tile_index in mines:
        pool = [t for t in range(TOTAL_TILES) if t not in mines and t not in revealed and t not in defused and t != tile_index]
        if pool:
            mines.remove(tile_index)
            mines.append(rng_choice(pool))
            mines.sort()
            state["mine_positions"] = mines

    if tile_index in mines:
        near_miss = pick_near_miss_tile(tile_index, mines, revealed)
        state["near_miss_jackpot_tile"] = near_miss
        state["pending_bomb_tile"] = tile_index

        if not state.get("rescue_used", False):
            state["status"] = "pending_rescue"
            return state, {
                "event": "bomb_hit_rescue_available",
                "tile_index": tile_index,
                "status": "pending_rescue",
                "can_rescue": True,
                "current_multiplier": state["current_multiplier"],
                "potential_payout": round(state["bet"] * state["current_multiplier"]),
                "near_miss_jackpot_tile": near_miss,
                "near_miss_message": f"SO CLOSE! +{NEAR_MISS_JACKPOT_VC:,} VC Jackpot was right beside that bomb!",
            }

        state["status"] = "lost"
        return state, {
            "event": "bomb_hit_lost",
            "tile_index": tile_index,
            "status": "lost",
            "can_rescue": False,
            "payout": 0,
            "mine_positions": mines,
            "near_miss_jackpot_tile": near_miss,
            "near_miss_message": f"BOOM! The +{NEAR_MISS_JACKPOT_VC:,} VC Jackpot was right next to tile #{tile_index + 1}!",
        }

    revealed.append(tile_index)
    state["revealed_tiles"] = revealed
    safe_clicks = click_num
    mult = multiplier_for(state["mines_count"], safe_clicks)
    state["safe_clicks"] = safe_clicks
    state["current_multiplier"] = mult
    state["next_multiplier"] = multiplier_for(state["mines_count"], safe_clicks + 1)
    pot = round(state["bet"] * mult)

    if safe_clicks >= (TOTAL_TILES - state["mines_count"]):
        state["status"] = "cashed_out"
        return state, {
            "event": "board_cleared",
            "tile_index": tile_index,
            "status": "cashed_out",
            "safe_clicks": safe_clicks,
            "current_multiplier": mult,
            "payout": pot,
            "mine_positions": mines,
            "message": f"VAULT CLEARED! Won +{pot:,} VC!",
        }

    return state, {
        "event": "safe_tile",
        "tile_index": tile_index,
        "status": "active",
        "safe_clicks": safe_clicks,
        "current_multiplier": mult,
        "next_multiplier": state["next_multiplier"],
        "potential_payout": pot,
    }


def apply_rescue(state: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    if state.get("status") != "pending_rescue":
        raise ValueError("No bomb pending rescue.")
    if state.get("rescue_used", False):
        raise ValueError("Ad Rescue already used in this round.")

    bomb = state.get("pending_bomb_tile")
    if bomb is not None:
        defused = list(state.get("defused_tiles", []))
        if bomb not in defused:
            defused.append(bomb)
        state["defused_tiles"] = defused
        state["mine_positions"] = [m for m in state["mine_positions"] if m != bomb]

    state["rescue_used"] = True
    state["pending_bomb_tile"] = None
    state["status"] = "active"
    return state, {
        "event": "bomb_defused",
        "defused_tile": bomb,
        "status": "active",
        "current_multiplier": state["current_multiplier"],
        "potential_payout": round(state["bet"] * state["current_multiplier"]),
        "message": "Bomb defused via Ad Rescue! Multiplier preserved.",
    }
