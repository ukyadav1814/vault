"""Daily Luck Vault v2 — aiogram 3.x Telegram Bot with Owner Admin Commands.

Talks directly to MongoDB via `src.services` (zero loopback HTTP failure risk).
Supports both Webhook mode (auto on Render) and Polling mode (local dev).
"""

from __future__ import annotations

import asyncio
import logging
import sys
from typing import Optional
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

from aiogram import Bot, Dispatcher, F, Router
from aiogram.client.default import DefaultBotProperties
from aiogram.enums import ParseMode
from aiogram.filters import Command, CommandObject, CommandStart
from aiogram.types import (
    CallbackQuery,
    InlineKeyboardButton,
    InlineKeyboardMarkup,
    MenuButtonWebApp,
    Message,
    WebAppInfo,
)

from src.config import get_settings
from src.db import db
from src.security import derive_admin_secret, parse_referral_code
from src.services import (
    admin_list_pending_withdrawals,
    admin_overview,
    admin_resolve_withdrawal,
    get_user,
    register_or_fetch_user,
)

logger = logging.getLogger("dlv.bot")
router = Router(name="dlv_v2")


def build_webapp_url(base_url: str, ref_id: Optional[int] = None) -> str:
    if not ref_id:
        return base_url
    parsed = urlparse(base_url)
    query = dict(parse_qsl(parsed.query, keep_blank_values=True))
    query["ref"] = f"ref_{ref_id}"
    return urlunparse(parsed._replace(query=urlencode(query)))


def build_referral_link(bot_username: str, user_id: int) -> str:
    return f"https://t.me/{bot_username.lstrip('@')}?start=ref_{user_id}"


def welcome_keyboard(user_id: int, ref_id: Optional[int] = None) -> InlineKeyboardMarkup:
    cfg = get_settings()
    app_url = build_webapp_url(cfg.effective_webapp_url, ref_id)
    ref_link = build_referral_link(cfg.bot_username, user_id)
    share_text = (
        f"Join me on Daily Luck Vault — 6 Free-to-Play arcade games inside Telegram! "
        f"Grab +{cfg.welcome_bonus_vc:,} VC bonus:"
    )
    share_url = f"https://t.me/share/url?{urlencode({'url': ref_link, 'text': share_text})}"
    return InlineKeyboardMarkup(
        inline_keyboard=[
            [
                InlineKeyboardButton(
                    text="⚡ Open Daily Luck Vault",
                    web_app=WebAppInfo(url=app_url),
                )
            ],
            [
                InlineKeyboardButton(
                    text=f"🤝 Invite (+{cfg.referral_bonus_vc} VC)",
                    url=share_url,
                ),
                InlineKeyboardButton(
                    text="📊 My Vault Stats",
                    callback_data="dlv2:stats",
                ),
            ],
        ]
    )


def _format_stats(user: dict) -> str:
    limits = user.get("game_limits") or {}
    return (
        "<b>📊 Your Daily Luck Vault</b>\n\n"
        f"🪙 Balance: <b>{user.get('coins_balance', 0):,} VC</b>\n"
        f"🔥 Streak: <b>{user.get('streak_days', 0)} days</b>\n"
        f"📺 Ads Watched: <b>{user.get('total_ads_watched', 0)}</b>\n"
        f"👥 Verified Referrals: <b>{user.get('verified_referrals_count', 0)}</b>\n\n"
        "<b>🎯 Turns Left Today</b>\n"
        f"• Big / Small: <b>{limits.get('big_small_turns', 0)}</b>\n"
        f"• Mines 5×5: <b>{limits.get('mines_turns', 0)}</b>\n"
        f"• Crash Rocket: <b>{limits.get('crash_turns', 0)}</b>\n"
        f"• Lucky Spin: <b>{limits.get('spin_wheel_turns', 0)}</b>\n"
        f"• Plinko: <b>{limits.get('plinko_turns', 0)}</b>\n"
        f"• Scratch Cards: <b>{limits.get('scratch_turns', 0)}</b>\n\n"
        "<i>100% Free-to-Play simulated arcade. Virtual coins only.</i>"
    )


def _is_owner(user_id: int) -> bool:
    owner_id = int(get_settings().admin_telegram_id or 0)
    return owner_id > 0 and int(user_id) == owner_id


@router.message(CommandStart())
async def cmd_start(message: Message, command: CommandObject) -> None:
    if not message.from_user:
        return
    cfg = get_settings()
    u = message.from_user
    ref_id = parse_referral_code(command.args)
    if ref_id == u.id:
        ref_id = None
    name = u.username or u.first_name or f"player_{u.id}"

    created_line = ""
    if db.db is not None:
        try:
            reg = await register_or_fetch_user(db, cfg, u.id, name, ref_id)
            if reg.get("created"):
                created_line = f"\n🎁 <b>+{cfg.welcome_bonus_vc:,} VC</b> welcome bonus unlocked!"
        except Exception as exc:
            logger.warning("Pre-registration skipped for %s: %s", u.id, exc)

    ref_line = (
        f"\n🤝 Referred by <code>ref_{ref_id}</code> — watch <b>{cfg.referral_verify_min_ads} ads</b> to verify!"
        if ref_id
        else ""
    )

    await message.answer(
        f"<b>Welcome to Daily Luck Vault, {u.first_name or 'Player'}!</b>\n\n"
        "Step into the Obsidian Gold arcade — <b>6 fast games, $0 deposits:</b>\n"
        f"• 🎲 <b>Big / Small</b> — {cfg.daily_limit_big_small} free/day, 1–14 die, 2× payout\n"
        f"• 💎 <b>Mines 5×5</b> — {cfg.daily_limit_mines} free/day, jewels, Near-Miss &amp; Ad Rescue\n"
        f"• 🚀 <b>Crash Rocket</b> — {cfg.daily_limit_crash} free/day, eject up to 15×\n"
        f"• 🎡 <b>Lucky Spin</b> — {cfg.daily_limit_spin_wheel} free/day (+1,000 VC jackpot)\n"
        f"• 🟣 <b>Plinko</b> — {cfg.daily_limit_plinko} free/day, glowing peg pyramid\n"
        f"• 🎟 <b>Scratch Cards</b> — {cfg.daily_limit_scratch} free/day + {cfg.scratch_max_daily_ad_refills} ad cards\n"
        f"{created_line}{ref_line}\n\n"
        "<i>Tap below to launch the Mini App!</i>",
        reply_markup=welcome_keyboard(u.id, ref_id),
    )


@router.message(Command("stats"))
async def cmd_stats(message: Message) -> None:
    if not message.from_user:
        return
    user = await get_user(db, get_settings(), message.from_user.id) if db.db is not None else None
    if not user:
        await message.answer(
            "Open the Mini App first to initialize your Vault!",
            reply_markup=welcome_keyboard(message.from_user.id),
        )
        return
    await message.answer(_format_stats(user), reply_markup=welcome_keyboard(message.from_user.id))


@router.message(Command("invite"))
async def cmd_invite(message: Message) -> None:
    if not message.from_user:
        return
    cfg = get_settings()
    link = build_referral_link(cfg.bot_username, message.from_user.id)
    await message.answer(
        "<b>🔗 Invite Friends & Earn VC</b>\n\n"
        f"Your link:\n<code>{link}</code>\n\n"
        f"• Friend gets <b>+{cfg.welcome_bonus_vc:,} VC</b>.\n"
        f"• You earn <b>+{cfg.referral_bonus_vc:,} VC</b> + 1 Verified Referral after they watch <b>{cfg.referral_verify_min_ads} rewarded ads</b>.\n"
        f"• Watch out for alternate-day <b>+{cfg.ref_boost_bonus_vc} Extra VC</b> limited-time invite offers inside the app!",
        reply_markup=welcome_keyboard(message.from_user.id),
    )


@router.callback_query(F.data == "dlv2:stats")
async def cb_stats(callback: CallbackQuery) -> None:
    if not callback.from_user:
        await callback.answer()
        return
    user = await get_user(db, get_settings(), callback.from_user.id) if db.db is not None else None
    if not user:
        await callback.answer("Launch the Mini App first to create your Vault!", show_alert=True)
        return
    await callback.answer()
    if callback.message:
        await callback.message.answer(
            _format_stats(user),
            reply_markup=welcome_keyboard(callback.from_user.id),
        )


# --- Owner-only Admin Commands (Zero extra hosting needed!) ---

async def notify_safe(bot: Optional[Bot], chat_id: int, html_text: str) -> None:
    """Send a best-effort Telegram notification without breaking API requests."""
    if bot is None or not chat_id:
        return
    try:
        await bot.send_message(chat_id=int(chat_id), text=html_text)
    except Exception as exc:
        logger.debug("Notification skipped for %s: %s", chat_id, exc)


def format_wd_user_resolved(info: dict) -> str:
    if info["status"] == "paid":
        tx_line = f"\n🔗 Tx: <code>{info['tx_hash']}</code>" if info.get("tx_hash") else ""
        note_line = f"\n📝 Note: {info['admin_note']}" if info.get("admin_note") else ""
        return (
            "<b>🎉 Withdrawal PAID!</b>\n\n"
            f"🪙 Amount: <b>{info['vc_amount']:,} VC</b> (~${info['usd_value']:.4f} / {info['ton_estimate']:.6f} TON)\n"
            f"💼 Wallet: <code>{info['ton_wallet']}</code>"
            f"{tx_line}{note_line}\n\n"
            "<i>Thank you for playing Daily Luck Vault!</i>"
        )
    note_line = f"\n📝 Reason: {info['admin_note']}" if info.get("admin_note") else ""
    return (
        "<b>⚠️ Withdrawal Rejected &amp; Refunded</b>\n\n"
        f"🪙 <b>+{info['vc_amount']:,} VC</b> has been returned to your Vault balance."
        f"{note_line}\n\n"
        "<i>Double-check your TON wallet address and submit again when ready.</i>"
    )


@router.message(Command("admin"))
async def cmd_admin(message: Message) -> None:
    if not message.from_user or not _is_owner(message.from_user.id):
        return
    cfg = get_settings()
    info = await admin_overview(db, cfg)
    pool = info["pool"]
    admin_url = ""
    base = cfg.public_base_url
    if base.startswith("https://"):
        key = derive_admin_secret(cfg.bot_token, cfg.admin_panel_secret)
        # Key passed in URL fragment (#key=...) so it never hits server access logs
        admin_url = f"\n\n🖥 <b>Web Admin Panel:</b>\n{base}/admin-panel#key={key}"

    await message.answer(
        "<b>🛡 Daily Luck Vault — Admin Dashboard</b>\n\n"
        f"👥 Users: <b>{info['total_users']:,}</b> (Verified: <b>{info['verified_users']:,}</b>)\n"
        f"⏳ Pending Cashouts: <b>{info['pending_withdrawals']}</b> (~${info['pending_usd']:.4f})\n"
        f"💰 Reward Pool: <b>${pool['balance_usd']:.4f}</b>\n"
        f"📈 Gross Ad Rev: <b>${pool['gross_ad_revenue_usd']:.4f}</b> ({pool['total_ad_impressions']} views)\n"
        f"💸 Paid Out: <b>${pool['total_paid_usd']:.4f}</b>\n\n"
        "<b>Commands:</b>\n"
        "• <code>/pending</code> — list cashout queue\n"
        "• <code>/approve &lt;id&gt;</code> — mark paid &amp; notify user\n"
        "• <code>/reject &lt;id&gt;</code> — reject, refund VC &amp; notify user"
        f"{admin_url}",
    )


@router.message(Command("pending"))
async def cmd_pending(message: Message) -> None:
    if not message.from_user or not _is_owner(message.from_user.id):
        return
    rows = await admin_list_pending_withdrawals(db, limit=10)
    if not rows:
        await message.answer("✅ No pending withdrawals in the queue.")
        return
    lines = ["<b>⏳ Pending Withdrawals</b>\n"]
    for r in rows:
        lines.append(
            f"• ID: <code>{r['id']}</code>\n"
            f"  User: <code>{r['user_id']}</code> | {r['vc_amount']:,} VC (~${r['usd_value']:.4f})\n"
            f"  TON: <code>{r['ton_wallet']}</code>"
        )
    await message.answer("\n".join(lines))


@router.message(Command("approve"))
async def cmd_approve(message: Message, command: CommandObject) -> None:
    if not message.from_user or not _is_owner(message.from_user.id):
        return
    parts = (command.args or "").strip().split(maxsplit=1)
    wd_id = parts[0] if parts else ""
    tx_hash = parts[1].strip() if len(parts) > 1 else ""
    if not wd_id:
        await message.answer("Usage: <code>/approve &lt;withdrawal_id&gt; [tx_hash]</code>")
        return
    ok, msg, info = await admin_resolve_withdrawal(db, wd_id, approve=True, tx_hash=tx_hash)
    await message.answer(msg)
    if ok and info:
        await notify_safe(message.bot, info["user_id"], format_wd_user_resolved(info))


@router.message(Command("reject"))
async def cmd_reject(message: Message, command: CommandObject) -> None:
    if not message.from_user or not _is_owner(message.from_user.id):
        return
    parts = (command.args or "").strip().split(maxsplit=1)
    wd_id = parts[0] if parts else ""
    reason = parts[1].strip() if len(parts) > 1 else ""
    if not wd_id:
        await message.answer("Usage: <code>/reject &lt;withdrawal_id&gt; [reason]</code>")
        return
    ok, msg, info = await admin_resolve_withdrawal(db, wd_id, approve=False, note=reason)
    await message.answer(msg)
    if ok and info:
        await notify_safe(message.bot, info["user_id"], format_wd_user_resolved(info))


async def on_bot_startup(bot: Bot) -> None:
    cfg = get_settings()
    me = await bot.get_me()
    logger.info("Telegram Bot online as @%s (id=%s)", me.username, me.id)
    app_url = cfg.effective_webapp_url
    if app_url.startswith("https://"):
        try:
            await bot.set_chat_menu_button(
                menu_button=MenuButtonWebApp(
                    text="Open Vault",
                    web_app=WebAppInfo(url=app_url),
                )
            )
        except Exception as exc:
            logger.warning("Could not set chat menu button: %s", exc)


def create_bot(token: str) -> tuple[Bot, Dispatcher]:
    bot = Bot(token=token.strip(), default=DefaultBotProperties(parse_mode=ParseMode.HTML))
    dp = Dispatcher()
    dp.include_router(router)
    dp.startup.register(on_bot_startup)
    return bot, dp


async def main() -> None:
    cfg = get_settings()
    if not cfg.bot_token or cfg.bot_token.startswith("YOUR_"):
        logger.error("BOT_TOKEN missing in .env")
        sys.exit(1)
    await db.connect(cfg)
    bot, dp = create_bot(cfg.bot_token)
    try:
        await bot.delete_webhook(drop_pending_updates=True)
        await dp.start_polling(bot, allowed_updates=dp.resolve_used_update_types())
    finally:
        await bot.session.close()
        await db.close()


if __name__ == "__main__":
    asyncio.run(main())
