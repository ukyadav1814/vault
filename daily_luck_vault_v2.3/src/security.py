"""Security helpers: Telegram initData HMAC-SHA256, rate limiter, Adsgram & referral checks."""

from __future__ import annotations

import hashlib
import hmac
import json
import time
from collections import defaultdict, deque
from typing import Any, Optional
from urllib.parse import parse_qsl


def parse_referral_code(raw: Optional[str | int]) -> Optional[int]:
    """Parse deep-link referral codes such as 'ref_12345' or numeric IDs."""
    if raw is None:
        return None
    if isinstance(raw, int):
        return raw if raw > 0 else None
    text = str(raw).strip()
    if not text:
        return None
    low = text.lower()
    for prefix in ("ref_", "ref-", "ref:", "r_"):
        if low.startswith(prefix):
            text = text[len(prefix) :].strip()
            break
    if text.isdigit():
        val = int(text)
        return val if val > 0 else None
    return None


def verify_telegram_init_data(
    init_data: str,
    bot_token: str,
    max_age_seconds: int = 86400,
) -> dict[str, Any]:
    """Validate Telegram WebApp initData signature per official Bot API docs."""
    if not init_data:
        raise ValueError("Missing Telegram initData.")
    if not bot_token or bot_token.startswith("YOUR_"):
        raise ValueError("Server BOT_TOKEN is not configured.")

    data_map = dict(parse_qsl(init_data, keep_blank_values=True))
    received_hash = data_map.pop("hash", None)
    if not received_hash:
        raise ValueError("Missing signature hash in initData.")

    check_string = "\n".join(f"{k}={data_map[k]}" for k in sorted(data_map.keys()))
    secret_key = hmac.new(b"WebAppData", bot_token.encode("utf-8"), hashlib.sha256).digest()
    expected_hash = hmac.new(
        secret_key,
        check_string.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()

    if not hmac.compare_digest(expected_hash, received_hash):
        raise ValueError("Invalid Telegram initData signature.")

    auth_date_raw = data_map.get("auth_date", "")
    if not auth_date_raw.isdigit():
        raise ValueError("Invalid auth_date in initData.")
    age = int(time.time()) - int(auth_date_raw)
    if max_age_seconds > 0 and age > max_age_seconds:
        raise ValueError("Telegram session expired. Please reopen the Mini App.")
    if age < -300:
        raise ValueError("Telegram auth_date is invalid.")

    user_json = data_map.get("user")
    if user_json:
        try:
            data_map["user_obj"] = json.loads(user_json)
        except json.JSONDecodeError as exc:
            raise ValueError("Malformed user JSON inside initData.") from exc

    return data_map


def constant_time_equal(a: Optional[str], b: Optional[str]) -> bool:
    if not a or not b:
        return False
    return hmac.compare_digest(str(a), str(b))


def derive_webhook_secret(bot_token: str, configured_secret: str = "") -> str:
    cleaned = (configured_secret or "").strip()
    if cleaned and not cleaned.startswith("change-this"):
        return cleaned
    return hashlib.sha256(f"dlv2-webhook:{bot_token}".encode("utf-8")).hexdigest()[:48]


def derive_admin_secret(bot_token: str, configured_secret: str = "") -> str:
    """Derive a strong admin panel key when ADMIN_PANEL_SECRET is not explicitly set."""
    cleaned = (configured_secret or "").strip()
    if cleaned and not cleaned.startswith("change-this"):
        return cleaned
    return hashlib.sha256(f"dlv2-admin:{bot_token}".encode("utf-8")).hexdigest()[:40]


class RateLimiter:
    """In-memory per-IP sliding window rate limiter."""

    def __init__(self, max_requests: int = 120, window_seconds: int = 60) -> None:
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self._hits: dict[str, deque[float]] = defaultdict(deque)

    def allow(self, key: str) -> tuple[bool, int]:
        now = time.monotonic()
        cutoff = now - self.window_seconds
        bucket = self._hits[key]
        while bucket and bucket[0] < cutoff:
            bucket.popleft()
        if len(bucket) >= self.max_requests:
            return False, max(1, int(self.window_seconds - (now - bucket[0])))
        bucket.append(now)
        return True, 0
