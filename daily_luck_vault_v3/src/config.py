"""Centralized environment settings for Daily Luck Vault v2."""

from __future__ import annotations

import os
from functools import lru_cache
from typing import List

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    # Runtime
    dev_mode: bool = True
    allow_mock_auth: bool = True
    verify_telegram_init_data: bool = False
    log_level: str = "INFO"
    host: str = "0.0.0.0"
    port: int = 8000
    cors_origins: str = "*"
    serve_frontend: bool = True

    # Database
    mongodb_uri: str = "mongodb://localhost:27017"
    mongodb_db_name: str = "daily_luck_vault_v2"

    # Bot
    bot_token: str = ""
    bot_username: str = "DailyLuckVaultBot"
    admin_telegram_id: int = 0
    webapp_url: str = ""
    backend_url: str = ""
    bot_mode: str = "auto"  # auto | webhook | polling | off
    webhook_base_url: str = ""
    webhook_secret: str = ""

    # Keep-Alive / Auto-Awake
    keepalive_enabled: bool = True
    keepalive_interval_seconds: int = 540  # 9 minutes (< Render 15m sleep)
    keepalive_url: str = ""

    # Adsgram
    adsgram_block_id: str = ""
    adsgram_s2s_secret: str = "change-this-adsgram-secret"
    require_s2s_ads: bool = False
    ad_ecpm_usd: float = 1.50
    reward_pool_share: float = 0.50
    ad_reward_coins: int = 12  # ~4 ads (48 VC) ≈ previous 1-ad reward (50 VC)
    ad_cooldown_seconds: int = 5
    max_daily_ad_refills: int = 2
    scratch_max_daily_ad_refills: int = 3

    # Economy
    welcome_bonus_vc: int = 500
    referral_bonus_vc: int = 500
    referral_verify_min_ads: int = 20
    ref_boost_bonus_vc: int = 300
    ref_boost_cooldown_days: int = 2
    daily_streak_base_vc: int = 50
    daily_streak_step_vc: int = 25
    daily_streak_max_vc: int = 250
    min_bet_vc: int = 10
    max_bet_vc: int = 100

    daily_limit_big_small: int = 3
    daily_limit_mines: int = 3
    daily_limit_crash: int = 3
    daily_limit_plinko: int = 3
    daily_limit_spin_wheel: int = 4
    daily_limit_scratch: int = 6

    # Tokenomics & Withdrawal Lock
    vc_to_usd_rate: float = 0.00002
    ton_price_usd: float = 5.00
    withdraw_min_vc: int = 25000
    withdraw_min_streak_days: int = 7
    withdraw_min_verified_referrals: int = 2
    withdraw_min_ads_watched: int = 125
    enforce_withdraw_window: bool = True
    withdraw_window_weekday: int = 6  # Sunday (Mon=0 ... Sun=6)
    withdraw_window_start_hour_utc: int = 18
    withdraw_window_end_hour_utc: int = 20
    initial_reward_pool_usd: float = 0.0

    # Security
    admin_panel_secret: str = ""
    init_data_max_age_seconds: int = 86400
    rate_limit_requests_per_minute: int = 120

    @field_validator("cors_origins")
    @classmethod
    def _clean_origins(cls, v: str) -> str:
        return v.strip() or "*"

    @property
    def cors_origin_list(self) -> List[str]:
        if self.cors_origins == "*":
            return ["*"]
        return [x.strip() for x in self.cors_origins.split(",") if x.strip()]

    @property
    def must_verify_init_data(self) -> bool:
        return (not self.dev_mode) or self.verify_telegram_init_data

    @property
    def revenue_per_ad_usd(self) -> float:
        return self.ad_ecpm_usd / 1000.0

    @property
    def pool_contribution_per_ad_usd(self) -> float:
        return self.revenue_per_ad_usd * self.reward_pool_share

    @property
    def public_base_url(self) -> str:
        """Best public HTTPS URL for webhooks, keep-alive, and Mini App fallback."""
        render_url = os.getenv("RENDER_EXTERNAL_URL", "").strip().rstrip("/")
        for candidate in (self.webhook_base_url, self.webapp_url, render_url):
            cleaned = (candidate or "").strip().rstrip("/")
            if cleaned.startswith("https://") and "your-service.onrender.com" not in cleaned:
                return cleaned
        return render_url

    @property
    def effective_webapp_url(self) -> str:
        raw = (self.webapp_url or "").strip().rstrip("/")
        if raw.startswith("https://") and "your-service.onrender.com" not in raw:
            return raw
        return self.public_base_url or f"http://127.0.0.1:{self.port}"

    @property
    def effective_keepalive_url(self) -> str:
        explicit = (self.keepalive_url or "").strip().rstrip("/")
        if explicit:
            return explicit if explicit.endswith("/ping") else f"{explicit}/ping"
        base = self.public_base_url or os.getenv("RENDER_EXTERNAL_URL", "").strip().rstrip("/")
        return f"{base}/ping" if base.startswith("https://") else ""

    @property
    def effective_backend_url(self) -> str:
        explicit = (self.backend_url or "").strip().rstrip("/")
        if explicit:
            return explicit
        return self.public_base_url or f"http://127.0.0.1:{self.port}"

    def daily_limits_map(self) -> dict[str, int]:
        return {
            "big_small_turns": self.daily_limit_big_small,
            "mines_turns": self.daily_limit_mines,
            "crash_turns": self.daily_limit_crash,
            "plinko_turns": self.daily_limit_plinko,
            "spin_wheel_turns": self.daily_limit_spin_wheel,
            "scratch_turns": self.daily_limit_scratch,
        }


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
