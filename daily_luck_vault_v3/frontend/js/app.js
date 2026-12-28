/* ============================================================================
   Daily Luck Vault v3 — App Controller, 20-Ad Referral Lock, Pending/Withdrawable
   Breakdown & Alternate-Day Limited-Time FOMO Referral Boost Offer
   ============================================================================ */

(function () {
  const { tg, ctx, api, sfx, haptic, toast, fmt, formatCountdown, burstConfetti, showTab, showGame } = window.DLV;

  const state = {
    user: null,
    refs: null,
    elig: null,
    displayedBal: 0,
    boostTimer: null,
    cfg: {
      vc_to_usd_rate: 0.00002,
      ton_price_usd: 5.0,
      adsgram_block_id: "",
      ad_reward_coins: 12,
      dev_mode: false,
      require_s2s_ads: false,
      max_daily_ad_refills: 2,
      scratch_max_daily_ad_refills: 3,
      referral_bonus_vc: 500,
      referral_verify_min_ads: 20,
      ref_boost_bonus_vc: 300,
      ref_boost_cooldown_days: 2,
      withdraw_min_vc: 25000,
      withdraw_min_streak_days: 7,
      withdraw_min_verified_referrals: 2,
      withdraw_min_ads_watched: 125,
    },
  };
  window.DLV_STATE = state;

  const escHtml = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const setTxt = (id, t) => { const el = document.getElementById(id); if (el) el.textContent = t; };

  function animateBalance(target) {
    const start = state.displayedBal;
    if (start === target) {
      setTxt("hdrBalance", fmt(target));
      setTxt("heroBalance", fmt(target));
      return;
    }
    const t0 = performance.now(), dur = 420;
    const step = (now) => {
      const t = Math.min(1, (now - t0) / dur);
      const val = Math.round(start + (target - start) * (1 - Math.pow(1 - t, 3)));
      setTxt("hdrBalance", fmt(val));
      setTxt("heroBalance", fmt(val));
      if (t < 1) requestAnimationFrame(step);
      else state.displayedBal = target;
    };
    requestAnimationFrame(step);
  }

  function renderStreakRail(days) {
    const el = document.getElementById("streakRail");
    if (!el) return;
    const req = Math.max(5, Math.min(10, Number(state.cfg.withdraw_min_streak_days || 7)));
    const cur = Math.min(req, Math.max(0, Number(days || 0)));
    el.style.gridTemplateColumns = `repeat(${req}, 1fr)`;
    el.innerHTML = Array.from({ length: req }, (_, i) => {
      const d = i + 1;
      return `<div class="s-node ${d <= cur ? "on" : ""}"><strong>D${d}</strong><span>+${Math.min(250, 50 + i * 25)}</span></div>`;
    }).join("");
  }

  function activeOfferForUser(u) {
    const offer = (u && u.ref_boost_offer) || (state.refs && state.refs.ref_boost_offer);
    if (!offer || offer.used || !offer.expires_at) return null;
    const today = new Date().toISOString().slice(0, 10);
    if (offer.active_date && offer.active_date !== today) return null;
    if (Date.parse(offer.expires_at) <= Date.now()) return null;
    return offer;
  }

  function updateBoostCountdowns() {
    const offer = activeOfferForUser(state.user);
    const modal = document.getElementById("refBoostModal");
    const banner = document.getElementById("refBoostBanner");
    const homeChip = document.getElementById("homeBoostBanner");
    if (!offer) {
      if (modal) modal.classList.add("hidden");
      if (banner) banner.classList.add("hidden");
      if (homeChip) homeChip.classList.add("hidden");
      return;
    }
    const cd = formatCountdown(offer.expires_at);
    const bonus = Number(offer.bonus_vc || state.cfg.ref_boost_bonus_vc || 300);
    setTxt("refBoostTimerModal", cd);
    setTxt("refBoostTimerBanner", cd);
    setTxt("homeBoostTimer", cd);
    setTxt("refBoostModalAmt", `+${fmt(bonus)} Extra VC`);
    setTxt("refBoostBannerAmt", `+${fmt(bonus)} Extra VC`);
    if (banner) banner.classList.remove("hidden");
    if (homeChip) homeChip.classList.remove("hidden");
  }

  function startBoostTicker() {
    if (state.boostTimer) clearInterval(state.boostTimer);
    updateBoostCountdowns();
    state.boostTimer = setInterval(updateBoostCountdowns, 1000);
  }

  function maybeShowRefBoostModal(u, force = false) {
    const offer = activeOfferForUser(u);
    const modal = document.getElementById("refBoostModal");
    if (!modal || !offer) return;
    const localKey = `dlv_boost_dismissed_${offer.active_date}`;
    const dismissed = Boolean(offer.dismissed) || localStorage.getItem(localKey) === "1";
    if (!force && dismissed) return;
    updateBoostCountdowns();
    modal.classList.remove("hidden");
    sfx.offer();
    haptic("warning");
  }

  async function dismissRefBoostModal() {
    const modal = document.getElementById("refBoostModal");
    if (modal) modal.classList.add("hidden");
    const offer = activeOfferForUser(state.user);
    if (offer && offer.active_date) {
      localStorage.setItem(`dlv_boost_dismissed_${offer.active_date}`, "1");
    }
    if (state.user && state.user.ref_boost_offer) {
      state.user.ref_boost_offer.dismissed = true;
    }
    updateBoostCountdowns();
    try { await api.dismissRefBoost(ctx.userId); } catch (_e) {}
  }

  function shareReferralLink(customBoost = 0) {
    const url = (document.getElementById("refUrlInput") || {}).value || "";
    if (!url || url === "Loading…") {
      toast("Referral link is loading — open Cashout tab in a moment.", "info");
      return;
    }
    const extraTxt = customBoost > 0 ? ` (Limited-Time +${customBoost} Bonus VC Event!)` : "";
    const text = encodeURIComponent(
      `Play Daily Luck Vault with me — 6 Free-to-Play arcade games inside Telegram (+500 VC welcome bonus)${extraTxt}!`
    );
    const link = `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${text}`;
    if (tg && typeof tg.openTelegramLink === "function") tg.openTelegramLink(link);
    else window.open(link, "_blank", "noopener");
  }

  function renderHomeThresholds(u) {
    const el = document.getElementById("homeThreshGrid");
    if (!el || !u) return;
    const minVc = Number(state.cfg.withdraw_min_vc || 25000);
    const reqStreak = Number(state.cfg.withdraw_min_streak_days || 7);
    const reqRefs = Number(state.cfg.withdraw_min_verified_referrals || 2);
    const reqAds = Number(state.cfg.withdraw_min_ads_watched || 125);
    const rate = Number(state.cfg.vc_to_usd_rate || 0.00002);
    const tonP = Number(state.cfg.ton_price_usd || 5.0);
    const minUsd = minVc * rate;
    const minTon = tonP > 0 ? minUsd / tonP : 0;

    setTxt("homeMinVc", `${fmt(minVc)} VC`);
    setTxt("homeMinUsd", `$${minUsd.toFixed(2)}`);
    setTxt("homeMinTon", `~${minTon.toFixed(2)} TON`);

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
    const rate = Number(state.cfg.vc_to_usd_rate || 0.00002);
    const usd = u.coins_balance * rate;
    const ton = Number(state.cfg.ton_price_usd || 5) > 0 ? usd / Number(state.cfg.ton_price_usd) : 0;

    setTxt("hdrUser", `@${u.username}`);
    setTxt("hdrStreak", String(u.streak_days || 0));
    animateBalance(Number(u.coins_balance || 0));
    setTxt("heroUsd", `$${usd.toFixed(4)}`);
    setTxt("heroTon", `${ton.toFixed(6)} TON`);
    setTxt("wdWithdrawableVc", `${fmt(u.coins_balance)} VC`);

    const refVerifyAds = Number(state.cfg.referral_verify_min_ads || 20);
    const vb = document.getElementById("verifyBadge");
    if (vb) {
      vb.textContent = u.is_verified_user ? "Verified ✓" : `${Math.min(refVerifyAds, Number(u.total_ads_watched || 0))}/${refVerifyAds} ads`;
      vb.classList.toggle("ok", Boolean(u.is_verified_user));
    }

    setTxt("kpiStreak", String(u.streak_days || 0));
    setTxt("kpiAds", String(u.total_ads_watched || 0));
    setTxt("kpiRefs", String(u.verified_referrals_count || 0));

    const reqStreak = Number(state.cfg.withdraw_min_streak_days || 7);
    setTxt("streakTag", `${u.streak_days || 0}/${reqStreak}`);
    setTxt("streakDesc", `Reach Day ${reqStreak} to unlock the Time Lock for cashout.`);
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

    const dLim = state.cfg.daily_limits || {};
    setTxt("spinSubtitle", `${dLim.spin_wheel_turns || 4} FREE daily spins · Hit the 1,000 VC Jackpot slice.`);
    setTxt("scratchSubtitle", `${dLim.scratch_turns || 6} FREE daily cards + up to ${state.cfg.scratch_max_daily_ad_refills || 3} bonus cards via Watch Ad!`);
    setTxt("homeScratchSub", `${dLim.scratch_turns || 6} Free + ${state.cfg.scratch_max_daily_ad_refills || 3} Ad Cards`);
    setTxt("refSubCopy", `Reward unlocks after your friend watches ${refVerifyAds} rewarded ads (Verification Lock).`);

    const adVc = Number(state.cfg.ad_reward_coins || 12);
    setTxt("homeAdRewardTxt", `+${adVc} VC`);
    setTxt("homeAdBtn", `📺 Watch Ad Now (+${adVc} VC)`);
    setTxt("adCoinChip", `+${adVc} VC`);
    setTxt("adCoinsBtn", `Watch Ad (+${adVc} VC)`);
    setTxt("streakAdBonusBtn", `📺 Watch Ad for Extra +${adVc} VC`);
    setTxt("perkStreakAd", `+${adVc} Extra VC`);
    setTxt("homeScratchJumpBtn", `🎟 Scratch (${Number(lim.scratch_turns || 0)})`);

    const reqAds = Number(state.cfg.withdraw_min_ads_watched || 125);
    const doneAds = Number(u.total_ads_watched || 0);
    const adPct = `${Math.min(100, (doneAds / Math.max(1, reqAds)) * 100)}%`;
    setTxt("adLockTxt", `${doneAds} / ${reqAds}`);
    document.getElementById("adLockBar").style.width = adPct;
    setTxt("homeAdProgTxt", `${doneAds} / ${reqAds}`);
    const homeAdBar = document.getElementById("homeAdProgBar");
    if (homeAdBar) homeAdBar.style.width = adPct;
    setTxt("earnAdHeroDesc", `Complete short rewarded ads for instant VC, extra turns, Scratch Cards, bomb rescue & reach your ${reqAds}-ad Cashout Threshold.`);
    const adRem = document.getElementById("adRemainingTxt");
    if (adRem) {
      const left = Math.max(0, reqAds - doneAds);
      adRem.textContent = left === 0 ? "✅ Ad threshold unlocked!" : `${left} more ads needed to unlock Cashout.`;
    }
    setTxt("refillCapBadge", `${lim.ad_extra_chances_used || 0} / ${state.cfg.max_daily_ad_refills || 2}`);

    const minVc = Number(state.cfg.withdraw_min_vc || 25000);
    setTxt("wdMinHint", fmt(minVc));
    const wdAmt = document.getElementById("wdAmountInput");
    if (wdAmt) {
      wdAmt.min = String(minVc);
      if (Number(wdAmt.value || 0) < minVc) wdAmt.value = String(minVc);
    }

    if (u.ton_wallet) {
      const wi = document.getElementById("walletInput");
      if (wi && !wi.value) wi.value = u.ton_wallet;
    }

    renderHomeThresholds(u);
    updateBoostCountdowns();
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
      const cls = delta > 0 ? "emerald" : delta < 0 ? "red-txt" : "gold";
      return `<div class="act-row">
        <span class="act-left">${icons[r.game_name] || "🎮"} ${escHtml(String(r.game_name || "").replace("_", " ").toUpperCase())}</span>
        <span class="act-val mono ${cls}">${delta > 0 ? "+" : ""}${fmt(delta)} VC</span>
      </div>`;
    }).join("");
  }

  function renderReferrals(refs) {
    if (!refs) return;
    state.refs = refs;
    document.getElementById("refUrlInput").value = refs.referral_link;
    setTxt("refBadge", `${refs.verified_referrals_count} verified`);
    setTxt("refTotal", String(refs.total_referrals_count));
    setTxt("refVerified", String(refs.verified_referrals_count));
    setTxt("refPending", String(refs.pending_referrals_count));

    const verVc = Number(refs.verified_earned_vc || 0);
    const pendVc = Number(refs.pending_referral_vc || 0);
    setTxt("refEarnedVc", `+${fmt(verVc)} VC`);
    setTxt("refPendingVc", `${fmt(pendVc)} VC`);
    setTxt("wdPendingRefVc", `${fmt(pendVc)} VC`);

    const minAds = Number(refs.referral_verify_min_ads || state.cfg.referral_verify_min_ads || 20);
    const list = document.getElementById("inviteList");
    if (!refs.invitees || !refs.invitees.length) {
      list.innerHTML = `<div class="empty-msg">Share your link above — earn +${fmt(refs.bonus_per_verified_friend_vc || 500)} VC for every friend who watches ${minAds} ads!</div>`;
    } else {
      list.innerHTML = refs.invitees.slice(0, 12).map((i) => {
        const adsW = Number(i.total_ads_watched || 0);
        const adsReq = Number(i.ads_required || minAds);
        const pct = i.is_verified_user ? 100 : Math.min(100, Math.round((adsW / Math.max(1, adsReq)) * 100));
        const boostTag = Number(i.boost_bonus_vc || 0) > 0
          ? ` <span class="boost-mini">+${fmt(i.boost_bonus_vc)} BOOST</span>`
          : "";
        const rewardTxt = `+${fmt(i.reward_vc || 500)} VC`;
        const statusTxt = i.is_verified_user
          ? `<span class="emerald mono">Verified ✓ · ${rewardTxt}</span>`
          : `<span class="gold mono">Pending ${Math.min(adsReq, adsW)}/${adsReq} ads · ${rewardTxt}</span>`;
        return `<div class="inv-card ${i.is_verified_user ? "ok" : ""}">
          <div class="inv-row-top">
            <span class="inv-name">@${escHtml(i.username || i.user_id)}${boostTag}</span>
            ${statusTxt}
          </div>
          <div class="pow-bar"><div style="width:${pct}%"></div></div>
        </div>`;
      }).join("");
    }
    updateBoostCountdowns();
  }

  function renderEligibility(elig) {
    if (!elig) return;
    state.elig = elig;
    const tag = document.getElementById("wdTag");
    tag.textContent = elig.eligible ? "ELIGIBLE ✓" : "LOCKED";
    tag.className = `badge mono ${elig.eligible ? "badge-emerald" : "badge-red"}`;

    if (typeof elig.pending_referral_vc === "number") {
      setTxt("wdPendingRefVc", `${fmt(elig.pending_referral_vc)} VC`);
    }

    const checks = elig.checks || {};
    const refAdsReq = Number(elig.referral_verify_min_ads || state.cfg.referral_verify_min_ads || 20);
    const specs = [
      { key: "time_lock", unit: "days", format: (c) => `${c.current}/${c.required}d` },
      { key: "verified_lock", unit: `friends (${refAdsReq} ads each)`, format: (c) => `${c.current}/${c.required}` },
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
    setTxt("powRingPct", `${pct}%`);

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
          <span>${c.passed ? "✅" : "🔒"} ${escHtml(c.label)}</span>
          <span class="mono">${s.format(c)}</span>
        </div>
        <div class="pow-bar"><div style="width:${barPct}%"></div></div>
        <div class="pow-row-sub">${sub}</div>
      </li>`;
    }).join("");

    setTxt("wdUsd", `$${Number(elig.estimate.usd_value).toFixed(4)}`);
    setTxt("wdTon", `${Number(elig.estimate.ton_estimate).toFixed(6)} TON`);
    document.getElementById("wdSubmitBtn").disabled = !elig.eligible;
    setTxt(
      "wdReason",
      elig.eligible
        ? "All thresholds unlocked! Enter your TON wallet & submit."
        : (elig.lock_reason || "Complete all requirements above to unlock withdrawals.")
    );
  }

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
        if (rem <= 0) { clearInterval(id); timerEl.textContent = "✓"; claim.disabled = false; sfx.coin(); }
        else timerEl.textContent = String(rem);
      }, 1000);

      const done = (ok) => { clearInterval(id); m.classList.add("hidden"); claim.onclick = cancel.onclick = null; resolve(ok); };
      claim.onclick = () => done(true);
      cancel.onclick = () => done(false);
    });
  }

  async function watchAd(rewardType, targetGame = null) {
    if (!state.user) return;
    sfx.click();
    const adVc = Number(state.cfg.ad_reward_coins || 12);
    const labels = {
      coins: `Watch Ad · +${adVc} VC`,
      extra_turn: `Watch Ad · +1 ${String(targetGame || "").replace("_", " ")} Turn`,
      mines_rescue: "Watch Ad · Defuse Bomb",
      spin_again: "Watch Ad · Bonus Spin",
      scratch_turn: "Watch Ad · +1 Scratch Card",
    };

    try {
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
      sfx.coin(); haptic("success"); burstConfetti(26); toast(res.message, "ok");
      if (res.verification_event && res.verification_event.verified) {
        toast(
          res.verification_event.referrer_rewarded
            ? `🎉 Verified! Your friend unlocked +${fmt(res.verification_event.bonus_vc)} VC bonus.`
            : "🎉 Account verified after 20 ads!",
          "ok",
          4600
        );
      }
      refreshSecondary();
    } catch (err) {
      sfx.lose();
      toast((err && err.message) || "Could not claim ad reward.", "err");
    }
  }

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
      b.addEventListener("click", () => {
        sfx.chip(); haptic("light");
        document.getElementById(b.dataset.betTo).value = b.dataset.v;
      })
    );

    const syncSoundIcon = () => {
      document.getElementById("soundIconOn").classList.toggle("hidden", !sfx.isOn());
      document.getElementById("soundIconOff").classList.toggle("hidden", sfx.isOn());
    };
    syncSoundIcon();
    document.getElementById("soundBtn").addEventListener("click", () => {
      const on = sfx.toggle(); syncSoundIcon(); toast(on ? "Sound ON 🔊" : "Sound Muted", "info", 1400);
    });

    document.getElementById("claimStreakBtn").addEventListener("click", async () => {
      sfx.click();
      try {
        const res = await api.claimStreak(ctx.userId);
        setUser(res.user);
        sfx.win(); haptic("success"); burstConfetti(48); toast(res.message, "ok");
        await refreshSecondary();
        if (res.ref_boost_triggered && res.ref_boost_offer) {
          setTimeout(() => maybeShowRefBoostModal(res.user, true), 650);
        }
      } catch (err) {
        sfx.lose();
        toast(err.message, "err");
      }
    });

    // FOMO Referral Boost Offer modal & banner handlers
    document.getElementById("refBoostCloseBtn").addEventListener("click", () => {
      sfx.click();
      dismissRefBoostModal();
      toast("Offer saved in Cashout → Refer section until midnight UTC!", "info", 3200);
    });
    document.getElementById("refBoostLaterBtn").addEventListener("click", () => {
      sfx.click();
      dismissRefBoostModal();
      toast("Still valid today in your Refer section!", "info", 3000);
    });
    document.getElementById("refBoostShareBtn").addEventListener("click", () => {
      sfx.coin();
      const offer = activeOfferForUser(state.user);
      const bonus = offer ? Number(offer.bonus_vc || 300) : 300;
      dismissRefBoostModal();
      showTab("cashout");
      shareReferralLink(bonus);
    });
    document.getElementById("refBoostBannerBtn").addEventListener("click", () => {
      sfx.coin();
      const offer = activeOfferForUser(state.user);
      shareReferralLink(offer ? Number(offer.bonus_vc || 300) : 300);
    });
    document.getElementById("homeBoostJumpBtn").addEventListener("click", () => {
      sfx.click();
      showTab("cashout");
      refreshSecondary();
    });

    document.getElementById("homeAdBtn").addEventListener("click", () => watchAd("coins"));
    document.getElementById("streakAdBonusBtn").addEventListener("click", () => watchAd("coins"));
    document.getElementById("adCoinsBtn").addEventListener("click", () => watchAd("coins"));
    document.getElementById("adTurnBtn").addEventListener("click", () => {
      const sel = document.getElementById("refillGameSel").value;
      if (sel === "scratch") watchAd("scratch_turn", "scratch");
      else watchAd("extra_turn", sel);
    });

    document.getElementById("copyRefBtn").addEventListener("click", async () => {
      sfx.click();
      const val = document.getElementById("refUrlInput").value;
      try { await navigator.clipboard.writeText(val); }
      catch (_e) { const i = document.getElementById("refUrlInput"); i.select(); document.execCommand("copy"); }
      toast("Referral link copied!", "ok");
    });

    document.getElementById("shareRefBtn").addEventListener("click", () => {
      sfx.click();
      const offer = activeOfferForUser(state.user);
      shareReferralLink(offer ? Number(offer.bonus_vc || 0) : 0);
    });

    document.getElementById("wdMaxBtn").addEventListener("click", () => {
      sfx.chip();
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
      } catch (err) {
        sfx.lose();
        toast(err.message, "err");
      }
    });
  }

  async function boot() {
    if (!ctx.isTelegram) {
      document.getElementById("demoStrip").classList.remove("hidden");
      setTxt("demoIdTag", `ID ${ctx.userId}`);
    }
    bindEvents();
    window.DLV_GAMES.init();

    try { Object.assign(state.cfg, await api.config()); } catch (_e) {}
    try {
      const reg = await api.register(ctx.userId, ctx.username, ctx.referredBy);
      setUser(reg.user);
      if (reg.created) { sfx.win(); toast(reg.message, "ok", 4200); }
      await refreshSecondary();
      startBoostTicker();
      // If user already checked in today and hasn't dismissed the active FOMO offer, surface it once
      const today = new Date().toISOString().slice(0, 10);
      if (reg.user && reg.user.last_checkin_date && String(reg.user.last_checkin_date).startsWith(today)) {
        setTimeout(() => maybeShowRefBoostModal(reg.user, false), 520);
      }
    } catch (err) {
      setTxt("hdrUser", "Offline");
      toast(`Backend unreachable: ${err.message}`, "err", 5000);
    } finally {
      setTimeout(() => document.getElementById("bootSplash").classList.add("done"), 360);
    }
  }

  window.DLV_APP = { setUser, refreshSecondary, watchAd };
  document.addEventListener("DOMContentLoaded", boot);
})();
