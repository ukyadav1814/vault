/* ============================================================================
   Daily Luck Vault v3 — Core Bridge (Telegram SDK, API, Pro Audio FX, HiDPI)
   Fixed: Telegram/iOS WebView AudioContext gesture unlock, filtered noise
   scratch SFX, rising marimba Plinko pegs, HiDPI canvas helper & countdowns.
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
        if (typeof tg.setHeaderColor === "function") tg.setHeaderColor("#050814");
        if (typeof tg.setBackgroundColor === "function") tg.setBackgroundColor("#03050b");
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
      apiReq("/api/register", {
        method: "POST",
        body: JSON.stringify({ user_id: userId, username, referred_by: referredBy || null }),
      }),
    getUser: (uid) => apiReq(`/api/user/${uid}`),
    history: (uid, limit = 10) => apiReq(`/api/history/${uid}?limit=${limit}`),
    claimStreak: (uid) => apiReq("/api/claim_streak", { method: "POST", body: JSON.stringify({ user_id: uid }) }),
    dismissRefBoost: (uid) => apiReq("/api/ref_boost/dismiss", { method: "POST", body: JSON.stringify({ user_id: uid }) }),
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

  // --- Pro Web Audio Synth SFX (Mobile/Telegram WebView Unlock Guaranteed) ---
  let audioCtx = null;
  let noiseBuf = null;
  let audioUnlocked = false;
  let soundOn = localStorage.getItem("dlv2_sound") !== "off";

  function ensureAudioCtx() {
    if (!audioCtx) {
      const C = window.AudioContext || window.webkitAudioContext;
      if (!C) return null;
      try { audioCtx = new C(); } catch (_e) { return null; }
    }
    return audioCtx;
  }

  function unlockAudio() {
    const a = ensureAudioCtx();
    if (!a) return;
    try {
      if (a.state === "suspended") a.resume().catch(() => {});
      if (!audioUnlocked) {
        // Play a 1-sample silent buffer to unlock iOS/Android WebView audio output
        const buf = a.createBuffer(1, 1, a.sampleRate || 44100);
        const src = a.createBufferSource();
        src.buffer = buf;
        src.connect(a.destination);
        src.start(0);
        audioUnlocked = true;
      }
      if (!noiseBuf) {
        const len = Math.floor((a.sampleRate || 44100) * 0.14);
        noiseBuf = a.createBuffer(1, len, a.sampleRate || 44100);
        const data = noiseBuf.getChannelData(0);
        for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      }
    } catch (_e) {}
  }

  // Unlock automatically on first user gesture anywhere in the app
  ["pointerdown", "touchstart", "click", "keydown"].forEach((ev) =>
    document.addEventListener(ev, unlockAudio, { passive: true, capture: true })
  );

  function ac() {
    if (!soundOn) return null;
    const a = ensureAudioCtx();
    if (!a) return null;
    if (a.state === "suspended") a.resume().catch(() => {});
    return a;
  }

  function tone(freq, dur, type = "sine", vol = 0.06, endFreq = null, delay = 0) {
    const a = ac();
    if (!a) return;
    try {
      const t0 = a.currentTime + delay;
      const o = a.createOscillator();
      const g = a.createGain();
      o.type = type;
      o.frequency.setValueAtTime(Math.max(40, freq), t0);
      if (endFreq !== null) o.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), t0 + dur);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(vol, t0 + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(g);
      g.connect(a.destination);
      o.start(t0);
      o.stop(t0 + dur + 0.02);
    } catch (_e) {}
  }

  function scratchNoise() {
    const a = ac();
    if (!a || !noiseBuf) return;
    try {
      const src = a.createBufferSource();
      src.buffer = noiseBuf;
      const filter = a.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.setValueAtTime(2200 + Math.random() * 1400, a.currentTime);
      filter.Q.setValueAtTime(1.8, a.currentTime);
      const g = a.createGain();
      g.gain.setValueAtTime(0.032, a.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + 0.065);
      src.connect(filter);
      filter.connect(g);
      g.connect(a.destination);
      src.start(a.currentTime, 0, 0.07);
    } catch (_e) {}
  }

  const sfx = {
    unlock: unlockAudio,
    click: () => tone(680, 0.045, "triangle", 0.045, 520),
    chip: () => tone(920, 0.04, "sine", 0.04, 1180),
    tick: () => tone(1040, 0.026, "triangle", 0.038, 660),
    dice: () => tone(310 + Math.random() * 220, 0.042, "square", 0.022, 180),
    peg: (row = 0) => {
      const scale = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66, 1318.51];
      const f = scale[Math.min(scale.length - 1, Math.max(0, row))] || 660;
      tone(f, 0.09, "triangle", 0.055, f * 1.03);
    },
    scratch: scratchNoise,
    rocket: () => {
      tone(160, 0.28, "sawtooth", 0.04, 420);
      tone(240, 0.26, "triangle", 0.035, 540, 0.04);
    },
    coin: () => {
      tone(987.77, 0.09, "sine", 0.06, 987.77, 0);
      tone(1318.51, 0.16, "sine", 0.06, 1318.51, 0.065);
    },
    win: () => {
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(f, 0.18, "triangle", 0.065, null, i * 0.065));
    },
    jackpot: () => {
      [523.25, 659.25, 783.99, 1046.5, 1318.51, 1567.98].forEach((f, i) => tone(f, 0.24, "triangle", 0.075, null, i * 0.07));
      tone(2093, 0.35, "sine", 0.05, 2093, 0.44);
    },
    offer: () => {
      [783.99, 987.77, 1174.66, 1567.98].forEach((f, i) => tone(f, 0.22, "sine", 0.06, null, i * 0.075));
    },
    lose: () => {
      tone(310, 0.14, "triangle", 0.05, 220, 0);
      tone(210, 0.22, "sine", 0.045, 150, 0.11);
    },
    boom: () => {
      tone(160, 0.26, "sawtooth", 0.075, 58, 0);
      tone(96, 0.32, "square", 0.05, 42, 0.05);
    },
    isOn: () => soundOn,
    toggle: () => {
      soundOn = !soundOn;
      localStorage.setItem("dlv2_sound", soundOn ? "on" : "off");
      if (soundOn) { unlockAudio(); tone(880, 0.08, "sine", 0.05, 1174); }
      return soundOn;
    },
  };

  function fitCanvas(canvas, logicalW, logicalH) {
    if (!canvas) return null;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.round(logicalW * dpr);
    const targetH = Math.round(logicalH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const c = canvas.getContext("2d");
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    return c;
  }

  function formatCountdown(isoString) {
    if (!isoString) return "00:00:00";
    const diffMs = Math.max(0, Date.parse(isoString) - Date.now());
    const totalS = Math.floor(diffMs / 1000);
    const h = Math.floor(totalS / 3600);
    const m = Math.floor((totalS % 3600) / 60);
    const s = totalS % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(h)}:${pad(m)}:${pad(s)}`;
  }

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

    const motes = Array.from({ length: 30 }, () => ({
      x: Math.random() * c.width,
      y: Math.random() * c.height,
      r: 0.9 + Math.random() * 2.0,
      vx: (Math.random() - 0.5) * 0.2,
      vy: -0.14 - Math.random() * 0.28,
      a: 0.16 + Math.random() * 0.45,
      hue: Math.random() > 0.3 ? "246,183,60" : Math.random() > 0.5 ? "16,185,129" : "139,92,246",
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
    const colors = ["#fff1b8", "#f6b73c", "#10b981", "#22d3ee", "#c4b5fd", "#ffffff"];
    const originX = c.width / 2;
    const originY = c.height * 0.36;

    for (let i = 0; i < count; i++) {
      const ang = -Math.PI / 2 + (Math.random() - 0.5) * 2.25;
      const spd = 4.2 + Math.random() * 9.5;
      fxParticles.push({
        x: originX,
        y: originY,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 2.2,
        w: 5 + Math.random() * 5,
        h: 4 + Math.random() * 6,
        rot: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 0.25,
        color: colors[Math.floor(Math.random() * colors.length)],
        life: 72 + Math.random() * 44,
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
    document.dispatchEvent(new CustomEvent("dlv:game", { detail: key }));
  }

  startAmbient();
  window.DLV = { tg, ctx, api, sfx, haptic, toast, fmt, fitCanvas, formatCountdown, burstConfetti, showTab, showGame };
})();
