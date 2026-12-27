/* ============================================================================
   Daily Luck Vault v2.1 — Main App Controller, Real Adsgram Flow & Thresholds
   Transparency/Pool card hidden from public UI (still live in owner /admin).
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
      ad_reward_coins: 12,
      dev_mode: false,
      require_s2s_ads: false,
      max_daily_ad_refills: 2,
      scratch_max_daily_ad_refills: 3,
      withdraw_min_vc: 5000,
      withdraw_min_streak_days: 5,
      withdraw_min_verified_referrals: 2,
      withdraw_min_ads_watched: 15,
    },
  };
  window.DLV_STATE = state;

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

  function renderHomeThresholds(u) {
    const el = document.getElementById("homeThreshGrid");
    if (!el || !u) return;
    const minVc = Number(state.cfg.withdraw_min_vc || 5000);
    const reqStreak = Number(state.cfg.withdraw_min_streak_days || 5);
    const reqRefs = Number(state.cfg.withdraw_min_verified_referrals || 2);
    const reqAds = Number(state.cfg.withdraw_min_ads_watched || 15);
    const rate = Number(state.cfg.vc_to_usd_rate || 0.000003);
    const tonP = Number(state.cfg.ton_price_usd || 5.0);
    const minUsd = minVc * rate;
    const minTon = tonP > 0 ? minUsd / tonP : 0;

    const minVcEl = document.getElementById("homeMinVc");
    if (minVcEl) minVcEl.textContent = `${fmt(minVc)} VC`;
    const minUsdEl = document.getElementById("homeMinUsd");
    if (minUsdEl) minUsdEl.textContent = `$${minUsd.toFixed(3)}`;
    const minTonEl = document.getElementById("homeMinTon");
    if (minTonEl) minTonEl.textContent = `~${minTon.toFixed(3)} TON`;

    const items = [
      { label: "🔥 Streak", cur: Number(u.streak_days || 0), req: reqStreak, suffix: "d" },
      { label: "👥 Friends", cur: Number(u.verified_referrals_count || 0), req: reqRefs, suffix: "" },
      { label: "📺 Ads", cur: Number(u.total_ads_watched || 0), req: reqAds, suffix: "" },
      { label: "🪙 Coins", cur: Number(u.coins_balance || 0), req: minVc, suffix: "" },
    ];
    el.innerHTML = items.map((it) => {
      const ok = it.cur >= it.req;
      const pct = Math.min(100, Math.round((it.cur / Math.max(1, it.req)) * 100));
      return `<div class="thresh-item ${ok ? "ok" : ""}">
        <div class="thresh-top"><span>${it.label}</span><span class="mono">${fmt(it.cur)}/${fmt(it.req)}${it.suffix}</span></div>
        <div class="pow-bar"><div style="width:${pct}%"></div></div>
      </div>`;
    }).join("");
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

    const reqStreak = Number(state.cfg.withdraw_min_streak_days || 5);
    document.getElementById("streakTag").textContent = `${u.streak_days || 0}/${reqStreak}`;
    renderStreakRail(u.streak_days || 0);

    const today = new Date().toISOString().slice(0, 10);
    const claimed = u.last_checkin_date && String(u.last_checkin_date).startsWith(today);
    const sb = document.getElementById("claimStreakBtn");
    sb.disabled = Boolean(claimed);
    sb.textContent = claimed ? "Claimed Today ✓ (00:00 UTC Reset)" : "Claim Daily Bonus";
    const sAdBtn = document.getElementById("streakAdBonusBtn");
    if (sAdBtn) sAdBtn.classList.toggle("hidden", !claimed);

    const lim = u.game_limits || {};
    ["big_small", "mines", "crash", "spin_wheel", "plinko", "scratch"].forEach((g) => {
      const chip = document.getElementById(`home-turn-${g}`);
      if (!chip) return;
      const n = Number(lim[`${g}_turns`] || 0);
      chip.textContent = String(n);
      chip.classList.toggle("zero", n <= 0);
    });

    // Dynamic Watch-Ad reward labels (+12 VC default, configurable in .env / Render)
    const adVc = Number(state.cfg.ad_reward_coins || 12);
    const setTxt = (id, t) => { const el = document.getElementById(id); if (el) el.textContent = t; };
    setTxt("homeAdRewardTxt", `+${adVc} VC`);
    setTxt("homeAdBtn", `📺 Watch Ad Now (+${adVc} VC)`);
    setTxt("adCoinChip", `+${adVc} VC`);
    setTxt("adCoinsBtn", `Watch Ad (+${adVc} VC)`);
    setTxt("streakAdBonusBtn", `📺 Watch Ad for Extra +${adVc} VC`);
    setTxt("perkStreakAd", `+${adVc} Extra VC`);
    setTxt("homeScratchJumpBtn", `🎟 Scratch (${Number(lim.scratch_turns || 0)})`);

    const reqAds = Number(state.cfg.withdraw_min_ads_watched || 15);
    const doneAds = Number(u.total_ads_watched || 0);
    const adPct = `${Math.min(100, (doneAds / Math.max(1, reqAds)) * 100)}%`;
    setTxt("adLockTxt", `${doneAds} / ${reqAds}`);
    document.getElementById("adLockBar").style.width = adPct;
    setTxt("homeAdProgTxt", `${doneAds} / ${reqAds}`);
    const homeAdBar = document.getElementById("homeAdProgBar");
    if (homeAdBar) homeAdBar.style.width = adPct;
    const adRem = document.getElementById("adRemainingTxt");
    if (adRem) {
      const left = Math.max(0, reqAds - doneAds);
      adRem.textContent = left === 0 ? "✅ Ad threshold unlocked!" : `${left} more ads needed to unlock Cashout.`;
    }
    document.getElementById("refillCapBadge").textContent = `${lim.ad_extra_chances_used || 0} / ${state.cfg.max_daily_ad_refills || 2}`;

    const minVc = Number(state.cfg.withdraw_min_vc || 5000);
    const wdMinHint = document.getElementById("wdMinHint");
    if (wdMinHint) wdMinHint.textContent = fmt(minVc);
    const wdAmt = document.getElementById("wdAmountInput");
    if (wdAmt) wdAmt.min = String(minVc);

    if (u.ton_wallet) {
      const wi = document.getElementById("walletInput");
      if (wi && !wi.value) wi.value = u.ton_wallet;
    }

    renderHomeThresholds(u);
    if (window.DLV_GAMES) window.DLV_GAMES.syncUI(u);
  }

  function renderHistory(rows) {
    const el = document.getElementById("activityList");
    if (!el) return;
    if (!rows || !rows.length) {
      el.innerHTML = `<div class="empty-msg">Play any game to see your live Vault feed!</div>`;
      return;
    }
    const icons = { big_small: "🎲", mines: "💎", crash: "🚀", spin_wheel: "🎡", plinko: "🟣", scratch: "🎟" };
    el.innerHTML = rows.slice(0, 6).map((r) => {
      const delta = Number(r.net_delta || 0);
      const cls = delta > 0 ? "emerald" : delta < 0 ? "" : "gold";
      return `<div class="act-row">
        <span class="act-left">${icons[r.game_name] || "🎮"} ${String(r.game_name || "").replace("_", " ").toUpperCase()}</span>
        <span class="act-val mono ${cls}">${delta > 0 ? "+" : ""}${fmt(delta)} VC</span>
      </div>`;
    }).join("");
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

  // Public Cashout checklist intentionally hides internal pool balance (owner views pool in /admin)
  function renderEligibility(elig) {
    if (!elig) return;
    const tag = document.getElementById("wdTag");
    tag.textContent = elig.eligible ? "ELIGIBLE ✓" : "LOCKED";
    tag.className = `badge mono ${elig.eligible ? "badge-emerald" : "badge-red"}`;

    const checks = elig.checks || {};
    const specs = [
      { key: "time_lock", unit: "days", format: (c) => `${c.current}/${c.required}d` },
      { key: "verified_lock", unit: "verified friends", format: (c) => `${c.current}/${c.required}` },
      { key: "monetized_lock", unit: "ads", format: (c) => `${c.current}/${c.required}` },
      { key: "balance_lock", unit: "VC", format: (c) => `${fmt(c.current)}/${fmt(c.required)}` },
      { key: "weekly_window", unit: null, format: (c) => (c.passed ? "OPEN" : "CLOSED") },
    ].filter((s) => checks[s.key]);

    const passed = specs.filter((s) => checks[s.key].passed).length;
    const pct = Math.round((passed / Math.max(1, specs.length)) * 100);
    const arc = document.getElementById("powRingArc");
    const circ = 220;
    arc.style.strokeDashoffset = String(circ - (circ * pct) / 100);
    arc.setAttribute("stroke", elig.eligible ? "#10b981" : "#f6b73c");
    document.getElementById("powRingPct").textContent = `${pct}%`;

    document.getElementById("powList").innerHTML = specs.map((s) => {
      const c = checks[s.key];
      const isQuant = s.unit !== null;
      const barPct = isQuant ? Math.min(100, Math.round((Number(c.current || 0) / Math.max(1, Number(c.required || 1))) * 100)) : (c.passed ? 100 : 0);
      const rem = isQuant ? Math.max(0, Number(c.required || 0) - Number(c.current || 0)) : 0;
      const sub = c.passed
        ? "Completed ✓"
        : isQuant
          ? `${fmt(rem)} more ${s.unit} needed`
          : "Opens every Sunday 18:00–20:00 UTC";
      return `<li class="pow-row ${c.passed ? "ok" : ""}">
        <div class="pow-row-top">
          <span>${c.passed ? "✅" : "🔒"} ${c.label}</span>
          <span class="mono">${s.format(c)}</span>
        </div>
        <div class="pow-bar"><div style="width:${barPct}%"></div></div>
        <div class="pow-row-sub">${sub}</div>
      </li>`;
    }).join("");

    document.getElementById("wdUsd").textContent = `$${Number(elig.estimate.usd_value).toFixed(4)}`;
    document.getElementById("wdTon").textContent = `${Number(elig.estimate.ton_estimate).toFixed(6)} TON`;
    document.getElementById("wdSubmitBtn").disabled = !elig.eligible;
    document.getElementById("wdReason").textContent = elig.eligible
      ? "All thresholds unlocked! Enter your TON wallet & submit."
      : (elig.lock_reason || "Complete all requirements above to unlock withdrawals.");
  }

  // Wait briefly for async Adsgram SDK script if user taps early
  function waitForAdsgram(timeoutMs = 2500) {
    if (window.Adsgram && typeof window.Adsgram.init === "function") return Promise.resolve(true);
    return new Promise((resolve) => {
      const started = Date.now();
      const iv = setInterval(() => {
        if (window.Adsgram && typeof window.Adsgram.init === "function") {
          clearInterval(iv); resolve(true);
        } else if (Date.now() - started >= timeoutMs) {
          clearInterval(iv); resolve(false);
        }
      }, 150);
    });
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
    const adVc = Number(state.cfg.ad_reward_coins || 12);
    const labels = {
      coins: `Watch Ad · +${adVc} VC`,
      extra_turn: `Watch Ad · +1 ${String(targetGame || "").replace("_", " ")} Turn`,
      mines_rescue: "Watch Ad · Defuse Bomb",
      spin_again: "Watch Ad · Bonus Spin",
      scratch_turn: "Watch Ad · +1 Scratch Card",
    };

    try {
      // Save user's reward intent first so single-block Adsgram S2S fulfills the exact action
      if (state.cfg.require_s2s_ads) {
        try { await api.adIntent(ctx.userId, rewardType, targetGame); } catch (_e) {}
      }

      let completed = false;
      const bid = String(state.cfg.adsgram_block_id || "").trim();

      if (bid) {
        const sdkReady = await waitForAdsgram(2500);
        if (sdkReady) {
          try {
            const controller = window.Adsgram.init({ blockId: bid });
            const adResult = await controller.show();
            completed = Boolean(!adResult || adResult.done !== false);
          } catch (adErr) {
            // Adsgram rejects with an object { error, description, state, done }
            const desc = (adErr && (adErr.description || adErr.message)) || "Ad unavailable right now.";
            if (state.cfg.dev_mode) {
              completed = await simAdModal(labels[rewardType]);
            } else {
              toast(desc.length > 90 ? "No ad available right now — please try again shortly." : desc, "info", 3800);
              return;
            }
          }
        } else if (state.cfg.dev_mode) {
          completed = await simAdModal(labels[rewardType]);
        } else {
          toast("Ad network is still loading — please tap again in a second.", "info");
          return;
        }
      } else if (state.cfg.dev_mode) {
        completed = await simAdModal(labels[rewardType]);
      } else {
        toast("Ads are being activated — please try again shortly!", "info", 3600);
        return;
      }

      if (!completed) {
        toast("Finish the ad to claim your reward!", "info");
        return;
      }

      if (state.cfg.require_s2s_ads) {
        toast("Verifying reward with Adsgram…", "info");
        setTimeout(async () => {
          try {
            const fresh = await api.getUser(ctx.userId);
            setUser(fresh.user);
            refreshSecondary();
          } catch (_e) {}
        }, 2500);
        return;
      }

      const txId = `ad_${ctx.userId}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const res = await api.watchAd(ctx.userId, rewardType, targetGame, txId);
      setUser(res.user);
      sfx.coin(); haptic("success"); burstConfetti(22); toast(res.message, "ok");
      refreshSecondary();
    } catch (err) {
      toast((err && err.message) || "Could not claim ad reward.", "err");
    }
  }

  const escHtml = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  function renderMyWithdrawals(rows) {
    const el = document.getElementById("myWdList");
    const cnt = document.getElementById("myWdCount");
    if (!el) return;
    const list = rows || [];
    if (cnt) cnt.textContent = String(list.length);
    if (!list.length) {
      el.innerHTML = `<div class="empty-msg">No withdrawal requests submitted yet.</div>`;
      return;
    }
    el.innerHTML = list.map((w) => {
      const st = w.status === "paid" ? "paid" : w.status === "rejected" ? "rejected" : "pending";
      const badge = w.status === "paid"
        ? `<span class="badge badge-emerald">Paid ✓</span>`
        : w.status === "rejected"
          ? `<span class="badge badge-red">Rejected · Refunded</span>`
          : `<span class="badge badge-gold">Pending Review</span>`;
      const walletShort = w.ton_wallet && w.ton_wallet.length > 22
        ? `${w.ton_wallet.slice(0, 10)}…${w.ton_wallet.slice(-8)}`
        : (w.ton_wallet || "");
      const dt = w.created_at ? new Date(w.created_at).toLocaleDateString() : "";
      const txLine = w.tx_hash ? `<div class="wd-h-sub mono emerald">Tx: ${escHtml(w.tx_hash)}</div>` : "";
      const noteLine = w.admin_note ? `<div class="wd-h-sub">Note: ${escHtml(w.admin_note)}</div>` : "";
      return `<div class="wd-h-item ${st}">
        <div class="wd-h-top">
          <strong class="mono gold">${fmt(w.vc_amount)} VC <span class="muted">(~$${Number(w.usd_value).toFixed(4)})</span></strong>
          ${badge}
        </div>
        <div class="wd-h-sub mono">${escHtml(walletShort)} · ${escHtml(dt)}</div>
        ${txLine}${noteLine}
      </div>`;
    }).join("");
  }

  async function refreshSecondary() {
    if (!state.user) return;
    const [r, e, h, w] = await Promise.allSettled([
      api.referrals(ctx.userId),
      api.eligibility(ctx.userId),
      api.history(ctx.userId, 8),
      api.myWithdrawals(ctx.userId),
    ]);
    if (r.status === "fulfilled") renderReferrals(r.value.referrals);
    if (e.status === "fulfilled") renderEligibility(e.value.eligibility);
    if (h.status === "fulfilled") renderHistory(h.value.history);
    if (w.status === "fulfilled") renderMyWithdrawals(w.value.withdrawals);
  }

  function setUser(u) { state.user = u; renderUser(); }

  function bindEvents() {
    document.querySelectorAll(".dock-btn").forEach((b) =>
      b.addEventListener("click", () => { sfx.click(); showTab(b.dataset.tab); refreshSecondary(); })
    );
    document.querySelectorAll("[data-tab-jump]").forEach((b) =>
      b.addEventListener("click", () => { sfx.click(); showTab(b.dataset.tabJump); refreshSecondary(); })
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

    const homeAdBtn = document.getElementById("homeAdBtn");
    if (homeAdBtn) homeAdBtn.addEventListener("click", () => watchAd("coins"));

    const streakAdBtn = document.getElementById("streakAdBonusBtn");
    if (streakAdBtn) streakAdBtn.addEventListener("click", () => watchAd("coins"));

    document.getElementById("adCoinsBtn").addEventListener("click", () => watchAd("coins"));
    document.getElementById("adTurnBtn").addEventListener("click", () => {
      const sel = document.getElementById("refillGameSel").value;
      if (sel === "scratch") watchAd("scratch_turn", "scratch");
      else watchAd("extra_turn", sel);
    });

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

    const wdMaxBtn = document.getElementById("wdMaxBtn");
    if (wdMaxBtn) wdMaxBtn.addEventListener("click", () => {
      if (!state.user) return;
      document.getElementById("wdAmountInput").value = String(state.user.coins_balance);
    });

    document.getElementById("wdSubmitBtn").addEventListener("click", async () => {
      const w = document.getElementById("walletInput").value.trim();
      const rawAmt = Number((document.getElementById("wdAmountInput") || {}).value || 0);
      const vcAmount = rawAmt > 0 ? Math.round(rawAmt) : null;
      if (!w) { toast("Enter your TON wallet address.", "err"); return; }
      try {
        const res = await api.withdraw(ctx.userId, w, vcAmount);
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
