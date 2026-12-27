/* ============================================================================
   Daily Luck Vault v2.3 — Owner Web Admin Panel Controller
   Secret stays in sessionStorage / URL #hash fragment (never logged by server).
   ============================================================================ */

(function () {
  let adminSecret = sessionStorage.getItem("dlv_admin_key") || "";
  let wdStatus = "pending_payout";
  let pendingResolve = null;

  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const fmt = (n) => Number(n || 0).toLocaleString("en-US");

  function toast(msg, kind = "ok") {
    const box = document.getElementById("adminToasts");
    const el = document.createElement("div");
    el.className = `toast ${kind}`;
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }

  async function req(path, opts = {}) {
    const headers = Object.assign(
      { "Content-Type": "application/json", "X-Admin-Secret": adminSecret },
      opts.headers || {}
    );
    const res = await fetch(path, { ...opts, headers });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(body.detail || `Error ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return body;
  }

  function showDashboard(show) {
    document.getElementById("authGate").classList.toggle("hidden", show);
    document.getElementById("dashboard").classList.toggle("hidden", !show);
  }

  async function loadOverview() {
    const { overview: o } = await req("/api/admin/overview");
    const p = o.pool || {};
    document.getElementById("kUsers").textContent = fmt(o.total_users);
    document.getElementById("kVerified").textContent = `${fmt(o.verified_users)} verified · ${fmt(o.banned_users)} banned`;
    document.getElementById("kPending").textContent = fmt(o.pending_withdrawals);
    document.getElementById("kPendingUsd").textContent = `$${Number(o.pending_usd || 0).toFixed(4)} (${fmt(o.pending_vc)} VC)`;
    document.getElementById("kPool").textContent = `$${Number(p.balance_usd || 0).toFixed(4)}`;
    document.getElementById("kPaidOut").textContent = `$${Number(p.total_paid_usd || 0).toFixed(4)} paid (${fmt(o.paid_withdrawals)} tx)`;
    document.getElementById("kAds").textContent = fmt(p.total_ad_impressions || 0);
    document.getElementById("kGross").textContent = `$${Number(p.gross_ad_revenue_usd || 0).toFixed(4)} gross rev`;
  }

  async function loadWithdrawals() {
    const list = document.getElementById("wdList");
    const { withdrawals } = await req(`/api/admin/withdrawals?status=${encodeURIComponent(wdStatus)}&limit=100`);
    document.getElementById("wdCountLabel").textContent = `${withdrawals.length} records`;

    if (!withdrawals.length) {
      list.innerHTML = `<div class="empty">No withdrawals in this filter yet.</div>`;
      return;
    }

    list.innerHTML = withdrawals.map((w) => {
      const label = w.status === "pending_payout" ? "Pending" : w.status === "paid" ? "Paid ✓" : "Rejected";
      const dateStr = w.created_at ? new Date(w.created_at).toLocaleString() : "";
      const txLine = w.tx_hash ? `<div class="sub mono">Tx: ${esc(w.tx_hash)}</div>` : "";
      const noteLine = w.admin_note ? `<div class="sub">Note: ${esc(w.admin_note)}</div>` : "";
      const actions = w.status === "pending_payout"
        ? `<button class="btn btn-emerald sm" data-act="approve" data-id="${esc(w.id)}" data-vc="${w.vc_amount}" data-user="${esc(w.username)}">✓ Mark Paid</button>
           <button class="btn btn-danger sm" data-act="reject" data-id="${esc(w.id)}" data-vc="${w.vc_amount}" data-user="${esc(w.username)}">✕ Reject &amp; Refund</button>`
        : `<span class="sub">${w.resolved_at ? new Date(w.resolved_at).toLocaleString() : ""}</span>`;

      return `<div class="wd-card">
        <div class="wd-main">
          <div class="wd-head">
            <strong>@${esc(w.username)}</strong>
            <span class="sub mono">ID: ${w.user_id}</span>
            <span class="status-chip st-${esc(w.status)}">${label}</span>
          </div>
          <div class="wd-meta">
            <span><strong class="gold mono">${fmt(w.vc_amount)} VC</strong> (~$${Number(w.usd_value).toFixed(4)} / ${Number(w.ton_estimate).toFixed(6)} TON)</span>
            <span>Ads: <strong>${w.user_ads}</strong></span>
            <span>Refs: <strong>${w.user_refs}</strong></span>
            <span>Streak: <strong>${w.user_streak}d</strong></span>
            <span>${esc(dateStr)}</span>
          </div>
          <div class="wallet-line mono">
            <span>${esc(w.ton_wallet)}</span>
            <button class="btn btn-ghost sm" data-copy="${esc(w.ton_wallet)}">Copy</button>
          </div>
          ${txLine}${noteLine}
        </div>
        <div class="wd-actions">${actions}</div>
      </div>`;
    }).join("");

    list.querySelectorAll("[data-copy]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(btn.dataset.copy); toast("Wallet copied!"); }
        catch (_e) { toast("Copy failed — select manually.", "err"); }
      })
    );
    list.querySelectorAll("[data-act]").forEach((btn) =>
      btn.addEventListener("click", () =>
        openResolveModal(btn.dataset.id, btn.dataset.act === "approve", btn.dataset.vc, btn.dataset.user)
      )
    );
  }

  function openResolveModal(id, approve, vc, username) {
    pendingResolve = { id, approve };
    document.getElementById("resTitle").textContent = approve ? "Mark Withdrawal PAID" : "Reject & Refund VC";
    document.getElementById("resSummary").textContent = approve
      ? `Confirm ${fmt(vc)} VC payout was sent to @${username}. Player will get a Telegram notification!`
      : `Reject request and refund ${fmt(vc)} VC back to @${username}'s balance immediately.`;
    document.getElementById("txField").classList.toggle("hidden", !approve);
    document.getElementById("resTxInput").value = "";
    document.getElementById("resNoteInput").value = "";
    const confirmBtn = document.getElementById("resConfirmBtn");
    confirmBtn.className = `btn sm ${approve ? "btn-emerald" : "btn-danger"}`;
    confirmBtn.textContent = approve ? "Confirm Paid" : "Reject & Refund";
    document.getElementById("resolveModal").classList.remove("hidden");
  }

  async function loadUsers(search = "") {
    const tbody = document.getElementById("usersTbody");
    const { users } = await req(`/api/admin/users?search=${encodeURIComponent(search)}&limit=100`);
    document.getElementById("userCountLabel").textContent = `${users.length} players`;
    if (!users.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="sub" style="text-align:center;padding:20px;">No players found.</td></tr>`;
      return;
    }
    tbody.innerHTML = users.map((u) => {
      const banned = Boolean(u.is_banned);
      return `<tr>
        <td><strong>@${esc(u.username)}</strong><div class="sub mono">${u.user_id}</div></td>
        <td class="mono gold">${fmt(u.coins_balance)} VC</td>
        <td class="mono">${u.streak_days || 0}d</td>
        <td class="mono">${u.total_ads_watched || 0}</td>
        <td class="mono">${u.verified_referrals_count || 0}</td>
        <td>${banned ? '<span class="status-chip st-rejected">Banned</span>' : u.is_verified_user ? '<span class="status-chip st-paid">Verified</span>' : '<span class="status-chip st-pending_payout">New</span>'}</td>
        <td><button class="btn sm ${banned ? "btn-emerald" : "btn-danger"}" data-ban="${u.user_id}" data-next="${!banned}">${banned ? "Unban" : "Ban"}</button></td>
      </tr>`;
    }).join("");

    tbody.querySelectorAll("[data-ban]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        try {
          const res = await req(`/api/admin/users/${btn.dataset.ban}/ban`, {
            method: "POST",
            body: JSON.stringify({ banned: btn.dataset.next === "true" }),
          });
          toast(res.message);
          loadUsers(document.getElementById("userSearchInput").value.trim());
          loadOverview();
        } catch (err) { toast(err.message, "err"); }
      })
    );
  }

  async function refreshAll() {
    await Promise.all([
      loadOverview(),
      loadWithdrawals(),
      loadUsers(document.getElementById("userSearchInput").value.trim()),
    ]);
  }

  async function tryLogin(key) {
    adminSecret = key.trim();
    const errEl = document.getElementById("loginErr");
    errEl.classList.add("hidden");
    try {
      await refreshAll();
      sessionStorage.setItem("dlv_admin_key", adminSecret);
      showDashboard(true);
    } catch (err) {
      sessionStorage.removeItem("dlv_admin_key");
      adminSecret = "";
      showDashboard(false);
      errEl.textContent = err.message || "Invalid admin secret.";
      errEl.classList.remove("hidden");
    }
  }

  function bindEvents() {
    document.getElementById("loginBtn").addEventListener("click", () => tryLogin(document.getElementById("secretInput").value));
    document.getElementById("secretInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") tryLogin(e.target.value);
    });
    document.getElementById("refreshBtn").addEventListener("click", () => refreshAll().then(() => toast("Refreshed!")).catch((e) => toast(e.message, "err")));
    document.getElementById("logoutBtn").addEventListener("click", () => {
      sessionStorage.removeItem("dlv_admin_key");
      adminSecret = "";
      showDashboard(false);
    });

    document.querySelectorAll(".ntab").forEach((t) =>
      t.addEventListener("click", () => {
        document.querySelectorAll(".ntab").forEach((x) => x.classList.toggle("active", x === t));
        document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("active", p.id === `sec-${t.dataset.section}`));
      })
    );

    document.querySelectorAll("[data-wd-status]").forEach((p) =>
      p.addEventListener("click", () => {
        wdStatus = p.dataset.wdStatus;
        document.querySelectorAll("[data-wd-status]").forEach((x) => x.classList.toggle("active", x === p));
        loadWithdrawals().catch((e) => toast(e.message, "err"));
      })
    );

    document.getElementById("userSearchBtn").addEventListener("click", () =>
      loadUsers(document.getElementById("userSearchInput").value.trim()).catch((e) => toast(e.message, "err"))
    );
    document.getElementById("userSearchInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") loadUsers(e.target.value.trim()).catch((err) => toast(err.message, "err"));
    });

    document.getElementById("resCancelBtn").addEventListener("click", () => {
      pendingResolve = null;
      document.getElementById("resolveModal").classList.add("hidden");
    });

    document.getElementById("resConfirmBtn").addEventListener("click", async () => {
      if (!pendingResolve) return;
      const { id, approve } = pendingResolve;
      const tx_hash = document.getElementById("resTxInput").value.trim();
      const note = document.getElementById("resNoteInput").value.trim();
      try {
        const res = await req(`/api/admin/withdrawals/${encodeURIComponent(id)}/resolve`, {
          method: "POST",
          body: JSON.stringify({ approve, tx_hash, note }),
        });
        document.getElementById("resolveModal").classList.add("hidden");
        pendingResolve = null;
        toast(res.message);
        refreshAll();
      } catch (err) { toast(err.message, "err"); }
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    bindEvents();
    // Auto-unlock if opened via owner's /admin Telegram link (#key=...) and scrub hash immediately
    const hash = window.location.hash || "";
    const match = hash.match(/key=([^&]+)/);
    if (match && match[1]) {
      const fromHash = decodeURIComponent(match[1]);
      history.replaceState(null, "", window.location.pathname);
      tryLogin(fromHash);
      return;
    }
    if (adminSecret) tryLogin(adminSecret);
  });
})();
