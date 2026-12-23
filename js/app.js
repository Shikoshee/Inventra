/* =====================================================================
 * Inventra — shared code for every page
 *  - one Supabase client (login is Supabase Auth)
 *  - page guard: logged in, active, business approved, right role
 *  - the business and branch you are working in (managers can switch branch)
 *  - sidebar, logout, money/quantity/date helpers, HTML escaping
 *  - form dialogs, receipt printing
 *  - works without internet: pages, products and the last data seen are kept on
 *    this device; sales, stock changes, product changes and payments made offline
 *    are kept in a queue and sent when the connection returns (never applied twice).
 * Prices, totals, VAT and stock are calculated by the database
 * (supabase/04_multi_business.sql); this file never decides them.
 * ===================================================================== */
(function () {
  "use strict";

  const SUPABASE_URL = "https://quhorqxtzhpuxeujgxfw.supabase.co";
  // Public "anon" key: safe in the browser only because Row Level Security is on.
  const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InF1aG9ycXh0emhwdXhldWpneGZ3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODAwNTI2NzgsImV4cCI6MjA5NTYyODY3OH0._bldtcFHB59obsAsxC7ctKn-EqoQqKnwLTXowo2ppF8";

  // Speed / reliability:
  //  * auth lock kept inside this page — the browser-wide lock supabase-js uses by default can stay
  //    held by the page you just left, so the next page waits until you refresh;
  //  * every request gives up after 20 s instead of hanging (the page then falls back to saved data).
  const locks = {};
  async function pageLock(name, _timeout, fn) {
    const prev = locks[name] || Promise.resolve();
    let release; const mine = new Promise(r => (release = r));
    locks[name] = prev.then(() => mine);
    try { await prev; } catch (_) {}
    try { return await fn(); } finally { release(); }
  }
  // Everything the app reads (lists, reports, debts, settings…) is also saved on this device, so the
  // pages still show the last known information when there is no internet.
  const DATA_CACHE = "inventra-data-v1";
  const READ_RPC = /\/rest\/v1\/rpc\/(get_mpesa_status|get_mpesa_accounts|unused_mpesa_payments|platform_businesses|sale_json|catalog_item)(\?|$)/;
  let staleSince = null;                                  // set when a page is showing saved information
  function cacheUser() {
    try {
      for (const k of Object.keys(localStorage)) if (/^sb-.*-auth-token$/.test(k)) return JSON.parse(localStorage.getItem(k))?.user?.id || "anon";
    } catch (_) {}
    return "anon";
  }
  function canCache(url, opts) {
    if (!("caches" in window) || !url.startsWith(SUPABASE_URL + "/rest/v1/")) return false;
    const m = (opts.method || "GET").toUpperCase();
    return m === "GET" || (m === "POST" && READ_RPC.test(url));
  }
  async function cacheKey(url, opts) {
    const body = typeof opts.body === "string" ? opts.body : "";
    let hash = "";
    try {
      const d = await crypto.subtle.digest("SHA-1", new TextEncoder().encode((opts.method || "GET") + " " + url + " " + body));
      hash = [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("");
    } catch (_) { hash = encodeURIComponent(url + body).slice(0, 1500); }
    return `https://inventra.offline/${cacheUser()}/${hash}`;
  }
  async function fetchWithTimeout(input, opts = {}) {
    const url = typeof input === "string" ? input : input.url;
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 20000);
    if (opts.signal) opts.signal.addEventListener("abort", () => ctl.abort());
    const keep = canCache(url, opts);
    try {
      const res = await fetch(input, { ...opts, signal: ctl.signal });
      if (keep && res.ok) {
        res.clone().blob().then(async blob => {
          const h = new Headers(res.headers); h.set("x-inv-saved", new Date().toISOString());
          (await caches.open(DATA_CACHE)).put(await cacheKey(url, opts), new Response(blob, { status: res.status, statusText: res.statusText, headers: h }));
        }).catch(() => {});
      }
      return res;
    } catch (e) {
      if (keep && !opts.signal?.aborted) {
        try {
          const hit = await (await caches.open(DATA_CACHE)).match(await cacheKey(url, opts));
          if (hit) { noteStale(hit.headers.get("x-inv-saved")); return hit; }
        } catch (_) {}
      }
      throw e;
    } finally { clearTimeout(t); }
  }
  const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, lock: pageLock },
    global: { fetch: fetchWithTimeout }
  });

  // Offline, the login token can't be renewed. supabase-js would then wait ~30 s and act as if
  // you were logged out. Instead, keep using the saved login until the internet is back.
  function storedSession() {
    try {
      for (const k of Object.keys(localStorage)) if (/^sb-.*-auth-token$/.test(k)) {
        const v = JSON.parse(localStorage.getItem(k));
        const s = v?.currentSession || v;
        if (s?.user?.id && s.refresh_token) return s;
      }
    } catch (_) {}
    return null;
  }
  const realGetSession = sb.auth.getSession.bind(sb.auth);
  sb.auth.getSession = async function () {
    const saved = storedSession();
    if (!navigator.onLine) return { data: { session: saved }, error: null };
    const r = await Promise.race([realGetSession().catch(error => ({ data: { session: null }, error })), new Promise(res => setTimeout(() => res(null), 6000))]);
    if (r && (r.data?.session || !saved || (r.error && !isNetworkError(r.error)) || (!r.error && !r.data?.session))) return r;
    return { data: { session: saved }, error: null };              // the internet is too slow or not really there
  };

  const TZ = "Africa/Nairobi";
  const ROLE_LABEL = { super_admin: "Super Admin", owner: "Owner", admin: "Manager", user: "Cashier" };
  const BUSINESS_TYPES = {
    agrovet: "Agrovet", chemist: "Chemist / Pharmacy", supermarket: "Supermarket / Minimart",
    general: "General Shop", small_shop: "Small Shop / Kiosk", hardware: "Hardware", other: "Other"
  };
  const MANAGERS = ["owner", "admin", "super_admin"];

  // Menu, grouped by job. Managers (owner / admin / super admin) and cashiers see different sets.
  const ADMIN_NAV = [
    { group: null, links: [{ href: "admin_dashboard.html", icon: "ti-layout-dashboard", label: "Dashboard" }] },
    { group: "Selling", links: [{ href: "Sell.html", icon: "ti-shopping-cart", label: "Sell" },
                                { href: "debts.html", icon: "ti-coin", label: "Debts" }] },
    { group: "Stock", links: [{ href: "Stock.html", icon: "ti-box", label: "Products and stock" }] },
    { group: "Reports", links: [{ href: "sales_report.html", icon: "ti-chart-bar", label: "Sales report" }] },
    { group: "Manage", links: [{ href: "manage_user.html", icon: "ti-users", label: "Staff" },
                               { href: "settings.html", icon: "ti-settings", label: "Settings" }] },
  ];
  const USER_NAV = [
    { group: null, links: [{ href: "user_dashboard.html", icon: "ti-layout-dashboard", label: "Dashboard" }] },
    { group: "Selling", links: [{ href: "Sell.html", icon: "ti-shopping-cart", label: "Sell" },
                                { href: "debts.html", icon: "ti-coin", label: "Debts" }] },
    { group: "Stock", links: [{ href: "user_stock.html", icon: "ti-box", label: "Stock" }] },
    { group: "Reports", links: [{ href: "sales_report.html", icon: "ti-chart-bar", label: "Sales" }] },
  ];
  const PLATFORM_NAV = { group: "System", links: [{ href: "platform.html", icon: "ti-building-store", label: "Businesses" }] };

  // ---------- small helpers ----------
  function esc(v) {
    return String(v ?? "").replace(/[&<>"'`]/g, c => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;"
    }[c]));
  }
  // Money is handled in whole cents to avoid floating-point errors.
  function cents(v) { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 100) : 0; }
  function fromCents(c) { return Math.round(c) / 100; }
  function money(v) {
    const cur = business?.currency || "KES";
    try { return new Intl.NumberFormat("en-KE", { style: "currency", currency: cur }).format(Number(v) || 0); }
    catch (_) { return cur + " " + (Number(v) || 0).toFixed(2); }
  }
  // Quantities: up to 3 decimals, no trailing zeros.
  function qty(v) { return String(Math.round((Number(v) || 0) * 1000) / 1000); }
  // "235 tablet" → "2 Box + 3 Strip + 5 tablet"
  function packBreakdown(product, baseQty) {
    let left = Math.round(Number(baseQty) * 1000) / 1000;
    const units = [...(product.units || [])].sort((a, b) => b.factor - a.factor);
    if (units.length < 2 || left <= 0) return "";
    if (["kg", "g", "litre", "ml", "metre"].includes(product.base_unit)) return "";   // weights and volumes: just "12.5 kg"
    const parts = [];
    for (const u of units) {
      const f = Number(u.factor);
      const n = u.is_base ? left : Math.floor(left / f + 1e-9);
      if (n > 0) { parts.push(`${qty(n)} ${u.name}`); left = Math.round((left - n * f) * 1000) / 1000; }
    }
    return parts.join(" + ");
  }
  function kDate(ts) {
    const d = ts instanceof Date ? ts : new Date(ts);
    return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  }
  function kDateTime(ts) {
    return new Intl.DateTimeFormat("en-KE", { timeZone: TZ, dateStyle: "medium", timeStyle: "short" }).format(new Date(ts));
  }
  function today() { return kDate(new Date()); }
  function daysUntil(d) { return d ? Math.floor((new Date(d + "T00:00:00+03:00") - new Date(today() + "T00:00:00+03:00")) / 86400000) : null; }
  function dayStart(d) { return new Date(d + "T00:00:00+03:00").toISOString(); }
  function dayEnd(d)   { return new Date(new Date(d + "T00:00:00+03:00").getTime() + 86400000).toISOString(); }
  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map(x => x.toString(16).padStart(2, "0")).join("");
    return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
  }
  function isNetworkError(err) {
    const m = String(err?.message || err || "");
    return !navigator.onLine || /Failed to fetch|NetworkError|Load failed|network error|aborted|ERR_INTERNET/i.test(m);
  }
  function errText(err) {
    if (isNetworkError(err)) return "No internet connection. This needs internet — try again when you are back online.";
    return String(err?.message || err || "Something went wrong").replace(/^.*?ERROR:\s*/, "");
  }
  function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

  async function rpc(name, args) {
    if (OFFLINE_FNS.has(name)) return rpcOp(name, args);
    const { data, error } = await sb.rpc(name, args);
    if (error) throw new Error(error.message);
    const kinds = changeKinds(name);
    if (kinds.length) changed(...kinds);           // tell every open page (this tab and others) to update
    return data;
  }

  // ---------- live updates: every change shows at once, without pressing refresh ----------
  // What each saving function changes. Pages listen for these kinds and reload just their data.
  function changeKinds(name) {
    if (/^(save_product|archive_product|delete_product|receive_stock|adjust_stock|write_off_batch|transfer_stock|import_products)$/.test(name)) return ["stock"];
    if (/^(create_sale|void_sale)$/.test(name)) return ["sales", "stock"];
    if (/^(record_payment|record_debtor_payment)$/.test(name)) return ["sales"];
    if (/^(admin_set_user)$/.test(name)) return ["staff"];
    if (/^(save_business|save_branch|save_mpesa_account|delete_mpesa_account|set_mpesa_require_confirmed)$/.test(name)) return ["settings"];
    if (/^(platform_set_status|register_business)$/.test(name)) return ["platform"];
    return [];
  }
  const liveHandlers = [];          // [{kinds, fn}]
  const pendingKinds = new Set();
  let liveTimer = null, liveBusy = false;
  const tabChannel = "BroadcastChannel" in window ? new BroadcastChannel("inventra-live") : null;

  /** A page asks to be told when data of these kinds changes: Inv.live(["stock"], load) */
  function live(kinds, fn) { liveHandlers.push({ kinds, fn }); }

  /** Something changed here: update this page and every other open Inventra tab. */
  const ownChangeAt = {};
  function changed(...kinds) {
    kinds.forEach(k => ownChangeAt[k] = Date.now());
    queueChange(kinds);
    try { tabChannel?.postMessage({ kinds, biz: business?.id }); } catch (_) {}
  }
  function queueChange(kinds) {
    kinds.forEach(k => pendingKinds.add(k));
    // anything kept on this device for speed is now out of date
    if (pendingKinds.has("stock") || pendingKinds.has("all")) dropCatalogCache();
    clearTimeout(liveTimer);
    liveTimer = setTimeout(runChanges, 350);        // several changes close together → one update
  }
  async function runChanges() {
    if (liveBusy) { liveTimer = setTimeout(runChanges, 300); return; }
    const kinds = [...pendingKinds]; pendingKinds.clear();
    if (!kinds.length || !profile) return;
    liveBusy = true;
    try {
      if (kinds.some(k => ["settings", "staff", "platform", "all"].includes(k))) await refreshContext();
      for (const h of liveHandlers) {
        if (kinds.includes("all") || h.kinds.some(k => kinds.includes(k))) { try { await h.fn(kinds); } catch (_) {} }
      }
    } finally { liveBusy = false; }
  }
  function dropCatalogCache() {
    try {
      Object.keys(localStorage).filter(k => /^inv_catalog_\d+_\d+$/.test(k) && k.startsWith(`inv_catalog_${business?.id}_`))
        .forEach(k => localStorage.setItem(k + "_dirty", "1"));
    } catch (_) {}
  }
  /** Get the latest business, branches and my own details, and show them. */
  async function refreshContext() {
    const uid = profile?.id;
    if (!uid) return;
    let fresh;
    try { fresh = await fetchContext(uid); } catch (_) { return; }
    if (!fresh?.profile) { location.replace("index.html"); return; }
    const before = { profile, branches };
    saveCtx(uid, fresh);
    // my role, branch or access changed: open the page again with the new permissions
    if (keyOf(fresh) !== keyOf({ profile: before.profile })) { location.reload(); return; }
    applyCtx(fresh);
    buildSidebar();
  }

  tabChannel && (tabChannel.onmessage = e => {
    if (!(e.data?.biz == null || e.data.biz === business?.id)) return;
    if (e.data.local) { (e.data.kinds || []).forEach(k => pendingKinds.add(k)); clearTimeout(liveTimer); liveTimer = setTimeout(runChanges, 150); }
    else queueChange(e.data.kinds || ["all"]);
  });

  // changes made by other people (other cashiers, other devices) arrive through Supabase Realtime
  const LIVE_TABLES = { products: "stock", product_units: "stock", branch_stock: "stock", stock_batches: "stock",
                        sales: "sales", sale_payments: "sales", staff_profiles: "staff", branches: "settings",
                        businesses: "settings" };
  let realtime = null;
  function startRealtime() {
    if (realtime || !liveHandlers.length || !profile) return;
    try {
      realtime = sb.channel(`inv-live-${business?.id || "platform"}-${uuid().slice(0, 8)}`);
      for (const [table, kind] of Object.entries(LIVE_TABLES)) {
        realtime.on("postgres_changes", { event: "*", schema: "public", table }, () => {
          if (Date.now() - (ownChangeAt[kind] || 0) > 2500) queueChange([kind]);   // our own save is already shown
        });
      }
      realtime.subscribe();
    } catch (_) { realtime = null; }
  }
  // coming back to the app after a while: check for anything missed
  let hiddenAt = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    if (hiddenAt && Date.now() - hiddenAt > 15000) queueChange(["all"]);
    hiddenAt = 0;
  });
  window.addEventListener("online", () => queueChange(["all"]));

  // ---------- who is logged in, which business & branch ----------
  let profile = null, business = null, branches = [], branchId = null;

  const ctxKey = uid => `inv_ctx_${uid}`;
  const readCtx = uid => { try { return JSON.parse(localStorage.getItem(ctxKey(uid)) || "null"); } catch (_) { return null; } };
  const saveCtx = (uid, ctx) => { try { localStorage.setItem(ctxKey(uid), JSON.stringify(ctx)); } catch (_) {} };

  // One request for profile + business + branches (falls back to the older two requests).
  async function fetchContext(uid) {
    const { data, error } = await sb.rpc("app_context");
    if (!error && data?.profile) return data;
    const { data: p, error: e2 } = await sb.from("staff_profiles").select("*, business:businesses(*)").eq("id", uid).single();
    if (e2) throw e2;
    const { data: br } = p.business ? await sb.from("branches").select("*").order("name") : { data: [] };
    return { profile: p, branches: br || [] };
  }

  async function loadProfile() {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) return null;
    try {
      const ctx = await fetchContext(session.user.id);
      if (!ctx?.profile) return null;
      saveCtx(session.user.id, ctx);
      return ctx.profile;
    } catch (e) {
      if (isNetworkError(e)) return readCtx(session.user.id)?.profile || null;
      return null;
    }
  }

  function homeFor(p) {
    const role = typeof p === "string" ? p : p?.role;
    if (role === "super_admin" && !(p?.business_id)) return "platform.html";
    return role === "user" ? "user_dashboard.html" : "admin_dashboard.html";
  }

  // Stop the page here (we are navigating away) without throwing an error.
  const halt = () => new Promise(() => {});

  async function bounce(msg) {
    try { const { data: { session } } = await sb.auth.getSession(); if (session) localStorage.removeItem(ctxKey(session.user.id)); } catch (_) {}
    try { await sb.auth.signOut(); } catch (_) {}
    sessionStorage.setItem("inv_login_msg", msg);
    location.replace("index.html");
    return halt();
  }

  function applyCtx(ctx) {
    profile = ctx.profile; business = profile.business || null; branches = ctx.branches || [];
    const open = branches.filter(b => b.active);
    if (profile.role === "user") branchId = profile.branch_id;
    else if (business) {
      const saved = Number(localStorage.getItem(`inv_branch_${profile.id}_${business.id}`));
      branchId = open.some(b => b.id === saved) ? saved : open[0]?.id ?? null;
    } else branchId = null;
  }
  // null = fine, otherwise what to do
  function ctxProblem(roles, opts) {
    if (!profile) return { go: "index.html" };
    if (!business && profile.role !== "super_admin") return { go: "register.html" };   // business form not finished yet
    if (!profile.active) return { bounce: "Your account is not active. Ask your manager to activate it." };
    if (profile.role === "super_admin") {
      if (!business && !opts.platform) return { go: "platform.html" };
    } else {
      if (!business) return { go: "register.html" };
      if (business.status === "pending")   return { bounce: `"${business.name}" is waiting for approval. You'll be able to log in once it is approved.` };
      if (business.status === "suspended") return { bounce: `"${business.name}" is suspended. Contact the system administrator.` };
    }
    if (roles && !roles.includes(profile.role)) return { go: homeFor(profile) };
    return null;
  }
  const keyOf = c => JSON.stringify([c?.profile?.role, c?.profile?.active, c?.profile?.business_id, c?.profile?.branch_id,
                                     c?.profile?.business?.status, c?.profile?.business?.vat_registered, c?.profile?.business?.standard_vat_rate]);

  /** Top of every protected page. roles: allowed roles. opts.platform: page works without a business (super admin).
   *  Shows the page at once from the details saved on this device, then checks them with the server in the
   *  background (the server checks every action anyway). */
  async function requireAuth(roles, opts = {}) {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) { location.replace("index.html"); return halt(); }
    const uid = session.user.id;
    const cached = readCtx(uid);

    if (cached?.profile) {
      applyCtx(cached);
      if (!ctxProblem(roles, opts)) {
        finishBoot();
        // background check: if anything important changed, reload with the new details
        fetchContext(uid).then(fresh => {
          if (!fresh?.profile) { location.replace("index.html"); return; }
          saveCtx(uid, fresh);
          if (keyOf(fresh) !== keyOf(cached)) location.reload();
          else if (JSON.stringify([fresh.profile, fresh.branches]) !== JSON.stringify([cached.profile, cached.branches])) {
            applyCtx(fresh); buildSidebar(); queueChange(["settings"]);    // e.g. new business name or branch: show it now
          }
        }).catch(() => {});
        return profile;
      }
    }
    // no saved details (first visit) or they say "stop": ask the server before acting
    document.documentElement.style.visibility = "hidden";
    let ctx;
    try { ctx = await fetchContext(uid); }
    catch (e) { ctx = isNetworkError(e) ? cached : null; }
    if (!ctx?.profile) { location.replace("index.html"); return halt(); }
    saveCtx(uid, ctx);
    applyCtx(ctx);
    const prob = ctxProblem(roles, opts);
    if (prob?.bounce) return bounce(prob.bounce);
    if (prob?.go) { location.replace(prob.go); return halt(); }
    finishBoot();
    return profile;
  }
  function finishBoot() {
    document.documentElement.style.visibility = "";
    buildSidebar();
    setTimeout(flushQueue, 0);
    setTimeout(startRealtime, 1500);   // after the page has drawn and registered what it shows
    drawNet();
  }

  function setBranch(id) {
    localStorage.setItem(`inv_branch_${profile.id}_${business.id}`, String(id));
    location.reload();
  }
  function branchName(id) { return branches.find(b => b.id === Number(id))?.name || "—"; }

  async function logout() {
    const pending = myQueue().length;
    if (pending && !(await confirm(`${pending} change(s) made offline have not been sent yet.\nThey stay on this device and are sent next time you log in here.\n\nLog out anyway?`))) return;
    if (!navigator.onLine && !(await confirm("You are offline. After logging out you can only log in again when there is internet.\n\nLog out anyway?"))) return;
    if (profile) localStorage.removeItem(ctxKey(profile.id));
    try { await caches.delete(DATA_CACHE); } catch (_) {}
    try { await sb.auth.signOut(); } catch (_) {}
    sessionStorage.clear();
    location.replace("index.html");
  }

  function buildSidebar() {
    if (!profile) return;
    if (profile.role === "super_admin" && business) {
      const bar = document.createElement("div");
      bar.className = "support-bar";
      bar.innerHTML = `🛠 Support mode: you are inside <b>${esc(business.name)}</b>. <button type="button">Exit to Platform</button>`;
      bar.querySelector("button").onclick = async () => { await rpc("platform_open_business", { p_business: null }); location.href = "platform.html"; };
      document.body.prepend(bar);
    }
    const box = document.getElementById("sidebarLinks");
    if (!box) return;
    let nav = business ? (profile.role === "user" ? USER_NAV : ADMIN_NAV) : [];
    if (profile.role === "super_admin") nav = [...nav, PLATFORM_NAV];
    const current = decodeURIComponent(location.pathname.split("/").pop()) || "index.html";
    box.innerHTML = nav.map(g => `<div class="nav-group">${g.group ? `<div class="nav-group-label">${esc(g.group)}</div>` : ""}
      ${g.links.map(l => `<a href="${l.href}" ${l.href === current ? 'class="active-link" aria-current="page"' : ""}>
        <i class="ti ${l.icon}" aria-hidden="true"></i><span class="nav-label">${esc(l.label)}</span></a>`).join("")}</div>`).join("");
    box.querySelectorAll("a").forEach(a => a.title = a.textContent.trim());     // names show on hover when the menu is narrow
    setCollapsed(document.documentElement.classList.contains("sb-collapsed"));

    document.querySelectorAll(".sidebar-logo-text").forEach(el => { el.textContent = business ? business.name : "Inventra"; });
    const sub = document.getElementById("sbSub");
    if (sub) sub.textContent = business ? (BUSINESS_TYPES[business.business_type] || "") : "System administration";
    const ctx = document.getElementById("sidebarContext");
    if (ctx) {
      const open = branches.filter(b => b.active);
      if (business && MANAGERS.includes(profile.role) && open.length > 1) {
        ctx.innerHTML = `<label class="branch-pick">Working at
          <select id="branchPicker">${open.map(b => `<option value="${b.id}" ${b.id === branchId ? "selected" : ""}>${esc(b.name)}</option>`).join("")}</select></label>`;
        document.getElementById("branchPicker").onchange = e => setBranch(Number(e.target.value));
      } else if (business && branchId) {
        ctx.innerHTML = `<div class="branch-pick">Working at <div style="color:#fff;font-weight:600">${esc(branchName(branchId))}</div></div>`;
      }
      if (business && branchId) ctx.insertAdjacentHTML("beforeend",
        `<button type="button" class="branch-mini" title="Branch: ${esc(branchName(branchId))}" aria-label="Branch: ${esc(branchName(branchId))}"><i class="ti ti-building-store" aria-hidden="true"></i></button>`);
      ctx.querySelector(".branch-mini")?.addEventListener("click", () => setCollapsed(false));
    }
    const user = document.getElementById("sbUser");
    if (user) {
      const name = profile.full_name || profile.email || "";
      const initials = name.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join("");
      user.title = `${name} — ${ROLE_LABEL[profile.role] || profile.role}`;
      user.innerHTML = `<span class="sb-avatar" aria-hidden="true">${esc(initials)}</span>
        <div><div class="sb-user-name">${esc(name)}</div><div class="sb-user-role">${esc(ROLE_LABEL[profile.role] || profile.role)}</div></div>`;
    }
    // close the menu after choosing a page on a phone
    box.addEventListener("click", e => { if (e.target.closest("a")) document.getElementById("sidebar")?.classList.remove("active"); });
    document.querySelectorAll(".logout-link").forEach(a => {
      a.setAttribute("href", "#");
      a.onclick = e => { e.preventDefault(); logout(); };
    });
  }
  window.toggleSidebar = function () { document.getElementById("sidebar")?.classList.toggle("active"); };
  // desktop: shrink the menu to icons only (remembered on this device)
  function setCollapsed(on) {
    document.documentElement.classList.toggle("sb-collapsed", on);
    try { localStorage.setItem("inv_sb_collapsed", on ? "1" : "0"); } catch (_) {}
    const b = document.querySelector(".sb-collapse");
    if (b) {
      b.setAttribute("aria-label", on ? "Expand menu" : "Collapse menu");
      b.title = (on ? "Expand menu" : "Collapse menu") + " (Ctrl+B)";
      b.innerHTML = `<i class="ti ${on ? "ti-layout-sidebar-left-expand" : "ti-layout-sidebar-left-collapse"}" aria-hidden="true"></i>`;
      b.setAttribute("aria-expanded", String(!on));
    }
  }
  window.collapseSidebar = () => setCollapsed(!document.documentElement.classList.contains("sb-collapsed"));
  document.addEventListener("keydown", e => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "b" && document.getElementById("sidebar")) { e.preventDefault(); window.collapseSidebar(); }
  });

  // ---------- dialogs ----------
  /** Show a panel; returns {el, close}. */
  function panel(title, html, opts = {}) {
    const wrap = document.createElement("div");
    wrap.className = "inv-overlay";
    wrap.innerHTML = `<div class="inv-dialog ${opts.wide ? "wide" : ""}" role="dialog" aria-modal="true">
        <div class="inv-dialog-head"><h3>${esc(title)}</h3><button type="button" class="inv-x" aria-label="Close">×</button></div>
        <div class="inv-dialog-body">${html}</div></div>`;
    document.body.appendChild(wrap);
    const close = () => { wrap.remove(); opts.onClose?.(); };
    wrap.querySelector(".inv-x").onclick = close;
    wrap.addEventListener("keydown", e => { if (e.key === "Escape") close(); });
    return { el: wrap, close };
  }

  /** Form dialog. fields: [{name,label,type,options:[{value,label}],value,required,step,min,help,show(values)}] → values or null */
  function form(title, fields, opts = {}) {
    return new Promise(resolve => {
      const input = f => {
        const v = f.value ?? "";
        const common = `name="${esc(f.name)}" id="f_${esc(f.name)}" ${f.required ? "required" : ""}`;
        if (f.type === "select") return `<select ${common}>${(f.options || []).map(o =>
          `<option value="${esc(o.value)}" ${String(o.value) === String(v) ? "selected" : ""}>${esc(o.label)}</option>`).join("")}</select>`;
        if (f.type === "textarea") return `<textarea ${common} rows="3">${esc(v)}</textarea>`;
        if (f.type === "checkbox") return `<input type="checkbox" ${common} ${v ? "checked" : ""}>`;
        if (f.type === "info") return `<div class="inv-info">${f.html || esc(v)}</div>`;
        return `<input type="${f.type || "text"}" ${common} value="${esc(v)}" ${f.step ? `step="${esc(f.step)}"` : ""}
                 ${f.min != null ? `min="${esc(f.min)}"` : ""} ${f.max != null ? `max="${esc(f.max)}"` : ""} ${f.placeholder ? `placeholder="${esc(f.placeholder)}"` : ""}>`;
      };
      const html = `<form class="inv-form" novalidate>
          ${fields.map(f => `<div class="inv-field ${f.type === "checkbox" ? "check" : ""}" data-field="${esc(f.name)}">
              ${f.type === "info" ? "" : `<label for="f_${esc(f.name)}">${esc(f.label)}${f.required ? " *" : ""}</label>`}
              ${input(f)}${f.help ? `<small>${esc(f.help)}</small>` : ""}</div>`).join("")}
          <p class="inv-form-error"></p>
          <div class="inv-actions"><button type="button" class="inv-cancel">Cancel</button>
            <button type="submit" class="inv-ok">${esc(opts.submit || "Save")}</button></div></form>`;
      const p = panel(title, html, { wide: opts.wide, onClose: () => resolve(null) });
      const frm = p.el.querySelector("form");
      const values = () => Object.fromEntries(fields.filter(f => f.type !== "info").map(f => {
        const el = frm.elements[f.name];
        return [f.name, f.type === "checkbox" ? el.checked : el.value.trim()];
      }));
      const refresh = () => {
        const v = values();
        fields.forEach(f => { if (f.show) p.el.querySelector(`[data-field="${CSS.escape(f.name)}"]`).style.display = f.show(v) ? "" : "none"; });
      };
      frm.addEventListener("input", refresh); frm.addEventListener("change", refresh); refresh();
      frm.querySelector(".inv-cancel").onclick = () => p.close();
      frm.onsubmit = async e => {
        e.preventDefault();
        const v = values();
        const missing = fields.filter(f => f.required && (!f.show || f.show(v)) && f.type !== "checkbox" && !v[f.name]).map(f => f.label);
        let err = missing.length ? "Please fill in: " + missing.join(", ") : (opts.validate ? await opts.validate(v) : null);
        if (err) { frm.querySelector(".inv-form-error").textContent = err; return; }
        p.el.remove(); resolve(v);
      };
      setTimeout(() => frm.querySelector("input:not([type=checkbox]),select,textarea")?.focus(), 50);
    });
  }

  // Ask for a payment (amount, method, M-Pesa code). Returns {amount, method, ref} or null.
  async function askPayment(maxCents, who) {
    const v = await form("Receive Payment", [
      { name: "info", type: "info", html: `${esc(who)}<br><b>Balance: ${esc(money(fromCents(maxCents)))}</b>` },
      { name: "amount", label: "Amount received", type: "number", step: "0.01", min: "0", value: fromCents(maxCents).toFixed(2), required: true },
      { name: "method", label: "Paid by", type: "select", value: "Cash",
        options: [{ value: "Cash", label: "Cash" }, { value: "Mpesa", label: "M-Pesa" }, { value: "Card", label: "Card" }] },
      { name: "ref", label: "M-Pesa transaction code", placeholder: "e.g. SKL3ABCD12", show: x => x.method === "Mpesa", required: true },
    ], {
      submit: "Record Payment",
      validate: x => {
        const c = cents(x.amount);
        if (!(c > 0)) return "Enter an amount above 0.";
        if (c > maxCents) return "Payment cannot be more than the balance.";
        if (x.method === "Mpesa" && !/^[A-Z0-9]{8,12}$/.test(x.ref.toUpperCase())) return "That doesn't look like an M-Pesa code.";
        return null;
      }
    });
    return v ? { amount: fromCents(cents(v.amount)), method: v.method, ref: v.method === "Mpesa" ? v.ref.toUpperCase() : null } : null;
  }

  // ---------- receipts ----------
  function printReceipt(s, opts = {}) {
    const b = business || {};
    const code = (s.payments || []).map(p => p.reference).filter(Boolean).join(", ");
    const vatLines = {};
    (s.items || []).forEach(i => { if (Number(i.vat_rate) > 0) vatLines[i.vat_rate] = (vatLines[i.vat_rate] || 0) + cents(i.vat_amount); });
    const html = `
      <h2 style="text-align:center;margin:0">${esc(b.name || "Receipt")}</h2>
      ${s.branch_name || s.branch_id ? `<p style="text-align:center;margin:0">${esc(s.branch_name || branchName(s.branch_id))}</p>` : ""}
      ${b.address ? `<p style="text-align:center;margin:0">${esc(b.address)}</p>` : ""}
      ${b.phone ? `<p style="text-align:center;margin:0">Tel: ${esc(b.phone)}</p>` : ""}
      ${b.kra_pin ? `<p style="text-align:center;margin:0">KRA PIN: ${esc(b.kra_pin)}</p>` : ""}
      <p style="text-align:center;margin:6px 0">${s.voided ? "<b>VOIDED</b> — " : ""}${opts.copy ? "Receipt copy" : "Sales Receipt"}</p>
      <p>Receipt No: <b>${esc(s.receipt_no)}</b></p>
      <p>Date: ${esc(kDateTime(s.created_at))}</p>
      ${opts.servedBy ? `<p>Served by: ${esc(opts.servedBy)}</p>` : ""}
      <p>Customer: ${esc(s.customer_name || "N/A")}</p>
      ${s.sale_type === "Wholesale" ? `<p>Wholesale: ${esc(s.shop_name || "")}</p>` : ""}
      ${s.prescription_ref ? `<p>Prescription: ${esc(s.prescription_ref)}${s.prescriber ? " — " + esc(s.prescriber) : ""}</p>` : ""}
      <hr>
      <table><tr><th align="left">Item</th><th>Qty</th><th align="right">Price</th><th align="right">Total</th></tr>
      ${(s.items || []).map(i => `<tr><td>${esc(i.product_name)}${Number(i.vat_rate) > 0 ? " <small>(V)</small>" : ""}
          ${(i.batches || []).length ? `<br><small>Batch ${(i.batches || []).map(x => esc(x.batch_no) + (x.expiry_date ? " exp " + esc(x.expiry_date) : "")).join(", ")}</small>` : ""}
          ${Number(i.discount) > 0 ? `<br><small>less ${money(i.discount)}</small>` : ""}</td>
        <td align="center">${esc(qty(i.qty))} ${esc(i.unit_name || "")}</td><td align="right">${money(i.unit_price)}</td><td align="right">${money(i.line_total)}</td></tr>`).join("")}
      </table><hr>
      <p>Subtotal: ${money(s.subtotal)}</p>
      ${Number(s.discount_total) > 0 ? `<p>Discount: −${money(s.discount_total)}</p>` : ""}
      <p><b>TOTAL: ${money(s.total)}</b></p>
      ${b.vat_registered ? Object.keys(vatLines).map(r => `<p>VAT ${esc(qty(r))}% included: ${money(fromCents(vatLines[r]))}</p>`).join("") ||
        `<p>VAT included: ${money(s.vat_total || 0)}</p>` : ""}
      <p>Paid (${esc(s.payment_method)}): ${money(s.amount_paid)}</p>
      ${code ? `<p>M-Pesa Code: ${esc(code)}</p>` : ""}
      ${Number(s.change_given) > 0 ? `<p>Change: ${money(s.change_given)}</p>` : ""}
      ${Number(s.balance) > 0 ? `<p><b>Balance Due: ${money(s.balance)}</b></p><p>Debtor: ${esc(s.debtor_name || "")}</p>` : ""}
      ${s.offline ? `<p style="text-align:center"><b>OFFLINE — receipt number will be issued when synced</b></p>` : ""}
      <p style="text-align:center;">${esc(b.receipt_footer || "Thank you!")}</p>`;
    const win = window.open("", "", "width=360,height=720");
    if (!win) { alert("Popup blocked — allow popups to print receipts. You can reprint from Reports."); opts.after?.(); return; }
    win.document.write(`<html><head><title>Receipt ${esc(s.receipt_no)}</title>
      <style>body{font-family:monospace;padding:10px;font-size:12px}p{margin:3px 0}table{width:100%;border-collapse:collapse;font-size:12px}td{vertical-align:top}</style>
      </head><body>${html}</body></html>`);
    win.document.close(); win.focus(); win.print();
    if (opts.after) {
      let gone = false;
      const go = () => { if (!gone) { gone = true; opts.after(); } };
      win.onafterprint = () => { win.close(); go(); };
      const t = setInterval(() => { if (win.closed) { clearInterval(t); go(); } }, 500);
    }
  }

  // ======================================================================
  // ---------- working without internet ----------
  // Changes made offline wait in a queue on this device (localStorage) and are sent, in order,
  // as soon as the internet is back. Each one has its own id so the server never applies it twice.
  // While they wait, the product list on this device already shows their effect (stock, prices…).
  // ======================================================================
  const QKEY = "inv_queue_v1", FKEY = "inv_queue_failed_v1", MKEY = "inv_tempmap_v1";
  const OFFLINE_FNS = new Set(["save_product", "receive_stock", "adjust_stock", "archive_product", "record_payment", "record_debtor_payment"]);
  const readJSON = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || "null") ?? d; } catch (_) { return d; } };
  const queue     = () => readJSON(QKEY, []);
  const failedAll = () => readJSON(FKEY, []);
  const saveQ     = q => localStorage.setItem(QKEY, JSON.stringify(q));
  const saveF     = f => localStorage.setItem(FKEY, JSON.stringify(f));
  const mine      = q => q.user === profile?.id && (q.biz == null || q.biz === business?.id);
  const myQueue   = () => queue().filter(mine);
  const failedOps = () => failedAll().filter(mine);
  let opsServer = true;                                  // false until supabase/09_offline_sync.sql is installed

  // ids for products made offline: negative numbers, swapped for the real ids once saved
  let tempSeq = 0;
  const tempId = () => -(Math.floor(Date.now() / 1000) % 100000000) * 100 - (++tempSeq % 100);
  const tempMap = () => readJSON(MKEY, { p: {}, u: {} });

  function findLocalProduct(id) {
    const list = readJSON(`inv_catalog_${business?.id}_${branchId}`, []);
    return overlay(list, branchId).find(x => String(x.id) === String(id));
  }
  function labelFor(fn, args) {
    const p = args?.p || {};
    const prod = findLocalProduct(p.product_id ?? args?.p_product ?? p.id);
    const unit = prod?.units?.find(u => String(u.id) === String(p.unit_id));
    switch (fn) {
      case "save_product":  return p.id ? `Product changed: ${p.name}` : `New product: ${p.name}`;
      case "receive_stock": return `Stock added: ${qty(p.qty)} × ${unit?.name || "unit"} ${prod?.name || ""}`;
      case "adjust_stock":  return `Stock counted: ${prod?.name || ""} = ${qty(args.p_new_qty)}`;
      case "archive_product": return `Product deleted: ${prod?.name || ""}`;
      case "record_payment": return `Payment ${money(args.p_amount)} (${args.p_method})`;
      case "record_debtor_payment": return `Payment ${money(args.p_amount)} from ${args.p_debtor}`;
      default: return fn;
    }
  }

  /** Keep a change for later. */
  function enqueue(fn, args, label, extra = {}) {
    const q = queue();
    q.push({ id: extra.id || uuid(), kind: fn === "create_sale" ? "sale" : "op", fn, args, label: label || labelFor(fn, args),
             user: profile?.id, biz: business?.id, branch: branchId, at: new Date().toISOString(), ...extra });
    saveQ(q);
    drawNet();
    // show the change on every open page (without throwing away the saved product list)
    localChange(fn === "create_sale" ? ["sales", "stock"] : changeKinds(fn));
  }
  function localChange(kinds) {
    kinds.forEach(k => pendingKinds.add(k));
    clearTimeout(liveTimer);
    liveTimer = setTimeout(runChanges, 150);
    try { tabChannel?.postMessage({ kinds, biz: business?.id, local: true }); } catch (_) {}
  }

  /** A change made offline: keep it, and answer the page as the server would have. */
  function offlineWrite(fn, args, id) {
    const extra = { id };
    let result = { offline: true };
    if (fn === "save_product") {
      const p = args.p || {};
      const t = { units: {} };
      if (!p.id) t.product = tempId();
      (p.units || []).forEach(u => { if (!u.id) t.units[u.name] = tempId(); });
      extra.temp = t;
      const before = p.id ? findLocalProduct(p.id) : null;
      result = { ...(before || { quantity: 0, sellable: 0, expired_qty: 0, next_expiry: null, avg_cost: 0 }), ...p, id: p.id || t.product,
                 units: (p.units || []).map(u => ({ ...u, id: u.id || t.units[u.name], factor: Number(u.factor), retail_price: Number(u.retail_price) })), offline: true };
    }
    enqueue(fn, args, null, extra);
    if (fn === "receive_stock" || fn === "adjust_stock") {
      const pid = fn === "receive_stock" ? args.p.product_id : args.p_product;
      result = { quantity: findLocalProduct(pid)?.quantity ?? null, offline: true };
    }
    if (fn === "record_debtor_payment") result = { offline: true, allocations: [], remaining_debt: null };
    if (fn === "record_payment") result = { offline: true, balance: null };
    return result;
  }

  async function rpcOp(name, args) {
    const id = uuid();
    if (!navigator.onLine) return offlineWrite(name, args, id);
    try {
      let res;
      if (opsServer) {
        res = await sb.rpc("run_client_op", { p: { id, fn: name, args } });
        if (res.error && /run_client_op/.test(res.error.message) && /(find|exist|schema cache)/i.test(res.error.message)) opsServer = false;
      }
      if (!opsServer) res = await sb.rpc(name, args);
      if (res.error) throw new Error(res.error.message);
      const kinds = changeKinds(name);
      if (kinds.length) changed(...kinds);
      return res.data;
    } catch (e) {
      // no answer from the server: keep the change (same id, so it can't be applied twice)
      if (isNetworkError(e)) return offlineWrite(name, args, id);
      throw e;
    }
  }

  // swap ids of products made offline for their real ids
  function realIds(value, map) {
    let unresolved = false;
    const walk = (v, key) => {
      if (Array.isArray(v)) return v.map(x => walk(x, key));
      if (v && typeof v === "object") { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = walk(x, k); return o; }
      const n = Number(v);
      if (v !== null && v !== "" && Number.isFinite(n) && n < 0 && ["id", "product_id", "p_product", "unit_id"].includes(key)) {
        const real = key === "unit_id" ? map.u[n] : (map.p[n] ?? map.u[n]);
        if (real == null) { unresolved = true; return v; }
        return real;
      }
      return v;
    };
    return { value: walk(value), unresolved };
  }

  // what a waiting change does to the product list on this device
  function applyOp(list, item, branch) {
    const a = item.args || {}, p = a.p || {};
    const byId = id => list.find(x => String(x.id) === String(id));
    const factorOf = (prod, uid) => Number(prod?.units?.find(u => String(u.id) === String(uid))?.factor || 1);
    const mark = prod => { if (prod) prod._pending = true; };
    switch (item.fn) {
      case "save_product": {
        const t = item.temp || {}, id = p.id || t.product;
        const units = (p.units || []).map(u => ({ ...u, id: u.id || t.units?.[u.name], factor: Number(u.factor), retail_price: Number(u.retail_price),
                                                  wholesale_price: u.wholesale_price == null || u.wholesale_price === "" ? null : Number(u.wholesale_price) }));
        const prod = byId(id);
        if (prod) { Object.assign(prod, { ...p, id: prod.id, units }); mark(prod); }
        else list.push({ ...p, id, units, quantity: 0, sellable: 0, expired_qty: 0, next_expiry: null, avg_cost: 0, active: true, _pending: true });
        break;
      }
      case "receive_stock": {
        if (Number(p.branch_id) !== Number(branch)) break;
        const prod = byId(p.product_id); if (!prod) break;
        const add = Number(p.qty) * factorOf(prod, p.unit_id);
        prod.quantity = Number(prod.quantity) + add; prod.sellable = Number(prod.sellable) + add;
        if (p.expiry_date && (!prod.next_expiry || p.expiry_date < prod.next_expiry)) prod.next_expiry = p.expiry_date;
        mark(prod); break;
      }
      case "adjust_stock": {
        if (Number(a.p_branch) !== Number(branch)) break;
        const prod = byId(a.p_product); if (!prod) break;
        prod.quantity = Number(a.p_new_qty); prod.sellable = Math.max(0, Number(a.p_new_qty) - Number(prod.expired_qty || 0));
        mark(prod); break;
      }
      case "archive_product": { const i = list.findIndex(x => String(x.id) === String(a.p_product)); if (i >= 0) list.splice(i, 1); break; }
      case "create_sale": {
        if (Number(p.branch_id) !== Number(branch)) break;
        for (const it of p.items || []) {
          const prod = byId(it.product_id); if (!prod) continue;
          const take = Number(it.qty) * factorOf(prod, it.unit_id);
          prod.quantity = Number(prod.quantity) - take; prod.sellable = Math.max(0, Number(prod.sellable) - take);
          mark(prod);
        }
        break;
      }
    }
  }
  /** The product list with all waiting changes already applied. */
  function overlay(list, branch) {
    const q = myQueue();
    if (!q.length || !Array.isArray(list)) return list;
    const map = tempMap();
    const out = JSON.parse(JSON.stringify(list));
    for (const item of q) applyOp(out, { ...item, args: realIds(item.args, map).value, temp: item.temp }, branch);
    return out;
  }

  // ---------- sending what was saved offline ----------
  let flushing = false;
  async function flushQueue() {
    if (flushing || !navigator.onLine || !profile) return;
    if (!myQueue().length) { drawNet(); return; }
    flushing = true; drawNet();
    let sent = 0, newlyFailed = 0;
    try {
      for (const item of myQueue()) {
        const map = tempMap();
        const { value: args, unresolved } = realIds(item.args, map);
        const drop = () => saveQ(queue().filter(x => x.id !== item.id));
        if (unresolved) {
          drop(); saveF([...failedAll(), { ...item, error: "It belongs to a product that could not be saved." }]); newlyFailed++;
          continue;
        }
        try {
          let res;
          if (item.kind === "op" && opsServer) {
            res = await sb.rpc("run_client_op", { p: { id: item.id, fn: item.fn, args } });
            if (res.error && /run_client_op/.test(res.error.message) && /(find|exist|schema cache)/i.test(res.error.message)) opsServer = false;
          }
          if (!res || !opsServer && item.kind === "op") res = await sb.rpc(item.fn, args);
          if (res.error) throw new Error(res.error.message);
          // a product made offline now has real ids: remember them for the changes that follow it
          if (item.fn === "save_product" && item.temp) {
            const m = tempMap();
            if (item.temp.product) m.p[item.temp.product] = res.data?.id;
            for (const [name, tid] of Object.entries(item.temp.units || {})) {
              const u = (res.data?.units || []).find(x => x.name === name) || (res.data?.units || []).find(x => x.is_base && name === res.data.base_unit);
              if (u) m.u[tid] = u.id;
            }
            localStorage.setItem(MKEY, JSON.stringify(m));
          }
          drop(); sent++;
        } catch (e) {
          if (isNetworkError(e)) break;
          drop(); saveF([...failedAll(), { ...item, args, error: errText(e) }]); newlyFailed++;
        }
      }
    } finally {
      flushing = false;
      if (!queue().length) localStorage.removeItem(MKEY);
      drawNet();
      if (sent) { changed("stock", "sales"); toast(`✅ ${sent} change${sent > 1 ? "s" : ""} made offline ${sent > 1 ? "were" : "was"} sent`); }
      if (newlyFailed) toast(`⚠️ ${newlyFailed} offline change${newlyFailed > 1 ? "s" : ""} could not be saved. Tap the connection status to see why.`);
      document.dispatchEvent(new CustomEvent("inv:synced"));
    }
  }
  window.addEventListener("online", () => { drawNet(); flushQueue(); });
  window.addEventListener("offline", drawNet);
  setInterval(() => { if (navigator.onLine && myQueue().length) flushQueue(); }, 30000);

  // ---------- connection status (sidebar, phone top bar, banner) ----------
  function noteStale(savedAt) {
    if (!savedAt) return;
    if (!staleSince || savedAt < staleSince) staleSince = savedAt;
    drawNet();
  }
  function drawNet() {
    if (!profile || !document.body) return;
    const off = !navigator.onLine, waiting = myQueue().length, bad = failedOps().length;
    const state = bad ? "bad" : off ? "off" : waiting ? "wait" : "on";
    const text = bad ? `${bad} need${bad > 1 ? "" : "s"} attention` : off ? "Offline" : flushing ? "Sending…" : waiting ? "Waiting to send" : "Online";
    const extra = waiting ? ` · ${waiting} waiting` : "";
    let btn = document.getElementById("netStatus");
    const side = document.getElementById("sidebar");
    if (!btn && side) {
      btn = document.createElement("button");
      btn.type = "button"; btn.id = "netStatus"; btn.className = "net-status";
      btn.onclick = openSync;
      side.insertBefore(btn, document.getElementById("sbUser") || side.lastChild);
    }
    if (btn) { btn.dataset.state = state; btn.innerHTML = `<span class="net-dot" aria-hidden="true"></span><span>${esc(text)}${bad ? "" : esc(extra)}</span>`; btn.title = "Connection and changes waiting to be sent"; }
    const bar = document.querySelector(".mobile-bar");
    if (bar) {
      let m = bar.querySelector(".mb-net");
      if (!m) { m = document.createElement("button"); m.type = "button"; m.className = "mb-net"; m.onclick = openSync; bar.appendChild(m); }
      m.dataset.state = state;
      m.innerHTML = `<span class="net-dot" aria-hidden="true"></span>${waiting || bad ? `<b>${bad || waiting}</b>` : ""}`;
      m.setAttribute("aria-label", text + extra);
    }
    // banner at the top of the page while offline
    const main = document.querySelector(".main-content");
    let banner = document.getElementById("offlineBar");
    if ((off || (staleSince && !navigator.onLine)) && main) {
      if (!banner) { banner = document.createElement("div"); banner.id = "offlineBar"; banner.className = "offline-bar"; banner.setAttribute("role", "status"); main.prepend(banner); }
      banner.innerHTML = `<i class="ti ti-wifi-off" aria-hidden="true"></i><span><b>You're offline.</b> Sales, stock and payments are saved on this device and sent when the internet is back.${staleSince ? ` Showing information last updated ${esc(kDateTime(staleSince))}.` : ""}</span>`;
    } else banner?.remove();
    if (!off) staleSince = null;
  }

  /** The list of changes waiting to be sent, and any that could not be saved. */
  function openSync() {
    const draw = () => {
      const w = myQueue(), f = failedOps();
      return `<div class="sync-panel">
        <p class="sync-state" data-state="${navigator.onLine ? "on" : "off"}"><span class="net-dot"></span>${navigator.onLine ? "Online" : "Offline — changes are kept on this device"}</p>
        ${f.length ? `<h4>Could not be saved</h4><ul class="sync-list">${f.map(x => `<li class="bad"><div><b>${esc(x.label || x.fn)}</b>
            <small>${esc(kDateTime(x.at))} · ${esc(x.error || "")}</small></div>
            <div class="sync-act"><button class="btn btn-secondary btn-sm" data-retry="${esc(x.id)}">Try again</button>
            <button class="btn btn-ghost btn-sm" data-drop="${esc(x.id)}">Remove</button></div></li>`).join("")}</ul>` : ""}
        <h4>Waiting to send (${w.length})</h4>
        ${w.length ? `<ul class="sync-list">${w.map(x => `<li><div><b>${esc(x.label || x.fn)}</b><small>${esc(kDateTime(x.at))}</small></div></li>`).join("")}</ul>`
                   : `<p class="hint">Nothing waiting. Everything is saved.</p>`}
        <div class="wz-nav"><span></span><button class="btn btn-primary" id="syncNow" ${navigator.onLine && w.length ? "" : "disabled"}><i class="ti ti-refresh"></i>Send now</button></div>
      </div>`;
    };
    const pn = panel("Connection", draw());
    const refresh = () => { const b = pn.el.querySelector(".sync-panel"); if (b) b.outerHTML = draw(); };
    pn.el.addEventListener("click", async e => {
      const r = e.target.closest("[data-retry]"), d = e.target.closest("[data-drop]");
      if (r) {
        const item = failedAll().find(x => x.id === r.dataset.retry);
        saveF(failedAll().filter(x => x.id !== r.dataset.retry));
        if (item) { const { error, ...rest } = item; saveQ([...queue(), rest]); }
        drawNet(); refresh(); await flushQueue(); refresh();
      }
      if (d) {
        const item = failedAll().find(x => x.id === d.dataset.drop);
        if (item?.fn === "create_sale" && !(await confirm("Remove this sale? It will not be recorded anywhere."))) return;
        saveF(failedAll().filter(x => x.id !== d.dataset.drop)); drawNet(); refresh();
        localChange(["stock", "sales"]);
      }
      if (e.target.closest("#syncNow")) { await flushQueue(); refresh(); }
    });
  }

  // ---------- catalogue (products with units and stock for a branch) ----------
  /** Products for a branch, with changes made offline already applied. With onFresh: returns the copy saved
   *  on this device straight away (if any) and calls onFresh(list) when the up-to-date list arrives. */
  async function getCatalog(branch, onFresh) {
    const key = `inv_catalog_${business?.id}_${branch}`;
    let cached = null;
    try { cached = JSON.parse(localStorage.getItem(key) || "null"); } catch (_) {}
    const fresh = navigator.onLine ? rpc("get_catalog", { p_branch: branch }).then(data => {
      try { localStorage.setItem(key, JSON.stringify(data)); localStorage.setItem(key + "_at", new Date().toISOString()); localStorage.removeItem(key + "_dirty"); } catch (_) {}
      return data;
    }) : Promise.reject(new Error("Failed to fetch"));
    fresh.catch(() => {});                                   // handled below; don't report it as an error
    if (!navigator.onLine && cached) { noteStale(localStorage.getItem(key + "_at")); return overlay(cached, branch); }
    // after a change the saved copy is out of date ("dirty"): wait for the new list, unless there is no internet
    const dirty = localStorage.getItem(key + "_dirty");
    if (cached && onFresh && !dirty) { fresh.then(d => onFresh(overlay(d, branch))).catch(() => {}); return overlay(cached, branch); }
    try { return overlay(await fresh, branch); }
    catch (e) { if (isNetworkError(e)) { noteStale(localStorage.getItem(key + "_at")); return overlay(cached || [], branch); } throw e; }
  }

  // ---------- CSV export ----------
  function downloadCSV(filename, rows) {
    const csv = rows.map(r => r.map(v => {
      let s = String(v ?? "");
      if (/^[=+\-@]/.test(s)) s = "'" + s;               // stop Excel formula injection
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }).join(",")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv" }));
    a.download = filename;
    a.click();
  }

  // ---------- M-Pesa (Edge Function "payhook") ----------
  async function mpesaCall(body) {
    const { data: { session } } = await sb.auth.getSession();
    const res = await fetch(`${SUPABASE_URL}/functions/v1/payhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: SUPABASE_ANON_KEY, Authorization: "Bearer " + (session?.access_token || "") },
      body: JSON.stringify(body)
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || "M-Pesa service is not reachable");
    return out;
  }
  /** Send a prompt and wait for the result. onUpdate(text) shows progress. Resolves with the final status object. */
  async function mpesaPrompt(phone, amount, branch, onUpdate = () => {}) {
    const start = await mpesaCall({ action: "stk", phone, amount, branch_id: branch });
    onUpdate(`📲 Prompt for ${money(start.amount)} sent to ${start.phone}. Waiting for the customer to enter their PIN…`);
    const t0 = Date.now();
    for (;;) {
      await new Promise(r => setTimeout(r, 3000));
      let st;
      try { st = await mpesaCall({ action: "status", request_id: start.request_id }); }
      catch (e) { if (Date.now() - t0 > 200000) throw e; continue; }
      if (st.status === "success") return st;
      if (st.status !== "pending") return st;
      onUpdate(`⏳ ${st.result_desc || "Waiting for the customer to enter their PIN…"} (${Math.round((Date.now() - t0) / 1000)}s)`);
    }
  }

  /** A short message at the bottom of the screen that goes away by itself. */
  function toast(msg) {
    const t = document.createElement("div");
    t.className = "inv-toast"; t.setAttribute("role", "status"); t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.classList.add("out"), 3200); setTimeout(() => t.remove(), 3700);
  }

  window.Inv = {
    sb, SUPABASE_URL, SUPABASE_ANON_KEY, TZ, ROLE_LABEL, BUSINESS_TYPES, MANAGERS,
    esc, cents, fromCents, money, qty, packBreakdown, kDate, kDateTime, today, daysUntil, dayStart, dayEnd, uuid,
    isNetworkError, errText, debounce, rpc, live, changed, refreshContext, toast, requireAuth, saveCtx, fetchContext, logout, homeFor, loadProfile,
    enqueue, flushQueue, queue, myQueue, failedOps, openSync, downloadCSV, askPayment, mpesaCall, mpesaPrompt, panel, form, printReceipt, getCatalog, branchName, setBranch,
    get profile() { return profile; },
    get business() { return business; },
    get branches() { return branches; },
    get branchId() { return branchId; },
    isAdmin: () => MANAGERS.includes(profile?.role),
    isOwner: () => ["owner", "super_admin"].includes(profile?.role),
    isSuper: () => profile?.role === "super_admin",
  };
})();
