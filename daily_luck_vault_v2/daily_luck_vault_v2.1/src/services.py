"""Business services: Users, Streaks, Verification Lock, Ads, PoW Withdrawals, Admin."""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from bson import ObjectId
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from src.config import Settings
from src.db import Database, POOL_ID, default_limits, serialize_user, utc_now, utc_today
from src.games import get_limit_field, normalize_game
from src.games.mines import apply_rescue
from src.security import parse_referral_code

logger = logging.getLogger("dlv.services")


async def add_tx(
    database: Database,
    user_id: int,
    tx_type: str,
    amount_vc: int,
    meta: Optional[dict[str, Any]] = None,
) -> None:
    await database.transactions.insert_one(
        {
            "user_id": int(user_id),
            "tx_type": tx_type,
            "amount_vc": int(amount_vc),
            "meta": meta or {},
            "created_at": utc_now().isoformat(),
        }
    )


async def add_game_log(
    database: Database,
    user_id: int,
    game_name: str,
    bet: int,
    payout: int,
    multiplier: float,
    outcome: str,
    meta: Optional[dict[str, Any]] = None,
) -> None:
    await database.game_logs.insert_one(
        {
            "user_id": int(user_id),
            "game_name": game_name,
            "bet": int(bet),
            "payout": int(payout),
            "net_delta": int(payout) - int(bet),
            "multiplier": float(multiplier),
            "outcome": outcome,
            "meta": meta or {},
            "created_at": utc_now().isoformat(),
        }
    )


async def ensure_daily_reset(
    database: Database,
    cfg: Settings,
    user_doc: dict[str, Any],
    now: Optional[datetime] = None,
) -> dict[str, Any]:
    ref = now or utc_now()
    today = utc_today(ref)
    limits = user_doc.get("game_limits") or {}
    if limits.get("last_reset_date") == today:
        # Seamless migration for existing players created before Scratch Card was added
        missing: dict[str, Any] = {}
        if "scratch_turns" not in limits:
            missing["game_limits.scratch_turns"] = int(cfg.daily_limit_scratch)
        if "scratch_ad_refills_used" not in limits:
            missing["game_limits.scratch_ad_refills_used"] = 0
        if missing:
            patched = await database.users.find_one_and_update(
                {"user_id": int(user_doc["user_id"])},
                {"$set": missing},
                return_document=ReturnDocument.AFTER,
            )
            return patched or user_doc
        return user_doc
    fresh = default_limits(cfg, today)
    updated = await database.users.find_one_and_update(
        {
            "user_id": int(user_doc["user_id"]),
            "game_limits.last_reset_date": {"$ne": today},
        },
        {"$set": {"game_limits": fresh, "daily_ads_watched": 0}},
        return_document=ReturnDocument.AFTER,
    )
    if updated:
        return updated
    return await database.users.find_one({"user_id": int(user_doc["user_id"])}) or user_doc


async def get_user(database: Database, cfg: Settings, user_id: int) -> Optional[dict[str, Any]]:
    doc = await database.users.find_one({"user_id": int(user_id)})
    if not doc:
        return None
    return await ensure_daily_reset(database, cfg, doc)


async def register_or_fetch_user(
    database: Database,
    cfg: Settings,
    user_id: int,
    username: Optional[str] = None,
    referred_by_raw: Optional[str | int] = None,
) -> dict[str, Any]:
    now = utc_now()
    today = utc_today(now)
    existing = await database.users.find_one({"user_id": int(user_id)})
    if existing:
        existing = await ensure_daily_reset(database, cfg, existing, now)
        set_fields: dict[str, Any] = {"last_login_date": now.isoformat()}
        if username and username != existing.get("username"):
            set_fields["username"] = username
        updated = await database.users.find_one_and_update(
            {"user_id": int(user_id)},
            {"$set": set_fields},
            return_document=ReturnDocument.AFTER,
        )
        return {
            "ok": True,
            "created": False,
            "welcome_bonus_vc": 0,
            "referral_linked": False,
            "message": "Welcome back to Daily Luck Vault!",
            "user": serialize_user(updated or existing),
        }

    referred_by: Optional[int] = None
    ref_id = parse_referral_code(referred_by_raw)
    if ref_id and ref_id != int(user_id):
        ref_exists = await database.users.find_one({"user_id": ref_id}, {"user_id": 1})
        if ref_exists:
            referred_by = ref_id

    new_doc: dict[str, Any] = {
        "user_id": int(user_id),
        "username": (username or f"player_{user_id}").lstrip("@")[:64],
        "coins_balance": int(cfg.welcome_bonus_vc),
        "streak_days": 0,
        "last_login_date": now.isoformat(),
        "last_checkin_date": None,
        "total_ads_watched": 0,
        "daily_ads_watched": 0,
        "last_ad_watched_at": None,
        "referred_by": referred_by,
        "verified_referrals_count": 0,
        "is_verified_user": False,
        "is_banned": False,
        "game_limits": default_limits(cfg, today),
        "big_small_consecutive_wins": 0,
        "big_small_turns_played": 0,
        "mines_turns_played": 0,
        "total_turns_played": 0,
        "pending_ad_spin": False,
        "active_mines_game": None,
        "active_crash_game": None,
        "ton_wallet": None,
        "date_created": now.isoformat(),
    }

    try:
        await database.users.insert_one(new_doc)
    except DuplicateKeyError:
        existing = await get_user(database, cfg, user_id)
        return {
            "ok": True,
            "created": False,
            "welcome_bonus_vc": 0,
            "referral_linked": False,
            "message": "Welcome back to Daily Luck Vault!",
            "user": serialize_user(existing),
        }

    await add_tx(database, user_id, "welcome_bonus", cfg.welcome_bonus_vc, {"referred_by": referred_by})
    msg = f"Welcome! +{cfg.welcome_bonus_vc:,} VC unlocked in your Vault."
    if referred_by:
        msg += " Play 1 game turn to activate your friend's bonus!"
    return {
        "ok": True,
        "created": True,
        "welcome_bonus_vc": int(cfg.welcome_bonus_vc),
        "referral_linked": referred_by is not None,
        "message": msg,
        "user": serialize_user(new_doc),
    }


async def complete_verification_lock(
    database: Database,
    cfg: Settings,
    user_id: int,
) -> Optional[dict[str, Any]]:
    """Unlock user verification on 1st turn & award referrer +500 VC once."""
    flipped = await database.users.find_one_and_update(
        {"user_id": int(user_id), "is_verified_user": False},
        {"$set": {"is_verified_user": True}},
        return_document=ReturnDocument.AFTER,
    )
    if not flipped:
        return None
    referrer_id = flipped.get("referred_by")
    if not referrer_id or int(referrer_id) == int(user_id):
        return {"verified": True, "referrer_rewarded": False}
    bonus = int(cfg.referral_bonus_vc)
    updated_ref = await database.users.find_one_and_update(
        {"user_id": int(referrer_id)},
        {"$inc": {"coins_balance": bonus, "verified_referrals_count": 1}},
        return_document=ReturnDocument.AFTER,
    )
    if updated_ref:
        await add_tx(database, int(referrer_id), "referral_bonus", bonus, {"friend_id": int(user_id)})
        return {"verified": True, "referrer_rewarded": True, "referrer_id": int(referrer_id), "bonus_vc": bonus}
    return {"verified": True, "referrer_rewarded": False}


async def claim_streak(database: Database, cfg: Settings, user_id: int) -> tuple[int, dict[str, Any]]:
    user = await get_user(database, cfg, user_id)
    if not user:
        return 404, {"detail": "User not found. Please register first."}

    now = utc_now()
    today_date = now.date()
    last_raw = user.get("last_checkin_date")
    last_date = None
    if last_raw:
        try:
            dt = datetime.fromisoformat(str(last_raw))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            last_date = dt.astimezone(timezone.utc).date()
        except ValueError:
            last_date = None

    if last_date == today_date:
        return 409, {"detail": "Daily streak already claimed today! Resets at 00:00 UTC."}

    new_streak = (int(user.get("streak_days", 0)) + 1) if last_date == (today_date - timedelta(days=1)) else 1
    reward_vc = min(
        int(cfg.daily_streak_max_vc),
        int(cfg.daily_streak_base_vc) + (new_streak - 1) * int(cfg.daily_streak_step_vc),
    )

    updated = await database.users.find_one_and_update(
        {"user_id": int(user_id), "last_checkin_date": last_raw},
        {
            "$set": {
                "streak_days": new_streak,
                "last_checkin_date": now.isoformat(),
                "last_login_date": now.isoformat(),
            },
            "$inc": {"coins_balance": reward_vc},
        },
        return_document=ReturnDocument.AFTER,
    )
    if not updated:
        return 409, {"detail": "Daily streak already claimed today!"}

    await add_tx(database, user_id, "daily_streak", reward_vc, {"streak_days": new_streak})
    return 200, {
        "ok": True,
        "claimed": True,
        "streak_days": new_streak,
        "reward_vc": reward_vc,
        "message": f"Day {new_streak} Streak Claimed! +{reward_vc} VC added.",
        "user": serialize_user(updated),
    }


async def get_pool(database: Database, cfg: Settings) -> dict[str, Any]:
    doc = await database.reward_pool.find_one({"_id": POOL_ID})
    if not doc:
        await database.ensure_pool(cfg)
        doc = await database.reward_pool.find_one({"_id": POOL_ID}) or {}
    return {
        "balance_usd": round(float(doc.get("balance_usd", 0.0)), 6),
        "gross_ad_revenue_usd": round(float(doc.get("gross_ad_revenue_usd", 0.0)), 6),
        "weekly_ad_revenue_usd": round(float(doc.get("weekly_ad_revenue_usd", 0.0)), 6),
        "total_paid_usd": round(float(doc.get("total_paid_usd", 0.0)), 6),
        "total_ad_impressions": int(doc.get("total_ad_impressions", 0)),
        "revenue_per_ad_usd": round(cfg.revenue_per_ad_usd, 6),
        "pool_share": cfg.reward_pool_share,
    }


async def set_ad_intent(
    database: Database,
    user_id: int,
    reward_type: str,
    target_game: Optional[str] = None,
) -> bool:
    """Record the player's latest rewarded-ad intent (5-min TTL) for single-block Adsgram S2S."""
    now = utc_now()
    updated = await database.users.find_one_and_update(
        {"user_id": int(user_id)},
        {
            "$set": {
                "pending_ad_intent": {
                    "reward_type": reward_type,
                    "target_game": target_game,
                    "created_at": now.isoformat(),
                }
            }
        },
        return_document=ReturnDocument.AFTER,
    )
    return updated is not None


async def grant_ad_reward(
    database: Database,
    cfg: Settings,
    user_id: int,
    reward_type: str,
    target_game: Optional[str] = None,
    ad_tx_id: Optional[str] = None,
    source: str = "webapp",
) -> tuple[int, dict[str, Any]]:
    if (not cfg.dev_mode) and cfg.require_s2s_ads and source != "adsgram_s2s":
        return 403, {"detail": "Ads are verified via Adsgram server callback in production."}

    user = await get_user(database, cfg, user_id)
    if not user:
        return 404, {"detail": "User not found."}

    now = utc_now()

    # For single-block Adsgram S2S callbacks, fulfill the player's recent click intent automatically
    if source == "adsgram_s2s" and reward_type == "coins" and not target_game:
        intent = user.get("pending_ad_intent")
        if isinstance(intent, dict) and intent.get("reward_type"):
            try:
                it_dt = datetime.fromisoformat(str(intent.get("created_at", "")))
                if it_dt.tzinfo is None:
                    it_dt = it_dt.replace(tzinfo=timezone.utc)
                if (now - it_dt).total_seconds() <= 300:
                    reward_type = str(intent["reward_type"])
                    target_game = intent.get("target_game")
            except ValueError:
                pass

    last_ad = user.get("last_ad_watched_at")
    if last_ad and cfg.ad_cooldown_seconds > 0:
        try:
            dt = datetime.fromisoformat(str(last_ad))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            elapsed = (now - dt).total_seconds()
            if elapsed < cfg.ad_cooldown_seconds:
                wait_s = int(cfg.ad_cooldown_seconds - elapsed) + 1
                return 429, {"detail": f"Cooldown active — please wait {wait_s}s before the next ad."}
        except ValueError:
            pass

    log_doc: dict[str, Any] = {
        "user_id": int(user_id),
        "reward_type": reward_type,
        "target_game": target_game,
        "source": source,
        "revenue_usd": round(cfg.revenue_per_ad_usd, 6),
        "created_at": now.isoformat(),
    }
    if ad_tx_id:
        log_doc["ad_tx_id"] = str(ad_tx_id).strip()
        try:
            await database.ad_logs.insert_one(log_doc)
        except DuplicateKeyError:
            return 409, {"detail": "This ad reward was already credited."}

    update_set: dict[str, Any] = {
        "last_ad_watched_at": now.isoformat(),
        "last_login_date": now.isoformat(),
        "pending_ad_intent": None,
    }
    update_inc: dict[str, int] = {"total_ads_watched": 1, "daily_ads_watched": 1}
    atomic_filter: dict[str, Any] = {"user_id": int(user_id)}
    reward_meta: dict[str, Any] = {"reward_type": reward_type}
    msg = ""

    if reward_type == "coins":
        bonus = int(cfg.ad_reward_coins)
        update_inc["coins_balance"] = bonus
        reward_meta["coins_added"] = bonus
        msg = f"Ad verified! +{bonus} VC credited to your Vault."
    elif reward_type == "extra_turn":
        canonical = normalize_game(target_game or "")
        if not canonical:
            return 400, {"detail": "Invalid target_game for extra turn."}
        used = int((user.get("game_limits") or {}).get("ad_extra_chances_used", 0))
        if used >= int(cfg.max_daily_ad_refills):
            return 400, {
                "detail": f"Daily refill cap reached ({cfg.max_daily_ad_refills}/{cfg.max_daily_ad_refills}). Resets at 00:00 UTC."
            }
        field = get_limit_field(canonical)
        update_inc[f"game_limits.{field}"] = 1
        update_inc["game_limits.ad_extra_chances_used"] = 1
        atomic_filter["game_limits.ad_extra_chances_used"] = {"$lt": int(cfg.max_daily_ad_refills)}
        reward_meta.update({"game_name": canonical, "turns_added": 1})
        msg = f"Ad verified! +1 extra turn added to {canonical.replace('_', ' ').title()}."
    elif reward_type == "mines_rescue":
        active = user.get("active_mines_game")
        if not active or active.get("status") != "pending_rescue":
            return 400, {"detail": "No Mines bomb is awaiting rescue."}
        try:
            rescued, ev = apply_rescue(dict(active))
        except ValueError as exc:
            return 400, {"detail": str(exc)}
        update_set["active_mines_game"] = rescued
        atomic_filter["active_mines_game.status"] = "pending_rescue"
        atomic_filter["active_mines_game.rescue_used"] = False
        reward_meta["mines_event"] = ev
        msg = ev["message"]
    elif reward_type == "scratch_turn":
        used = int((user.get("game_limits") or {}).get("scratch_ad_refills_used", 0))
        cap = int(cfg.scratch_max_daily_ad_refills)
        if used >= cap:
            return 400, {
                "detail": f"Daily Scratch Ad limit reached ({cap}/{cap}). Resets at 00:00 UTC."
            }
        update_inc["game_limits.scratch_turns"] = 1
        update_inc["game_limits.scratch_ad_refills_used"] = 1
        atomic_filter["game_limits.scratch_ad_refills_used"] = {"$lt": cap}
        reward_meta.update({"game_name": "scratch", "turns_added": 1, "scratch_ad_refills_used": used + 1})
        msg = f"Bonus Scratch Card unlocked! ({used + 1}/{cap} ad cards today)"
    elif reward_type == "spin_again":
        if not user.get("pending_ad_spin"):
            return 400, {"detail": "No bonus Ad Spin is unlocked right now."}
        update_set["pending_ad_spin"] = False
        update_inc["game_limits.spin_wheel_turns"] = 1
        atomic_filter["pending_ad_spin"] = True
        reward_meta.update({"game_name": "spin_wheel", "turns_added": 1})
        msg = "Bonus Spin unlocked! +1 free Spin Wheel turn ready."
    else:
        return 400, {"detail": f"Unknown reward_type '{reward_type}'."}

    updated = await database.users.find_one_and_update(
        atomic_filter,
        {"$set": update_set, "$inc": update_inc},
        return_document=ReturnDocument.AFTER,
    )
    if not updated:
        return 409, {"detail": "State changed before ad reward could apply. Please refresh."}

    if not ad_tx_id:
        await database.ad_logs.insert_one(log_doc)
    if reward_type == "coins":
        await add_tx(database, user_id, "ad_reward", int(cfg.ad_reward_coins), {"source": source})

    pool_doc = await database.reward_pool.find_one_and_update(
        {"_id": POOL_ID},
        {
            "$inc": {
                "balance_usd": cfg.pool_contribution_per_ad_usd,
                "gross_ad_revenue_usd": cfg.revenue_per_ad_usd,
                "weekly_ad_revenue_usd": cfg.revenue_per_ad_usd,
                "total_ad_impressions": 1,
            },
            "$set": {"updated_at": now.isoformat()},
        },
        upsert=True,
        return_document=ReturnDocument.AFTER,
    )
    return 200, {
        "ok": True,
        "message": msg,
        "reward": reward_meta,
        "reward_pool_balance_usd": round(float((pool_doc or {}).get("balance_usd", 0.0)), 6),
        "user": serialize_user(updated),
    }


def withdraw_window_open(cfg: Settings, now: Optional[datetime] = None) -> bool:
    if not cfg.enforce_withdraw_window:
        return True
    ref = (now or utc_now()).astimezone(timezone.utc)
    if ref.weekday() != int(cfg.withdraw_window_weekday):
        return False
    return int(cfg.withdraw_window_start_hour_utc) <= ref.hour < int(cfg.withdraw_window_end_hour_utc)


async def get_withdraw_eligibility(database: Database, cfg: Settings, user_id: int) -> Optional[dict[str, Any]]:
    user = await get_user(database, cfg, user_id)
    if not user:
        return None
    pool = await get_pool(database, cfg)
    now = utc_now()

    streak = int(user.get("streak_days", 0))
    refs = int(user.get("verified_referrals_count", 0))
    ads = int(user.get("total_ads_watched", 0))
    bal = int(user.get("coins_balance", 0))

    min_vc = int(cfg.withdraw_min_vc)
    min_usd = round(min_vc * cfg.vc_to_usd_rate, 6)
    est_usd = round(bal * cfg.vc_to_usd_rate, 6)
    est_ton = round(est_usd / cfg.ton_price_usd, 6) if cfg.ton_price_usd > 0 else 0.0

    time_ok = streak >= int(cfg.withdraw_min_streak_days)
    ref_ok = refs >= int(cfg.withdraw_min_verified_referrals)
    ad_ok = ads >= int(cfg.withdraw_min_ads_watched)
    bal_ok = bal >= min_vc
    win_ok = withdraw_window_open(cfg, now)
    pool_ok = pool["balance_usd"] >= min_usd

    eligible = time_ok and ref_ok and ad_ok and bal_ok and win_ok and pool_ok
    reason = None
    if not time_ok:
        reason = f"Build a {cfg.withdraw_min_streak_days}-day streak ({streak}/{cfg.withdraw_min_streak_days})."
    elif not ref_ok:
        reason = f"Invite {cfg.withdraw_min_verified_referrals} verified friends ({refs}/{cfg.withdraw_min_verified_referrals})."
    elif not ad_ok:
        reason = f"Watch {cfg.withdraw_min_ads_watched} rewarded ads ({ads}/{cfg.withdraw_min_ads_watched})."
    elif not bal_ok:
        reason = f"Reach {min_vc:,} VC ({bal:,}/{min_vc:,})."
    elif not win_ok:
        reason = (
            f"Cashout opens Sundays "
            f"{cfg.withdraw_window_start_hour_utc:02d}:00–{cfg.withdraw_window_end_hour_utc:02d}:00 UTC."
        )
    elif not pool_ok:
        reason = "Payout queue is temporarily full — please try again shortly!"

    return {
        "user_id": int(user_id),
        "eligible": eligible,
        "lock_reason": reason,
        "checks": {
            "time_lock": {"passed": time_ok, "current": streak, "required": cfg.withdraw_min_streak_days, "label": "Active Streak"},
            "verified_lock": {"passed": ref_ok, "current": refs, "required": cfg.withdraw_min_verified_referrals, "label": "Verified Referrals"},
            "monetized_lock": {"passed": ad_ok, "current": ads, "required": cfg.withdraw_min_ads_watched, "label": "Rewarded Ads Watched"},
            "balance_lock": {"passed": bal_ok, "current": bal, "required": min_vc, "label": "Vault Coins Balance"},
            "weekly_window": {"passed": win_ok, "label": f"Sunday {cfg.withdraw_window_start_hour_utc:02d}:00–{cfg.withdraw_window_end_hour_utc:02d}:00 UTC"},
            "pool_funded": {"passed": pool_ok, "current_usd": pool["balance_usd"], "required_usd": min_usd, "label": "Central Reward Pool"},
        },
        "estimate": {
            "vc_balance": bal,
            "usd_value": est_usd,
            "ton_estimate": est_ton,
            "min_withdraw_vc": min_vc,
            "min_payout_usd": min_usd,
        },
        "reward_pool": pool,
        "server_time_utc": now.isoformat(),
    }


async def submit_withdrawal(
    database: Database,
    cfg: Settings,
    user_id: int,
    ton_wallet: str,
    vc_amount: Optional[int] = None,
) -> tuple[int, dict[str, Any]]:
    elig = await get_withdraw_eligibility(database, cfg, user_id)
    if not elig:
        return 404, {"detail": "User not found."}
    if not elig["eligible"]:
        return 400, {"detail": elig["lock_reason"] or "Withdrawal requirements not met."}

    min_vc = int(cfg.withdraw_min_vc)
    amount_vc = int(vc_amount) if vc_amount is not None else min_vc
    if amount_vc < min_vc:
        return 400, {"detail": f"Minimum withdrawal is {min_vc:,} VC."}

    usd_value = round(amount_vc * cfg.vc_to_usd_rate, 6)
    ton_est = round(usd_value / cfg.ton_price_usd, 6) if cfg.ton_price_usd > 0 else 0.0

    updated_user = await database.users.find_one_and_update(
        {"user_id": int(user_id), "coins_balance": {"$gte": amount_vc}},
        {"$inc": {"coins_balance": -amount_vc}, "$set": {"ton_wallet": ton_wallet}},
        return_document=ReturnDocument.AFTER,
    )
    if not updated_user:
        return 400, {"detail": "Insufficient Vault Coins balance."}

    pool_updated = await database.reward_pool.find_one_and_update(
        {"_id": POOL_ID, "balance_usd": {"$gte": usd_value}},
        {"$inc": {"balance_usd": -usd_value, "total_paid_usd": usd_value}, "$set": {"updated_at": utc_now().isoformat()}},
        return_document=ReturnDocument.AFTER,
    )
    if not pool_updated:
        await database.users.update_one({"user_id": int(user_id)}, {"$inc": {"coins_balance": amount_vc}})
        return 409, {"detail": "Payout queue is temporarily full — please try again shortly!"}

    doc = {
        "user_id": int(user_id),
        "ton_wallet": ton_wallet,
        "vc_amount": amount_vc,
        "usd_value": usd_value,
        "ton_estimate": ton_est,
        "status": "pending_payout",
        "created_at": utc_now().isoformat(),
    }
    res = await database.withdrawals.insert_one(doc)
    await add_tx(database, user_id, "withdrawal_request", -amount_vc, {"usd_value": usd_value, "ton_wallet": ton_wallet})
    return 200, {
        "ok": True,
        "message": f"Cashout queued! {amount_vc:,} VC (~${usd_value:.4f} / {ton_est:.6f} TON) awaiting payout.",
        "withdrawal": {
            "id": str(res.inserted_id),
            "vc_amount": amount_vc,
            "usd_value": usd_value,
            "ton_estimate": ton_est,
            "ton_wallet": ton_wallet,
            "status": "pending_payout",
            "created_at": doc["created_at"],
        },
        "user": serialize_user(updated_user),
    }


async def get_referrals(database: Database, cfg: Settings, user_id: int) -> Optional[dict[str, Any]]:
    user = await get_user(database, cfg, user_id)
    if not user:
        return None
    cursor = database.users.find(
        {"referred_by": int(user_id)},
        {"_id": 0, "user_id": 1, "username": 1, "is_verified_user": 1, "date_created": 1},
    ).sort("date_created", -1).limit(50)
    invitees = await cursor.to_list(length=50)
    bot_user = cfg.bot_username.lstrip("@")
    return {
        "user_id": int(user_id),
        "referral_code": f"ref_{user_id}",
        "referral_link": f"https://t.me/{bot_user}?start=ref_{user_id}",
        "bonus_per_verified_friend_vc": int(cfg.referral_bonus_vc),
        "verified_referrals_count": int(user.get("verified_referrals_count", 0)),
        "pending_referrals_count": sum(1 for x in invitees if not x.get("is_verified_user")),
        "total_referrals_count": len(invitees),
        "invitees": invitees,
    }


# --- Owner Admin Actions (used by /admin Telegram bot commands) ---

async def admin_overview(database: Database, cfg: Settings) -> dict[str, Any]:
    total_users = await database.users.count_documents({})
    verified_users = await database.users.count_documents({"is_verified_user": True})
    pending_wd = await database.withdrawals.count_documents({"status": "pending_payout"})
    pool = await get_pool(database, cfg)
    return {
        "total_users": total_users,
        "verified_users": verified_users,
        "pending_withdrawals": pending_wd,
        "pool": pool,
    }


async def admin_list_pending_withdrawals(database: Database, limit: int = 10) -> list[dict[str, Any]]:
    cursor = database.withdrawals.find({"status": "pending_payout"}).sort("created_at", 1).limit(limit)
    rows = await cursor.to_list(length=limit)
    for r in rows:
        r["id"] = str(r.pop("_id"))
    return rows


async def admin_resolve_withdrawal(database: Database, wd_id: str, approve: bool) -> tuple[bool, str]:
    try:
        oid = ObjectId(wd_id)
    except Exception:
        return False, "Invalid withdrawal ID."

    new_status = "paid" if approve else "rejected"
    doc = await database.withdrawals.find_one_and_update(
        {"_id": oid, "status": "pending_payout"},
        {"$set": {"status": new_status, "resolved_at": utc_now().isoformat()}},
        return_document=ReturnDocument.AFTER,
    )
    if not doc:
        return False, "Withdrawal not found or already resolved."

    if not approve:
        # Refund VC to user and USD back to central reward pool
        await database.users.update_one(
            {"user_id": int(doc["user_id"])},
            {"$inc": {"coins_balance": int(doc["vc_amount"])}},
        )
        await database.reward_pool.update_one(
            {"_id": POOL_ID},
            {"$inc": {"balance_usd": float(doc["usd_value"]), "total_paid_usd": -float(doc["usd_value"])}},
        )
        await add_tx(database, int(doc["user_id"]), "withdrawal_refund", int(doc["vc_amount"]), {"wd_id": wd_id})
        return True, f"Rejected & refunded {doc['vc_amount']:,} VC to user {doc['user_id']}."

    return True, f"Marked withdrawal {wd_id} ({doc['vc_amount']:,} VC -> {doc['ton_wallet']}) as PAID."
