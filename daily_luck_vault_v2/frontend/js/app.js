/* ============================================================================
   Daily Luck Vault v2 — Main App Controller, Adsgram, Activity Feed & PoW Ring
   ============================================================================ */

(function () {
  const { tg, ctx, api, sfx, haptic, toast, fmt, burstConfetti, showTab, showGame } = window.DLV;

  const state = {
    user: null,
    displayedBal: 0,
    cfg: {
      vc_to_usd_rate: 0.000003,
      ton_price_usd: 5.0,
      adsgram_block_id: "",
      max_daily_ad_refills: 2,
      withdraw_min_ads_watched: 15,
      withdraw_min_streak_days: 5,
    },
  };
  window.DLV_STATE = state;

  // Smooth balance count-up animation
  function animateBalance(target) {
    const start = state.displayedBal;
    if (start === target) {
      document.getElementById("hdrBalance").textContent = fmt(target);
      document.getElementById("heroBalance").textContent = fmt(target);
      return;
    }
    const t0 = performance.now(), dur = 420;
    const step = (now) => {
      const t = Math.min(1, (now - t0) / dur);
      const val = Math.round(start + (target - start) * (1 - Math.pow(1 - t, 3)));
      document.getElementById("hdrBalance").textContent = fmt(val);
      document.getElementById("heroBalance").textContent = fmt(val);
      if (t < 1) requestAnimationFrame(step);
      else state.displayedBal = target;
    };
    requestAnimationFrame(step);
  }

  function renderStreakRail(days) {
    const el = document.getElementById("streakRail");
    if (!el) return;
    const cur = Math.min(5, Math.max(0, Number(days || 0)));
    el.innerHTML = [1, 2, 3, 4, 5]
      .map((d) => `<div class="s-node ${d <= cur ? "on" : ""}"><strong>D${d}</strong><span>+${50 + (d - 1) * 25}</span></div>`)
      .join("");
  }

  function renderUser() {
    const u = state.user;
    if (!u) return;
    const usd = u.coins_balance * Number(state.cfg.vc_to_usd_rate || 0.000003);
    const ton = Number(state.cfg.ton_price_usd || 5) > 0 ? usd / Number(state.cfg.ton_price_usd) : 0;

    document.getElementById("hdrUser").textContent = `@${u.username}`;
    document.getElementById("hdrStreak").textContent = String(u.streak_days || 0);
    animateBalance(Number(u.coins_balance || 0));
    document.getElementById("heroUsd").textContent = `$${usd.toFixed(4)}`;
    document.getElementById("heroTon").textContent = `${ton.toFixed(6)} TON`;

    const vb = document.getElementById("verifyBadge");
    vb.textContent = u.is_verified_user ? "Verified ✓" : "Play 1 turn";
    vb.classList.toggle("ok", Boolean(u.is_verified_user));

    document.getElementById("kpiStreak").textContent = String(u.streak_days || 0);
    document.getElementById("kpiAds").textContent = String(u.total_ads_watched || 0);
    document.getElementById("kpiRefs").textContent = String(u.verified_referrals_count || 0);

    document.getElementById("streakTag").textContent = `${u.streak_days || 0}/${state.cfg.withdraw_min_streak_days || 5}`;
    renderStreakRail(u.streak_days || 0);

    const today = new Date().toISOString().slice(0, 10);
    const claimed = u.last_checkin_date && String(u.last_checkin_date).startsWith(today);
    const sb = document.getElementById("claimStreakBtn");
    sb.disabled = Boolean(claimed);
    sb.textContent = claimed ? "Claimed Today ✓ (00:00 UTC Reset)" : "Claim Daily Bonus";

    const lim = u.game_limits || {};
    ["big_small", "mines", "crash", "spin_wheel", "plinko"].forEach((g) => {
      const chip = document.getElementById(`home-turn-${g}`);
      if (!chip) return;
      const n = Number(lim[`${g}_turns`] || 0);
      chip.textContent = String(n);
      chip.classList.toggle("zero", n <= 0);
    });

    const reqAds = Number(state.cfg.withdraw_min_ads_watched || 15);
    const doneAds = Number(u.total_ads_watched || 0);
    document.getElementById("adLockTxt").textContent = `${doneAds} / ${reqAds}`;
    document.getElementById("adLockBar").style.width = `${Math.min(100, (doneAds / reqAds) * 100)}%`;
    document.getElementById("refillCapBadge").textContent = `${lim.ad_extra_chances_used || 0} / ${state.cfg.max_daily_ad_refills || 2}`;

    if (u.ton_wallet) {
      const wi = document.getElementById("walletInput");
      if (wi && !wi.value) wi.value = u.ton_wallet;
    }

    if (window.DLV_GAMES) window.DLV_GAMES.syncUI(u);
  }

  function renderHistory(rows) {
    const el = document.getElementById("activityList");
    if (!el) return;
    if (!rows || !rows.length) {
      el.innerHTML = `<div class="empty-msg">Play any game to see your live Vault feed!</div>`;
      return;
    }
    const icons = { big_small: "🎲", mines: "💎", crash: "🚀", spin_wheel: "🎡", plinko: "🟣" };
    el.innerHTML = rows.slice(0, 6).map((r) => {
      const delta = Number(r.net_delta || 0);
      const cls = delta > 0 ? "emerald" : delta < 0 ? "" : "gold";
      return `<div class="act-row">
        <span class="act-left">${icons[r.game_name] || "🎮"} ${String(r.game_name || "").replace("_", " ").toUpperCase()}</span>
        <span class="act-val mono ${cls}">${delta > 0 ? "+" : ""}${fmt(delta)} VC</span>
      </div>`;
    }).join("");
  }

  function renderPool(pool) {
    if (!pool) return;
    document.getElementById("poolBal").textContent = `$${Number(pool.balance_usd || 0).toFixed(4)}`;
    document.getElementById("poolViews").textContent = fmt(pool.total_ad_impressions || 0);
  }

  function renderReferrals(refs) {
    if (!refs) return;
    document.getElementById("refUrlInput").value = refs.referral_link;
    document.getElementById("refBadge").textContent = `${refs.verified_referrals_count} verified`;
    document.getElementById("refTotal").textContent = String(refs.total_referrals_count);
    document.getElementById("refVerified").textContent = String(refs.verified_referrals_count);
    document.getElementById("refPending").textContent = String(refs.pending_referrals_count);

    const list = document.getElementById("inviteList");
    if (!refs.invitees || !refs.invitees.length) {
      list.innerHTML = "";
      return;
    }
    list.innerHTML = refs.invitees.slice(0, 6).map((i) =>
      `<div class="inv-row"><span>@${i.username || i.user_id}</span><span class="${i.is_verified_user ? "emerald" : "gold"}">${i.is_verified_user ? "Verified ✓" : "Pending 1st turn"}</span></div>`
    ).join("");
  }

  function renderEligibility(elig) {
    if (!elig) return;
    const tag = document.getElementById("wdTag");
    tag.textContent = elig.eligible ? "ELIGIBLE ✓" : "LOCKED";
    tag.className = `badge mono ${elig.eligible ? "badge-emerald" : "badge-red"}`;

    const checks = elig.checks || {};
    const rows = [
      ["time_lock", (c) => `${c.current}/${c.required}d`],
      ["verified_lock", (c) => `${c.current}/${c.required} refs`],
      ["monetized_lock", (c) => `${c.current}/${c.required} ads`],
      ["balance_lock", (c) => `${fmt(c.current)}/${fmt(c.required)}`],
      ["weekly_window", (c) => (c.passed ? "OPEN" : "CLOSED")],
      ["pool_funded", (c) => `$${Number(c.current_usd).toFixed(4)}`],
    ].filter(([k]) => checks[k]);

    const passed = rows.filter(([k]) => checks[k].passed).length;
    const pct = Math.round((passed / Math.max(1, rows.length)) * 100);
    const arc = document.getElementById("powRingArc");
    const circ = 220;
    arc.style.strokeDashoffset = String(circ - (circ * pct) / 100);
    arc.setAttribute("stroke", elig.eligible ? "#10b981" : "#f6b73c");
    document.getElementById("powRingPct").textContent = `${pct}%`;

    document.getElementById("powList").innerHTML = rows
      .map(([k, fmtFn]) => {
        const c = checks[k];
        return `<li class="pow-row ${c.passed ? "ok" : ""}"><span>${c.passed ? "✅" : "🔒"} ${c.label}</span><span class="mono">${fmtFn(c)}</span></li>`;
      })
      .join("");

    document.getElementById("wdUsd").textContent = `$${Number(elig.estimate.usd_value).toFixed(4)}`;
    document.getElementById("wdTon").textContent = `${Number(elig.estimate.ton_estimate).toFixed(6)} TON`;
    document.getElementById("wdSubmitBtn").disabled = !elig.eligible;
    document.getElementById("wdReason").textContent = elig.eligible ? "All checks passed! Enter your TON wallet above." : (elig.lock_reason || "");
  }

  function simAdModal(label) {
    return new Promise((resolve) => {
      const m = document.getElementById("adModal");
      const title = document.getElementById("adModalTitle");
      const timerEl = document.getElementById("adTimer");
      const bar = document.getElementById("adBar");
      const claim = document.getElementById("adClaimBtn");
      const cancel = document.getElementById("adCancelBtn");

      title.textContent = label || "Short Rewarded Ad";
      claim.disabled = true; bar.style.width = "0%";
      m.classList.remove("hidden");

      const total = 3;
      let rem = total;
      timerEl.textContent = String(rem);
      const id = setInterval(() => {
        rem -= 1;
        bar.style.width = `${Math.min(100, ((total - rem) / total) * 100)}%`;
        if (rem <= 0) { clearInterval(id); timerEl.textContent = "✓"; claim.disabled = false; }
        else timerEl.textContent = String(rem);
      }, 1000);

      const done = (ok) => { clearInterval(id); m.classList.add("hidden"); claim.onclick = cancel.onclick = null; resolve(ok); };
      claim.onclick = () => done(true);
      cancel.onclick = () => done(false);
    });
  }

  async function watchAd(rewardType, targetGame = null) {
    if (!state.user) return;
    const labels = {
      coins: "Watch Ad · +50 VC",
      extra_turn: `Watch Ad · +1 ${String(targetGame || "").replace("_", " ")} Turn`,
      mines_rescue: "Watch Ad · Defuse Bomb",
      spin_again: "Watch Ad · Bonus Spin",
    };
    try {
      let ok = false;
      const bid = state.cfg.adsgram_block_id;
      if (bid && window.Adsgram && typeof window.Adsgram.init === "function") {
        await window.Adsgram.init({ blockId: String(bid) }).show();
        ok = true;
      } else {
        ok = await simAdModal(labels[rewardType]);
      }
      if (!ok) { toast("Ad closed early — reward skipped.", "info"); return; }

      if (state.cfg.require_s2s_ads) {
        toast("Verifying ad completion with Adsgram…", "info");
        setTimeout(async () => {
          const fresh = await api.getUser(ctx.userId);
          setUser(fresh.user); refreshSecondary();
        }, 2200);
        return;
      }

      const txId = `ad_${ctx.userId}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const res = await api.watchAd(ctx.userId, rewardType, targetGame, txId);
      setUser(res.user);
      sfx.coin(); haptic("success"); burstConfetti(22); toast(res.message, "ok");
      refreshSecondary();
    } catch (err) { toast(err.message || "Ad reward failed.", "err"); }
  }

  async function refreshSecondary() {
    if (!state.user) return;
    const [p, r, e, h] = await Promise.allSettled([
      api.pool(), api.referrals(ctx.userId), api.eligibility(ctx.userId), api.history(ctx.userId, 8),
    ]);
    if (p.status === "fulfilled") renderPool(p.value.reward_pool);
    if (r.status === "fulfilled") renderReferrals(r.value.referrals);
    if (e.status === "fulfilled") renderEligibility(e.value.eligibility);
    if (h.status === "fulfilled") renderHistory(h.value.history);
  }

  function setUser(u) { state.user = u; renderUser(); }

  function bindEvents() {
    document.querySelectorAll(".dock-btn").forEach((b) =>
      b.addEventListener("click", () => { sfx.click(); showTab(b.dataset.tab); refreshSecondary(); })
    );
    document.querySelectorAll("[data-tab-jump]").forEach((b) =>
      b.addEventListener("click", () => { sfx.click(); showTab(b.dataset.tabJump); })
    );
    document.querySelectorAll("[data-open-game]").forEach((b) =>
      b.addEventListener("click", () => { sfx.click(); showTab("games"); showGame(b.dataset.openGame); })
    );
    document.querySelectorAll("[data-game-switch]").forEach((b) =>
      b.addEventListener("click", () => { sfx.click(); showGame(b.dataset.gameSwitch); })
    );
    document.querySelectorAll("[data-bet-to]").forEach((b) =>
      b.addEventListener("click", () => { sfx.click(); document.getElementById(b.dataset.betTo).value = b.dataset.v; })
    );

    const syncSoundIcon = () => {
      document.getElementById("soundIconOn").classList.toggle("hidden", !sfx.isOn());
      document.getElementById("soundIconOff").classList.toggle("hidden", sfx.isOn());
    };
    syncSoundIcon();
    document.getElementById("soundBtn").addEventListener("click", () => {
      const on = sfx.toggle(); syncSoundIcon(); toast(on ? "Sound ON" : "Sound Muted", "info", 1400);
    });

    document.getElementById("claimStreakBtn").addEventListener("click", async () => {
      try {
        const res = await api.claimStreak(ctx.userId);
        setUser(res.user); sfx.win(); haptic("success"); burstConfetti(42); toast(res.message, "ok"); refreshSecondary();
      } catch (err) { toast(err.message, "err"); }
    });

    document.getElementById("adCoinsBtn").addEventListener("click", () => watchAd("coins"));
    document.getElementById("adTurnBtn").addEventListener("click", () => watchAd("extra_turn", document.getElementById("refillGameSel").value));

    document.getElementById("copyRefBtn").addEventListener("click", async () => {
      const val = document.getElementById("refUrlInput").value;
      try { await navigator.clipboard.writeText(val); }
      catch (_e) { const i = document.getElementById("refUrlInput"); i.select(); document.execCommand("copy"); }
      toast("Referral link copied!", "ok");
    });

    document.getElementById("shareRefBtn").addEventListener("click", () => {
      const url = document.getElementById("refUrlInput").value;
      const text = encodeURIComponent("Play Daily Luck Vault with me — 5 Free-to-Play arcade games inside Telegram (+500 VC bonus)!");
      const link = `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${text}`;
      if (tg && typeof tg.openTelegramLink === "function") tg.openTelegramLink(link);
      else window.open(link, "_blank", "noopener");
    });

    document.getElementById("wdSubmitBtn").addEventListener("click", async () => {
      const w = document.getElementById("walletInput").value.trim();
      if (!w) { toast("Enter your TON wallet address.", "err"); return; }
      try {
        const res = await api.withdraw(ctx.userId, w);
        setUser(res.user); sfx.jackpot(); haptic("success"); burstConfetti(60); toast(res.message, "ok", 4800); refreshSecondary();
      } catch (err) { toast(err.message, "err"); }
    });
  }

  async function boot() {
    if (!ctx.isTelegram) {
      document.getElementById("demoStrip").classList.remove("hidden");
      document.getElementById("demoIdTag").textContent = `ID ${ctx.userId}`;
    }
    bindEvents();
    window.DLV_GAMES.init();

    try { Object.assign(state.cfg, await api.config()); } catch (_e) {}
    try {
      const reg = await api.register(ctx.userId, ctx.username, ctx.referredBy);
      setUser(reg.user);
      if (reg.created) { sfx.win(); toast(reg.message, "ok", 4000); }
      await refreshSecondary();
    } catch (err) {
      document.getElementById("hdrUser").textContent = "Offline";
      toast(`Backend unreachable: ${err.message}`, "err", 5000);
    } finally {
      setTimeout(() => document.getElementById("bootSplash").classList.add("done"), 360);
    }
  }

  window.DLV_APP = { setUser, refreshSecondary, watchAd };
  document.addEventListener("DOMContentLoaded", boot);
})();
