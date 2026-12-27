"""Daily Luck Vault v2 — Unified Single-Service Entrypoint.

Runs FastAPI REST API + Telegram Mini App UI + embedded aiogram 3.x Bot
+ Auto-Awake Keep-Alive task in one process for zero-budget 24/7 hosting.

Render Start Command:
    uvicorn app:app --host 0.0.0.0 --port $PORT
"""

from src.api import app  # noqa: F401

if __name__ == "__main__":
    import os
    import uvicorn

    uvicorn.run(
        "app:app",
        host=os.getenv("HOST", "0.0.0.0"),
        port=int(os.getenv("PORT", "8000")),
    )
