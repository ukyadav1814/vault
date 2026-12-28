"""Canonical game registry and CSPRNG helpers for Daily Luck Vault v2."""

from __future__ import annotations

import secrets
from typing import Optional

_RNG = secrets.SystemRandom()

CANONICAL_GAMES = ("big_small", "mines", "crash", "plinko", "spin_wheel", "scratch")

LIMIT_FIELDS: dict[str, str] = {
    "big_small": "big_small_turns",
    "mines": "mines_turns",
    "crash": "crash_turns",
    "plinko": "plinko_turns",
    "spin_wheel": "spin_wheel_turns",
    "scratch": "scratch_turns",
}

_ALIASES: dict[str, str] = {
    "spin": "spin_wheel",
    "lucky_spin": "spin_wheel",
    "lucky_spin_wheel": "spin_wheel",
    "bigsmall": "big_small",
    "rocket": "crash",
    "scratch_card": "scratch",
    "scratchcard": "scratch",
}


def normalize_game(name: str) -> Optional[str]:
    cleaned = (name or "").strip().lower().replace("-", "_").replace(" ", "_")
    cleaned = _ALIASES.get(cleaned, cleaned)
    return cleaned if cleaned in CANONICAL_GAMES else None


def get_limit_field(canonical_game: str) -> str:
    return LIMIT_FIELDS[canonical_game]


def rng_float() -> float:
    return _RNG.random()


def rng_uniform(low: float, high: float) -> float:
    return _RNG.uniform(low, high)


def rng_randint(low: int, high: int) -> int:
    return _RNG.randint(low, high)


def rng_choice(seq):
    return _RNG.choice(seq)


def rng_sample(seq, k: int):
    return _RNG.sample(seq, k)
