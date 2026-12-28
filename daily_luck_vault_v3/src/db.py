"""Asynchronous MongoDB Atlas layer (Motor) with atomic helpers & serializers."""

from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Any, Optional

from motor.motor_asyncio import AsyncIOMotorClient, AsyncIOMotorDatabase
from pymongo import ASCENDING, DESCENDING, IndexModel
from pymongo.errors import PyMongoError

from src.config import Settings, get_settings

logger = logging.getLogger("dlv.db")

POOL_ID = "central_reward_pool"


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def utc_today(now: Optional[datetime] = None) -> str:
    return (now or utc_now()).astimezone(timezone.utc).strftime("%Y-%m-%d")


class Database:
    """Singleton MongoDB Atlas manager."""

    def __init__(self) -> None:
        self.client: Optional[AsyncIOMotorClient] = None
        self.db: Optional[AsyncIOMotorDatabase] = None

    async def connect(self, cfg: Optional[Settings] = None) -> None:
        settings = cfg or get_settings()
        logger.info("Connecting to MongoDB database '%s'...", settings.mongodb_db_name)
        self.client = AsyncIOMotorClient(
            settings.mongodb_uri,
            serverSelectionTimeoutMS=8000,
            uuidRepresentation="standard",
        )
        self.db = self.client[settings.mongodb_db_name]
        await self.client.admin.command("ping")
        await self._ensure_indexes()
        await self.ensure_pool(settings)
        logger.info("MongoDB connected and indexes verified.")

    async def close(self) -> None:
        if self.client is not None:
            self.client.close()
            self.client = None
            self.db = None
            logger.info("MongoDB connection closed.")

    def _require(self) -> AsyncIOMotorDatabase:
        if self.db is None:
            raise RuntimeError("MongoDB connection not initialized.")
        return self.db

    @property
    def users(self):
        return self._require()["users"]

    @property
    def game_logs(self):
        return self._require()["game_logs"]

    @property
    def transactions(self):
        return self._require()["transactions"]

    @property
    def ad_logs(self):
        return self._require()["ad_logs"]

    @property
    def withdrawals(self):
        return self._require()["withdrawals"]

    @property
    def reward_pool(self):
        return self._require()["reward_pool"]

    async def _ensure_indexes(self) -> None:
        await self.users.create_indexes(
            [
                IndexModel([("user_id", ASCENDING)], unique=True, name="uniq_user_id"),
                IndexModel([("referred_by", ASCENDING)], name="idx_referred_by"),
                IndexModel([("coins_balance", DESCENDING)], name="idx_balance_desc"),
            ]
        )
        await self.game_logs.create_indexes(
            [
                IndexModel([("user_id", ASCENDING), ("created_at", DESCENDING)], name="idx_gl_user"),
                IndexModel([("game_name", ASCENDING), ("created_at", DESCENDING)], name="idx_gl_game"),
            ]
        )
        await self.transactions.create_indexes(
            [IndexModel([("user_id", ASCENDING), ("created_at", DESCENDING)], name="idx_tx_user")]
        )
        await self.ad_logs.create_indexes(
            [
                IndexModel([("user_id", ASCENDING), ("created_at", DESCENDING)], name="idx_ad_user"),
                IndexModel([("ad_tx_id", ASCENDING)], unique=True, sparse=True, name="uniq_ad_tx"),
            ]
        )
        await self.withdrawals.create_indexes(
            [
                IndexModel([("user_id", ASCENDING), ("created_at", DESCENDING)], name="idx_wd_user"),
                IndexModel([("status", ASCENDING), ("created_at", ASCENDING)], name="idx_wd_status"),
            ]
        )

    async def ensure_pool(self, cfg: Settings) -> None:
        try:
            await self.reward_pool.update_one(
                {"_id": POOL_ID},
                {
                    "$setOnInsert": {
                        "_id": POOL_ID,
                        "balance_usd": round(float(cfg.initial_reward_pool_usd), 6),
                        "gross_ad_revenue_usd": 0.0,
                        "weekly_ad_revenue_usd": 0.0,
                        "total_paid_usd": 0.0,
                        "total_ad_impressions": 0,
                        "updated_at": utc_now().isoformat(),
                    }
                },
                upsert=True,
            )
        except PyMongoError as exc:
            logger.warning("Failed to initialize reward pool: %s", exc)


db = Database()


def default_limits(cfg: Settings, today: Optional[str] = None) -> dict[str, Any]:
    limits = cfg.daily_limits_map()
    return {
        "big_small_turns": limits["big_small_turns"],
        "mines_turns": limits["mines_turns"],
        "crash_turns": limits["crash_turns"],
        "plinko_turns": limits["plinko_turns"],
        "spin_wheel_turns": limits["spin_wheel_turns"],
        "scratch_turns": limits["scratch_turns"],
        "ad_extra_chances_used": 0,
        "scratch_ad_refills_used": 0,
        "last_reset_date": today or utc_today(),
    }


def serialize_user(doc: dict[str, Any]) -> dict[str, Any]:
    """Serialize user for public API responses while masking secret game state."""
    limits = dict(doc.get("game_limits") or {})
    if "spin_wheel_turns" in limits:
        limits.setdefault("spin_turns", limits["spin_wheel_turns"])
    # Backfill new Scratch Card defaults for existing MongoDB user docs
    limits.setdefault("scratch_turns", 6)
    limits.setdefault("scratch_ad_refills_used", 0)

    mines = doc.get("active_mines_game")
    public_mines = None
    if mines and mines.get("status") in {"active", "pending_rescue"}:
        public_mines = {
            "round_id": mines["round_id"],
            "status": mines["status"],
            "bet": mines["bet"],
            "mines_count": mines["mines_count"],
            "revealed_tiles": list(mines.get("revealed_tiles", [])),
            "defused_tiles": list(mines.get("defused_tiles", [])),
            "safe_clicks": mines.get("safe_clicks", 0),
            "current_multiplier": mines.get("current_multiplier", 1.0),
            "next_multiplier": mines.get("next_multiplier", 1.0),
            "potential_payout": round(mines["bet"] * mines.get("current_multiplier", 1.0)),
            "rescue_used": bool(mines.get("rescue_used", False)),
            "pending_bomb_tile": mines.get("pending_bomb_tile"),
            "near_miss_jackpot_tile": mines.get("near_miss_jackpot_tile"),
            "honeymoon_active": bool(mines.get("honeymoon_active", False)),
        }

    crash = doc.get("active_crash_game")
    public_crash = None
    if crash and crash.get("status") == "active":
        public_crash = {
            "round_id": crash["round_id"],
            "status": "active",
            "bet": crash["bet"],
            "started_at": crash["started_at"],
            "growth_rate": crash["growth_rate"],
        }

    boost_raw = doc.get("ref_boost_offer")
    public_boost = None
    if isinstance(boost_raw, dict) and boost_raw.get("active_date"):
        public_boost = {
            "active_date": boost_raw.get("active_date"),
            "expires_at": boost_raw.get("expires_at"),
            "bonus_vc": int(boost_raw.get("bonus_vc", 300)),
            "used": bool(boost_raw.get("used", False)),
            "dismissed": bool(boost_raw.get("dismissed", False)),
            "last_offered_date": boost_raw.get("last_offered_date"),
        }

    return {
        "user_id": int(doc["user_id"]),
        "username": doc.get("username") or f"player_{doc['user_id']}",
        "coins_balance": int(doc.get("coins_balance", 0)),
        "streak_days": int(doc.get("streak_days", 0)),
        "last_login_date": doc.get("last_login_date"),
        "last_checkin_date": doc.get("last_checkin_date"),
        "total_ads_watched": int(doc.get("total_ads_watched", 0)),
        "daily_ads_watched": int(doc.get("daily_ads_watched", 0)),
        "referred_by": doc.get("referred_by"),
        "referral_boost_bonus_vc": int(doc.get("referral_boost_bonus_vc", 0)),
        "verified_referrals_count": int(doc.get("verified_referrals_count", 0)),
        "is_verified_user": bool(doc.get("is_verified_user", False)),
        "is_banned": bool(doc.get("is_banned", False)),
        "game_limits": limits,
        "big_small_consecutive_wins": int(doc.get("big_small_consecutive_wins", 0)),
        "big_small_turns_played": int(doc.get("big_small_turns_played", 0)),
        "mines_turns_played": int(doc.get("mines_turns_played", 0)),
        "total_turns_played": int(doc.get("total_turns_played", 0)),
        "pending_ad_spin": bool(doc.get("pending_ad_spin", False)),
        "ref_boost_offer": public_boost,
        "ton_wallet": doc.get("ton_wallet"),
        "date_created": doc.get("date_created"),
        "active_mines_game": public_mines,
        "active_crash_game": public_crash,
    }
