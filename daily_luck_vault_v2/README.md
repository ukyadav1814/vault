# Daily Luck Vault v2 — Vault Noir & Neon Gold Edition

A complete, zero-budget, **Free-to-Play (F2P)** Telegram Mini App rebuilt from scratch as a single-service Python + MongoDB Atlas application with upgraded graphics, sound effects, confetti FX, owner-only Telegram admin commands, and a **3-layer 24/7 Keep-Alive setup**.

> **Free-to-Play Disclaimer:** No real-money deposits or wagering. Vault Coins (VC) are virtual points; optional micro-rewards are funded strictly by ad revenue and protected by Proof-of-Work checks and a central reward pool cap.

---

## Architecture (`app.py` Single Service)

```text
daily_luck_vault_v2/
├── app.py                        # Unified Render entrypoint (API + UI + Bot + Keep-Alive)
├── requirements.txt              # Clean production deps
├── render.yaml                   # One-click Render Free Web Service Blueprint
├── .python-version               # 3.11.11
├── .env.example                  # All environment variables documented
├── .github/workflows/keepalive.yml  # Optional free external cron ping (every 10 min)
├── src/
│   ├── config.py                 # Pydantic Settings (.env + Render auto-detection)
│   ├── db.py                     # Motor MongoDB Atlas client, indexes & serializers
│   ├── security.py               # Telegram initData HMAC-SHA256, rate limit, webhook token
│   ├── keepalive.py              # Async self-ping auto-awake service (every 9 min)
│   ├── bot.py                    # aiogram 3.x (Webhook/Polling + /admin, /pending, /approve, /reject)
│   ├── api.py                    # FastAPI server, /health, /ping, routes & static hosting
│   ├── services.py               # Users, Daily Streak, Verification Lock, Ads, PoW Cashouts
│   └── games/                    # Server-authoritative engines (Big/Small, Mines, Crash, Spin, Plinko)
├── frontend/                     # Vault Noir & Neon Gold TMA (HTML5 / CSS3 / Canvas JS)
│   ├── index.html
│   ├── css/vault.css
│   └── js/{core,games,app}.js
└── tests/test_v2.py              # Unit, probability & security test suite
```

---

## 24/7 $0 Keep-Alive Strategy (3 Layers)

Be aware of an important free-tier fact: if a sleeping Render container freezes, no internal Python timer can wake it by itself, and some hosts ignore loopback/self-pings when measuring idle time. That is why v2 uses **3 layers together**:

1. **Layer 1 — Telegram Webhook Mode (`BOT_MODE=auto`)**
   On Render, `src/api.py` automatically registers `/api/telegram/webhook` using `RENDER_EXTERNAL_URL`. Incoming Telegram updates (`/start`, buttons, `/stats`) **wake Render automatically** even after sleep.
2. **Layer 2 — Built-in Backend Keep-Alive (`src/keepalive.py`)**
   While awake, a background `asyncio` task pings `GET /ping` every `540s` (9 minutes, with ±15s jitter) and exposes live stats at `GET /health`.
3. **Layer 3 — Free External Pinger (Pick ONE — takes 2 min)**
   - **Option A — UptimeRobot (Recommended):** Free account → Add Monitor (`HTTP(s)`) → `https://<your-service>.onrender.com/ping` → Interval: **5 minutes**.
   - **Option B — cron-job.org:** Free account → Create Cronjob → `GET https://<your-service>.onrender.com/ping` → Every **10 minutes**.
   - **Option C — Included GitHub Actions:** Add repo variable `APP_URL = https://<your-service>.onrender.com` under *Settings → Secrets and variables → Actions → Variables*; `.github/workflows/keepalive.yml` runs every 10 minutes automatically.

---

## Structured 24/7 Deployment Path (\$0 Budget)

### Step 1 — MongoDB Atlas (Free `M0`)
1. Create a free cluster at mongodb.com/atlas (`M0 Sandbox`).
2. Database Access → create a DB user & password.
3. Network Access → allow `0.0.0.0/0`.
4. Copy the connection URI (`mongodb+srv://...`).

### Step 2 — Telegram Bot (`@BotFather`)
1. Send `/newbot` → copy `BOT_TOKEN` and `BOT_USERNAME`.
2. Send a message to `@userinfobot` → copy your numeric Telegram ID for `ADMIN_TELEGRAM_ID`.

### Step 3 — Push Flat-Root Files to GitHub
Extract `daily_luck_vault_v2.zip` and push **its contents directly** into the **root** of a GitHub repo (`app.py`, `requirements.txt`, `src/`, `frontend/` at top level).

### Step 4 — Deploy on Render (Free Web Service)
- **Build Command:** `pip install -r requirements.txt`
- **Start Command:** `uvicorn app:app --host 0.0.0.0 --port $PORT`
- **Health Check Path:** `/health`
- **Environment Variables:**
  - `MONGODB_URI`, `BOT_TOKEN`, `BOT_USERNAME`, `ADMIN_TELEGRAM_ID`
  - `WEBAPP_URL` = `https://<your-service>.onrender.com`
  - `DEV_MODE` = `false`
  - `ALLOW_MOCK_AUTH` = `false`
  - `VERIFY_TELEGRAM_INIT_DATA` = `true`
  - `BOT_MODE` = `auto`
  - `KEEPALIVE_ENABLED` = `true`
  - `KEEPALIVE_INTERVAL_SECONDS` = `540`
  - *(Optional when Adsgram is ready)* `ADSGRAM_BLOCK_ID`, `ADSGRAM_S2S_SECRET`, `REQUIRE_S2S_ADS=true`

### Step 5 — Connect Mini App & External Pinger
1. Verify `https://<your-service>.onrender.com/health` returns `"status": "awake"` and `"bot_mode": "webhook"`.
2. In `@BotFather` → `/newapp` (or Bot Settings → Menu Button) → paste `https://<your-service>.onrender.com`.
3. Add `https://<your-service>.onrender.com/ping` to **UptimeRobot** (every 5 min) so your bot stays warm 24/7 even when you are offline.
4. Send `/admin` to your bot from your owner Telegram account to inspect users, reward pool, and pending cashouts (`/pending`, `/approve <id>`, `/reject <id>`).

---

## Local Development

```bash
python -m venv .venv
.venv\Scripts\Activate.ps1   # Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env         # Set MONGODB_URI (keep DEV_MODE=true locally)
uvicorn app:app --host 127.0.0.1 --port 8000 --reload
```
Open `http://127.0.0.1:8000/` (runs in Local Demo Mode with full games, audio SFX, confetti FX, and simulated ad modal).

## Tests

```bash
python -m unittest discover -s tests -v
```
