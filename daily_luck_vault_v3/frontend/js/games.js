/* ============================================================================
   Daily Luck Vault v3 — HiDPI Interactive Game Engines (All 6 Games Fixed)
   - Plinko: complete HiDPI pyramid rebuild, brass rails, parabolic peg-clearing
     arcs, rising marimba SFX, ripple pruning, pocket shockwaves & safe validation
   - Crash: clock-skew-proof resume via server tick, ignition SFX & double-tap lock
   - Mines: smooth idle 1-tap start+reveal, balance checks, crisp jackpot box
   - Scratch: silky continuous foil brush stroke + real noise SFX + instant sync
   - Big/Small & Spin Wheel: HiDPI polish, rattle/flapper SFX & balance guards
   ============================================================================ */

(function () {
  const { api, sfx, haptic, toast, fmt, fitCanvas, burstConfetti } = window.DLV;

  const PLINKO_W = 400;
  const PLINKO_H = 344;
  const PLINKO_SLOTS = [10, 5, 2, 0.5, 0.2, 0.5, 2, 5, 10];
  const CRASH_W = 420;
  const CRASH_H = 250;
  const SPIN_SIZE = 320;
  const SCRATCH_W = 340;
  const SCRATCH_H = 172;

  const WHEEL = [
    { label: "+5 VC", c1: "#1f293d", c2: "#0d1323", txt: "#f8fafc" },
    { label: "+25 VC", c1: "#6366f1", c2: "#312e81", txt: "#eef2ff" },
    { label: "+5 VC", c1: "#1f293d", c2: "#0d1323", txt: "#f8fafc" },
    { label: "AD SPIN", c1: "#14b8a6", c2: "#0f766e", txt: "#ecfeff" },
    { label: "+5 VC", c1: "#1f293d", c2: "#0d1323", txt: "#f8fafc" },
    { label: "+25 VC", c1: "#6366f1", c2: "#312e81", txt: "#eef2ff" },
    { label: "+5 VC", c1: "#1f293d", c2: "#0d1323", txt: "#f8fafc" },
    { label: "1000 VC", c1: "#f59e0b", c2: "#92400e", txt: "#fffbeb" },
  ];

  let bsSide = "small", bsBusy = false;
  let minesBusy = false, minesPost = null, minesLastSig = "";
  let crashBusy = false, crashRound = null, crashRaf = null, crashPoll = null;
  let crashMult = 1.0, crashPts = [], crashStartPerf = 0, crashElapsedOffset = 0, crashResuming = false;
  const crashStars = Array.from({ length: 48 }, () => ({
    x: Math.random() * CRASH_W,
    y: Math.random() * CRASH_H,
    r: 0.6 + Math.random() * 1.5,
    s: 0.35 + Math.random() * 1.15,
  }));
  let spinBusy = false, wheelAng = 0, ledPhase = 0;
  let plinkoBusy = false, plinkoHist = [], plinkoFlash = -1, plinkoFlashAt = 0, pegGlow = {};
  let scratchBusy = false, scratchActive = null, scratchDrawing = false, scratchRevealed = false;
  let scratchMoves = 0, scratchPrev = null;

  const getUser = () => (window.DLV_STATE ? window.DLV_STATE.user : null);
  const getCfg = () => (window.DLV_STATE && window.DLV_STATE.cfg ? window.DLV_STATE.cfg : {});
  const setUser = (u) => window.DLV_APP && window.DLV_APP.setUser(u);
  const refreshMeta = () => window.DLV_APP && window.DLV_APP.refreshSecondary();

  function readBet(id) {
    const cfg = getCfg();
    const minBet = Number(cfg.min_bet_vc || 10);
    const maxBet = Number(cfg.max_bet_vc || 100);
    const input = document.getElementById(id);
    const raw = input ? String(input.value).trim() : "";
    const parsed = Number(raw);
    const val = Math.round(parsed);
    if (!raw || Number.isNaN(parsed) || val < minBet || val > maxBet) {
      toast(`Bet must be between ${minBet} and ${maxBet} VC.`, "err");
      if (input) {
        input.focus();
        input.classList.remove("input-shake");
        void input.offsetWidth;
        input.classList.add("input-shake");
      }
      sfx.lose();
      return null;
    }
    if (input && String(val) !== raw) input.value = String(val);
    const u = getUser();
    if (u && Number(u.coins_balance || 0) < val) {
      toast(`Not enough VC (${fmt(u.coins_balance)} left). Lower your bet or watch an ad!`, "err");
      sfx.lose();
      return null;
    }
    return val;
  }

  function calcMineMult(minesCount, safeClicks) {
    if (safeClicks <= 0) return 1.0;
    let fair = 1.0;
    for (let i = 0; i < safeClicks; i++) {
      fair *= (25 - i) / (25 - minesCount - i);
    }
    return Math.round(Math.max(1.01, 1.0 + (fair - 1.0) * 0.92) * 100) / 100;
  }

  function verToast(ev) {
    if (ev && ev.referrer_rewarded) {
      toast(`Verified! Your referrer unlocked +${fmt(ev.bonus_vc || 500)} VC bonus.`, "ok", 4400);
    }
  }

  // ------------------------------------------------------------------
  // 1. BIG / SMALL (1–14 glowing die strip)
  // ------------------------------------------------------------------
  function buildNumberStrip(hit = null) {
    const el = document.getElementById("bsNumberStrip");
    if (!el) return;
    el.innerHTML = Array.from({ length: 14 }, (_, i) => {
      const n = i + 1;
      const cls = `num-cell ${n <= 7 ? "small-zone" : "big-zone"} ${hit === n ? "hit" : ""}`;
      return `<div class="${cls}">${n}</div>`;
    }).join("");
  }

  function initBigSmall() {
    buildNumberStrip();
    document.querySelectorAll("[data-bs-side]").forEach((btn) => {
      btn.addEventListener("click", () => {
        sfx.chip();
        haptic("light");
        bsSide = btn.dataset.bsSide;
        document.querySelectorAll("[data-bs-side]").forEach((b) =>
          b.classList.toggle("active", b.dataset.bsSide === bsSide)
        );
      });
    });

    document.getElementById("bsRollBtn").addEventListener("click", async () => {
      if (bsBusy) return;
      const u = getUser();
      if (!u) return;
      if (Number((u.game_limits || {}).big_small_turns || 0) <= 0) {
        toast("No turns left — watch an ad below to refill!", "info");
        return;
      }
      const bet = readBet("bsBet");
      if (!bet) return;

      bsBusy = true;
      const die = document.getElementById("bsDie");
      const aura = document.getElementById("bsAura");
      const msg = document.getElementById("bsMsg");
      const btn = document.getElementById("bsRollBtn");
      btn.disabled = true;
      aura.className = "die-aura";
      die.classList.add("rolling");
      msg.textContent = "Rolling the Vault Die…";
      sfx.click();
      const tick = setInterval(() => {
        die.textContent = String(1 + Math.floor(Math.random() * 14));
        sfx.dice();
      }, 75);

      try {
        const res = await api.play("big_small", { user_id: u.user_id, choice: bsSide, bet });
        await new Promise((r) => setTimeout(r, 560));
        clearInterval(tick);
        die.classList.remove("rolling");
        const out = res.result;
        die.textContent = String(out.rolled_value);
        buildNumberStrip(out.rolled_value);
        msg.textContent = out.message;
        setUser(res.user);
        verToast(res.verification_event);
        refreshMeta();
        if (out.won) {
          aura.className = "die-aura win";
          sfx.win(); haptic("success"); burstConfetti(42);
          toast(`WIN +${out.payout} VC!`, "ok");
        } else {
          aura.className = "die-aura loss";
          sfx.lose(); haptic("error");
          toast(`Rolled ${out.rolled_value} (${String(out.rolled_side || "").toUpperCase()})`, "err");
        }
      } catch (err) {
        clearInterval(tick);
        die.classList.remove("rolling");
        die.textContent = "?";
        msg.textContent = err.message;
        sfx.lose();
        toast(err.message, "err");
      } finally {
        bsBusy = false;
        syncUI(getUser());
      }
    });

    document.getElementById("bsRefillBtn").addEventListener("click", () =>
      window.DLV_APP.watchAd("extra_turn", "big_small")
    );
  }

  // ------------------------------------------------------------------
  // 2. MINES 5x5 (Diff-guarded render, 1-tap start+reveal, balance check)
  // ------------------------------------------------------------------
  function updateIdleMinesPreview() {
    const mc = Number((document.getElementById("minesCount") || {}).value || 3);
    const el = document.getElementById("mNextMult");
    if (el) el.textContent = `${calcMineMult(mc, 1).toFixed(2)}×`;
  }

  function minesSignature(u) {
    if (!u) return "none";
    const a = u.active_mines_game;
    const t = Number((u.game_limits || {}).mines_turns || 0);
    return JSON.stringify({
      t,
      busy: minesBusy,
      post: minesPost,
      a: a
        ? {
            id: a.round_id,
            st: a.status,
            rev: a.revealed_tiles,
            def: a.defused_tiles,
            pb: a.pending_bomb_tile,
            m: a.current_multiplier,
            n: a.next_multiplier,
            p: a.potential_payout,
          }
        : null,
    });
  }

  function renderMines(u, force = false) {
    const board = document.getElementById("minesBoard");
    const setup = document.getElementById("minesSetupBox");
    const play = document.getElementById("minesPlayBox");
    const rescue = document.getElementById("minesRescueBox");
    const call = document.getElementById("minesCallout");
    const cashBtn = document.getElementById("minesCashBtn");
    const startBtn = document.getElementById("minesStartBtn");
    if (!board) return;

    const sig = minesSignature(u);
    if (!force && sig === minesLastSig) return;
    minesLastSig = sig;
    board.innerHTML = "";

    const active = u ? u.active_mines_game : null;
    const turnsLeft = Number(((u && u.game_limits) || {}).mines_turns || 0);

    if (active) {
      minesPost = null;
      const mult = Number(active.current_multiplier || 1.0);
      const next = Number(active.next_multiplier || calcMineMult(active.mines_count, (active.safe_clicks || 0) + 1));
      const pot = Number(active.potential_payout || 0);
      document.getElementById("mCurMult").textContent = `${mult.toFixed(2)}×`;
      document.getElementById("mNextMult").textContent = `${next.toFixed(2)}×`;
      document.getElementById("mPayout").textContent = `${fmt(pot)} VC`;

      const isRescue = active.status === "pending_rescue";
      setup.classList.add("hidden");
      play.classList.toggle("hidden", isRescue);
      rescue.classList.toggle("hidden", !isRescue);
      cashBtn.disabled = minesBusy || (active.safe_clicks || 0) < 1;
      cashBtn.textContent = `Cash Out (${fmt(pot)} VC)`;

      if (isRescue) {
        call.classList.remove("hidden");
        call.textContent = "💣 Near-Miss! Watch a short ad to defuse & save your multiplier — the +1,000 VC Jackpot box is right beside it!";
      } else if (active.defused_tiles && active.defused_tiles.length) {
        call.classList.remove("hidden");
        call.textContent = "🛡 Bomb defused! Pick another vault tile or Cash Out now.";
      } else if (active.honeymoon_active && (active.safe_clicks || 0) < 3) {
        call.classList.remove("hidden");
        call.textContent = `🛡 Honeymoon Shield active: ${3 - (active.safe_clicks || 0)} safe picks remaining.`;
      } else {
        call.classList.add("hidden");
      }

      const revSet = new Set(active.revealed_tiles || []);
      const defSet = new Set(active.defused_tiles || []);
      for (let i = 0; i < 25; i++) {
        const t = document.createElement("button");
        t.type = "button";
        t.className = "m-tile";
        if (revSet.has(i)) { t.classList.add("gem"); t.textContent = "💎"; t.disabled = true; }
        else if (defSet.has(i)) { t.classList.add("shield"); t.textContent = "🛡"; t.disabled = true; }
        else if (isRescue && active.pending_bomb_tile === i) { t.classList.add("bomb"); t.textContent = "💣"; t.disabled = true; }
        else {
          t.disabled = isRescue || minesBusy;
          t.addEventListener("click", () => clickMine(i));
        }
        board.appendChild(t);
      }
      return;
    }

    setup.classList.remove("hidden");
    play.classList.add("hidden");
    rescue.classList.add("hidden");
    if (startBtn) {
      startBtn.disabled = minesBusy || turnsLeft <= 0;
      startBtn.textContent = turnsLeft > 0 ? `Arm Vault Grid (${turnsLeft} left)` : "No Turns Left — Watch Ad Below";
    }

    const minesSet = new Set((minesPost && minesPost.mines) || []);
    const safeSet = new Set((minesPost && minesPost.safe) || []);
    const jp = minesPost ? minesPost.jackpot : null;
    const hit = minesPost ? minesPost.hit : null;

    if (minesPost && minesPost.msg) {
      call.classList.remove("hidden");
      call.textContent = minesPost.msg;
    } else {
      call.classList.add("hidden");
      document.getElementById("mCurMult").textContent = "1.00×";
      updateIdleMinesPreview();
      document.getElementById("mPayout").textContent = "0 VC";
    }

    const canQuickStart = turnsLeft > 0 && !minesBusy;
    for (let i = 0; i < 25; i++) {
      const t = document.createElement("button");
      t.type = "button";
      t.className = "m-tile";
      if (hit === i) { t.classList.add("bomb"); t.textContent = "💥"; }
      else if (minesPost && minesPost.lost && jp !== null && jp !== undefined && jp === i) {
        t.classList.add("jackpot");
        t.innerHTML = `<span class="jp-crown">👑</span><span class="jp-amt">+1K</span>`;
      } else if (minesSet.has(i)) { t.classList.add("bomb-dim"); t.textContent = "💣"; }
      else if (safeSet.has(i)) { t.classList.add("gem"); t.textContent = "💎"; }
      else {
        t.textContent = "✦";
        t.style.opacity = canQuickStart ? "0.78" : "0.28";
      }
      if (canQuickStart) {
        t.classList.add("idle-live");
        t.disabled = false;
        t.addEventListener("click", () => quickStartAndReveal(i));
      } else {
        t.disabled = true;
      }
      board.appendChild(t);
    }
  }

  async function quickStartAndReveal(tileIdx) {
    if (minesBusy) return;
    const u = getUser();
    if (!u) return;
    if (Number((u.game_limits || {}).mines_turns || 0) <= 0) {
      toast("No Mines turns left — watch an ad below to refill!", "info");
      return;
    }
    const bet = readBet("minesBet");
    if (!bet) return;
    const mc = Math.max(1, Math.min(5, Number(document.getElementById("minesCount").value || 3)));

    minesBusy = true;
    sfx.click();
    renderMines(getUser());
    try {
      const startRes = await api.play("mines", {
        user_id: u.user_id, action: "start", bet, mines_count: mc,
      });
      minesPost = null;
      verToast(startRes.verification_event);
      setUser(startRes.user);
      const revRes = await api.play("mines", {
        user_id: u.user_id,
        action: "reveal",
        round_id: startRes.result.round.round_id,
        tile_index: tileIdx,
      });
      handleMineRevealOutcome(revRes, [], tileIdx);
    } catch (err) {
      sfx.lose();
      toast(err.message, "err");
    } finally {
      minesBusy = false;
      renderMines(getUser(), true);
    }
  }

  function handleMineRevealOutcome(res, priorRevealed, idx) {
    const out = res.result;
    if (out.event === "safe_tile") {
      sfx.coin(); haptic("light");
    } else if (out.event === "board_cleared") {
      minesPost = { mines: out.mine_positions, safe: [...priorRevealed, idx], lost: false, msg: out.message };
      sfx.jackpot(); haptic("success"); burstConfetti(75); toast(out.message, "ok", 4200);
      refreshMeta();
    } else if (out.event === "bomb_hit_rescue_available") {
      sfx.boom(); haptic("warning"); toast(out.near_miss_message, "info", 4200);
    } else if (out.event === "bomb_hit_lost") {
      minesPost = {
        mines: out.mine_positions, safe: priorRevealed, jackpot: out.near_miss_jackpot_tile,
        hit: idx, lost: true, msg: out.near_miss_message,
      };
      sfx.boom(); haptic("error"); toast(out.near_miss_message, "err", 4200);
      refreshMeta();
    }
    setUser(res.user);
  }

  async function clickMine(idx) {
    if (minesBusy) return;
    const u = getUser();
    if (!u || !u.active_mines_game || u.active_mines_game.status !== "active") return;
    minesBusy = true;
    sfx.click();
    const prior = [...(u.active_mines_game.revealed_tiles || [])];
    try {
      const res = await api.play("mines", {
        user_id: u.user_id, action: "reveal",
        round_id: u.active_mines_game.round_id, tile_index: idx,
      });
      handleMineRevealOutcome(res, prior, idx);
    } catch (err) {
      toast(err.message, "err");
      try { const f = await api.getUser(u.user_id); setUser(f.user); } catch (_e) {}
    } finally {
      minesBusy = false;
      renderMines(getUser(), true);
    }
  }

  function initMines() {
    const mcSel = document.getElementById("minesCount");
    if (mcSel) mcSel.addEventListener("change", () => {
      sfx.chip();
      const u = getUser();
      if (!u || !u.active_mines_game) updateIdleMinesPreview();
    });

    document.getElementById("minesStartBtn").addEventListener("click", async () => {
      if (minesBusy) return;
      const u = getUser();
      if (!u) return;
      if (Number((u.game_limits || {}).mines_turns || 0) <= 0) {
        toast("No Mines turns left — watch an ad below to refill!", "info");
        return;
      }
      const bet = readBet("minesBet");
      if (!bet) return;
      const mc = Math.max(1, Math.min(5, Number(document.getElementById("minesCount").value || 3)));
      minesBusy = true;
      sfx.click();
      try {
        const res = await api.play("mines", { user_id: u.user_id, action: "start", bet, mines_count: mc });
        minesPost = null;
        setUser(res.user);
        verToast(res.verification_event);
        toast(res.result.message, "info");
      } catch (err) {
        sfx.lose();
        toast(err.message, "err");
      } finally {
        minesBusy = false;
        renderMines(getUser(), true);
      }
    });

    document.getElementById("minesCashBtn").addEventListener("click", async () => {
      if (minesBusy) return;
      const u = getUser();
      if (!u || !u.active_mines_game) return;
      minesBusy = true;
      const prior = [...(u.active_mines_game.revealed_tiles || [])];
      try {
        const res = await api.play("mines", {
          user_id: u.user_id, action: "cashout", round_id: u.active_mines_game.round_id,
        });
        minesPost = { mines: res.result.mine_positions, safe: prior, lost: false, msg: res.result.message };
        setUser(res.user);
        sfx.win(); haptic("success"); burstConfetti(52); toast(res.result.message, "ok");
        refreshMeta();
      } catch (err) {
        toast(err.message, "err");
      } finally {
        minesBusy = false;
        renderMines(getUser(), true);
      }
    });

    const giveUp = async () => {
      if (minesBusy) return;
      const u = getUser();
      if (!u || !u.active_mines_game) return;
      minesBusy = true;
      const a = u.active_mines_game;
      try {
        const res = await api.play("mines", {
          user_id: u.user_id, action: "give_up", round_id: a.round_id,
        });
        minesPost = {
          mines: res.result.mine_positions,
          safe: a.revealed_tiles || [],
          jackpot: res.result.near_miss_jackpot_tile,
          hit: a.pending_bomb_tile,
          lost: true,
          msg: res.result.near_miss_jackpot_tile != null
            ? res.result.message
            : "Round ended — hidden mines revealed.",
        };
        setUser(res.user);
        sfx.lose();
        refreshMeta();
      } catch (err) {
        toast(err.message, "err");
      } finally {
        minesBusy = false;
        renderMines(getUser(), true);
      }
    };
    document.getElementById("minesGiveUpBtn").addEventListener("click", giveUp);
    document.getElementById("minesAcceptLossBtn").addEventListener("click", giveUp);
    document.getElementById("minesRescueBtn").addEventListener("click", () => window.DLV_APP.watchAd("mines_rescue"));
    document.getElementById("minesRefillBtn").addEventListener("click", () => window.DLV_APP.watchAd("extra_turn", "mines"));
  }

  // ------------------------------------------------------------------
  // 3. CRASH ROCKET (HiDPI + Server-Synced Resume + Double-Tap Guard)
  // ------------------------------------------------------------------
  function drawCrash(mult, busted = false, tipMult = null) {
    const c = document.getElementById("crashCanvas");
    if (!c) return;
    const ctx = fitCanvas(c, CRASH_W, CRASH_H);
    if (!ctx) return;
    const w = CRASH_W, h = CRASH_H;
    ctx.clearRect(0, 0, w, h);

    // Deep space radial backdrop
    const bg = ctx.createRadialGradient(w * 0.72, h * 0.25, 10, w * 0.5, h * 0.6, w * 0.85);
    bg.addColorStop(0, busted ? "rgba(127,29,29,0.34)" : "rgba(16,185,129,0.16)");
    bg.addColorStop(1, "rgba(4,7,18,0.98)");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Parallax starfield
    for (const st of crashStars) {
      if (crashRound) { st.x -= st.s * 1.45; st.y += st.s * 0.42; }
      if (st.x < 0) st.x = w;
      if (st.y > h) st.y = 0;
      ctx.fillStyle = `rgba(226,232,240,${0.25 + st.r * 0.28})`;
      ctx.beginPath();
      ctx.arc(st.x, st.y, st.r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Altitude gridlines
    ctx.strokeStyle = "rgba(148,163,184,0.09)";
    ctx.lineWidth = 1;
    for (let y = 42; y < h - 18; y += 44) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }
    for (let x = 56; x < w; x += 68) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    }

    const px = 28, py = 26;
    const maxVis = Math.max(2.2, mult * 1.18, tipMult ? tipMult * 1.18 : 0);
    const yFor = (m) => h - py - Math.min(1, Math.log(Math.max(1, m)) / Math.log(maxVis)) * (h - py * 2.1);

    // Scale labels on left
    ctx.fillStyle = "rgba(148,163,184,0.5)";
    ctx.font = "700 10px JetBrains Mono, monospace";
    [1.0, 1.5, 2.0, 5.0, 10.0].filter((m) => m <= maxVis * 0.98).forEach((m) => {
      const ly = yFor(m);
      ctx.fillText(`${m.toFixed(1)}×`, 6, Math.max(12, Math.min(h - 8, ly - 3)));
    });

    if (tipMult) {
      const ty = yFor(tipMult);
      ctx.save();
      ctx.setLineDash([6, 5]);
      ctx.strokeStyle = "rgba(246,183,60,0.9)";
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(0, ty); ctx.lineTo(w, ty); ctx.stroke();
      ctx.fillStyle = "#ffe399";
      ctx.font = "bold 11px JetBrains Mono, monospace";
      ctx.fillText(`TIP ${tipMult.toFixed(2)}×`, 52, Math.max(14, ty - 6));
      ctx.restore();
    }

    const pts = crashPts.length > 1 ? crashPts : [1.0, mult];
    const coords = pts.map((m, i) => ({
      x: px + (i / Math.max(1, pts.length - 1)) * (w - px * 2.2),
      y: yFor(m),
    }));

    ctx.beginPath();
    ctx.moveTo(coords[0].x, h - py);
    coords.forEach((p) => ctx.lineTo(p.x, p.y));
    ctx.lineTo(coords[coords.length - 1].x, h - py);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, busted ? "rgba(239,68,68,0.42)" : "rgba(16,185,129,0.40)");
    grad.addColorStop(1, "rgba(16,185,129,0.01)");
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    coords.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.strokeStyle = busted ? "#f87171" : "#34d399";
    ctx.lineWidth = 4;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.shadowColor = busted ? "#ef4444" : "#10b981";
    ctx.shadowBlur = 14;
    ctx.stroke();
    ctx.shadowBlur = 0;

    const tip = coords[coords.length - 1];
    const prev = coords[Math.max(0, coords.length - 3)];
    const ang = Math.atan2(tip.y - prev.y, tip.x - prev.x);

    ctx.save();
    ctx.translate(tip.x, tip.y);
    ctx.font = busted ? "28px sans-serif" : "26px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    if (!busted) ctx.rotate(ang + Math.PI / 4);
    ctx.fillText(busted ? "💥" : "🚀", 0, 0);
    ctx.restore();
  }

  function stopCrash() {
    if (crashRaf) { cancelAnimationFrame(crashRaf); crashRaf = null; }
    if (crashPoll) { clearInterval(crashPoll); crashPoll = null; }
  }

  function finishCrashBust(cp, tip, msg, userObj) {
    stopCrash();
    crashRound = null;
    const big = document.getElementById("crashBigMult");
    const sub = document.getElementById("crashSubTip");
    const launchBtn = document.getElementById("crashLaunchBtn");
    const ejectBtn = document.getElementById("crashEjectBtn");
    big.className = "crash-big mono bust";
    big.textContent = `${cp.toFixed(2)}×`;
    sub.textContent = `Near-Miss Tip: ${tip.toFixed(2)}×`;
    sub.classList.remove("hidden");
    launchBtn.classList.remove("hidden");
    ejectBtn.classList.add("hidden");
    ejectBtn.disabled = false;
    drawCrash(cp, true, tip);
    sfx.boom(); haptic("error"); toast(msg, "err", 4200);
    if (userObj) setUser(userObj);
    refreshMeta();
  }

  function launchCrashAnim(round, initialElapsedSec = 0) {
    stopCrash();
    crashRound = round;
    crashPts = [1.0];
    crashStartPerf = performance.now();
    crashElapsedOffset = Math.max(0, Number(initialElapsedSec || 0));

    const launchBtn = document.getElementById("crashLaunchBtn");
    const ejectBtn = document.getElementById("crashEjectBtn");
    launchBtn.classList.add("hidden");
    ejectBtn.classList.remove("hidden");
    ejectBtn.disabled = false;

    const big = document.getElementById("crashBigMult");
    const sub = document.getElementById("crashSubTip");
    sub.classList.add("hidden");
    big.className = "crash-big mono live";
    const g = Number(round.growth_rate || 0.18);

    const frame = () => {
      if (!crashRound) return;
      const elapsed = crashElapsedOffset + Math.max(0, (performance.now() - crashStartPerf) / 1000);
      crashMult = Math.max(1.0, Math.exp(g * elapsed));
      big.textContent = `${crashMult.toFixed(2)}×`;
      ejectBtn.textContent = `Eject (${Math.round(round.bet * crashMult)} VC)`;
      if (crashPts.length < 110) crashPts.push(crashMult);
      else crashPts[crashPts.length - 1] = crashMult;
      drawCrash(crashMult, false, null);
      crashRaf = requestAnimationFrame(frame);
    };
    crashRaf = requestAnimationFrame(frame);

    crashPoll = setInterval(async () => {
      if (!crashRound) return;
      const u = getUser();
      if (!u) return;
      try {
        const res = await api.play("crash", { user_id: u.user_id, action: "tick", round_id: crashRound.round_id });
        const out = res.result;
        if (out && out.crashed) {
          finishCrashBust(Number(out.crash_point), Number(out.near_miss_tip), out.near_miss_message, res.user);
        } else if (out && typeof out.elapsed_seconds === "number") {
          crashElapsedOffset = out.elapsed_seconds;
          crashStartPerf = performance.now();
        }
      } catch (err) {
        if (err && (err.status === 400 || err.status === 409)) {
          stopCrash();
          crashRound = null;
          launchBtn.classList.remove("hidden");
          ejectBtn.classList.add("hidden");
          ejectBtn.disabled = false;
        }
      }
    }, 200);
  }

  async function resumeCrashIfActive(round) {
    if (crashRound || crashResuming || !round) return;
    const u = getUser();
    if (!u) return;
    crashResuming = true;
    try {
      const res = await api.play("crash", { user_id: u.user_id, action: "tick", round_id: round.round_id });
      const out = res.result;
      if (out && out.crashed) {
        finishCrashBust(Number(out.crash_point), Number(out.near_miss_tip), out.near_miss_message, res.user);
      } else {
        launchCrashAnim(round, Number((out && out.elapsed_seconds) || 0));
      }
    } catch (_e) {
      // Fallback to local estimate if tick temporarily hiccups
      const est = round.started_at ? Math.max(0, (Date.now() - Date.parse(round.started_at)) / 1000) : 0;
      launchCrashAnim(round, est);
    } finally {
      crashResuming = false;
    }
  }

  function initCrash() {
    drawCrash(1.0, false, null);
    document.getElementById("crashLaunchBtn").addEventListener("click", async () => {
      if (crashBusy || crashRound) return;
      const u = getUser();
      if (!u) return;
      if (Number((u.game_limits || {}).crash_turns || 0) <= 0) {
        toast("No Crash turns left — watch an ad below to refill!", "info");
        return;
      }
      const bet = readBet("crashBet");
      if (!bet) return;
      crashBusy = true;
      sfx.rocket();
      try {
        const res = await api.play("crash", { user_id: u.user_id, action: "start", bet });
        setUser(res.user);
        verToast(res.verification_event);
        launchCrashAnim(res.result.round, 0);
      } catch (err) {
        sfx.lose();
        toast(err.message, "err");
      } finally {
        crashBusy = false;
      }
    });

    document.getElementById("crashEjectBtn").addEventListener("click", async () => {
      if (crashBusy || !crashRound) return;
      crashBusy = true;
      const ejectBtn = document.getElementById("crashEjectBtn");
      ejectBtn.disabled = true;
      const u = getUser(), round = crashRound, snap = Number(crashMult.toFixed(2));
      stopCrash();
      crashRound = null;
      document.getElementById("crashLaunchBtn").classList.remove("hidden");
      ejectBtn.classList.add("hidden");
      try {
        const res = await api.play("crash", {
          user_id: u.user_id, action: "cashout", round_id: round.round_id, client_multiplier: snap,
        });
        const out = res.result;
        const big = document.getElementById("crashBigMult");
        const sub = document.getElementById("crashSubTip");
        if (out.won) {
          big.className = "crash-big mono live";
          big.textContent = `${Number(out.multiplier).toFixed(2)}×`;
          sub.textContent = `Flew to ${Number(out.crash_point).toFixed(2)}×`;
          sub.classList.remove("hidden");
          drawCrash(out.multiplier, false, null);
          sfx.win(); haptic("success"); burstConfetti(48); toast(out.message, "ok");
        } else {
          big.className = "crash-big mono bust";
          big.textContent = `${Number(out.crash_point).toFixed(2)}×`;
          sub.textContent = `Near-Miss Tip: ${Number(out.near_miss_tip).toFixed(2)}×`;
          sub.classList.remove("hidden");
          drawCrash(out.crash_point, true, out.near_miss_tip);
          sfx.boom(); haptic("error"); toast(out.message, "err");
        }
        setUser(res.user);
        refreshMeta();
      } catch (err) {
        sfx.lose();
        toast(err.message, "err");
      } finally {
        crashBusy = false;
        ejectBtn.disabled = false;
        syncUI(getUser());
      }
    });

    document.getElementById("crashRefillBtn").addEventListener("click", () =>
      window.DLV_APP.watchAd("extra_turn", "crash")
    );
  }

  // ------------------------------------------------------------------
  // 4. LUCKY SPIN WHEEL (HiDPI Brass Rim + 16 Chasing LEDs)
  // ------------------------------------------------------------------
  function drawWheel(rot = 0) {
    const c = document.getElementById("spinCanvas");
    if (!c) return;
    const ctx = fitCanvas(c, SPIN_SIZE, SPIN_SIZE);
    if (!ctx) return;
    const cx = SPIN_SIZE / 2, cy = SPIN_SIZE / 2, outerR = cx - 4, wheelR = outerR - 19;
    const arc = (Math.PI * 2) / WHEEL.length;
    ctx.clearRect(0, 0, SPIN_SIZE, SPIN_SIZE);

    const bezel = ctx.createRadialGradient(cx, cy, wheelR, cx, cy, outerR);
    bezel.addColorStop(0, "#78350f"); bezel.addColorStop(0.5, "#ffe08a"); bezel.addColorStop(1, "#451a03");
    ctx.beginPath(); ctx.arc(cx, cy, outerR, 0, Math.PI * 2); ctx.fillStyle = bezel; ctx.fill();

    for (let b = 0; b < 16; b++) {
      const a = (b / 16) * Math.PI * 2;
      const bx = cx + Math.cos(a) * (wheelR + 9.5);
      const by = cy + Math.sin(a) * (wheelR + 9.5);
      const lit = (b + ledPhase) % 2 === 0;
      ctx.beginPath(); ctx.arc(bx, by, 3.6, 0, Math.PI * 2);
      ctx.fillStyle = lit ? "#fff6c7" : "#5c3b07";
      if (lit) { ctx.shadowColor = "#ffe399"; ctx.shadowBlur = 9; }
      ctx.fill(); ctx.shadowBlur = 0;
    }

    WHEEL.forEach((s, i) => {
      const a0 = rot + i * arc, a1 = a0 + arc;
      const grad = ctx.createRadialGradient(cx, cy, 18, cx, cy, wheelR);
      grad.addColorStop(0, s.c2); grad.addColorStop(1, s.c1);
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, wheelR, a0, a1); ctx.closePath();
      ctx.fillStyle = grad; ctx.fill();
      ctx.strokeStyle = "rgba(246,183,60,0.7)"; ctx.lineWidth = 2; ctx.stroke();

      ctx.save();
      ctx.translate(cx, cy); ctx.rotate(a0 + arc / 2);
      ctx.textAlign = "right"; ctx.fillStyle = s.txt;
      ctx.font = "900 13px Outfit, sans-serif";
      ctx.fillText(s.label, wheelR - 17, 5);
      ctx.restore();
    });

    const cap = ctx.createRadialGradient(cx - 6, cy - 6, 4, cx, cy, 28);
    cap.addColorStop(0, "#fff4c2"); cap.addColorStop(0.58, "#f6b73c"); cap.addColorStop(1, "#92400e");
    ctx.beginPath(); ctx.arc(cx, cy, 28, 0, Math.PI * 2); ctx.fillStyle = cap; ctx.fill();
    ctx.lineWidth = 3; ctx.strokeStyle = "#161004"; ctx.stroke();
    ctx.fillStyle = "#161004"; ctx.font = "900 11px Outfit, sans-serif";
    ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText("VAULT", cx, cy);
  }

  function spinToSlice(idx) {
    return new Promise((resolve) => {
      const safeIdx = Math.max(0, Math.min(WHEEL.length - 1, Number(idx) || 0));
      const arc = (Math.PI * 2) / WHEEL.length;
      const pointer = -Math.PI / 2;
      const localCenter = safeIdx * arc + arc / 2;
      const curNorm = ((wheelAng % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      const tgtNorm = (((pointer - localCenter) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      let delta = tgtNorm - curNorm;
      if (delta <= 0) delta += Math.PI * 2;
      const start = wheelAng, end = wheelAng + Math.PI * 2 * 6 + delta;
      const t0 = performance.now(), dur = 3300;
      const flapper = document.getElementById("wheelFlapper");
      let lastSeg = -1;

      const step = (now) => {
        const t = Math.min(1, (now - t0) / dur);
        const eased = 1 - Math.pow(1 - t, 3.2);
        wheelAng = start + (end - start) * eased;
        const rel = (((pointer - wheelAng) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
        const seg = Math.floor(rel / arc);
        if (seg !== lastSeg) {
          lastSeg = seg;
          ledPhase += 1;
          sfx.tick();
          if (flapper) {
            flapper.classList.add("tick");
            setTimeout(() => flapper.classList.remove("tick"), 60);
          }
        }
        drawWheel(wheelAng);
        if (t < 1) requestAnimationFrame(step);
        else resolve();
      };
      requestAnimationFrame(step);
    });
  }

  function initSpin() {
    drawWheel(0);
    setInterval(() => {
      const view = document.getElementById("g-spin_wheel");
      if (!spinBusy && view && view.classList.contains("active")) {
        ledPhase += 1;
        drawWheel(wheelAng);
      }
    }, 650);

    document.getElementById("spinGoBtn").addEventListener("click", async () => {
      if (spinBusy) return;
      const u = getUser();
      if (!u) return;
      if (Number((u.game_limits || {}).spin_wheel_turns || 0) <= 0) {
        toast("No free spins left — watch an ad below for +1 spin!", "info");
        return;
      }
      spinBusy = true;
      const btn = document.getElementById("spinGoBtn");
      const msg = document.getElementById("spinMsg");
      btn.disabled = true;
      msg.textContent = "Spinning the Vault Wheel…";
      sfx.click();
      try {
        const res = await api.play("spin_wheel", { user_id: u.user_id });
        const out = res.result;
        await spinToSlice(out.slice_index);
        msg.textContent = out.message;
        setUser(res.user);
        verToast(res.verification_event);
        refreshMeta();
        if (out.is_jackpot) {
          sfx.jackpot(); haptic("success"); burstConfetti(96);
          toast("JACKPOT +1,000 VC!!", "ok", 5200);
        } else if (out.grants_ad_spin) {
          sfx.coin(); haptic("warning");
          toast(out.message, "info", 4200);
        } else {
          sfx.coin(); haptic("light"); burstConfetti(20);
          toast(out.message, "ok");
        }
      } catch (err) {
        msg.textContent = err.message;
        sfx.lose();
        toast(err.message, "err");
      } finally {
        spinBusy = false;
        syncUI(getUser());
      }
    });

    document.getElementById("spinBonusAdBtn").addEventListener("click", () => window.DLV_APP.watchAd("spin_again"));
    document.getElementById("spinRefillBtn").addEventListener("click", () => window.DLV_APP.watchAd("extra_turn", "spin_wheel"));
  }

  // ------------------------------------------------------------------
  // 5. PLINKO PYRAMID (Complete HiDPI Rebuild + Parabolic Peg Arcs)
  // ------------------------------------------------------------------
  function pGeom() {
    const rows = 8;
    const colGap = 35;
    const topY = 46;
    const botY = 278;
    return {
      w: PLINKO_W,
      h: PLINKO_H,
      rows,
      colGap,
      topY,
      botY,
      rowGap: (botY - topY) / rows,
      cx: PLINKO_W / 2,
      pegR: 4.5,
      ballR: 8.5,
    };
  }

  function pegPos(g, row, col) {
    const cnt = row + 3;
    const x0 = g.cx - ((cnt - 1) * g.colGap) / 2;
    return { x: x0 + col * g.colGap, y: g.topY + row * g.rowGap };
  }

  function drawPlinko(ball = null, trail = []) {
    const c = document.getElementById("plinkoCanvas");
    if (!c) return;
    const ctx = fitCanvas(c, PLINKO_W, PLINKO_H);
    if (!ctx) return;
    const g = pGeom();
    ctx.clearRect(0, 0, g.w, g.h);

    // Rich arcade cabinet backdrop
    const bg = ctx.createRadialGradient(g.cx, g.topY + 30, 12, g.cx, g.h * 0.52, g.w * 0.7);
    bg.addColorStop(0, "rgba(139,92,246,0.18)");
    bg.addColorStop(0.55, "rgba(10,16,36,0.92)");
    bg.addColorStop(1, "rgba(4,6,14,1)");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, g.w, g.h);

    // Subtle brass side guide rails framing the pyramid
    const topL = pegPos(g, 0, 0);
    const topR = pegPos(g, 0, 2);
    const botL = pegPos(g, g.rows - 1, 0);
    const botR = pegPos(g, g.rows - 1, g.rows + 1);
    ctx.save();
    ctx.strokeStyle = "rgba(246,183,60,0.22)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(topL.x - 16, topL.y - 6);
    ctx.lineTo(botL.x - 18, g.botY + 8);
    ctx.moveTo(topR.x + 16, topR.y - 6);
    ctx.lineTo(botR.x + 18, g.botY + 8);
    ctx.stroke();
    ctx.restore();

    // Top golden drop chute
    ctx.save();
    const chute = ctx.createLinearGradient(g.cx - 18, 0, g.cx + 18, 0);
    chute.addColorStop(0, "#78350f");
    chute.addColorStop(0.5, "#ffe399");
    chute.addColorStop(1, "#78350f");
    ctx.fillStyle = chute;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(g.cx - 16, 8, 32, 12, 6);
    else ctx.rect(g.cx - 16, 8, 32, 12);
    ctx.fill();
    ctx.restore();

    // Prune expired peg glow timestamps to keep map tiny
    const now = performance.now();
    for (const k of Object.keys(pegGlow)) {
      if (now - pegGlow[k] > 320) delete pegGlow[k];
    }

    // Draw all peg rows
    for (let r = 0; r < g.rows; r++) {
      const cnt = r + 3;
      for (let i = 0; i < cnt; i++) {
        const pt = pegPos(g, r, i);
        const glowAt = pegGlow[`${r}_${i}`] || 0;
        const age = now - glowAt;
        const hot = glowAt > 0 && age < 280;
        if (hot) {
          const p = age / 280;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, g.pegR + 2 + p * 10, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(255,227,153,${(1 - p) * 0.9})`;
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, g.pegR, 0, Math.PI * 2);
        const pg = ctx.createRadialGradient(pt.x - 1.2, pt.y - 1.2, 0.5, pt.x, pt.y, g.pegR);
        if (hot) {
          pg.addColorStop(0, "#ffffff");
          pg.addColorStop(1, "#f6b73c");
          ctx.shadowColor = "#f6b73c";
          ctx.shadowBlur = 12;
        } else {
          pg.addColorStop(0, "#f8fafc");
          pg.addColorStop(1, "#64748b");
        }
        ctx.fillStyle = pg;
        ctx.fill();
        ctx.shadowBlur = 0;
      }
    }

    // Draw bottom multiplier pockets
    const sw = g.colGap - 4;
    const sy = g.botY + 18;
    const sh = 34;
    const sx0 = g.cx - ((PLINKO_SLOTS.length - 1) * g.colGap) / 2;
    const flashAge = now - plinkoFlashAt;
    PLINKO_SLOTS.forEach((m, idx) => {
      const x = sx0 + idx * g.colGap;
      let fillTop = "#d97706", fillBot = "#78350f", txt = "#fffbeb";
      if (m >= 10) { fillTop = "#34d399"; fillBot = "#065f46"; txt = "#ecfdf5"; }
      else if (m >= 5) { fillTop = "#2dd4bf"; fillBot = "#115e59"; txt = "#f0fdfa"; }
      else if (m >= 2) { fillTop = "#818cf8"; fillBot = "#3730a3"; txt = "#eef2ff"; }
      else if (m === 0.2) { fillTop = "#ef4444"; fillBot = "#7f1d1d"; txt = "#fef2f2"; }

      const isHit = idx === plinkoFlash;
      const bounce = isHit ? Math.sin(Math.min(1, flashAge / 280) * Math.PI) * 5 : 0;

      ctx.save();
      const sgrad = ctx.createLinearGradient(0, sy + bounce, 0, sy + sh + bounce);
      if (isHit) { sgrad.addColorStop(0, "#fff4c2"); sgrad.addColorStop(1, "#f6b73c"); }
      else { sgrad.addColorStop(0, fillTop); sgrad.addColorStop(1, fillBot); }
      ctx.fillStyle = sgrad;
      if (isHit) { ctx.shadowColor = "#f6b73c"; ctx.shadowBlur = 16; }
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x - sw / 2, sy + bounce, sw, sh, 8);
      else ctx.rect(x - sw / 2, sy + bounce, sw, sh);
      ctx.fill();
      ctx.shadowBlur = 0;

      ctx.fillStyle = isHit ? "#161004" : txt;
      ctx.font = "800 10px JetBrains Mono, monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(`${m}×`, x, sy + sh / 2 + bounce);
      ctx.restore();
    });

    // Comet trail
    trail.forEach((pt, idx) => {
      const alpha = ((idx + 1) / (trail.length + 2)) * 0.48;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 2.8 + idx * 0.45, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255,227,153,${alpha})`;
      ctx.fill();
    });

    // Golden orb
    if (ball) {
      ctx.beginPath();
      ctx.arc(ball.x, ball.y, g.ballR, 0, Math.PI * 2);
      const orb = ctx.createRadialGradient(ball.x - 2.5, ball.y - 2.5, 1, ball.x, ball.y, g.ballR);
      orb.addColorStop(0, "#ffffff");
      orb.addColorStop(0.55, "#ffe399");
      orb.addColorStop(1, "#d97706");
      ctx.fillStyle = orb;
      ctx.shadowColor = "#f6b73c";
      ctx.shadowBlur = 18;
      ctx.fill();
      ctx.shadowBlur = 0;
    }
  }

  function animatePlinko(rawPath, rawSlotIdx) {
    return new Promise((resolve) => {
      const g = pGeom();
      const safeSlot = Math.max(0, Math.min(PLINKO_SLOTS.length - 1, Number(rawSlotIdx) || 0));
      let path = Array.isArray(rawPath) && rawPath.length === g.rows
        ? rawPath.map((s) => (s === "R" ? "R" : "L"))
        : null;
      // Fallback path generator if response shape is ever unexpected
      if (!path) {
        path = Array.from({ length: g.rows }, (_, i) => (i < safeSlot ? "R" : "L"));
      }

      // Compute exact peg-top bounce waypoints clearing peg centers cleanly
      const pts = [{ x: g.cx, y: 20 }];
      const hitPegs = [];
      let rights = 0;
      for (let r = 0; r < g.rows; r++) {
        const cnt = r + 3;
        const pegCol = Math.min(cnt - 1, Math.max(0, rights + 1));
        const p = pegPos(g, r, pegCol);
        hitPegs.push({ key: `${r}_${pegCol}`, row: r });
        // Ball glances right on top of the peg before deflecting left/right
        pts.push({ x: p.x, y: p.y - (g.pegR + g.ballR - 1.5) });
        rights += path[r] === "R" ? 1 : 0;
      }
      const targetSlotX = g.cx + (safeSlot - 4) * g.colGap;
      pts.push({ x: targetSlotX, y: g.botY + 14 });
      pts.push({ x: targetSlotX, y: g.botY + 32 });

      const trail = [];
      const segMs = 128;
      const totalSegs = pts.length - 1;
      const t0 = performance.now();
      let lastSeg = -1;

      const step = (now) => {
        const el = now - t0;
        const seg = Math.min(totalSegs - 1, Math.floor(el / segMs));
        const lt = Math.min(1, (el - seg * segMs) / segMs);
        if (seg !== lastSeg && seg >= 1 && seg - 1 < hitPegs.length) {
          lastSeg = seg;
          const hp = hitPegs[seg - 1];
          sfx.peg(hp.row);
          pegGlow[hp.key] = now;
        }
        const a = pts[seg], b = pts[seg + 1];
        const easeX = 1 - Math.pow(1 - lt, 1.35);
        const hop = seg >= 1 && seg < totalSegs - 1 ? Math.sin(lt * Math.PI) * 6.5 : 0;
        const cur = {
          x: a.x + (b.x - a.x) * easeX,
          y: a.y + (b.y - a.y) * (lt * lt * 0.4 + lt * 0.6) - hop,
        };
        trail.push(cur);
        if (trail.length > 10) trail.shift();
        drawPlinko(cur, trail);
        if (el < totalSegs * segMs) {
          requestAnimationFrame(step);
        } else {
          plinkoFlash = safeSlot;
          plinkoFlashAt = performance.now();
          const settleStart = performance.now();
          const settle = () => {
            drawPlinko(pts[pts.length - 1], trail);
            if (performance.now() - settleStart < 560) requestAnimationFrame(settle);
            else {
              plinkoFlash = -1;
              drawPlinko(null, []);
              resolve();
            }
          };
          requestAnimationFrame(settle);
        }
      };
      requestAnimationFrame(step);
    });
  }

  function initPlinko() {
    drawPlinko();
    document.getElementById("plinkoDropBtn").addEventListener("click", async () => {
      if (plinkoBusy) return;
      const u = getUser();
      if (!u) return;
      if (Number((u.game_limits || {}).plinko_turns || 0) <= 0) {
        toast("No Plinko drops left — watch an ad below to refill!", "info");
        return;
      }
      const bet = readBet("plinkoBet");
      if (!bet) return;

      plinkoBusy = true;
      const btn = document.getElementById("plinkoDropBtn");
      const msg = document.getElementById("plinkoMsg");
      btn.disabled = true;
      msg.textContent = "Dropping golden orb…";
      sfx.click();
      let serverUser = null;
      try {
        const res = await api.play("plinko", { user_id: u.user_id, bet });
        serverUser = res.user;
        const out = res.result || {};
        // Immediately reflect deducted turn & keep UI consistent even if animation hiccups
        const turnsBadge = document.getElementById("plinkoTurns");
        if (turnsBadge && serverUser && serverUser.game_limits) {
          turnsBadge.textContent = `${Number(serverUser.game_limits.plinko_turns || 0)} left`;
        }
        await animatePlinko(out.path, out.slot_index);
        const mult = Number(out.multiplier || 0);
        msg.textContent = out.message || `Hit ${mult}× slot!`;
        plinkoHist.unshift(mult);
        plinkoHist = plinkoHist.slice(0, 8);
        document.getElementById("plinkoStrip").innerHTML = plinkoHist
          .map((m) => `<span class="p-chip ${m >= 5 ? "mega" : m >= 1 ? "win" : "low"}">${m}×</span>`)
          .join("");
        setUser(serverUser);
        verToast(res.verification_event);
        refreshMeta();
        if (mult >= 5) {
          sfx.jackpot(); haptic("success"); burstConfetti(75); toast(out.message, "ok", 4200);
        } else if (mult >= 1) {
          sfx.win(); haptic("success"); burstConfetti(32); toast(out.message, "ok");
        } else {
          sfx.lose(); haptic("light"); toast(out.message, "info");
        }
      } catch (err) {
        if (serverUser) setUser(serverUser);
        msg.textContent = err.message || "Drop failed — please try again.";
        sfx.lose();
        toast(msg.textContent, "err");
      } finally {
        plinkoBusy = false;
        syncUI(getUser());
      }
    });

    document.getElementById("plinkoRefillBtn").addEventListener("click", () =>
      window.DLV_APP.watchAd("extra_turn", "plinko")
    );
  }

  // ------------------------------------------------------------------
  // 6. SCRATCH CARDS (Silky Continuous Brush + Real Foil Noise SFX)
  // ------------------------------------------------------------------
  function paintScratchFoil(locked = false) {
    const c = document.getElementById("scratchCanvas");
    if (!c) return;
    const ctx = fitCanvas(c, SCRATCH_W, SCRATCH_H);
    if (!ctx) return;
    c.classList.remove("cleared");
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, SCRATCH_W, SCRATCH_H);

    const grad = ctx.createLinearGradient(0, 0, SCRATCH_W, SCRATCH_H);
    if (locked) {
      grad.addColorStop(0, "#182138");
      grad.addColorStop(0.5, "#2b3759");
      grad.addColorStop(1, "#182138");
    } else {
      grad.addColorStop(0, "#f59e0b");
      grad.addColorStop(0.28, "#fef08a");
      grad.addColorStop(0.58, "#f59e0b");
      grad.addColorStop(0.84, "#fde68a");
      grad.addColorStop(1, "#b45309");
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, SCRATCH_W, SCRATCH_H);

    ctx.fillStyle = "rgba(255,255,255,0.14)";
    for (let x = -SCRATCH_H; x < SCRATCH_W + SCRATCH_H; x += 28) {
      ctx.beginPath();
      ctx.moveTo(x, 0); ctx.lineTo(x + 12, 0);
      ctx.lineTo(x - 42, SCRATCH_H); ctx.lineTo(x - 54, SCRATCH_H);
      ctx.closePath(); ctx.fill();
    }

    ctx.fillStyle = locked ? "#cbd5e1" : "#1c1304";
    ctx.font = "900 17px Outfit, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(locked ? "TAP 'GET SCRATCH CARD'" : "SCRATCH HERE TO REVEAL", SCRATCH_W / 2, SCRATCH_H / 2 - 11);
    ctx.font = "700 12px Outfit, sans-serif";
    ctx.fillText(locked ? "Win up to +250 VC" : "Swipe with finger or mouse ✨", SCRATCH_W / 2, SCRATCH_H / 2 + 15);
  }

  function calcScratchedPercent(canvas) {
    const ctx = canvas.getContext("2d");
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let cleared = 0, total = 0;
    for (let i = 3; i < data.length; i += 64) {
      total += 1;
      if (data[i] < 128) cleared += 1;
    }
    return total ? Math.round((cleared / total) * 100) : 0;
  }

  function finishScratchReveal() {
    if (!scratchActive || scratchRevealed) return;
    scratchRevealed = true;
    scratchPrev = null;
    const c = document.getElementById("scratchCanvas");
    if (c) c.classList.add("cleared");
    document.getElementById("scratchPctBadge").textContent = "100% Revealed";
    document.getElementById("scratchQuickRevealBtn").classList.add("hidden");

    const out = scratchActive.result;
    document.getElementById("scratchMsg").textContent = out.message;
    setUser(scratchActive.user);
    verToast(scratchActive.verification_event);
    refreshMeta();

    if (out.is_jackpot) {
      sfx.jackpot(); haptic("success"); burstConfetti(90);
      toast(out.message, "ok", 5000);
    } else {
      sfx.win(); haptic("success"); burstConfetti(out.payout >= 35 ? 48 : 24);
      toast(out.message, "ok", 3400);
    }
    scratchActive = null;
    syncUI(getUser());
  }

  function scratchAt(canvas, clientX, clientY) {
    if (!scratchActive || scratchRevealed) return;
    const rect = canvas.getBoundingClientRect();
    const x = ((clientX - rect.left) / rect.width) * SCRATCH_W;
    const y = ((clientY - rect.top) / rect.height) * SCRATCH_H;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = "destination-out";
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = 42;
    ctx.beginPath();
    if (scratchPrev) {
      ctx.moveTo(scratchPrev.x, scratchPrev.y);
      ctx.lineTo(x, y);
      ctx.stroke();
    } else {
      ctx.arc(x, y, 22, 0, Math.PI * 2);
      ctx.fill();
    }
    scratchPrev = { x, y };

    scratchMoves += 1;
    if (scratchMoves % 2 === 0) sfx.scratch();
    if (scratchMoves % 4 === 0) {
      const pct = calcScratchedPercent(canvas);
      document.getElementById("scratchPctBadge").textContent = `${pct}%`;
      if (pct >= 42) finishScratchReveal();
    }
  }

  function initScratch() {
    paintScratchFoil(true);
    const canvas = document.getElementById("scratchCanvas");
    if (canvas) {
      const start = (e) => {
        if (!scratchActive || scratchRevealed) return;
        scratchDrawing = true;
        scratchPrev = null;
        const pt = e.touches ? e.touches[0] : e;
        scratchAt(canvas, pt.clientX, pt.clientY);
      };
      const move = (e) => {
        if (!scratchDrawing || !scratchActive || scratchRevealed) return;
        if (e.cancelable) e.preventDefault();
        const pt = e.touches ? e.touches[0] : e;
        scratchAt(canvas, pt.clientX, pt.clientY);
      };
      const end = () => { scratchDrawing = false; scratchPrev = null; };

      canvas.addEventListener("mousedown", start);
      canvas.addEventListener("mousemove", move);
      window.addEventListener("mouseup", end);
      canvas.addEventListener("touchstart", start, { passive: true });
      canvas.addEventListener("touchmove", move, { passive: false });
      window.addEventListener("touchend", end);
    }

    document.getElementById("scratchNewBtn").addEventListener("click", async () => {
      if (scratchBusy || scratchActive) return;
      const u = getUser();
      if (!u) return;
      if (Number((u.game_limits || {}).scratch_turns || 0) <= 0) {
        toast("No Scratch Cards left — watch an ad for a bonus card!", "info");
        return;
      }
      scratchBusy = true;
      sfx.click();
      try {
        const res = await api.play("scratch", { user_id: u.user_id });
        scratchActive = res;
        scratchRevealed = false;
        scratchMoves = 0;
        scratchPrev = null;

        const out = res.result;
        document.getElementById("scratchSymbols").textContent = out.symbols.join(" ");
        document.getElementById("scratchPrizeLabel").textContent = out.label;
        document.getElementById("scratchPrizeAmt").textContent = `+${out.payout} VC`;
        document.getElementById("scratchPctBadge").textContent = "0%";
        document.getElementById("scratchMsg").textContent = "Scratch the gold foil to reveal your prize!";
        document.getElementById("scratchQuickRevealBtn").classList.remove("hidden");
        document.getElementById("scratchNewBtn").disabled = true;
        document.getElementById("scratchNewBtn").textContent = "Scratch Card Ready!";
        document.getElementById("scratchTurns").textContent = `${Number((res.user.game_limits || {}).scratch_turns || 0)} left`;
        paintScratchFoil(false);
        // Update stored game_limits immediately so switching tabs never shows stale card count
        if (window.DLV_STATE && window.DLV_STATE.user) {
          window.DLV_STATE.user.game_limits = res.user.game_limits;
        }
      } catch (err) {
        sfx.lose();
        toast(err.message, "err");
      } finally {
        scratchBusy = false;
      }
    });

    document.getElementById("scratchQuickRevealBtn").addEventListener("click", finishScratchReveal);
    document.getElementById("scratchAdRefillBtn").addEventListener("click", () =>
      window.DLV_APP.watchAd("scratch_turn", "scratch")
    );
  }

  function syncUI(u) {
    if (!u) return;
    const lim = u.game_limits || {};
    const bindTurn = (k, badgeId, refillId, playBtnId, readyLabel, busyFlag) => {
      const n = Number(lim[k] || 0);
      const b = document.getElementById(badgeId);
      if (b) b.textContent = `${n} left`;
      const r = document.getElementById(refillId);
      if (r) r.classList.toggle("hidden", n > 0);
      if (playBtnId) {
        const pb = document.getElementById(playBtnId);
        if (pb) {
          pb.disabled = Boolean(busyFlag) || n <= 0;
          pb.textContent = n > 0 ? `${readyLabel} (${n} left)` : "No Turns Left — Watch Ad Below";
        }
      }
    };

    bindTurn("big_small_turns", "bsTurns", "bsRefillBtn", "bsRollBtn", "Roll Vault Die", bsBusy);
    bindTurn("mines_turns", "minesTurns", "minesRefillBtn", null, "Arm Vault Grid", minesBusy);
    bindTurn("crash_turns", "crashTurns", "crashRefillBtn", "crashLaunchBtn", "Launch Rocket", crashBusy);
    bindTurn("spin_wheel_turns", "spinTurns", "spinRefillBtn", "spinGoBtn", "Spin Vault Wheel", spinBusy);
    bindTurn("plinko_turns", "plinkoTurns", "plinkoRefillBtn", "plinkoDropBtn", "Drop Golden Orb", plinkoBusy);

    const scTurns = Number(lim.scratch_turns || 0);
    const scUsed = Number(lim.scratch_ad_refills_used || 0);
    const scCap = Number(getCfg().scratch_max_daily_ad_refills || 3);
    const scBadge = document.getElementById("scratchTurns");
    if (scBadge) scBadge.textContent = `${scTurns} left`;
    const scCapBadge = document.getElementById("scratchAdCapBadge");
    if (scCapBadge) scCapBadge.textContent = `Ad Cards: ${scUsed}/${scCap}`;
    const scNewBtn = document.getElementById("scratchNewBtn");
    if (scNewBtn && !scratchActive) {
      scNewBtn.disabled = scratchBusy || scTurns <= 0;
      scNewBtn.textContent = scTurns > 0 ? `Get Scratch Card (${scTurns} left)` : "No Free Cards Left — Watch Ad Below";
    }
    const scAdBtn = document.getElementById("scratchAdRefillBtn");
    if (scAdBtn) {
      const showAd = !scratchActive && scTurns <= 0;
      scAdBtn.classList.toggle("hidden", !showAd);
      scAdBtn.disabled = scUsed >= scCap;
      scAdBtn.textContent = scUsed >= scCap
        ? `Daily Ad Cards Used (${scCap}/${scCap})`
        : `📺 Watch Ad (+1 Scratch Card · ${scUsed}/${scCap})`;
    }

    document.getElementById("bsStreakChip").textContent = `Streak: ${u.big_small_consecutive_wins || 0}`;
    document.getElementById("bsHoneymoonChip").classList.toggle("hidden", Number(u.big_small_turns_played || 0) > 0);
    document.getElementById("spinBonusAdBtn").classList.toggle("hidden", !u.pending_ad_spin);

    renderMines(u);
    if (u.active_crash_game && !crashRound) {
      resumeCrashIfActive(u.active_crash_game);
    }
  }

  window.DLV_GAMES = {
    init() {
      initBigSmall();
      initMines();
      initCrash();
      initSpin();
      initPlinko();
      initScratch();
      document.addEventListener("dlv:game", (e) => {
        if (e.detail === "plinko" && !plinkoBusy) drawPlinko();
        else if (e.detail === "crash" && !crashRound) drawCrash(1.0, false, null);
        else if (e.detail === "spin_wheel" && !spinBusy) drawWheel(wheelAng);
      });
    },
    syncUI,
  };
})();
