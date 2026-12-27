/* ============================================================================
   Daily Luck Vault v2 — Core Bridge (Telegram SDK, API, Audio FX, Particles)
   ============================================================================ */

(function () {
  const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
  const params = new URLSearchParams(window.location.search);
  const API_BASE = (window.DLV_API_BASE_URL || params.get("api") || "").replace(/\/+$/, "");

  function resolveContext() {
    if (tg) {
      try {
        tg.ready();
        tg.expand();
        if (typeof tg.setHeaderColor === "function") tg.setHeaderColor("#060912");
        if (typeof tg.setBackgroundColor === "function") tg.setBackgroundColor("#04060c");
      } catch (_e) {}
    }
    const u = tg && tg.initDataUnsafe && tg.initDataUnsafe.user ? tg.initDataUnsafe.user : null;
    const ref =
      (tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param) ||
      params.get("ref") ||
      params.get("tgWebAppStartParam") ||
      null;

    if (u && u.id) {
      return {
        isTelegram: true,
        userId: Number(u.id),
        username: u.username || u.first_name || `player_${u.id}`,
        initData: tg.initData || "",
        referredBy: ref,
      };
    }

    let demoId = Number(params.get("user_id") || localStorage.getItem("dlv2_demo_id") || 0);
    if (!demoId || Number.isNaN(demoId)) {
      demoId = 999000222;
      localStorage.setItem("dlv2_demo_id", String(demoId));
    }
    return {
      isTelegram: false,
      userId: demoId,
      username: params.get("username") || `demo_${demoId}`,
      initData: "",
      referredBy: ref,
    };
  }

  const ctx = resolveContext();

  async function apiReq(path, opts = {}) {
    const headers = Object.assign({ "Content-Type": "application/json" }, opts.headers || {});
    if (ctx.initData) headers["X-Telegram-Init-Data"] = ctx.initData;
    const res = await fetch(`${API_BASE}${path}`, { ...opts, headers });
    let body = {};
    try { body = await res.json(); } catch (_e) {}
    if (!res.ok) {
      const err = new Error(body.detail || body.message || `Error ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return body;
  }

  const api = {
    config: () => apiReq("/api/config/public"),
    register: (userId, username, referredBy) =>
      apiReq("/api/register", { method: "POST", body: JSON.stringify({ user_id: userId, username, referred_by: referredBy || null }) }),
    getUser: (uid) => apiReq(`/api/user/${uid}`),
    history: (uid, limit = 10) => apiReq(`/api/history/${uid}?limit=${limit}`),
    claimStreak: (uid) => apiReq("/api/claim_streak", { method: "POST", body: JSON.stringify({ user_id: uid }) }),
    play: (game, payload) => apiReq(`/api/play/${game}`, { method: "POST", body: JSON.stringify(payload) }),
    adIntent: (uid, rewardType, targetGame = null) =>
      apiReq("/api/ads/intent", {
        method: "POST",
        body: JSON.stringify({ user_id: uid, reward_type: rewardType, target_game: targetGame }),
      }),
    watchAd: (uid, rewardType, targetGame = null, adTxId = null) =>
      apiReq("/api/watch_ad", {
        method: "POST",
        body: JSON.stringify({ user_id: uid, reward_type: rewardType, target_game: targetGame, ad_tx_id: adTxId }),
      }),
    pool: () => apiReq("/api/reward_pool"),
    referrals: (uid) => apiReq(`/api/referrals/${uid}`),
    eligibility: (uid) => apiReq(`/api/withdraw/eligibility/${uid}`),
    myWithdrawals: (uid) => apiReq(`/api/withdrawals/${uid}`),
    withdraw: (uid, tonWallet, vcAmount = null) =>
      apiReq("/api/withdraw", { method: "POST", body: JSON.stringify({ user_id: uid, ton_wallet: tonWallet, vc_amount: vcAmount }) }),
  };

  // --- Web Audio Synth SFX ---
  let audioCtx = null;
  let soundOn = localStorage.getItem("dlv2_sound") !== "off";

  function ac() {
    if (!soundOn) return null;
    if (!audioCtx) {
      const C = window.AudioContext || window.webkitAudioContext;
      if (C) audioCtx = new C();
    }
    if (audioCtx && audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
    return audioCtx;
  }

  function tone(freq, dur, type = "sine", vol = 0.05) {
    const a = ac();
    if (!a) return;
    try {
      const o = a.createOscillator();
      const g = a.createGain();
      o.type = type;
      o.frequency.setValueAtTime(freq, a.currentTime);
      g.gain.setValueAtTime(vol, a.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + dur);
      o.connect(g); g.connect(a.destination);
      o.start(); o.stop(a.currentTime + dur);
    } catch (_e) {}
  }

  const sfx = {
    click: () => tone(620, 0.045, "triangle", 0.035),
    tick: () => tone(940, 0.025, "square", 0.018),
    peg: () => tone(520 + Math.random() * 260, 0.04, "sine", 0.03),
    scratch: () => tone(1200 + Math.random() * 450, 0.025, "triangle", 0.014),
    coin: () => { tone(880, 0.08, "sine", 0.05); setTimeout(() => tone(1320, 0.12, "sine", 0.045), 55); },
    win: () => [523, 659, 784, 1046].forEach((f, i) => setTimeout(() => tone(f, 0.13, "triangle", 0.055), i * 65)),
    jackpot: () => [523, 659, 784, 1046, 1318, 1568].forEach((f, i) => setTimeout(() => tone(f, 0.18, "triangle", 0.065), i * 70)),
    boom: () => { tone(135, 0.28, "sawtooth", 0.075); setTimeout(() => tone(78, 0.3, "square", 0.05), 60); },
    isOn: () => soundOn,
    toggle: () => {
      soundOn = !soundOn;
      localStorage.setItem("dlv2_sound", soundOn ? "on" : "off");
      return soundOn;
    },
  };

  function haptic(kind = "light") {
    if (!tg || !tg.HapticFeedback) return;
    try {
      if (["success", "error", "warning"].includes(kind)) tg.HapticFeedback.notificationOccurred(kind);
      else tg.HapticFeedback.impactOccurred(kind);
    } catch (_e) {}
  }

  function toast(msg, kind = "info", ms = 3200) {
    const box = document.getElementById("toasts");
    if (!box) return;
    const el = document.createElement("div");
    el.className = `toast ${kind}`;
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transform = "translateY(-8px)";
      el.style.transition = "all 0.2s ease";
      setTimeout(() => el.remove(), 220);
    }, ms);
  }

  function fmt(n) {
    return Number(n || 0).toLocaleString("en-US");
  }

  // --- Ambient Gold-Dust Nebula Canvas ---
  function startAmbient() {
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const c = document.getElementById("ambientCanvas");
    if (!c) return;
    const ctx2 = c.getContext("2d");
    const resize = () => { c.width = window.innerWidth; c.height = window.innerHeight; };
    resize();
    window.addEventListener("resize", resize);

    const motes = Array.from({ length: 28 }, () => ({
      x: Math.random() * c.width,
      y: Math.random() * c.height,
      r: 1 + Math.random() * 2.1,
      vx: (Math.random() - 0.5) * 0.25,
      vy: -0.15 - Math.random() * 0.3,
      a: 0.2 + Math.random() * 0.5,
      hue: Math.random() > 0.25 ? "246,183,60" : "139,92,246",
    }));

    const loop = () => {
      ctx2.clearRect(0, 0, c.width, c.height);
      for (const m of motes) {
        m.x += m.vx;
        m.y += m.vy;
        if (m.y < -10) { m.y = c.height + 10; m.x = Math.random() * c.width; }
        if (m.x < -10) m.x = c.width + 10;
        if (m.x > c.width + 10) m.x = -10;
        ctx2.beginPath();
        ctx2.arc(m.x, m.y, m.r, 0, Math.PI * 2);
        ctx2.fillStyle = `rgba(${m.hue},${m.a})`;
        ctx2.fill();
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  // --- Confetti & Particle Burst FX ---
  const fxParticles = [];
  let fxRunning = false;

  function burstConfetti(count = 46) {
    const c = document.getElementById("fxCanvas");
    if (!c) return;
    c.width = window.innerWidth;
    c.height = window.innerHeight;
    const colors = ["#ffe399", "#f6b73c", "#10b981", "#22d3ee", "#c4b5fd", "#ffffff"];
    const originX = c.width / 2;
    const originY = c.height * 0.36;

    for (let i = 0; i < count; i++) {
      const ang = -Math.PI / 2 + (Math.random() - 0.5) * 2.2;
      const spd = 4 + Math.random() * 9;
      fxParticles.push({
        x: originX,
        y: originY,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 2,
        w: 5 + Math.random() * 5,
        h: 4 + Math.random() * 6,
        rot: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 0.25,
        color: colors[Math.floor(Math.random() * colors.length)],
        life: 70 + Math.random() * 45,
      });
    }
    if (!fxRunning) {
      fxRunning = true;
      const ctx2 = c.getContext("2d");
      const step = () => {
        ctx2.clearRect(0, 0, c.width, c.height);
        for (let i = fxParticles.length - 1; i >= 0; i--) {
          const p = fxParticles[i];
          p.x += p.vx;
          p.y += p.vy;
          p.vy += 0.22;
          p.rot += p.vr;
          p.life -= 1;
          ctx2.save();
          ctx2.translate(p.x, p.y);
          ctx2.rotate(p.rot);
          ctx2.globalAlpha = Math.max(0, Math.min(1, p.life / 40));
          ctx2.fillStyle = p.color;
          ctx2.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
          ctx2.restore();
          if (p.life <= 0) fxParticles.splice(i, 1);
        }
        if (fxParticles.length > 0) requestAnimationFrame(step);
        else fxRunning = false;
      };
      requestAnimationFrame(step);
    }
  }

  function showTab(name) {
    document.querySelectorAll(".pane").forEach((el) => el.classList.toggle("active", el.dataset.pane === name));
    document.querySelectorAll(".dock-btn").forEach((btn) => btn.classList.toggle("active", btn.dataset.tab === name));
    window.scrollTo({ top: 0, behavior: "smooth" });
    document.dispatchEvent(new CustomEvent("dlv:tab", { detail: name }));
  }

  function showGame(key) {
    document.querySelectorAll(".sw-btn").forEach((btn) => btn.classList.toggle("active", btn.dataset.gameSwitch === key));
    document.querySelectorAll(".g-view").forEach((v) => v.classList.toggle("active", v.id === `g-${key}`));
  }

  startAmbient();
  window.DLV = { tg, ctx, api, sfx, haptic, toast, fmt, burstConfetti, showTab, showGame };
})();
