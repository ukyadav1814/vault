"""Daily Luck Vault v2 — Unified FastAPI App (API + UI + Bot + Keep-Alive)."""

from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal, Optional

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator
from pymongo import ReturnDocument

from src.config import Settings, get_settings
from src.db import db, serialize_user, utc_now
from src.games import big_small, crash, get_limit_field, mines, normalize_game, plinko, scratch, spin_wheel
from src.keepalive import KeepAliveService
from src.security import (
    RateLimiter,
    constant_time_equal,
    derive_admin_secret,
    derive_webhook_secret,
    verify_telegram_init_data,
)
from src.services import (
    add_game_log,
    add_tx,
    admin_list_users,
    admin_list_withdrawals,
    admin_overview,
    admin_resolve_withdrawal,
    admin_set_user_ban,
    claim_streak,
    complete_verification_lock,
    dismiss_ref_boost_offer,
    get_pool,
    get_referrals,
    get_user,
    get_user_withdrawals,
    get_withdraw_eligibility,
    grant_ad_reward,
    register_or_fetch_user,
    set_ad_intent,
    submit_withdrawal,
)

cfg = get_settings()
logging.basicConfig(
    level=getattr(logging, cfg.log_level.upper(), logging.INFO),
    format="%(asctime)s | %(levelname)-8s | %(name)s | %(message)s",
)
logger = logging.getLogger("dlv.api")

ROOT_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = ROOT_DIR / "frontend"

rate_limiter = RateLimiter(max_requests=cfg.rate_limit_requests_per_minute, window_seconds=60)
keepalive = KeepAliveService(
    target_url=cfg.effective_keepalive_url,
    interval_seconds=cfg.keepalive_interval_seconds,
    enabled=cfg.keepalive_enabled,
)

_bot: Any = None
_dp: Any = None
_polling_task: Optional[asyncio.Task] = None
_webhook_secret: str = ""
_bot_mode: str = "off"


def _pick_bot_mode() -> str:
    if not cfg.bot_token or cfg.bot_token.startswith("YOUR_"):
        return "off"
    raw = (cfg.bot_mode or "auto").strip().lower()
    if raw == "off":
        return "off"
    if raw == "auto":
        return "webhook" if cfg.public_base_url.startswith("https://") else "polling"
    return raw if raw in ("webhook", "polling") else "polling"


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global _bot, _dp, _polling_task, _webhook_secret, _bot_mode

    await db.connect(cfg)
    _bot_mode = _pick_bot_mode()

    if _bot_mode in ("webhook", "polling"):
        try:
            from src.bot import create_bot, on_bot_startup

            _bot, _dp = create_bot(cfg.bot_token)
            if _bot_mode == "webhook":
                _webhook_secret = derive_webhook_secret(cfg.bot_token, cfg.webhook_secret)
                wh_url = f"{cfg.public_base_url}/api/telegram/webhook"
                await on_bot_startup(_bot)
                await _bot.set_webhook(
                    url=wh_url,
                    secret_token=_webhook_secret,
                    drop_pending_updates=False,
                    allowed_updates=_dp.resolve_used_update_types(),
                )
                logger.info("Bot active in WEBHOOK mode -> %s", wh_url)
            else:
                await _bot.delete_webhook(drop_pending_updates=True)
                _polling_task = asyncio.create_task(
                    _dp.start_polling(
                        _bot,
                        handle_signals=False,
                        allowed_updates=_dp.resolve_used_update_types(),
                    )
                )
                logger.info("Bot active in POLLING mode.")
        except Exception as exc:
            logger.exception("Bot failed to launch: %s", exc)
            _bot_mode = "error"

    keepalive.start()
    try:
        yield
    finally:
        await keepalive.stop()
        if _polling_task is not None and not _polling_task.done():
            _polling_task.cancel()
            try:
                await _polling_task
            except asyncio.CancelledError:
                pass
            _polling_task = None
        if _bot is not None:
            try:
                await _bot.session.close()
            except Exception:
                pass
            _bot = None
            _dp = None
        await db.close()


app = FastAPI(
    title="Daily Luck Vault v2 API",
    version="2.0.0",
    lifespan=lifespan,
    description="Zero-budget F2P Telegram Mini App backend + embedded bot + auto-awake keep-alive.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=cfg.cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def _guards(request: Request, call_next):
    path = request.url.path
    if path.startswith("/api/") and path != "/api/telegram/webhook":
        ip = request.client.host if request.client else "unknown"
        ok, retry = rate_limiter.allow(ip)
        if not ok:
            return JSONResponse(
                status_code=429,
                content={"detail": f"Rate limit reached. Retry in {retry}s."},
                headers={"Retry-After": str(retry)},
            )
    resp = await call_next(request)
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    return resp


@app.exception_handler(Exception)
async def _error_handler(_request: Request, exc: Exception):
    logger.exception("Unhandled error: %s", exc)
    return JSONResponse(status_code=500, content={"detail": "Internal server error."})


# --- Request Models ---

class RegisterIn(BaseModel):
    user_id: int = Field(..., gt=0)
    username: Optional[str] = Field(default=None, max_length=64)
    referred_by: Optional[str | int] = None


class UserIdIn(BaseModel):
    user_id: int = Field(..., gt=0)


class PlayIn(BaseModel):
    user_id: int = Field(..., gt=0)
    bet: Optional[int] = Field(default=None, ge=0)
    action: Optional[str] = None
    round_id: Optional[str] = Field(default=None, max_length=64)
    choice: Optional[Literal["big", "small"]] = None
    mines_count: Optional[int] = Field(default=3, ge=1, le=5)
    tile_index: Optional[int] = Field(default=None, ge=0, le=24)
    auto_cashout: Optional[float] = Field(default=None, ge=1.01, le=100.0)
    client_multiplier: Optional[float] = Field(default=None, ge=1.0, le=100.0)


class WatchAdIn(BaseModel):
    user_id: int = Field(..., gt=0)
    reward_type: Literal["coins", "extra_turn", "mines_rescue", "spin_again", "scratch_turn"] = "coins"
    target_game: Optional[str] = None
    ad_tx_id: Optional[str] = Field(default=None, max_length=128)


class AdIntentIn(BaseModel):
    user_id: int = Field(..., gt=0)
    reward_type: Literal["coins", "extra_turn", "mines_rescue", "spin_again", "scratch_turn"] = "coins"
    target_game: Optional[str] = None


class WithdrawIn(BaseModel):
    user_id: int = Field(..., gt=0)
    ton_wallet: str = Field(..., min_length=16, max_length=128)
    vc_amount: Optional[int] = Field(default=None, ge=1)

    @field_validator("ton_wallet")
    @classmethod
    def _clean(cls, v: str) -> str:
        w = v.strip()
        if not w or " " in w:
            raise ValueError("Enter a valid TON wallet address.")
        return w


class ResolveWithdrawalIn(BaseModel):
    approve: bool
    tx_hash: str = Field(default="", max_length=160)
    note: str = Field(default="", max_length=240)


class BanUserIn(BaseModel):
    banned: bool


def _admin_secret_value() -> str:
    return derive_admin_secret(cfg.bot_token, cfg.admin_panel_secret)


async def require_admin(
    x_admin_secret: Optional[str] = Header(default=None, alias="X-Admin-Secret"),
) -> None:
    expected = _admin_secret_value()
    if not expected or not constant_time_equal(x_admin_secret, expected):
        raise HTTPException(status_code=403, detail="Unauthorized: invalid Admin Secret.")


# --- Auth Helper ---

async def verified_actor(
    x_telegram_init_data: Optional[str] = Header(default=None, alias="X-Telegram-Init-Data"),
) -> Optional[int]:
    if x_telegram_init_data:
        try:
            parsed = verify_telegram_init_data(
                x_telegram_init_data, cfg.bot_token, cfg.init_data_max_age_seconds
            )
            uobj = parsed.get("user_obj") or {}
            if "id" in uobj:
                return int(uobj["id"])
        except ValueError as exc:
            if cfg.must_verify_init_data or not cfg.allow_mock_auth:
                raise HTTPException(status_code=401, detail=str(exc)) from exc
            return None
    if cfg.must_verify_init_data:
        raise HTTPException(
            status_code=401,
            detail="Missing Telegram initData. Please open inside Telegram.",
        )
    return None


def _check_actor(req_uid: int, auth_uid: Optional[int]) -> None:
    if auth_uid is not None and int(auth_uid) != int(req_uid):
        raise HTTPException(status_code=403, detail="User ID mismatch.")


def _check_bet(bet: Optional[int]) -> int:
    if bet is None:
        raise HTTPException(status_code=400, detail="Bet amount is required.")
    val = int(bet)
    if val < cfg.min_bet_vc or val > cfg.max_bet_vc:
        raise HTTPException(status_code=400, detail=f"Bet must be {cfg.min_bet_vc}–{cfg.max_bet_vc} VC.")
    return val


async def _deduct_turn_and_bet(
    user_id: int,
    canonical: str,
    bet: int,
    extra_inc: Optional[dict[str, int]] = None,
    extra_set: Optional[dict[str, Any]] = None,
    extra_filter: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    field = get_limit_field(canonical)
    query: dict[str, Any] = {"user_id": int(user_id), f"game_limits.{field}": {"$gte": 1}}
    if bet > 0:
        query["coins_balance"] = {"$gte": int(bet)}
    if extra_filter:
        query.update(extra_filter)

    inc: dict[str, int] = {f"game_limits.{field}": -1, "total_turns_played": 1}
    if bet > 0:
        inc["coins_balance"] = -int(bet)
    if extra_inc:
        inc.update(extra_inc)

    sets: dict[str, Any] = {"last_login_date": utc_now().isoformat()}
    if extra_set:
        sets.update(extra_set)

    updated = await db.users.find_one_and_update(
        query,
        {"$inc": inc, "$set": sets},
        return_document=ReturnDocument.AFTER,
    )
    if updated:
        return updated

    latest = await db.users.find_one({"user_id": int(user_id)})
    if not latest:
        raise HTTPException(status_code=404, detail="User not found.")
    if int((latest.get("game_limits") or {}).get(field, 0)) < 1:
        raise HTTPException(status_code=400, detail="No turns left today — watch an ad to refill!")
    if bet > 0 and int(latest.get("coins_balance", 0)) < bet:
        raise HTTPException(status_code=400, detail=f"Not enough VC (balance: {latest.get('coins_balance', 0)} VC).")
    raise HTTPException(status_code=409, detail="Finish your active round first.")


# --- Health / Keep-Alive Endpoints ---

@app.api_route("/health", methods=["GET", "HEAD"], tags=["System"])
@app.api_route("/api/health", methods=["GET", "HEAD"], tags=["System"])
async def health():
    return {
        "ok": True,
        "status": "awake",
        "version": "2.0.0",
        "bot_mode": _bot_mode,
        "db_connected": db.db is not None,
        "keepalive": keepalive.snapshot(),
    }


@app.api_route("/ping", methods=["GET", "HEAD"], tags=["System"])
async def ping():
    return {"ok": True, "pong": utc_now().isoformat(), "bot_mode": _bot_mode}


@app.get("/api/config/public", tags=["System"])
async def public_config():
    return {
        "ok": True,
        "app_name": "Daily Luck Vault",
        "version": "2.0.0",
        "dev_mode": cfg.dev_mode,
        "bot_username": cfg.bot_username.lstrip("@"),
        "adsgram_block_id": cfg.adsgram_block_id,
        "require_s2s_ads": bool((not cfg.dev_mode) and cfg.require_s2s_ads),
        "ad_reward_coins": cfg.ad_reward_coins,
        "max_daily_ad_refills": cfg.max_daily_ad_refills,
        "scratch_max_daily_ad_refills": cfg.scratch_max_daily_ad_refills,
        "daily_limits": cfg.daily_limits_map(),
        "welcome_bonus_vc": cfg.welcome_bonus_vc,
        "referral_bonus_vc": cfg.referral_bonus_vc,
        "referral_verify_min_ads": cfg.referral_verify_min_ads,
        "ref_boost_bonus_vc": cfg.ref_boost_bonus_vc,
        "ref_boost_cooldown_days": cfg.ref_boost_cooldown_days,
        "min_bet_vc": cfg.min_bet_vc,
        "max_bet_vc": cfg.max_bet_vc,
        "vc_to_usd_rate": cfg.vc_to_usd_rate,
        "ton_price_usd": cfg.ton_price_usd,
        "withdraw_min_vc": cfg.withdraw_min_vc,
        "withdraw_min_streak_days": cfg.withdraw_min_streak_days,
        "withdraw_min_verified_referrals": cfg.withdraw_min_verified_referrals,
        "withdraw_min_ads_watched": cfg.withdraw_min_ads_watched,
        "keepalive_enabled": keepalive.enabled,
    }


@app.post("/api/telegram/webhook", include_in_schema=False)
async def telegram_webhook(
    request: Request,
    x_telegram_bot_api_secret_token: Optional[str] = Header(default=None),
):
    if _bot is None or _dp is None or _bot_mode != "webhook":
        raise HTTPException(status_code=503, detail="Webhook mode inactive.")
    if not constant_time_equal(x_telegram_bot_api_secret_token, _webhook_secret):
        raise HTTPException(status_code=403, detail="Invalid webhook token.")
    from aiogram.types import Update

    payload = await request.json()
    update = Update.model_validate(payload, context={"bot": _bot})
    await _dp.feed_update(_bot, update)
    return {"ok": True}


# --- User & Streak Routes ---

@app.post("/api/register", tags=["Users"])
async def api_register(body: RegisterIn, auth_uid: Optional[int] = Depends(verified_actor)):
    _check_actor(body.user_id, auth_uid)
    return await register_or_fetch_user(db, cfg, body.user_id, body.username, body.referred_by)


@app.get("/api/user/{user_id}", tags=["Users"])
async def api_user(user_id: int, auth_uid: Optional[int] = Depends(verified_actor)):
    _check_actor(user_id, auth_uid)
    user = await get_user(db, cfg, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="User not found.")
    return {"ok": True, "user": serialize_user(user)}


@app.post("/api/claim_streak", tags=["Users"])
async def api_claim_streak(body: UserIdIn, auth_uid: Optional[int] = Depends(verified_actor)):
    _check_actor(body.user_id, auth_uid)
    code, res = await claim_streak(db, cfg, body.user_id)
    if code >= 400:
        raise HTTPException(status_code=code, detail=res["detail"])
    return res


@app.post("/api/ref_boost/dismiss", tags=["Users"])
async def api_dismiss_ref_boost(body: UserIdIn, auth_uid: Optional[int] = Depends(verified_actor)):
    _check_actor(body.user_id, auth_uid)
    code, res = await dismiss_ref_boost_offer(db, cfg, body.user_id)
    if code >= 400:
        raise HTTPException(status_code=code, detail=res["detail"])
    return res


@app.get("/api/referrals/{user_id}", tags=["Users"])
async def api_referrals(user_id: int, auth_uid: Optional[int] = Depends(verified_actor)):
    _check_actor(user_id, auth_uid)
    data = await get_referrals(db, cfg, user_id)
    if not data:
        raise HTTPException(status_code=404, detail="User not found.")
    return {"ok": True, "referrals": data}


@app.get("/api/history/{user_id}", tags=["Games"])
async def api_history(
    user_id: int,
    limit: int = Query(default=12, ge=1, le=50),
    auth_uid: Optional[int] = Depends(verified_actor),
):
    _check_actor(user_id, auth_uid)
    cursor = db.game_logs.find({"user_id": int(user_id)}, {"_id": 0}).sort("created_at", -1).limit(limit)
    rows = await cursor.to_list(length=limit)
    return {"ok": True, "history": rows}


# --- Game Play Routes ---

@app.post("/api/play/{game_name}", tags=["Games"])
async def api_play(
    game_name: str,
    body: PlayIn,
    auth_uid: Optional[int] = Depends(verified_actor),
):
    _check_actor(body.user_id, auth_uid)
    canonical = normalize_game(game_name)
    if not canonical:
        raise HTTPException(status_code=404, detail=f"Unknown game '{game_name}'.")

    user = await get_user(db, cfg, body.user_id)
    if not user:
        raise HTTPException(status_code=404, detail="User not found.")
    if user.get("is_banned"):
        raise HTTPException(status_code=403, detail="Account suspended. Contact support.")

    if canonical == "big_small":
        if body.choice not in ("big", "small"):
            raise HTTPException(status_code=400, detail="choice must be 'big' or 'small'.")
        bet = _check_bet(body.bet)
        await _deduct_turn_and_bet(body.user_id, "big_small", bet, extra_inc={"big_small_turns_played": 1})
        out = big_small.play_round(
            choice=body.choice,
            bet=bet,
            consecutive_wins=int(user.get("big_small_consecutive_wins", 0)),
            turns_played=int(user.get("big_small_turns_played", 0)),
        )
        updated = await db.users.find_one_and_update(
            {"user_id": int(body.user_id)},
            {
                "$inc": {"coins_balance": out["payout"]},
                "$set": {"big_small_consecutive_wins": out["new_consecutive_wins"]},
            },
            return_document=ReturnDocument.AFTER,
        )
        ver = await complete_verification_lock(db, cfg, body.user_id)
        if ver and ver.get("verified") and updated is not None:
            updated["is_verified_user"] = True
        await add_game_log(db, body.user_id, "big_small", bet, out["payout"], out["multiplier"], "win" if out["won"] else "loss", {"rolled": out["rolled_value"]})
        await add_tx(db, body.user_id, "game_bet", -bet, {"game": "big_small"})
        if out["payout"] > 0:
            await add_tx(db, body.user_id, "game_win", out["payout"], {"game": "big_small"})
        return {"ok": True, "result": out, "verification_event": ver, "user": serialize_user(updated)}

    if canonical == "spin_wheel":
        await _deduct_turn_and_bet(body.user_id, "spin_wheel", 0)
        out = spin_wheel.spin()
        ops: dict[str, Any] = {}
        if out["payout"] > 0:
            ops["$inc"] = {"coins_balance": out["payout"]}
        if out["grants_ad_spin"]:
            ops["$set"] = {"pending_ad_spin": True}
        updated = (
            await db.users.find_one_and_update({"user_id": int(body.user_id)}, ops, return_document=ReturnDocument.AFTER)
            if ops
            else await db.users.find_one({"user_id": int(body.user_id)})
        )
        ver = await complete_verification_lock(db, cfg, body.user_id)
        if ver and ver.get("verified") and updated is not None:
            updated["is_verified_user"] = True
        await add_game_log(db, body.user_id, "spin_wheel", 0, out["payout"], 0.0, out["tier"], {"slice": out["slice_index"]})
        if out["payout"] > 0:
            await add_tx(db, body.user_id, "game_win", out["payout"], {"game": "spin_wheel"})
        return {"ok": True, "result": out, "verification_event": ver, "user": serialize_user(updated)}

    if canonical == "plinko":
        bet = _check_bet(body.bet)
        await _deduct_turn_and_bet(body.user_id, "plinko", bet)
        out = plinko.drop(bet)
        updated = await db.users.find_one_and_update(
            {"user_id": int(body.user_id)},
            {"$inc": {"coins_balance": out["payout"]}},
            return_document=ReturnDocument.AFTER,
        )
        ver = await complete_verification_lock(db, cfg, body.user_id)
        if ver and ver.get("verified") and updated is not None:
            updated["is_verified_user"] = True
        await add_game_log(db, body.user_id, "plinko", bet, out["payout"], out["multiplier"], "win" if out["multiplier"] >= 1 else "low", {"slot": out["slot_index"]})
        await add_tx(db, body.user_id, "game_bet", -bet, {"game": "plinko"})
        if out["payout"] > 0:
            await add_tx(db, body.user_id, "game_win", out["payout"], {"game": "plinko"})
        return {"ok": True, "result": out, "verification_event": ver, "user": serialize_user(updated)}

    if canonical == "scratch":
        await _deduct_turn_and_bet(body.user_id, "scratch", 0)
        out = scratch.scratch_card()
        updated = await db.users.find_one_and_update(
            {"user_id": int(body.user_id)},
            {"$inc": {"coins_balance": out["payout"]}},
            return_document=ReturnDocument.AFTER,
        )
        ver = await complete_verification_lock(db, cfg, body.user_id)
        if ver and ver.get("verified") and updated is not None:
            updated["is_verified_user"] = True
        await add_game_log(db, body.user_id, "scratch", 0, out["payout"], 0.0, out["tier"], {"label": out["label"]})
        if out["payout"] > 0:
            await add_tx(db, body.user_id, "game_win", out["payout"], {"game": "scratch", "tier": out["tier"]})
        return {"ok": True, "result": out, "verification_event": ver, "user": serialize_user(updated)}

    if canonical == "mines":
        return await _play_mines(user, body)

    if canonical == "crash":
        return await _play_crash(user, body)

    raise HTTPException(status_code=400, detail="Unsupported game.")


async def _play_mines(user: dict[str, Any], body: PlayIn) -> dict[str, Any]:
    action = (body.action or "start").lower()

    if action == "start":
        active = user.get("active_mines_game")
        if active and active.get("status") in ("active", "pending_rescue"):
            raise HTTPException(status_code=409, detail="Resume or finish your active Mines board first.")
        bet = _check_bet(body.bet)
        mc = int(body.mines_count or 3)
        state = mines.start_round(bet, mc, int(user.get("mines_turns_played", 0)))
        updated = await _deduct_turn_and_bet(
            body.user_id,
            "mines",
            bet,
            extra_inc={"mines_turns_played": 1},
            extra_set={"active_mines_game": state},
            extra_filter={"$or": [{"active_mines_game": None}, {"active_mines_game.status": {"$nin": ["active", "pending_rescue"]}}]},
        )
        ver = await complete_verification_lock(db, cfg, body.user_id)
        if ver and ver.get("verified"):
            updated["is_verified_user"] = True
        await add_tx(db, body.user_id, "game_bet", -bet, {"game": "mines", "mines_count": mc})
        pub = serialize_user(updated)
        return {
            "ok": True,
            "result": {
                "game_name": "mines",
                "action": "start",
                "round": pub["active_mines_game"],
                "message": "Honeymoon Shield active — first 3 picks safe!" if state["honeymoon_active"] else f"Vault armed with {mc} hidden mines.",
            },
            "verification_event": ver,
            "user": pub,
        }

    if action == "reveal":
        if body.tile_index is None:
            raise HTTPException(status_code=400, detail="tile_index required.")
        active = user.get("active_mines_game")
        if not active or active.get("status") != "active":
            raise HTTPException(status_code=400, detail="No active Mines board.")
        if body.round_id and body.round_id != active.get("round_id"):
            raise HTTPException(status_code=409, detail="Round changed — board refreshed.")
        try:
            new_state, ev = mines.reveal_tile(dict(active), int(body.tile_index))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        if new_state["status"] == "cashed_out":
            payout = int(ev["payout"])
            ops: dict[str, Any] = {"$set": {"active_mines_game": None}, "$inc": {"coins_balance": payout}}
            await add_game_log(db, body.user_id, "mines", new_state["bet"], payout, new_state["current_multiplier"], "cleared")
            await add_tx(db, body.user_id, "game_win", payout, {"game": "mines"})
        elif new_state["status"] == "lost":
            ops = {"$set": {"active_mines_game": None}}
            await add_game_log(db, body.user_id, "mines", new_state["bet"], 0, 0.0, "loss")
        else:
            ops = {"$set": {"active_mines_game": new_state}}

        updated = await db.users.find_one_and_update(
            {"user_id": int(body.user_id), "active_mines_game.round_id": active["round_id"]},
            ops,
            return_document=ReturnDocument.AFTER,
        )
        if not updated:
            raise HTTPException(status_code=409, detail="Board state changed.")
        return {"ok": True, "result": {"game_name": "mines", "action": "reveal", **ev}, "user": serialize_user(updated)}

    if action == "cashout":
        active = user.get("active_mines_game")
        if not active or active.get("status") != "active" or active.get("safe_clicks", 0) < 1:
            raise HTTPException(status_code=400, detail="Reveal at least 1 safe tile to cash out.")
        if body.round_id and body.round_id != active.get("round_id"):
            raise HTTPException(status_code=409, detail="Round changed — board refreshed.")
        payout = int(round(active["bet"] * active["current_multiplier"]))
        updated = await db.users.find_one_and_update(
            {"user_id": int(body.user_id), "active_mines_game.round_id": active["round_id"], "active_mines_game.status": "active"},
            {"$set": {"active_mines_game": None}, "$inc": {"coins_balance": payout}},
            return_document=ReturnDocument.AFTER,
        )
        if not updated:
            raise HTTPException(status_code=409, detail="Round already settled.")
        await add_game_log(db, body.user_id, "mines", active["bet"], payout, active["current_multiplier"], "win")
        await add_tx(db, body.user_id, "game_win", payout, {"game": "mines"})
        return {
            "ok": True,
            "result": {
                "game_name": "mines",
                "action": "cashout",
                "status": "cashed_out",
                "multiplier": active["current_multiplier"],
                "payout": payout,
                "mine_positions": active["mine_positions"],
                "message": f"Cashed out at {active['current_multiplier']:.2f}x — Won +{payout:,} VC!",
            },
            "user": serialize_user(updated),
        }

    if action == "give_up":
        active = user.get("active_mines_game")
        if not active or active.get("status") not in ("active", "pending_rescue"):
            raise HTTPException(status_code=400, detail="No active Mines board.")
        updated = await db.users.find_one_and_update(
            {"user_id": int(body.user_id), "active_mines_game.round_id": active["round_id"]},
            {"$set": {"active_mines_game": None}},
            return_document=ReturnDocument.AFTER,
        )
        await add_game_log(db, body.user_id, "mines", active["bet"], 0, 0.0, "loss")
        return {
            "ok": True,
            "result": {
                "game_name": "mines",
                "action": "give_up",
                "status": "lost",
                "mine_positions": active["mine_positions"],
                "near_miss_jackpot_tile": active.get("near_miss_jackpot_tile"),
                "message": "Round ended — bombs & Near-Miss Jackpot revealed!",
            },
            "user": serialize_user(updated or user),
        }

    raise HTTPException(status_code=400, detail="Invalid Mines action.")


async def _play_crash(user: dict[str, Any], body: PlayIn) -> dict[str, Any]:
    action = (body.action or ("play" if body.auto_cashout is not None else "start")).lower()

    if action == "play":
        bet = _check_bet(body.bet)
        await _deduct_turn_and_bet(body.user_id, "crash", bet)
        out = crash.play_instant(bet, float(body.auto_cashout or 1.50))
        updated = (
            await db.users.find_one_and_update(
                {"user_id": int(body.user_id)},
                {"$inc": {"coins_balance": out["payout"]}},
                return_document=ReturnDocument.AFTER,
            )
            if out["payout"] > 0
            else await db.users.find_one({"user_id": int(body.user_id)})
        )
        ver = await complete_verification_lock(db, cfg, body.user_id)
        if ver and ver.get("verified") and updated is not None:
            updated["is_verified_user"] = True
        await add_game_log(db, body.user_id, "crash", bet, out["payout"], out["multiplier"], "win" if out["won"] else "crash")
        await add_tx(db, body.user_id, "game_bet", -bet, {"game": "crash"})
        if out["payout"] > 0:
            await add_tx(db, body.user_id, "game_win", out["payout"], {"game": "crash"})
        return {"ok": True, "result": out, "verification_event": ver, "user": serialize_user(updated)}

    if action == "start":
        active = user.get("active_crash_game")
        if active and active.get("status") == "active":
            tick = crash.evaluate_tick(active)
            if not tick["crashed"]:
                raise HTTPException(status_code=409, detail="Flight already active.")
            await db.users.update_one({"user_id": int(body.user_id)}, {"$set": {"active_crash_game": None}})
            await add_game_log(db, body.user_id, "crash", active["bet"], 0, 0.0, "crash", {"auto_settled": True})
        bet = _check_bet(body.bet)
        state = crash.start_round(bet)
        updated = await _deduct_turn_and_bet(
            body.user_id,
            "crash",
            bet,
            extra_set={"active_crash_game": state},
            extra_filter={"active_crash_game": None},
        )
        ver = await complete_verification_lock(db, cfg, body.user_id)
        if ver and ver.get("verified"):
            updated["is_verified_user"] = True
        await add_tx(db, body.user_id, "game_bet", -bet, {"game": "crash"})
        pub = serialize_user(updated)
        return {"ok": True, "result": {"game_name": "crash", "action": "start", "round": pub["active_crash_game"]}, "verification_event": ver, "user": pub}

    if action == "tick":
        active = user.get("active_crash_game")
        if not active or active.get("status") != "active":
            raise HTTPException(status_code=400, detail="No active flight.")
        tick = crash.evaluate_tick(active)
        if tick["crashed"]:
            await db.users.find_one_and_update(
                {"user_id": int(body.user_id), "active_crash_game.round_id": active["round_id"]},
                {"$set": {"active_crash_game": None}},
            )
            await add_game_log(db, body.user_id, "crash", active["bet"], 0, 0.0, "crash", {"crash_point": tick["crash_point"]})
            fresh = await db.users.find_one({"user_id": int(body.user_id)})
            return {"ok": True, "result": {"game_name": "crash", "action": "tick", **tick, "won": False, "payout": 0}, "user": serialize_user(fresh)}
        return {"ok": True, "result": {"game_name": "crash", "action": "tick", **tick}, "user": serialize_user(user)}

    if action == "cashout":
        active = user.get("active_crash_game")
        if not active or active.get("status") != "active":
            raise HTTPException(status_code=400, detail="No active flight.")
        if body.round_id and body.round_id != active.get("round_id"):
            raise HTTPException(status_code=409, detail="Flight already ended.")
        now = datetime.now(timezone.utc)
        started = datetime.fromisoformat(active["started_at"])
        if started.tzinfo is None:
            started = started.replace(tzinfo=timezone.utc)
        elapsed = max(0.0, (now - started).total_seconds())
        growth = float(active.get("growth_rate", crash.GROWTH_RATE))
        cp = float(active["crash_point"])
        srv_mult = crash.mult_at(elapsed, growth)

        chosen = srv_mult
        if body.client_multiplier is not None:
            req = round(float(body.client_multiplier), 2)
            req_t = crash.elapsed_for(req, growth)
            if 1.0 <= req <= cp and (elapsed - req_t) <= crash.CASHOUT_GRACE_SECONDS:
                chosen = min(req, srv_mult)

        if chosen >= cp:
            tip = crash.near_miss_tip(cp)
            upd = await db.users.find_one_and_update(
                {"user_id": int(body.user_id), "active_crash_game.round_id": active["round_id"]},
                {"$set": {"active_crash_game": None}},
                return_document=ReturnDocument.AFTER,
            )
            await add_game_log(db, body.user_id, "crash", active["bet"], 0, 0.0, "crash", {"crash_point": cp})
            return {
                "ok": True,
                "result": {
                    "game_name": "crash",
                    "action": "cashout",
                    "crashed": True,
                    "won": False,
                    "crash_point": cp,
                    "near_miss_tip": tip,
                    "payout": 0,
                    "message": f"Too late! Crashed at {cp:.2f}x (Cashout tip: {tip:.2f}x).",
                },
                "user": serialize_user(upd or user),
            }

        payout = int(round(active["bet"] * chosen))
        upd = await db.users.find_one_and_update(
            {"user_id": int(body.user_id), "active_crash_game.round_id": active["round_id"]},
            {"$set": {"active_crash_game": None}, "$inc": {"coins_balance": payout}},
            return_document=ReturnDocument.AFTER,
        )
        await add_game_log(db, body.user_id, "crash", active["bet"], payout, chosen, "win", {"crash_point": cp})
        await add_tx(db, body.user_id, "game_win", payout, {"game": "crash"})
        return {
            "ok": True,
            "result": {
                "game_name": "crash",
                "action": "cashout",
                "crashed": False,
                "won": True,
                "multiplier": chosen,
                "crash_point": cp,
                "payout": payout,
                "net_delta": payout - active["bet"],
                "message": f"Ejected at {chosen:.2f}x! Rocket busted at {cp:.2f}x — WIN +{payout:,} VC!",
            },
            "user": serialize_user(upd),
        }

    raise HTTPException(status_code=400, detail="Invalid Crash action.")


# --- Ads, Reward Pool & Cashout Routes ---

@app.post("/api/ads/intent", tags=["Monetization"])
async def api_ad_intent(body: AdIntentIn, auth_uid: Optional[int] = Depends(verified_actor)):
    _check_actor(body.user_id, auth_uid)
    ok = await set_ad_intent(db, body.user_id, body.reward_type, body.target_game)
    if not ok:
        raise HTTPException(status_code=404, detail="User not found.")
    return {"ok": True}


@app.post("/api/watch_ad", tags=["Monetization"])
async def api_watch_ad(body: WatchAdIn, auth_uid: Optional[int] = Depends(verified_actor)):
    _check_actor(body.user_id, auth_uid)
    code, res = await grant_ad_reward(
        db, cfg, body.user_id, body.reward_type, body.target_game, body.ad_tx_id, source="webapp"
    )
    if code >= 400:
        raise HTTPException(status_code=code, detail=res["detail"])
    return res


@app.get("/api/adsgram/reward", tags=["Monetization"])
async def api_adsgram_s2s(
    userid: int = Query(..., gt=0),
    secret: str = Query(...),
    reward_type: str = Query(default="coins"),
    target_game: Optional[str] = Query(default=None),
    tx_id: Optional[str] = Query(default=None),
):
    if not constant_time_equal(secret, cfg.adsgram_s2s_secret):
        raise HTTPException(status_code=403, detail="Invalid Adsgram secret.")
    code, res = await grant_ad_reward(
        db, cfg, userid, reward_type, target_game, tx_id, source="adsgram_s2s"
    )
    if code >= 400:
        raise HTTPException(status_code=code, detail=res["detail"])
    return {"ok": True, "credited": True}


@app.get("/api/reward_pool", tags=["Monetization"])
async def api_pool():
    return {"ok": True, "reward_pool": await get_pool(db, cfg)}


@app.get("/api/withdraw/eligibility/{user_id}", tags=["Withdrawals"])
async def api_wd_eligibility(user_id: int, auth_uid: Optional[int] = Depends(verified_actor)):
    _check_actor(user_id, auth_uid)
    elig = await get_withdraw_eligibility(db, cfg, user_id)
    if not elig:
        raise HTTPException(status_code=404, detail="User not found.")
    return {"ok": True, "eligibility": elig}


@app.get("/api/withdrawals/{user_id}", tags=["Withdrawals"])
async def api_user_withdrawals(user_id: int, auth_uid: Optional[int] = Depends(verified_actor)):
    _check_actor(user_id, auth_uid)
    rows = await get_user_withdrawals(db, user_id, limit=25)
    return {"ok": True, "withdrawals": rows}


@app.post("/api/withdraw", tags=["Withdrawals"])
async def api_withdraw(body: WithdrawIn, auth_uid: Optional[int] = Depends(verified_actor)):
    _check_actor(body.user_id, auth_uid)
    user = await get_user(db, cfg, body.user_id)
    if user and user.get("is_banned"):
        raise HTTPException(status_code=403, detail="Account suspended.")
    code, res = await submit_withdrawal(db, cfg, body.user_id, body.ton_wallet, body.vc_amount)
    if code >= 400:
        raise HTTPException(status_code=code, detail=res["detail"])

    # Real-time Telegram confirmation to BOTH player and owner
    wd = res["withdrawal"]
    if _bot is not None:
        from src.bot import notify_safe

        await notify_safe(
            _bot,
            body.user_id,
            "<b>✅ Withdrawal Request Submitted!</b>\n\n"
            f"🆔 ID: <code>{wd['id']}</code>\n"
            f"🪙 Deducted: <b>{wd['vc_amount']:,} VC</b> (~${wd['usd_value']:.4f} / {wd['ton_estimate']:.6f} TON)\n"
            f"💼 Wallet: <code>{wd['ton_wallet']}</code>\n"
            "⏳ Status: <b>Pending Review</b>\n\n"
            "<i>You'll receive a message here as soon as payout is sent!</i>",
        )
        owner_id = int(cfg.admin_telegram_id or 0)
        if owner_id > 0:
            await notify_safe(
                _bot,
                owner_id,
                "<b>🔔 New Cashout Request!</b>\n\n"
                f"👤 User: <code>{body.user_id}</code>\n"
                f"🪙 Amount: <b>{wd['vc_amount']:,} VC</b> (~${wd['usd_value']:.4f} / {wd['ton_estimate']:.6f} TON)\n"
                f"💼 Wallet: <code>{wd['ton_wallet']}</code>\n"
                f"🆔 ID: <code>{wd['id']}</code>\n\n"
                f"• <code>/approve {wd['id']}</code>\n"
                f"• <code>/reject {wd['id']}</code>",
            )
    return res


# --- Owner-Only Web Admin Panel API ---

@app.get("/api/admin/overview", tags=["Admin"], dependencies=[Depends(require_admin)])
async def api_admin_overview():
    return {"ok": True, "overview": await admin_overview(db, cfg)}


@app.get("/api/admin/withdrawals", tags=["Admin"], dependencies=[Depends(require_admin)])
async def api_admin_withdrawals(
    status: str = Query(default="pending_payout", pattern="^(pending_payout|paid|rejected|all)$"),
    limit: int = Query(default=50, ge=1, le=200),
):
    rows = await admin_list_withdrawals(db, status=status, limit=limit)
    return {"ok": True, "withdrawals": rows}


@app.post("/api/admin/withdrawals/{wd_id}/resolve", tags=["Admin"], dependencies=[Depends(require_admin)])
async def api_admin_resolve(wd_id: str, body: ResolveWithdrawalIn):
    ok, msg, info = await admin_resolve_withdrawal(
        db, wd_id, approve=body.approve, tx_hash=body.tx_hash, note=body.note
    )
    if not ok:
        raise HTTPException(status_code=400, detail=msg)
    if info and _bot is not None:
        from src.bot import format_wd_user_resolved, notify_safe

        await notify_safe(_bot, info["user_id"], format_wd_user_resolved(info))
    return {"ok": True, "message": msg, "withdrawal": info}


@app.get("/api/admin/users", tags=["Admin"], dependencies=[Depends(require_admin)])
async def api_admin_users(
    search: str = Query(default="", max_length=64),
    limit: int = Query(default=50, ge=1, le=200),
):
    rows = await admin_list_users(db, search=search, limit=limit)
    return {"ok": True, "users": rows}


@app.post("/api/admin/users/{user_id}/ban", tags=["Admin"], dependencies=[Depends(require_admin)])
async def api_admin_ban(user_id: int, body: BanUserIn):
    ok, msg = await admin_set_user_ban(db, user_id, body.banned)
    if not ok:
        raise HTTPException(status_code=404, detail=msg)
    return {"ok": True, "message": msg}


# --- Static Mini App & Admin Panel Hosting ---

if cfg.serve_frontend and FRONTEND_DIR.exists():
    for sub in ("css", "js"):
        p = FRONTEND_DIR / sub
        if p.exists():
            app.mount(f"/{sub}", StaticFiles(directory=str(p)), name=sub)

    @app.get("/", include_in_schema=False)
    async def index_page():
        return FileResponse(str(FRONTEND_DIR / "index.html"))

    @app.get("/admin-panel", include_in_schema=False)
    async def admin_panel_page():
        return FileResponse(str(FRONTEND_DIR / "admin.html"))
