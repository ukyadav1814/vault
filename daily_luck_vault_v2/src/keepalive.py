"""Built-in async Keep-Alive / Auto-Awake heartbeat service.

Note: On free PaaS tiers (like Render), an internal self-ping helps prevent
inactivity while the container is active, AND Telegram webhooks wake the app on
incoming bot traffic. For rock-solid 24/7 uptime even if a host restarts or
filters loopback requests, pair this with an external monitor (UptimeRobot,
cron-job.org, or the included `.github/workflows/keepalive.yml`).
"""

from __future__ import annotations

import asyncio
import logging
import random
import time
from datetime import datetime, timezone
from typing import Any, Optional

logger = logging.getLogger("dlv.keepalive")


class KeepAliveService:
    """Runs a resilient background heartbeat loop with jitter and telemetry."""

    def __init__(self, target_url: str, interval_seconds: int = 540, enabled: bool = True) -> None:
        self.target_url = target_url.strip()
        self.interval_seconds = max(60, int(interval_seconds))
        self.enabled = bool(enabled and self.target_url)
        self.started_at = time.monotonic()
        self.total_pings = 0
        self.failed_pings = 0
        self.last_ping_at: Optional[str] = None
        self.last_status: Optional[int] = None
        self._task: Optional[asyncio.Task] = None
        self._stop_event = asyncio.Event()

    def start(self) -> None:
        if not self.enabled:
            logger.info("Keep-alive self-ping disabled (no public HTTPS URL or KEEPALIVE_ENABLED=false).")
            return
        if self._task is not None and not self._task.done():
            return
        self._stop_event.clear()
        self._task = asyncio.create_task(self._loop(), name="dlv-keepalive")
        logger.info(
            "Keep-alive started -> %s every %ss (with slight jitter).",
            self.target_url,
            self.interval_seconds,
        )

    async def stop(self) -> None:
        self._stop_event.set()
        if self._task is not None and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        self._task = None

    async def _ping_once(self) -> None:
        import aiohttp

        timeout = aiohttp.ClientTimeout(total=15)
        try:
            async with aiohttp.ClientSession(timeout=timeout) as session:
                async with session.get(self.target_url, headers={"User-Agent": "DLV-KeepAlive/2.0"}) as resp:
                    self.total_pings += 1
                    self.last_status = resp.status
                    self.last_ping_at = datetime.now(timezone.utc).isoformat()
                    if resp.status >= 400:
                        self.failed_pings += 1
                        logger.warning("Keep-alive ping returned HTTP %s", resp.status)
                    else:
                        logger.debug("Keep-alive ping OK (%s)", resp.status)
        except Exception as exc:
            self.total_pings += 1
            self.failed_pings += 1
            self.last_status = None
            self.last_ping_at = datetime.now(timezone.utc).isoformat()
            logger.warning("Keep-alive ping failed: %s", exc)

    async def _loop(self) -> None:
        # Wait briefly so uvicorn finishes binding the socket before first ping
        try:
            await asyncio.wait_for(self._stop_event.wait(), timeout=20.0)
            return
        except asyncio.TimeoutError:
            pass

        while not self._stop_event.is_set():
            await self._ping_once()
            jitter = random.uniform(-15.0, 15.0)
            sleep_for = max(60.0, self.interval_seconds + jitter)
            try:
                await asyncio.wait_for(self._stop_event.wait(), timeout=sleep_for)
            except asyncio.TimeoutError:
                continue

    def snapshot(self) -> dict[str, Any]:
        return {
            "enabled": self.enabled,
            "target_url": self.target_url or None,
            "interval_seconds": self.interval_seconds,
            "uptime_seconds": round(time.monotonic() - self.started_at, 1),
            "total_pings": self.total_pings,
            "failed_pings": self.failed_pings,
            "last_ping_at": self.last_ping_at,
            "last_status": self.last_status,
        }
