"""Unit, statistical probability, keep-alive, and security tests for Daily Luck Vault v2."""

from __future__ import annotations

import hashlib
import hmac
import json
import sys
import time
import unittest
from pathlib import Path
from urllib.parse import urlencode

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from src.games import big_small, crash, mines, normalize_game, plinko, scratch, spin_wheel
from src.keepalive import KeepAliveService
from src.security import (
    RateLimiter,
    derive_admin_secret,
    derive_webhook_secret,
    parse_referral_code,
    verify_telegram_init_data,
)


def _signed_init_data(token: str, user_id: int, username: str) -> str:
    payload = {
        "auth_date": str(int(time.time())),
        "query_id": "AAHdF6IQAAAAAN0XohDhrOrc",
        "user": json.dumps({"id": user_id, "username": username}),
    }
    check = "\n".join(f"{k}={payload[k]}" for k in sorted(payload.keys()))
    secret = hmac.new(b"WebAppData", token.encode("utf-8"), hashlib.sha256).digest()
    payload["hash"] = hmac.new(secret, check.encode("utf-8"), hashlib.sha256).hexdigest()
    return urlencode(payload)


class TestGamesV2(unittest.TestCase):
    def test_big_small_honeymoon_and_streak_breaker(self):
        for _ in range(30):
            r = big_small.play_round("big", 20, consecutive_wins=0, turns_played=0)
            self.assertTrue(r["won"])
            self.assertIn(r["rolled_value"], range(8, 15))
        wins = sum(
            1 for _ in range(4000)
            if big_small.play_round("small", 10, consecutive_wins=2, turns_played=5)["won"]
        )
        self.assertAlmostEqual(wins / 4000, 0.35, delta=0.04)

    def test_mines_honeymoon_near_miss_rescue(self):
        for mines_c in range(1, 6):
            prev = 1.0
            for k in range(1, 7):
                m = mines.multiplier_for(mines_c, k)
                self.assertGreater(m, prev)
                prev = m

        for _ in range(25):
            st = mines.start_round(25, 5, turns_played=0)
            for idx in (0, 1, 2):
                st, ev = mines.reveal_tile(st, idx)
                self.assertEqual(ev["event"], "safe_tile")

        st = mines.start_round(50, 3, turns_played=4)
        safe = next(i for i in range(25) if i not in st["mine_positions"])
        st, _ = mines.reveal_tile(st, safe)
        saved_mult = st["current_multiplier"]
        bomb = st["mine_positions"][0]
        st, ev = mines.reveal_tile(st, bomb)
        self.assertEqual(ev["status"], "pending_rescue")
        self.assertIn(ev["near_miss_jackpot_tile"], mines.adjacent_tiles(bomb))
        st, rv = mines.apply_rescue(st)
        self.assertEqual(rv["event"], "bomb_defused")
        self.assertEqual(st["current_multiplier"], saved_mult)

    def test_crash_distribution_and_tip(self):
        trials = 5000
        i_cnt = n_cnt = m_cnt = 0
        for _ in range(trials):
            cp, tier = crash.generate_crash_point()
            if tier == "instant_bust":
                self.assertLess(cp, 1.20); i_cnt += 1
            elif tier == "normal":
                self.assertGreaterEqual(cp, 1.20); self.assertLessEqual(cp, 1.99); n_cnt += 1
            else:
                self.assertGreater(cp, 5.00); m_cnt += 1
        self.assertAlmostEqual(i_cnt / trials, 0.35, delta=0.04)
        self.assertAlmostEqual(n_cnt / trials, 0.50, delta=0.04)
        self.assertAlmostEqual(m_cnt / trials, 0.15, delta=0.03)
        self.assertEqual(crash.near_miss_tip(1.45), 1.40)

    def test_spin_wheel_odds(self):
        trials = 6000
        counts = {"small": 0, "medium": 0, "ad_spin": 0, "jackpot": 0}
        for _ in range(trials):
            r = spin_wheel.spin()
            self.assertIn(r["slice_index"], range(8))
            counts[r["tier"]] += 1
        self.assertAlmostEqual(counts["small"] / trials, 0.70, delta=0.035)
        self.assertAlmostEqual(counts["medium"] / trials, 0.20, delta=0.03)
        self.assertAlmostEqual(counts["ad_spin"] / trials, 0.08, delta=0.025)
        self.assertAlmostEqual(counts["jackpot"] / trials, 0.02, delta=0.015)

    def test_plinko_center_gravity_95_percent(self):
        trials = 5000
        center = 0
        for _ in range(trials):
            r = plinko.drop(20)
            self.assertEqual(len(r["path"]), plinko.ROWS)
            self.assertEqual(r["path"].count("R"), r["slot_index"])
            if r["slot_index"] in plinko.CENTER_SLOTS:
                center += 1
        self.assertAlmostEqual(center / trials, 0.95, delta=0.025)

    def test_game_normalizer(self):
        self.assertEqual(normalize_game("spin"), "spin_wheel")
        self.assertEqual(normalize_game("rocket"), "crash")
        self.assertEqual(normalize_game("scratch_card"), "scratch")
        self.assertIsNone(normalize_game("roulette"))

    def test_scratch_card_odds_and_structure(self):
        trials = 8000
        counts = {"common": 0, "uncommon": 0, "rare": 0, "epic": 0, "jackpot": 0}
        for _ in range(trials):
            r = scratch.scratch_card()
            self.assertEqual(r["game_name"], "scratch")
            self.assertEqual(len(r["symbols"]), 3)
            self.assertGreater(r["payout"], 0)
            counts[r["tier"]] += 1
        self.assertAlmostEqual(counts["common"] / trials, 0.60, delta=0.035)
        self.assertAlmostEqual(counts["uncommon"] / trials, 0.25, delta=0.03)
        self.assertAlmostEqual(counts["rare"] / trials, 0.10, delta=0.02)
        self.assertAlmostEqual(counts["epic"] / trials, 0.04, delta=0.015)
        self.assertAlmostEqual(counts["jackpot"] / trials, 0.01, delta=0.01)


class _DomAndConfigChecks(unittest.TestCase):
    def test_all_js_get_element_ids_exist_in_html(self):
        import re

        html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
        html_ids = set(re.findall(r'id="([^"]+)"', html))
        missing: list[tuple[str, str]] = []
        for js_file in sorted((ROOT / "frontend" / "js").glob("*.js")):
            if js_file.name == "admin.js":
                continue
            text = js_file.read_text(encoding="utf-8")
            for found_id in re.findall(r'getElementById\("([^"]+)"\)', text):
                if found_id not in html_ids:
                    missing.append((js_file.name, found_id))
        self.assertEqual(missing, [], f"Missing HTML IDs referenced in JS: {missing}")

        admin_html = (ROOT / "frontend" / "admin.html").read_text(encoding="utf-8")
        admin_ids = set(re.findall(r'id="([^"]+)"', admin_html))
        admin_js = (ROOT / "frontend" / "js" / "admin.js").read_text(encoding="utf-8")
        admin_missing = [i for i in re.findall(r'getElementById\("([^"]+)"\)', admin_js) if i not in admin_ids]
        self.assertEqual(admin_missing, [], f"Missing admin.html IDs referenced in admin.js: {admin_missing}")

    def test_config_defaults_match_v3_locked_spec(self):
        try:
            from src.config import Settings

            s = Settings(_env_file=None)
            self.assertEqual(s.ad_reward_coins, 12)
            self.assertEqual(s.daily_limit_big_small, 3)
            self.assertEqual(s.daily_limit_mines, 3)
            self.assertEqual(s.daily_limit_crash, 3)
            self.assertEqual(s.daily_limit_plinko, 3)
            self.assertEqual(s.daily_limit_spin_wheel, 4)
            self.assertEqual(s.daily_limit_scratch, 6)
            self.assertEqual(s.scratch_max_daily_ad_refills, 3)
            self.assertEqual(s.withdraw_min_vc, 25000)
            self.assertAlmostEqual(s.vc_to_usd_rate, 0.00002, places=8)
            self.assertAlmostEqual(s.withdraw_min_vc * s.vc_to_usd_rate, 0.50, places=6)
            self.assertEqual(s.withdraw_min_ads_watched, 125)
            self.assertEqual(s.withdraw_min_streak_days, 7)
            self.assertEqual(s.withdraw_min_verified_referrals, 2)
            self.assertEqual(s.referral_verify_min_ads, 20)
            self.assertEqual(s.ref_boost_bonus_vc, 300)
            self.assertEqual(s.ref_boost_cooldown_days, 2)
            self.assertEqual(s.daily_limits_map()["scratch_turns"], 6)
            self.assertEqual(s.daily_limits_map()["spin_wheel_turns"], 4)
            self.assertEqual(s.daily_limits_map()["plinko_turns"], 3)
        except ModuleNotFoundError:
            import ast

            tree = ast.parse((ROOT / "src" / "config.py").read_text(encoding="utf-8"))
            defaults = {}
            for node in ast.walk(tree):
                if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name) and isinstance(node.value, ast.Constant):
                    defaults[node.target.id] = node.value.value
            self.assertEqual(defaults["ad_reward_coins"], 12)
            self.assertEqual(defaults["daily_limit_big_small"], 3)
            self.assertEqual(defaults["daily_limit_mines"], 3)
            self.assertEqual(defaults["daily_limit_crash"], 3)
            self.assertEqual(defaults["daily_limit_plinko"], 3)
            self.assertEqual(defaults["daily_limit_spin_wheel"], 4)
            self.assertEqual(defaults["daily_limit_scratch"], 6)
            self.assertEqual(defaults["withdraw_min_vc"], 25000)
            self.assertAlmostEqual(defaults["vc_to_usd_rate"], 0.00002, places=8)
            self.assertEqual(defaults["withdraw_min_ads_watched"], 125)
            self.assertEqual(defaults["withdraw_min_streak_days"], 7)
            self.assertEqual(defaults["referral_verify_min_ads"], 20)
            self.assertEqual(defaults["ref_boost_bonus_vc"], 300)

    def test_ref_boost_alternate_day_logic(self):
        from datetime import datetime, timezone

        try:
            from src.config import Settings
            from src.services import evaluate_ref_boost_eligibility, is_ref_boost_active
        except ModuleNotFoundError:
            self.skipTest("pymongo/pydantic not installed in local test interpreter")
            return

        cfg = Settings(_env_file=None)
        d1 = datetime(2026, 12, 28, 10, 0, tzinfo=timezone.utc)
        d2 = datetime(2026, 12, 29, 10, 0, tzinfo=timezone.utc)
        d3 = datetime(2026, 12, 30, 10, 0, tzinfo=timezone.utc)

        # Day 1: triggers offer
        offer_d1 = evaluate_ref_boost_eligibility({}, cfg, d1)
        self.assertIsNotNone(offer_d1)
        self.assertEqual(offer_d1["active_date"], "2026-12-28")
        self.assertEqual(offer_d1["bonus_vc"], 300)
        self.assertFalse(offer_d1["used"])
        self.assertTrue(is_ref_boost_active({"ref_boost_offer": offer_d1}, d1))

        # Day 1 dismissed still stays active for Refer section!
        offer_d1_dis = dict(offer_d1, dismissed=True)
        self.assertTrue(is_ref_boost_active({"ref_boost_offer": offer_d1_dis}, d1))

        # Day 1 used becomes inactive
        offer_d1_used = dict(offer_d1, used=True)
        self.assertFalse(is_ref_boost_active({"ref_boost_offer": offer_d1_used}, d1))

        # Day 2: cooldown active (alternate day -> NOT offered)
        self.assertIsNone(evaluate_ref_boost_eligibility({"ref_boost_offer": offer_d1_used}, cfg, d2))

        # Day 3: eligible again!
        offer_d3 = evaluate_ref_boost_eligibility({"ref_boost_offer": offer_d1_used}, cfg, d3)
        self.assertIsNotNone(offer_d3)
        self.assertEqual(offer_d3["active_date"], "2026-12-30")
        self.assertFalse(offer_d3["used"])


class TestSecurityAndKeepAlive(unittest.TestCase):
    def test_init_data_hmac_and_tamper_block(self):
        tok = "987654:UNIT_TEST_TOKEN"
        raw = _signed_init_data(tok, 555666, "rahul")
        parsed = verify_telegram_init_data(raw, tok, max_age_seconds=3600)
        self.assertEqual(parsed["user_obj"]["id"], 555666)
        with self.assertRaises(ValueError):
            verify_telegram_init_data(raw + "x", tok, max_age_seconds=3600)

    def test_referrals_ratelimit_and_webhook_secret(self):
        self.assertEqual(parse_referral_code("ref_4242"), 4242)
        self.assertEqual(parse_referral_code("9911"), 9911)
        self.assertIsNone(parse_referral_code("bad"))

        rl = RateLimiter(max_requests=2, window_seconds=60)
        self.assertTrue(rl.allow("1.1.1.1")[0])
        self.assertTrue(rl.allow("1.1.1.1")[0])
        self.assertFalse(rl.allow("1.1.1.1")[0])

        s1 = derive_webhook_secret("tok1", "")
        s2 = derive_webhook_secret("tok1", "change-this-webhook-secret")
        self.assertEqual(s1, s2)
        self.assertEqual(derive_webhook_secret("tok1", "custom-secret"), "custom-secret")

        a1 = derive_admin_secret("tok1", "")
        self.assertNotEqual(a1, s1)
        self.assertEqual(derive_admin_secret("tok1", "my-admin-key"), "my-admin-key")

    def test_keepalive_snapshot_and_disabled_mode(self):
        ka = KeepAliveService(target_url="", interval_seconds=30, enabled=True)
        self.assertFalse(ka.enabled)
        self.assertEqual(ka.interval_seconds, 60)  # minimum safety clamp
        snap = ka.snapshot()
        self.assertIn("uptime_seconds", snap)
        self.assertEqual(snap["total_pings"], 0)

        ka2 = KeepAliveService(target_url="https://example.onrender.com/ping", interval_seconds=540, enabled=True)
        self.assertTrue(ka2.enabled)
        self.assertEqual(ka2.snapshot()["target_url"], "https://example.onrender.com/ping")


if __name__ == "__main__":
    unittest.main()
