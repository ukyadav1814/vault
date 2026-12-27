/* ============================================================================
   Daily Luck Vault v2 — High-DPI Interactive Game Graphics & Engines (v2.1)
   Fixed: Mines clickable idle grid + dynamic multipliers + double-tap guards,
   Crash clock-skew-proof timer, Plinko peg-aligned ripples, turn-aware buttons.
   ============================================================================ */

(function () {
  const { api, sfx, haptic, toast, fmt, burstConfetti } = window.DLV;

  const PLINKO_SLOTS = [10, 5, 2, 0.5, 0.2, 0.5, 2, 5, 10];
  const WHEEL = [
    { label: "+5 VC", c1: "#1e293b", c2: "#0f172a", txt: "#f8fafc" },
    { label: "+25 VC", c1: "#6366f1", c2: "#3730a3", txt: "#eef2ff" },
    { label: "+5 VC", c1: "#1e293b", c2: "#0f172a", txt: "#f8fafc" },
    { label: "AD SPIN", c1: "#14b8a6", c2: "#0f766e", txt: "#ecfeff" },
    { label: "+5 VC", c1: "#1e293b", c2: "#0f172a", txt: "#f8fafc" },
    { label: "+25 VC", c1: "#6366f1", c2: "#3730a3", txt: "#eef2ff" },
    { label: "+5 VC", c1: "#1e293b", c2: "#0f172a", txt: "#f8fafc" },
    { label: "1000 VC", c1: "#f59e0b", c2: "#92400e", txt: "#fffbeb" },
  ];

  let bsSide = "small", bsBusy = false;
  let minesBusy = false, minesPost = null;
  let crashBusy = false, crashRound = null, crashRaf = null, crashPoll = null;
  let crashMult = 1.0, crashPts = [], crashStartPerf = 0, crashElapsedOffset = 0;
  let crashStars = Array.from({ length: 42 }, () => ({
    x: Math.random() * 420, y: Math.random() * 250, r: 0.6 + Math.random() * 1.4, s: 0.3 + Math.random() * 1.1,
  }));
  let spinBusy = false, wheelAng = 0, ledPhase = 0;
  let plinkoBusy = false, plinkoHist = [], plinkoFlash = -1, pegGlow = {};
  let scratchBusy = false, scratchActive = null, scratchDrawing = false, scratchRevealed = false, scratchMoves = 0;

  const getUser = () => (window.DLV_STATE ? window.DLV_STATE.user : null);
  const getCfg = () => (window.DLV_STATE && window.DLV_STATE.cfg ? window.DLV_STATE.cfg : {});
  const setUser = (u) => window.DLV_APP && window.DLV_APP.setUser(u);
  const refreshMeta = () => window.DLV_APP && window.DLV_APP.refreshSecondary();

  function readBet(id) {
    const cfg = getCfg();
    const minBet = Number(cfg.min_bet_vc || 10);
    const maxBet = Number(cfg.max_bet_vc || 100);
    const input = document.getElementById(id);
    const val = Math.round(Number(input ? input.value : 20));
    if (Number.isNaN(val) || val < minBet || val > maxBet) {
      toast(`Bet must be between ${minBet} and ${maxBet} VC.`, "err");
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
      toast("Verified! Your referrer unlocked +500 VC bonus.", "ok", 4200);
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
        sfx.click();
        bsSide = btn.dataset.bsSide;
        document.querySelectorAll("[data-bs-side]").forEach((b) =>
          b.classList.toggle("active", b.dataset.bsSide === bsSide)
        );
      });
    });

    document.getElementById("bsRollBtn").addEventListener("click", async () => {
      if (bsBusy) return;
      const bet = readBet("bsBet"), u = getUser();
      if (!bet || !u) return;
      if (Number((u.game_limits || {}).big_small_turns || 0) <= 0) {
        toast("No turns left — watch an ad below to refill!", "info");
        return;
      }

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
      }, 60);

      try {
        const res = await api.play("big_small", { user_id: u.user_id, choice: bsSide, bet });
        await new Promise((r) => setTimeout(r, 520));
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
          sfx.win(); haptic("success"); burstConfetti(38);
          toast(`WIN +${out.payout} VC!`, "ok");
        } else {
          aura.className = "die-aura loss";
          sfx.boom(); haptic("error");
          toast(`Rolled ${out.rolled_value} (${out.rolled_side.toUpperCase()})`, "err");
        }
      } catch (err) {
        clearInterval(tick);
        die.classList.remove("rolling");
        die.textContent = "?";
        msg.textContent = err.message;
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
  // 2. MINES 5x5 (ALL 25 boxes alive & clickable even before Arm!)
  // ------------------------------------------------------------------
  function updateIdleMinesPreview() {
    const mc = Number((document.getElementById("minesCount") || {}).value || 3);
    const el = document.getElementById("mNextMult");
    if (el) el.textContent = `${calcMineMult(mc, 1).toFixed(2)}×`;
  }

  function renderMines(u) {
    const board = document.getElementById("minesBoard");
    const setup = document.getElementById("minesSetupBox");
    const play = document.getElementById("minesPlayBox");
    const rescue = document.getElementById("minesRescueBox");
    const call = document.getElementById("minesCallout");
    const cashBtn = document.getElementById("minesCashBtn");
    const startBtn = document.getElementById("minesStartBtn");
    if (!board) return;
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

    // Idle or post-round reveal state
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
      else if (minesPost && minesPost.lost && jp === i) { t.classList.add("jackpot"); t.innerHTML = "👑<br>+1000"; }
      else if (minesSet.has(i)) { t.classList.add("bomb-dim"); t.textContent = "💣"; }
      else if (safeSet.has(i)) { t.classList.add("gem"); t.textContent = "💎"; }
      else {
        t.textContent = "✦";
        t.style.opacity = canQuickStart ? "0.75" : "0.28";
      }
      // Make all 25 tiles clickable when idle: 1-tap auto-starts & reveals tile!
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
    const bet = readBet("minesBet"), u = getUser();
    const mc = Number(document.getElementById("minesCount").value || 3);
    if (!bet || !u) return;
    if (Number((u.game_limits || {}).mines_turns || 0) <= 0) {
      toast("No Mines turns left — watch an ad below to refill!", "info");
      return;
    }

    minesBusy = true;
    sfx.click();
    try {
      const startRes = await api.play("mines", {
        user_id: u.user_id, action: "start", bet, mines_count: mc,
      });
      minesPost = null;
      verToast(startRes.verification_event);
      setUser(startRes.user);
      // Immediately reveal the exact tile the player tapped
      const revRes = await api.play("mines", {
        user_id: u.user_id,
        action: "reveal",
        round_id: startRes.result.round.round_id,
        tile_index: tileIdx,
      });
      handleMineRevealOutcome(revRes, [], tileIdx);
    } catch (err) {
      toast(err.message, "err");
    } finally {
      minesBusy = false;
      renderMines(getUser());
    }
  }

  function handleMineRevealOutcome(res, priorRevealed, idx) {
    const out = res.result;
    if (out.event === "safe_tile") {
      sfx.coin(); haptic("light");
    } else if (out.event === "board_cleared") {
      minesPost = { mines: out.mine_positions, safe: [...priorRevealed, idx], lost: false, msg: out.message };
      sfx.jackpot(); haptic("success"); burstConfetti(70); toast(out.message, "ok", 4200);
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
      renderMines(getUser());
    }
  }

  function initMines() {
    const mcSel = document.getElementById("minesCount");
    if (mcSel) mcSel.addEventListener("change", () => {
      const u = getUser();
      if (!u || !u.active_mines_game) updateIdleMinesPreview();
    });

    document.getElementById("minesStartBtn").addEventListener("click", async () => {
      if (minesBusy) return;
      const bet = readBet("minesBet"), u = getUser();
      const mc = Number(document.getElementById("minesCount").value || 3);
      if (!bet || !u) return;
      minesBusy = true;
      sfx.click();
      try {
        const res = await api.play("mines", { user_id: u.user_id, action: "start", bet, mines_count: mc });
        minesPost = null;
        setUser(res.user);
        verToast(res.verification_event);
        toast(res.result.message, "info");
      } catch (err) {
        toast(err.message, "err");
      } finally {
        minesBusy = false;
        renderMines(getUser());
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
        sfx.win(); haptic("success"); burstConfetti(48); toast(res.result.message, "ok");
        refreshMeta();
      } catch (err) {
        toast(err.message, "err");
      } finally {
        minesBusy = false;
        renderMines(getUser());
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
          mines: res.result.mine_positions, safe: a.revealed_tiles || [],
          jackpot: res.result.near_miss_jackpot_tile, hit: a.pending_bomb_tile,
          lost: true, msg: res.result.message,
        };
        setUser(res.user);
        refreshMeta();
      } catch (err) {
        toast(err.message, "err");
      } finally {
        minesBusy = false;
        renderMines(getUser());
      }
    };
    document.getElementById("minesGiveUpBtn").addEventListener("click", giveUp);
    document.getElementById("minesAcceptLossBtn").addEventListener("click", giveUp);
    document.getElementById("minesRescueBtn").addEventListener("click", () => window.DLV_APP.watchAd("mines_rescue"));
    document.getElementById("minesRefillBtn").addEventListener("click", () => window.DLV_APP.watchAd("extra_turn", "mines"));
  }

  // ------------------------------------------------------------------
  // 3. CRASH ROCKET (Clock-Skew-Proof + Double-Tap Safe)
  // ------------------------------------------------------------------
  function drawCrash(mult, busted = false, tipMult = null) {
    const c = document.getElementById("crashCanvas");
    if (!c) return;
    const ctx = c.getContext("2d");
    const w = c.width, h = c.height;
    ctx.clearRect(0, 0, w, h);

    for (const st of crashStars) {
      if (crashRound) { st.x -= st.s * 1.4; st.y += st.s * 0.4; }
      if (st.x < 0) st.x = w;
      if (st.y > h) st.y = 0;
      ctx.fillStyle = `rgba(226,232,240,${0.25 + st.r * 0.25})`;
      ctx.beginPath(); ctx.arc(st.x, st.y, st.r, 0, Math.PI * 2); ctx.fill();
    }

    ctx.strokeStyle = "rgba(148,163,184,0.08)";
    ctx.lineWidth = 1;
    for (let y = 40; y < h; y += 50) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }

    const px = 30, py = 28;
    const maxVis = Math.max(2.2, mult * 1.18, tipMult ? tipMult * 1.18 : 0);
    const yFor = (m) => h - py - Math.min(1, Math.log(Math.max(1, m)) / Math.log(maxVis)) * (h - py * 2.1);

    if (tipMult) {
      const ty = yFor(tipMult);
      ctx.save();
      ctx.setLineDash([6, 5]);
      ctx.strokeStyle = "rgba(246,183,60,0.85)";
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(0, ty); ctx.lineTo(w, ty); ctx.stroke();
      ctx.fillStyle = "#ffe399";
      ctx.font = "bold 11px JetBrains Mono, monospace";
      ctx.fillText(`TIP ${tipMult.toFixed(2)}×`, 10, Math.max(14, ty - 6));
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
    grad.addColorStop(0, busted ? "rgba(239,68,68,0.38)" : "rgba(16,185,129,0.36)");
    grad.addColorStop(1, "rgba(16,185,129,0.01)");
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    coords.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.strokeStyle = busted ? "#f87171" : "#34d399";
    ctx.lineWidth = 4;
    ctx.shadowColor = busted ? "#ef4444" : "#10b981";
    ctx.shadowBlur = 12;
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

  function launchCrashAnim(round, initialElapsedSec = 0) {
    stopCrash();
    crashRound = round;
    crashPts = [1.0];
    crashStartPerf = performance.now();
    crashElapsedOffset = Math.max(0, Number(initialElapsedSec || 0));

    document.getElementById("crashLaunchBtn").classList.add("hidden");
    document.getElementById("crashEjectBtn").classList.remove("hidden");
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
      document.getElementById("crashEjectBtn").textContent = `Eject (${Math.round(round.bet * crashMult)} VC)`;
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
          stopCrash();
          crashRound = null;
          const cp = Number(out.crash_point);
          const tip = Number(out.near_miss_tip);
          big.className = "crash-big mono bust";
          big.textContent = `${cp.toFixed(2)}×`;
          sub.textContent = `Near-Miss Tip: ${tip.toFixed(2)}×`;
          sub.classList.remove("hidden");
          document.getElementById("crashLaunchBtn").classList.remove("hidden");
          document.getElementById("crashEjectBtn").classList.add("hidden");
          drawCrash(cp, true, tip);
          sfx.boom(); haptic("error"); toast(out.near_miss_message, "err", 4200);
          setUser(res.user);
          refreshMeta();
        } else if (out && typeof out.elapsed_seconds === "number") {
          // Gently keep client timer aligned to server clock
          crashElapsedOffset = out.elapsed_seconds;
          crashStartPerf = performance.now();
        }
      } catch (_e) {}
    }, 180);
  }

  function initCrash() {
    drawCrash(1.0, false, null);
    document.getElementById("crashLaunchBtn").addEventListener("click", async () => {
      if (crashBusy || crashRound) return;
      const bet = readBet("crashBet"), u = getUser();
      if (!bet || !u) return;
      if (Number((u.game_limits || {}).crash_turns || 0) <= 0) {
        toast("No Crash turns left — watch an ad below to refill!", "info");
        return;
      }
      crashBusy = true;
      sfx.click();
      try {
        const res = await api.play("crash", { user_id: u.user_id, action: "start", bet });
        setUser(res.user);
        verToast(res.verification_event);
        launchCrashAnim(res.result.round, 0);
      } catch (err) {
        toast(err.message, "err");
      } finally {
        crashBusy = false;
      }
    });

    document.getElementById("crashEjectBtn").addEventListener("click", async () => {
      if (crashBusy || !crashRound) return;
      crashBusy = true;
      const u = getUser(), round = crashRound, snap = Number(crashMult.toFixed(2));
      stopCrash();
      crashRound = null;
      document.getElementById("crashLaunchBtn").classList.remove("hidden");
      document.getElementById("crashEjectBtn").classList.add("hidden");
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
          sfx.win(); haptic("success"); burstConfetti(45); toast(out.message, "ok");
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
        toast(err.message, "err");
      } finally {
        crashBusy = false;
        syncUI(getUser());
      }
    });

    document.getElementById("crashRefillBtn").addEventListener("click", () =>
      window.DLV_APP.watchAd("extra_turn", "crash")
    );
  }

  // ------------------------------------------------------------------
  // 4. LUCKY SPIN WHEEL (Brass Rim + 16 LED Bulbs + Battery-Safe Loop)
  // ------------------------------------------------------------------
  function drawWheel(rot = 0) {
    const c = document.getElementById("spinCanvas");
    if (!c) return;
    const ctx = c.getContext("2d");
    const cx = c.width / 2, cy = c.height / 2, outerR = cx - 4, wheelR = outerR - 18;
    const arc = (Math.PI * 2) / WHEEL.length;
    ctx.clearRect(0, 0, c.width, c.height);

    const bezel = ctx.createRadialGradient(cx, cy, wheelR, cx, cy, outerR);
    bezel.addColorStop(0, "#78350f"); bezel.addColorStop(0.5, "#f6b73c"); bezel.addColorStop(1, "#451a03");
    ctx.beginPath(); ctx.arc(cx, cy, outerR, 0, Math.PI * 2); ctx.fillStyle = bezel; ctx.fill();

    for (let b = 0; b < 16; b++) {
      const a = (b / 16) * Math.PI * 2;
      const bx = cx + Math.cos(a) * (wheelR + 9);
      const by = cy + Math.sin(a) * (wheelR + 9);
      const lit = (b + ledPhase) % 2 === 0;
      ctx.beginPath(); ctx.arc(bx, by, 3.6, 0, Math.PI * 2);
      ctx.fillStyle = lit ? "#fff4bd" : "#5c3b07";
      if (lit) { ctx.shadowColor = "#ffe399"; ctx.shadowBlur = 8; }
      ctx.fill(); ctx.shadowBlur = 0;
    }

    WHEEL.forEach((s, i) => {
      const a0 = rot + i * arc, a1 = a0 + arc;
      const grad = ctx.createRadialGradient(cx, cy, 18, cx, cy, wheelR);
      grad.addColorStop(0, s.c2); grad.addColorStop(1, s.c1);
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, wheelR, a0, a1); ctx.closePath();
      ctx.fillStyle = grad; ctx.fill();
      ctx.strokeStyle = "rgba(246,183,60,0.65)"; ctx.lineWidth = 2; ctx.stroke();

      ctx.save();
      ctx.translate(cx, cy); ctx.rotate(a0 + arc / 2);
      ctx.textAlign = "right"; ctx.fillStyle = s.txt;
      ctx.font = "900 13px Outfit, sans-serif";
      ctx.fillText(s.label, wheelR - 18, 5);
      ctx.restore();
    });

    const cap = ctx.createRadialGradient(cx - 6, cy - 6, 4, cx, cy, 28);
    cap.addColorStop(0, "#fff1b8"); cap.addColorStop(0.6, "#f6b73c"); cap.addColorStop(1, "#92400e");
    ctx.beginPath(); ctx.arc(cx, cy, 27, 0, Math.PI * 2); ctx.fillStyle = cap; ctx.fill();
    ctx.lineWidth = 3; ctx.strokeStyle = "#1a1204"; ctx.stroke();
    ctx.fillStyle = "#1a1204"; ctx.font = "900 11px Outfit, sans-serif";
    ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText("VAULT", cx, cy);
  }

  function spinToSlice(idx) {
    return new Promise((resolve) => {
      const arc = (Math.PI * 2) / WHEEL.length;
      const pointer = -Math.PI / 2;
      const localCenter = idx * arc + arc / 2;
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
          if (flapper) { flapper.classList.add("tick"); setTimeout(() => flapper.classList.remove("tick"), 60); }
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
        if (out.is_jackpot) { sfx.jackpot(); haptic("success"); burstConfetti(90); toast("JACKPOT +1,000 VC!!", "ok", 5200); }
        else if (out.grants_ad_spin) { sfx.coin(); haptic("warning"); toast(out.message, "info", 4200); }
        else { sfx.coin(); haptic("light"); burstConfetti(18); toast(out.message, "ok"); }
      } catch (err) {
        msg.textContent = err.message;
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
  // 5. PLINKO PYRAMID (Aligned Peg Impact Ripples + Comet Orb)
  // ------------------------------------------------------------------
  function pGeom(c) {
    return { w: c.width, h: c.height, rows: 8, topY: 36, botY: c.height - 54, colGap: 38, rowGap: (c.height - 90) / 8, cx: c.width / 2 };
  }

  function drawPlinko(ball = null, trail = []) {
    const c = document.getElementById("plinkoCanvas");
    if (!c) return;
    const ctx = c.getContext("2d");
    const g = pGeom(c);
    ctx.clearRect(0, 0, g.w, g.h);

    const now = performance.now();
    for (let r = 0; r < g.rows; r++) {
      const cnt = r + 3, y = g.topY + r * g.rowGap, x0 = g.cx - ((cnt - 1) * g.colGap) / 2;
      for (let i = 0; i < cnt; i++) {
        const x = x0 + i * g.colGap;
        const glowAt = pegGlow[`${r}_${i}`] || 0;
        const age = now - glowAt;
        const hot = glowAt > 0 && age < 260;
        if (hot) {
          ctx.beginPath(); ctx.arc(x, y, 5 + (age / 260) * 9, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(246,183,60,${1 - age / 260})`; ctx.lineWidth = 2; ctx.stroke();
        }
        ctx.beginPath(); ctx.arc(x, y, 4.3, 0, Math.PI * 2);
        ctx.fillStyle = hot ? "#ffe399" : "rgba(226,232,240,0.82)";
        if (hot) { ctx.shadowColor = "#f6b73c"; ctx.shadowBlur = 12; }
        ctx.fill(); ctx.shadowBlur = 0;
      }
    }

    const sw = g.colGap - 4, sy = g.botY + 12, sx0 = g.cx - ((PLINKO_SLOTS.length - 1) * g.colGap) / 2;
    PLINKO_SLOTS.forEach((m, idx) => {
      const x = sx0 + idx * g.colGap;
      let fill = "#92400e";
      if (m >= 5) fill = "#059669";
      else if (m >= 2) fill = "#4f46e5";
      else if (m === 0.2) fill = "#991b1b";
      ctx.save();
      const bounce = idx === plinkoFlash ? 4 : 0;
      ctx.fillStyle = idx === plinkoFlash ? "#ffe399" : fill;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x - sw / 2, sy + bounce, sw, 30, 7);
      else ctx.rect(x - sw / 2, sy + bounce, sw, 30);
      ctx.fill();
      ctx.fillStyle = idx === plinkoFlash ? "#161004" : "#fff";
      ctx.font = "800 10px JetBrains Mono, monospace";
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(`${m}×`, x, sy + 15 + bounce);
      ctx.restore();
    });

    trail.forEach((pt, idx) => {
      const alpha = ((idx + 1) / (trail.length + 2)) * 0.45;
      ctx.beginPath(); ctx.arc(pt.x, pt.y, 4 + idx * 0.4, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(246,183,60,${alpha})`; ctx.fill();
    });

    if (ball) {
      ctx.beginPath(); ctx.arc(ball.x, ball.y, 9.5, 0, Math.PI * 2);
      ctx.fillStyle = "#ffe399"; ctx.shadowColor = "#f6b73c"; ctx.shadowBlur = 18;
      ctx.fill(); ctx.shadowBlur = 0;
    }
  }

  function animatePlinko(path, slotIdx) {
    return new Promise((resolve) => {
      const c = document.getElementById("plinkoCanvas");
      const g = pGeom(c);
      const pts = [{ x: g.cx, y: 12 }];
      const hitPegs = [];
      let rights = 0;
      for (let r = 0; r < path.length; r++) {
        const cnt = r + 3;
        const pegCol = Math.min(cnt - 1, Math.max(0, rights + 1));
        hitPegs.push(`${r}_${pegCol}`);
        rights += path[r] === "R" ? 1 : 0;
        pts.push({
          x: g.cx + (rights - (r + 1) / 2) * g.colGap,
          y: g.topY + (r + 1) * g.rowGap,
        });
      }
      pts.push({ x: g.cx + (slotIdx - 4) * g.colGap, y: g.botY + 20 });

      const trail = [], segMs = 135, totalSegs = pts.length - 1, t0 = performance.now();
      let lastSeg = -1;

      const step = (now) => {
        const el = now - t0;
        const seg = Math.min(totalSegs - 1, Math.floor(el / segMs));
        const lt = Math.min(1, (el - seg * segMs) / segMs);
        if (seg !== lastSeg && seg < hitPegs.length) {
          lastSeg = seg;
          sfx.peg();
          pegGlow[hitPegs[seg]] = now;
        }
        const a = pts[seg], b = pts[seg + 1];
        const cur = { x: a.x + (b.x - a.x) * lt, y: a.y + (b.y - a.y) * lt - Math.sin(lt * Math.PI) * 7 };
        trail.push(cur);
        if (trail.length > 9) trail.shift();
        drawPlinko(cur, trail);
        if (el < totalSegs * segMs) requestAnimationFrame(step);
        else {
          plinkoFlash = slotIdx;
          drawPlinko(pts[pts.length - 1], trail);
          setTimeout(() => { plinkoFlash = -1; drawPlinko(null, []); resolve(); }, 550);
        }
      };
      requestAnimationFrame(step);
    });
  }

  function initPlinko() {
    drawPlinko();
    document.getElementById("plinkoDropBtn").addEventListener("click", async () => {
      if (plinkoBusy) return;
      const bet = readBet("plinkoBet"), u = getUser();
      if (!bet || !u) return;
      if (Number((u.game_limits || {}).plinko_turns || 0) <= 0) {
        toast("No Plinko drops left — watch an ad below to refill!", "info");
        return;
      }
      plinkoBusy = true;
      const btn = document.getElementById("plinkoDropBtn");
      const msg = document.getElementById("plinkoMsg");
      btn.disabled = true;
      msg.textContent = "Dropping orb…";
      sfx.click();
      try {
        const res = await api.play("plinko", { user_id: u.user_id, bet });
        const out = res.result;
        await animatePlinko(out.path, out.slot_index);
        msg.textContent = out.message;
        plinkoHist.unshift(out.multiplier);
        plinkoHist = plinkoHist.slice(0, 7);
        document.getElementById("plinkoStrip").innerHTML = plinkoHist
          .map((m) => `<span class="p-chip ${m >= 1 ? "win" : "low"}">${m}×</span>`)
          .join("");
        setUser(res.user);
        verToast(res.verification_event);
        refreshMeta();
        if (out.multiplier >= 1) {
          sfx.win(); haptic("success"); burstConfetti(out.multiplier >= 5 ? 65 : 28); toast(out.message, "ok");
        } else {
          sfx.coin(); haptic("light"); toast(out.message, "info");
        }
      } catch (err) {
        msg.textContent = err.message;
        toast(err.message, "err");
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
  // 6. SCRATCH CARDS (5 Free/Day + up to 3 Ad Bonus Cards/Day)
  // ------------------------------------------------------------------
  function paintScratchFoil(locked = false) {
    const c = document.getElementById("scratchCanvas");
    if (!c) return;
    const ctx = c.getContext("2d");
    c.classList.remove("cleared");
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, c.width, c.height);

    const grad = ctx.createLinearGradient(0, 0, c.width, c.height);
    if (locked) {
      grad.addColorStop(0, "#1e293b");
      grad.addColorStop(0.5, "#334155");
      grad.addColorStop(1, "#1e293b");
    } else {
      grad.addColorStop(0, "#f59e0b");
      grad.addColorStop(0.32, "#fde68a");
      grad.addColorStop(0.65, "#d97706");
      grad.addColorStop(1, "#b45309");
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, c.width, c.height);

    // Subtle metallic diagonal sheen stripes
    ctx.fillStyle = "rgba(255,255,255,0.12)";
    for (let x = -c.height; x < c.width + c.height; x += 28) {
      ctx.beginPath();
      ctx.moveTo(x, 0); ctx.lineTo(x + 12, 0);
      ctx.lineTo(x - 40, c.height); ctx.lineTo(x - 52, c.height);
      ctx.closePath(); ctx.fill();
    }

    ctx.fillStyle = locked ? "#cbd5e1" : "#1c1304";
    ctx.font = "900 18px Outfit, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(locked ? "TAP 'GET SCRATCH CARD'" : "SCRATCH HERE TO REVEAL", c.width / 2, c.height / 2 - 10);
    ctx.font = "700 12px Outfit, sans-serif";
    ctx.fillText(locked ? "Win up to +250 VC" : "Rub with finger or mouse ✨", c.width / 2, c.height / 2 + 16);
  }

  function calcScratchedPercent(canvas) {
    const ctx = canvas.getContext("2d");
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let cleared = 0, total = 0;
    // Sample every 16th pixel for fast mobile performance
    for (let i = 3; i < data.length; i += 64) {
      total += 1;
      if (data[i] < 128) cleared += 1;
    }
    return total ? Math.round((cleared / total) * 100) : 0;
  }

  function finishScratchReveal() {
    if (!scratchActive || scratchRevealed) return;
    scratchRevealed = true;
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
      sfx.jackpot(); haptic("success"); burstConfetti(85);
      toast(out.message, "ok", 5000);
    } else {
      sfx.win(); haptic("success"); burstConfetti(out.payout >= 35 ? 45 : 22);
      toast(out.message, "ok", 3400);
    }
    scratchActive = null;
    syncUI(getUser());
  }

  function scratchAt(canvas, clientX, clientY) {
    if (!scratchActive || scratchRevealed) return;
    const rect = canvas.getBoundingClientRect();
    const x = ((clientX - rect.left) / rect.width) * canvas.width;
    const y = ((clientY - rect.top) / rect.height) * canvas.height;
    const ctx = canvas.getContext("2d");
    ctx.globalCompositeOperation = "destination-out";
    ctx.beginPath();
    ctx.arc(x, y, 24, 0, Math.PI * 2);
    ctx.fill();

    scratchMoves += 1;
    if (scratchMoves % 3 === 0) sfx.scratch();
    if (scratchMoves % 5 === 0) {
      const pct = calcScratchedPercent(canvas);
      document.getElementById("scratchPctBadge").textContent = `${pct}%`;
      if (pct >= 45) finishScratchReveal();
    }
  }

  function initScratch() {
    paintScratchFoil(true);
    const canvas = document.getElementById("scratchCanvas");
    if (canvas) {
      const start = (e) => {
        if (!scratchActive || scratchRevealed) return;
        scratchDrawing = true;
        const pt = e.touches ? e.touches[0] : e;
        scratchAt(canvas, pt.clientX, pt.clientY);
      };
      const move = (e) => {
        if (!scratchDrawing || !scratchActive || scratchRevealed) return;
        if (e.cancelable) e.preventDefault();
        const pt = e.touches ? e.touches[0] : e;
        scratchAt(canvas, pt.clientX, pt.clientY);
      };
      const end = () => { scratchDrawing = false; };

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

        const out = res.result;
        document.getElementById("scratchSymbols").textContent = out.symbols.join(" ");
        document.getElementById("scratchPrizeLabel").textContent = out.label;
        document.getElementById("scratchPrizeAmt").textContent = `+${out.payout} VC`;
        document.getElementById("scratchPctBadge").textContent = "0%";
        document.getElementById("scratchMsg").textContent = "Scratch the gold foil to reveal your prize!";
        document.getElementById("scratchQuickRevealBtn").classList.remove("hidden");
        document.getElementById("scratchNewBtn").disabled = true;
        document.getElementById("scratchNewBtn").textContent = "Scratch Card Ready!";
        paintScratchFoil(false);
        // Update turn badge immediately while keeping prize un-announced until scratched
        if (u.game_limits) {
          document.getElementById("scratchTurns").textContent = `${Number((res.user.game_limits || {}).scratch_turns || 0)} left`;
        }
      } catch (err) {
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

    // Scratch Card turn + 3/day ad refill state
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
      // Use tick-synced elapsed seconds if resuming mid-flight
      launchCrashAnim(u.active_crash_game, 0);
    }
  }

  window.DLV_GAMES = {
    init() { initBigSmall(); initMines(); initCrash(); initSpin(); initPlinko(); initScratch(); },
    syncUI,
  };
})();
