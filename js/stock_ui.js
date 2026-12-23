/* Simple stock screens shared by the manager and cashier stock pages:
 *  - stock cards that say in plain words (and with a coloured sign) whether there is enough
 *  - a step-by-step "Add product" helper with pictures, big buttons and few words
 *  - friendly "Add stock" and "Count stock" dialogs that count in boxes, strips, pieces …
 * Everything still goes through the same secure database functions (save_product,
 * receive_stock, adjust_stock), so the rules and calculations are unchanged. */
(function () {
  "use strict";
  const { esc, money, qty } = Inv;

  // ---------- words and pictures for units ----------
  const UNIT_ICON = {
    tablet: "ti-pill", capsule: "ti-capsule", bottle: "ti-bottle", tube: "ti-brush", sachet: "ti-ticket", vial: "ti-vaccine-bottle",
    pcs: "ti-square-rounded", piece: "ti-square-rounded", kg: "ti-scale", g: "ti-scale", litre: "ti-droplet", ml: "ti-droplet",
    packet: "ti-package", bag: "ti-shopping-bag", bar: "ti-rectangle", can: "ti-cylinder", tin: "ti-cylinder", pair: "ti-shoe",
    metre: "ti-ruler", box: "ti-box", strip: "ti-layout-rows", crate: "ti-grid-dots", carton: "ti-package", dozen: "ti-egg",
    bale: "ti-stack-2", tray: "ti-layout-grid", jerrycan: "ti-bucket", roll: "ti-toilet-paper", sack: "ti-shopping-bag", card: "ti-cards",
  };
  const UNIT_LABEL = { pcs: "Piece", kg: "kg", g: "g", ml: "ml", litre: "Litre", metre: "Metre" };
  const DECIMAL_UNITS = ["kg", "g", "litre", "ml", "metre"];
  const iconFor = n => UNIT_ICON[String(n || "").toLowerCase()] || "ti-box";
  const label = n => UNIT_LABEL[String(n || "").toLowerCase()] || (String(n || "").charAt(0).toUpperCase() + String(n || "").slice(1));
  // "Box" → "Boxes", "Tablet" → "Tablets"; short measures (ml, g) stay as they are
  function plural(n, count) {
    const l = label(n);
    if (Number(count) === 1 || !/[a-z]$/i.test(l) || /^(ml|g|mg|l|kg)$/i.test(l) || /\d/.test(l)) return l;
    if (/(s|x|z|ch|sh)$/i.test(l)) return l + "es";
    if (/[^aeiou]y$/i.test(l)) return l.slice(0, -1) + "ies";
    return l + "s";
  }

  const SMALL_UNITS = {
    chemist: ["tablet", "capsule", "bottle", "tube", "sachet", "vial", "pcs", "ml"],
    agrovet: ["pcs", "kg", "litre", "packet", "bottle", "sachet", "bag", "can"],
    hardware: ["pcs", "kg", "metre", "bag", "litre", "tin", "pair", "roll"],
  };
  const PACKS = {
    chemist: ["box", "strip", "packet", "carton", "bottle", "card"],
    agrovet: ["bag", "carton", "packet", "crate", "box", "jerrycan"],
    hardware: ["box", "carton", "bag", "roll", "packet", "bale"],
  };
  const DEFAULT_SMALL = ["pcs", "packet", "kg", "litre", "bottle", "bar", "can", "bag"];
  const DEFAULT_PACKS = ["box", "carton", "crate", "dozen", "packet", "bale", "tray", "bag"];
  const bizType = () => Inv.business?.business_type || "general";

  // ---------- status of a product, in plain words ----------
  function status(p, forCashier) {
    const have = Number(forCashier ? p.sellable : p.quantity), reorder = Number(p.reorder_level) || 0;
    const days = Inv.daysUntil(p.next_expiry);
    if (have <= 0 && Number(p.expired_qty) <= 0) return { key: "out", icon: "ti-circle-x", word: "Finished", tip: "" };
    if (Number(p.expired_qty) > 0) return { key: "expired", icon: "ti-alert-octagon", word: "Expired items", tip: forCashier ? "Tell the manager" : "" };
    if (have <= (reorder > 0 ? reorder : 5)) return { key: "low", icon: "ti-alert-triangle", word: "Running low", tip: "" };
    if (days != null && days <= 90) return { key: "soon", icon: "ti-clock-exclamation", word: "Expires soon", tip: prettyDate(p.next_expiry) };
    return { key: "ok", icon: "ti-circle-check", word: "Enough", tip: "" };
  }
  function prettyDate(d) {
    if (!d) return "";
    try { return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(d + "T00:00:00Z")); }
    catch (_) { return d; }
  }
  // "2 Box, 3 Strip and 5 Tablet" — or just "235 Tablet" when there are no packs
  function haveWords(p, amount) {
    const n = Number(amount);
    if (!(n > 0)) return "None";
    const br = Inv.packBreakdown(p, n);
    return br ? br.split(" + ").map(s => s.replace(/^(\S+) (.*)$/, (_, a, b) => `${a} ${plural(b, a)}`)).join(", ") : `${qty(n)} ${plural(p.base_unit, n)}`;
  }

  /** One product as a simple card. opts: {manager, multiBranch} */
  function card(p, opts = {}) {
    const st = status(p, !opts.manager), amount = opts.manager ? p.quantity : p.sellable;
    const units = [...(p.units || [])].sort((a, b) => a.factor - b.factor);
    const canSell = Number(p.sellable) > 0;
    return `
    <article class="pcard st-${st.key}" data-id="${p.id}">
      <div class="pcard-sign" aria-hidden="true"><i class="ti ${st.icon}"></i></div>
      <div class="pcard-main">
        <h3>${esc(p.name)}${p.prescription_only ? ' <span class="rx" title="Needs a prescription">Rx</span>' : ""}${p._pending ? ' <span class="pending-chip" title="Changed offline — will be sent when the internet is back">Not sent yet</span>' : ""}</h3>
        ${p.category || p.company ? `<div class="pcard-sub">${esc([p.category, p.company].filter(Boolean).join(" · "))}</div>` : ""}
        <div class="pcard-have"><span class="pcard-have-label">In stock:</span> <b>${esc(haveWords(p, amount))}</b>
          ${Inv.packBreakdown(p, amount) ? `<small>(${esc(qty(amount))} ${esc(plural(p.base_unit, amount))})</small>` : ""}</div>
        <div class="pcard-state"><b>${esc(st.word)}</b>${st.tip ? ` <span>${esc(st.tip)}</span>` : ""}</div>
        <div class="pcard-prices">${units.map(u => `<span class="price-pill"><i class="ti ${iconFor(u.name)}" aria-hidden="true"></i>
          ${/^[\d¼½¾]/.test(u.name) ? esc(u.name) : `1 ${esc(label(u.name))}`}${u.is_base || /^[\d¼½¾]/.test(u.name) || DECIMAL_UNITS.includes(p.base_unit) ? "" : ` <small>(${esc(qty(u.factor))})</small>`} <b>${money(u.retail_price)}</b></span>`).join("")}</div>
      </div>
      <div class="pcard-actions">
        ${opts.manager ? `
          <button class="btn btn-primary" data-act="receive" data-id="${p.id}"><i class="ti ti-plus"></i>Add stock</button>
          <button class="btn btn-secondary" data-act="adjust" data-id="${p.id}"><i class="ti ti-list-check"></i>Count</button>
          <button class="btn btn-secondary" data-act="edit" data-id="${p.id}"><i class="ti ti-pencil"></i>Edit</button>
          <details class="more"><summary class="btn btn-ghost" aria-label="More for ${esc(p.name)}"><i class="ti ti-dots"></i>More</summary>
            <div class="more-menu">
              ${canSell ? `<button data-act="sell" data-id="${p.id}">Sell this</button>` : ""}
              <button data-act="batches" data-id="${p.id}">Batches and expiry dates</button>
              ${opts.multiBranch ? `<button data-act="transfer" data-id="${p.id}">Send to another branch</button>` : ""}
              <button data-act="history" data-id="${p.id}">What happened to this stock</button>
              <button data-act="delete" data-id="${p.id}" class="danger">Delete product</button>
            </div></details>`
        : `<button class="btn btn-primary" data-act="sell" data-id="${p.id}" ${canSell ? "" : "disabled"}><i class="ti ti-shopping-cart"></i>Sell</button>`}
      </div>
    </article>`;
  }

  /** The big filter tiles above the list. Returns html; tiles carry data-view. */
  function summaryTiles(products, current, forCashier) {
    const count = k => products.filter(p => status(p, forCashier).key === k).length;
    const tiles = [
      { view: "", icon: "ti-box", word: "All products", n: products.length, cls: "" },
      { view: "low", icon: "ti-alert-triangle", word: "Running low", n: count("low"), cls: "t-low" },
      { view: "out", icon: "ti-circle-x", word: "Finished", n: count("out"), cls: "t-out" },
      { view: "expiring", icon: "ti-clock-exclamation", word: "Expires soon", n: count("soon"), cls: "t-soon" },
      { view: "expired", icon: "ti-alert-octagon", word: "Expired items", n: count("expired"), cls: "t-expired" },
    ];
    return tiles.filter(t => t.view === "" || t.n > 0 || t.view === "low").map(t => `
      <button type="button" class="stile ${t.cls} ${current === t.view ? "on" : ""}" data-view="${t.view}" aria-pressed="${current === t.view}">
        <i class="ti ${t.icon}" aria-hidden="true"></i><b>${t.n}</b><span>${esc(t.word)}</span></button>`).join("");
  }
  /** Same groups as the tiles, for filtering. */
  function matchesView(p, view, forCashier) {
    if (!view) return true;
    const k = status(p, forCashier).key;
    return view === "low" ? k === "low" : view === "out" ? k === "out" : view === "expiring" ? k === "soon"
         : view === "expired" ? Number(p.expired_qty) > 0 : view === "rx" ? !!p.prescription_only : true;
  }

  // ---------- small building blocks ----------
  const tiles = (name, list, current, extra = "") => `<div class="pick-tiles" role="radiogroup" data-pick="${name}">
    ${list.map(v => `<button type="button" class="pick ${v === current ? "on" : ""}" role="radio" aria-checked="${v === current}" data-v="${esc(v)}">
      <i class="ti ${iconFor(v)}" aria-hidden="true"></i><span>${esc(label(v))}</span></button>`).join("")}${extra}</div>`;
  const stepper = (cls, value, step = 1) => `<div class="stepper">
      <button type="button" class="st-minus" aria-label="Less">−</button>
      <input type="number" class="${cls}" min="0" step="${step === "any" ? "any" : step}" inputmode="decimal" value="${esc(value ?? "")}">
      <button type="button" class="st-plus" aria-label="More">+</button></div>`;
  const moneyBox = (cls, value, ph = "0") => `<div class="money-box"><span>${esc(Inv.business?.currency === "KES" || !Inv.business?.currency ? "Ksh" : Inv.business.currency)}</span>
      <input type="number" class="${cls}" min="0" step="0.01" inputmode="decimal" value="${esc(value ?? "")}" placeholder="${esc(ph)}"></div>`;
  const yesNo = (name, yes) => `<div class="yes-no" data-yn="${name}">
      <button type="button" class="yn ${yes === true ? "on" : ""}" data-v="yes"><i class="ti ti-check"></i>Yes</button>
      <button type="button" class="yn ${yes === false ? "on" : ""}" data-v="no"><i class="ti ti-x"></i>No</button></div>`;

  function wireCommon(root) {
    root.addEventListener("click", e => {
      const s = e.target.closest(".st-minus, .st-plus");
      if (s) {
        const inp = s.parentElement.querySelector("input");
        const stepAny = inp.step === "any";
        const cur = Number(inp.value) || 0, d = stepAny && cur % 1 !== 0 ? 0.5 : 1;
        inp.value = Math.max(0, Math.round((cur + (s.classList.contains("st-plus") ? d : -d)) * 1000) / 1000);
        inp.dispatchEvent(new Event("input", { bubbles: true }));
        return;
      }
      const t = e.target.closest(".pick");
      if (t) {
        const g = t.closest(".pick-tiles");
        g.querySelectorAll(".pick").forEach(b => { b.classList.toggle("on", b === t); b.setAttribute("aria-checked", String(b === t)); });
        g.dispatchEvent(new CustomEvent("pick", { bubbles: true, detail: t.dataset.v }));
        return;
      }
      const y = e.target.closest(".yn");
      if (y) {
        const g = y.closest(".yes-no");
        g.querySelectorAll(".yn").forEach(b => b.classList.toggle("on", b === y));
        g.dispatchEvent(new CustomEvent("yn", { bubbles: true, detail: y.dataset.v === "yes" }));
      }
    });
  }
  const picked = g => g?.querySelector(".pick.on")?.dataset.v || "";
  const ynVal = g => { const b = g?.querySelector(".yn.on"); return b ? b.dataset.v === "yes" : null; };

  // ---------- Add / edit product: one product, one or more sizes ----------
  // Each size is "amount + unit" (1 kg, ½ kg, 50 kg, 500 ml, 1 tablet) or a pack of the smallest thing (Box of 100 tablets).
  // Stock is counted in one unit worked out from the sizes (kg, litre, metre, or the item such as tablet).
  const MEASURE = { kg: ["weight", 1], g: ["weight", 0.001], litre: ["volume", 1], ml: ["volume", 0.001], metre: ["length", 1] };
  const MEASURE_BASE = { weight: "kg", volume: "litre", length: "metre" };
  const MEASURE_SMALL = { weight: "g", volume: "ml" };
  const ITEM_UNITS = ["pcs", "tablet", "capsule", "bottle", "packet", "sachet", "tube", "vial", "can", "tin", "bar", "pair", "roll"];
  const PACK_UNITS = ["Box", "Strip", "Carton", "Crate", "Bale", "Bag", "Dozen", "Tray", "Card", "Jerrycan", "Sack"];
  const FRACTIONS = { 0.25: "¼", 0.5: "½", 0.75: "¾" };

  // "1/4", "½", "1 1/2", "0.25" → number
  function amountOf(v) {
    let s = String(v ?? "").trim().replace(",", ".");
    if (!s) return null;
    s = s.replace(/¼/g, " 1/4").replace(/½/g, " 1/2").replace(/¾/g, " 3/4").trim();
    let m;
    if ((m = s.match(/^(\d+(?:\.\d+)?)?\s*(?:(\d+)\/(\d+))?$/)) && (m[1] || m[2])) {
      const whole = m[1] ? Number(m[1]) : 0, frac = m[2] ? Number(m[2]) / Number(m[3] || 1) : 0;
      return m[2] && Number(m[3]) === 0 ? NaN : whole + frac;
    }
    return NaN;
  }
  function amountText(n) {
    const whole = Math.floor(n + 1e-9), part = Math.round((n - whole) * 100) / 100;
    if (FRACTIONS[part]) return (whole ? whole : "") + FRACTIONS[part];
    return qty(n);
  }

  function productWizard(p, opts = {}) {
    const isNew = !p, biz = Inv.business || {}, type = bizType();
    const cats = [...new Set((opts.products || []).map(x => x.category).filter(Boolean))].sort();
    const expiryNeeded = ["chemist", "agrovet"].includes(type);
    const baseLocked = !isNew && Number(p.quantity) > 0;      // stock already counted in this unit
    const startUnit = { chemist: "tablet", agrovet: "kg", hardware: "pcs" }[type] || "pcs";
    const extraItem = p && !MEASURE[p.base_unit] && !ITEM_UNITS.includes(p.base_unit) ? [p.base_unit] : [];
    const items = [...ITEM_UNITS, ...extraItem];
    let seq = 0;

    // what an existing unit looks like as a size row
    function rowFromUnit(u) {
      const base = p.base_unit, isPack = !u.is_base && (PACK_UNITS.some(w => u.name.toLowerCase().startsWith(w.toLowerCase())) || !MEASURE[base]);
      if (u.is_base) return { id: u.id, amount: 1, unit: base, price: u.retail_price, whole: u.wholesale_price, barcode: u.barcode };
      if (isPack) return { id: u.id, pack: u.name, n: u.factor, price: u.retail_price, whole: u.wholesale_price, barcode: u.barcode };
      const fam = MEASURE[base][0], small = MEASURE_SMALL[fam], f = Number(u.factor);
      const useSmall = small && f < 1 && Math.abs(f * 1000 - Math.round(f * 1000)) < 1e-6;
      return { id: u.id, amount: useSmall ? Math.round(f * 1000) : f, unit: useSmall ? small : base, price: u.retail_price, whole: u.wholesale_price, barcode: u.barcode };
    }
    const startRows = p ? [...(p.units || [])].sort((a, b) => a.factor - b.factor).map(rowFromUnit) : [{ amount: 1, unit: startUnit, barcode: opts.barcode || "" }];

    const unitOptions = r => {
      const sel = v => (r.pack ? (r.pack === v || (v === "__other" && !PACK_UNITS.includes(r.pack))) : r.unit === v) ? "selected" : "";
      return `<optgroup label="Weight"><option value="kg" ${sel("kg")}>kg</option><option value="g" ${sel("g")}>g</option></optgroup>
        <optgroup label="Volume"><option value="litre" ${sel("litre")}>litre</option><option value="ml" ${sel("ml")}>ml</option></optgroup>
        <optgroup label="Length"><option value="metre" ${sel("metre")}>metre</option></optgroup>
        <optgroup label="Items">${items.map(u => `<option value="${esc(u)}" ${sel(u)}>${esc(u === "pcs" ? "piece" : u)}</option>`).join("")}</optgroup>
        <optgroup label="Packs">${PACK_UNITS.map(u => `<option value="pack:${u}" ${sel(u)}>${u}</option>`).join("")}<option value="pack:__other" ${sel("__other")}>Other pack…</option></optgroup>`;
    };
    const sizeRow = (r = {}) => `<div class="var-row" data-uid="${r.id || ""}" data-k="k${++seq}">
        <div class="var-size">
          <input class="var-amt big-select ${r.pack ? "hidden" : ""}" inputmode="decimal" value="${esc(r.pack ? "" : (r.amount != null ? amountText(Number(r.amount)) : "1"))}" aria-label="Amount">
          <select class="var-unit big-select" aria-label="Unit">${unitOptions(r)}</select>
          <input class="var-other big-select ${r.pack && !PACK_UNITS.includes(r.pack) ? "" : "hidden"}" value="${esc(r.pack && !PACK_UNITS.includes(r.pack) ? r.pack : "")}" placeholder="Pack name" maxlength="40">
          <span class="var-of ${r.pack ? "" : "hidden"}">of <input class="var-n big-select" inputmode="decimal" value="${esc(r.n != null ? qty(r.n) : "")}" aria-label="How many"> <span class="var-of-unit"></span></span>
        </div>
        <div class="var-price">${moneyBox("var-p", r.price)}</div>
        <button type="button" class="var-del" aria-label="Remove size" title="Remove size"><i class="ti ti-trash"></i></button>
        <input type="hidden" class="var-whole" value="${esc(r.whole ?? "")}"><input type="hidden" class="var-bc" value="${esc(r.barcode || "")}">
      </div>`;

    const html = `<form class="qform" novalidate>
      <label class="qlabel" for="wzName">Product name</label>
      <input class="big-input" id="wzName" value="${esc(p?.name || "")}" maxlength="150" autocomplete="off">

      <div class="var-head"><span class="qlabel">Sizes</span><span class="qlabel">Selling price</span></div>
      <div id="wzSizes">${startRows.map(sizeRow).join("")}</div>
      <button type="button" class="btn btn-secondary" id="wzAddSize"><i class="ti ti-plus"></i>Add size</button>
      <p class="hint" id="wzBaseNote"></p>

      ${isNew ? `<div class="qrow">
        <div><label class="qlabel">Quantity in stock</label>
          <div class="qty-line">${stepper("open-qty", "", "any")}<select id="wzOpenUnit" class="big-select" aria-label="Counted in"></select></div></div>
        <div><label class="qlabel" for="wzCost">Buying price <small>(<span id="wzCostUnit"></span>)</small></label>
          ${moneyBox("open-cost", "").replace('class="open-cost"', 'class="open-cost" id="wzCost"')}<div class="hint" id="wzQtyHint"></div></div>
      </div>
      <div id="wzExpiry"><label class="qlabel" for="wzExpDate">Expiry date <small>(if it expires)</small></label>
        <input type="date" class="big-input" id="wzExpDate" style="max-width:320px"></div>` : ""}

      <details class="wz-more">
        <summary><i class="ti ti-adjustments"></i>More options</summary>
        <div class="form-grid">
          <div class="field"><label>Category</label><input id="wxCategory" value="${esc(p?.category || "")}" list="wxCatList"></div>
          <div class="field"><label>Brand</label><input id="wxCompany" value="${esc(p?.company || "")}"></div>
          <div class="field"><label>Product code</label><input id="wxSku" value="${esc(p?.sku || "")}" maxlength="60"></div>
          <div class="field"><label>Reorder level <small id="wxReorderUnit"></small></label><input id="wxReorder" type="number" min="0" step="any" value="${esc(p?.reorder_level ?? 0)}"></div>
          <div class="field"><label>VAT</label><select id="wxVat">
            <option value="standard" ${(p?.vat_category || (biz.vat_registered ? "standard" : "exempt")) === "standard" ? "selected" : ""}>Standard rate (${esc(qty(biz.standard_vat_rate || 16))}%)</option>
            <option value="zero" ${p?.vat_category === "zero" ? "selected" : ""}>Zero-rated (0%)</option>
            <option value="exempt" ${(p?.vat_category || (biz.vat_registered ? "standard" : "exempt")) === "exempt" ? "selected" : ""}>Exempt</option></select></div>
          <div class="field"><label>Details</label><input id="wxDetails" value="${esc(p?.details || "")}"></div>
          <div class="field full check-list">
            ${p ? `<label><input type="checkbox" id="wxExpiry" ${p.track_expiry ? "checked" : ""}> Has expiry date</label>` : ""}
            ${type === "chemist" || p?.prescription_only ? `<label><input type="checkbox" id="wxRx" ${p?.prescription_only ? "checked" : ""}> Prescription only (Rx)</label>` : ""}
          </div>
        </div>
        <div id="wxUnits"></div>
        <datalist id="wxCatList">${cats.map(c => `<option value="${esc(c)}">`).join("")}</datalist>
      </details>

      <p class="wz-error" role="alert"></p>
      <div class="wz-nav one"><button type="submit" class="btn btn-primary btn-lg" id="wzSave"><i class="ti ti-check"></i>${isNew ? "Save product" : "Save changes"}</button></div>
    </form>`;

    const pn = Inv.panel(isNew ? "Add a product" : `Edit — ${p.name}`, html, { wide: true });
    const f = pn.el.querySelector("form"), $ = s => f.querySelector(s), $$ = s => [...f.querySelectorAll(s)];
    pn.el.querySelector(".inv-dialog").classList.add("wz-dialog");
    wireCommon(f);

    // read one row
    function readRow(r) {
      const v = r.querySelector(".var-unit").value, isPack = v.startsWith("pack:");
      const packName = isPack ? (v === "pack:__other" ? r.querySelector(".var-other").value.trim() : v.slice(5)) : null;
      return { el: r, k: r.dataset.k, id: r.dataset.uid || null, isPack, pack: packName ? label(packName) : null,
               unit: isPack ? null : v, amount: isPack ? null : amountOf(r.querySelector(".var-amt").value),
               n: isPack ? amountOf(r.querySelector(".var-n").value) : null, price: r.querySelector(".var-p").value.trim(),
               whole: (f.querySelector(`[data-w="${r.dataset.k}"]`)?.value ?? r.querySelector(".var-whole").value).trim(),
               barcode: (f.querySelector(`[data-pb="${r.dataset.k}"]`)?.value ?? r.querySelector(".var-bc").value).trim() };
    }

    // turn the rows into: the stock unit, and units with factors (how much of the stock unit each size is)
    function plan() {
      const rows = $$(".var-row").map(readRow);
      const plain = rows.filter(r => !r.isPack);
      const first = plain[0];
      const fam = first ? (MEASURE[first.unit]?.[0] || "item:" + first.unit) : (baseLocked ? (MEASURE[p.base_unit]?.[0] || "item:" + p.base_unit) : "item:pcs");
      const base = fam.startsWith("item:") ? fam.slice(5) : MEASURE_BASE[fam];
      const problems = [];
      if (!rows.length) problems.push(["Add a size.", $("#wzAddSize")]);
      const out = rows.map(r => {
        let factor, name;
        if (r.isPack) {
          if (!r.pack) problems.push(["Enter pack name.", r.el.querySelector(".var-other")]);
          if (!(r.n > 0)) problems.push([`Enter how many ${plural(base, 2)} are in 1 ${r.pack || "pack"}.`, r.el.querySelector(".var-n")]);
          factor = r.n; name = r.pack;
        } else {
          const rf = MEASURE[r.unit]?.[0] || "item:" + r.unit;
          if (!(r.amount > 0)) problems.push(["Enter the size, like 1 or ½.", r.el.querySelector(".var-amt")]);
          if (rf !== fam) problems.push([fam.startsWith("item:") || rf.startsWith("item:")
            ? `Sizes can't mix ${label(first.unit)} and ${label(r.unit)}. For a bigger pack choose a pack (like Box) from the list.`
            : `Sizes can't mix ${MEASURE_BASE[fam]} and ${r.unit}.`, r.el.querySelector(".var-unit")]);
          factor = (r.amount || 0) * (MEASURE[r.unit]?.[1] || 1);
          name = rf.startsWith("item:") ? (r.amount === 1 ? r.unit : `${amountText(r.amount)} ${plural(r.unit, r.amount).toLowerCase()}`) : `${amountText(r.amount)} ${r.unit}`;
        }
        factor = Math.round(factor * 1e6) / 1e6;
        if (r.price === "" || !(Number(r.price) >= 0)) problems.push([`Enter selling price for ${name || "this size"}.`, r.el.querySelector(".var-p")]);
        return { ...r, factor, name };
      });
      // same size twice
      const seen = new Map();
      out.forEach(u => {
        const key = u.factor + "|" + (u.isPack ? u.name.toLowerCase() : "");
        if (seen.has(key)) problems.push(["The same size is listed twice.", u.el.querySelector(".var-unit")]);
        seen.set(key, 1);
      });
      // pack names must differ: "Box" twice → "Box 100", "Box 50"
      out.filter(u => u.isPack).forEach(u => { if (out.filter(x => x.isPack && x.name === u.name).length > 1) u.name = `${u.name} ${qty(u.factor)}`; });
      if (baseLocked && base !== p.base_unit) problems.push([`This product has stock counted in ${p.base_unit}. Keep the first size in ${p.base_unit}.`, out[0]?.el.querySelector(".var-unit")]);
      // the stock unit itself is always sellable; if no size is exactly 1 of it, it is priced from the smallest size
      let baseRow = out.find(u => !u.isPack && Math.abs(u.factor - 1) < 1e-9);
      let derived = null;
      if (!baseRow && out.length) {
        const smallest = [...out].filter(u => u.factor > 0 && Number(u.price) >= 0).sort((a, b) => a.factor - b.factor)[0];
        if (smallest) derived = Math.round(Number(smallest.price) / smallest.factor * 100) / 100;
      }
      const units = out.map(u => ({ id: u.id, is_base: u === baseRow, name: u === baseRow ? base : u.name, factor: u === baseRow ? 1 : u.factor,
                                    retail_price: u.price, wholesale_price: u.whole === "" ? null : u.whole, barcode: u.barcode, key: u.k }));
      if (!baseRow) {
        const old = p ? (p.units || []).find(u => u.is_base && !out.some(x => x.id && String(x.id) === String(u.id))) : null;
        units.unshift({ id: old?.id || null, is_base: true, name: base, factor: 1, retail_price: derived != null ? String(derived) : "", wholesale_price: null, barcode: "", key: "base", auto: true });
      }
      const allowDecimal = !fam.startsWith("item:") || units.some(u => Math.abs(u.factor - Math.round(u.factor)) > 1e-9) || !!p?.allow_decimal;
      return { base, fam, units, problems, derived: baseRow ? null : derived, allowDecimal };
    }

    function refresh() {
      const pl = plan();
      $$(".var-row").forEach(r => {
        const v = r.querySelector(".var-unit").value, isPack = v.startsWith("pack:");
        r.querySelector(".var-amt").classList.toggle("hidden", isPack);
        r.querySelector(".var-of").classList.toggle("hidden", !isPack);
        r.querySelector(".var-other").classList.toggle("hidden", v !== "pack:__other");
        r.querySelector(".var-of-unit").textContent = plural(pl.base, 2).toLowerCase();
      });
      $$(".var-del").forEach(b => b.disabled = $$(".var-row").length < 2);
      $("#wzBaseNote").textContent = pl.derived != null ? `Also sold loose: 1 ${pl.base === "pcs" ? "piece" : pl.base} at ${money(pl.derived)}.` : "";
      $("#wxReorderUnit").textContent = `(${plural(pl.base, 2).toLowerCase()})`;
      if (isNew) {
        const sel = $("#wzOpenUnit"), cur = sel.value;
        const opts2 = pl.units.filter(u => u.factor > 0 && u.name);
        sel.innerHTML = opts2.map(u => `<option value="${esc(u.key)}">${esc(u.is_base ? plural(u.name, 2).toLowerCase() : "× " + u.name)}</option>`).join("");
        if ([...sel.options].some(o => o.value === cur)) sel.value = cur;
        const chosen = opts2.find(u => u.key === sel.value) || opts2[0];
        $("#wzCostUnit").textContent = !chosen ? "" : chosen.is_base ? `1 ${chosen.name === "pcs" ? "piece" : chosen.name}` : /^[\d¼½¾]/.test(chosen.name) ? chosen.name : `1 ${chosen.name}`;
        const q = Number($(".open-qty").value), cost = Number($(".open-cost").value);
        $("#wzQtyHint").textContent = q > 0 && cost > 0 ? `Total: ${money(q * cost)}` : "";
      }
      // wholesale price and barcode for each size, under "More options"
      const wx = $("#wxUnits");
      const keepW = {}; wx.querySelectorAll("[data-w]").forEach(i => keepW[i.dataset.w] = i.value);
      const keepB = {}; wx.querySelectorAll("[data-pb]").forEach(i => keepB[i.dataset.pb] = i.value);
      const rowsForTable = pl.units.filter(u => !u.auto);
      wx.innerHTML = `<p class="qlabel">Wholesale price and barcode</p>
        <table class="audit-table"><tbody>
        ${rowsForTable.map(u => `<tr><td>${esc(u.is_base ? "1 " + (u.name === "pcs" ? "piece" : u.name) : u.name || "—")}</td>
            <td><input type="number" min="0" step="0.01" data-w="${u.key}" value="${esc(keepW[u.key] ?? u.wholesale_price ?? "")}" placeholder="Wholesale"></td>
            <td><div class="bc-cell"><input data-pb="${u.key}" value="${esc(keepB[u.key] ?? u.barcode ?? "")}" placeholder="Barcode"></div></td></tr>`).join("")}</tbody></table>`;
      if (Inv.scanner) wx.querySelectorAll(".bc-cell").forEach(c => c.appendChild(Inv.scanner.button(c.querySelector("input"), { title: "Scan barcode" })));
    }

    function problem() {
      if (!$("#wzName").value.trim()) return ["Enter product name.", $("#wzName")];
      const pl = plan();
      if (pl.problems.length) return pl.problems[0];
      if (isNew) {
        const q = Number($(".open-qty").value);
        if ($(".open-qty").value !== "" && !(q >= 0)) return ["Enter quantity.", $(".open-qty")];
        if (q > 0) {
          const u = pl.units.find(x => x.key === $("#wzOpenUnit").value);
          const baseQty = q * (u?.factor || 1);
          if (!pl.allowDecimal && Math.abs(baseQty - Math.round(baseQty)) > 1e-9) return ["Quantity must be a whole number.", $(".open-qty")];
          if ($(".open-cost").value === "") return ["Enter buying price.", $(".open-cost")];
        }
      }
      return null;
    }

    f.addEventListener("input", refresh);
    f.addEventListener("change", e => {
      const r = e.target.closest(".var-row");
      if (r && e.target.classList.contains("var-unit")) {
        if (e.target.value === "pack:__other") setTimeout(() => r.querySelector(".var-other").focus(), 20);
        else if (e.target.value.startsWith("pack:")) setTimeout(() => r.querySelector(".var-n").focus(), 20);
      }
      refresh();
    });
    f.addEventListener("click", e => {
      if (e.target.closest("#wzAddSize")) {
        const last = plan(), rows = $$(".var-row").map(readRow), lastRow = rows[rows.length - 1];
        // suggest the next size in the same unit
        const next = lastRow && !lastRow.isPack ? { amount: "", unit: lastRow.unit } : { amount: "", unit: last.base };
        $("#wzSizes").insertAdjacentHTML("beforeend", sizeRow(next));
        $$(".var-row").pop().querySelector(".var-amt").value = "";
        refresh(); $$(".var-row").pop().querySelector(".var-amt").focus();
      }
      const del = e.target.closest(".var-del");
      if (del && $$(".var-row").length > 1) { del.closest(".var-row").remove(); refresh(); }
    });
    $("#wzName").addEventListener("keydown", e => { if (e.key === "Enter") e.preventDefault(); });
    if (opts.barcode) $(".wz-more").open = true;                 // show the scanned barcode
    setTimeout(() => $("#wzName").focus(), 30);

    f.onsubmit = async e => {
      e.preventDefault();
      const r = problem(), err = $(".wz-error");
      err.textContent = r ? r[0] : "";
      if (r) { if (r[1]?.closest("details")) r[1].closest("details").open = true; r[1]?.scrollIntoView({ block: "center" }); r[1]?.focus(); return; }
      const pl = plan(), date = isNew ? $("#wzExpDate").value : "";
      const payload = {
        id: p?.id || null, name: $("#wzName").value.trim(), sku: $("#wxSku").value.trim(), category: $("#wxCategory").value.trim(),
        company: $("#wxCompany").value.trim(), details: $("#wxDetails").value.trim(), weight: p?.weight ?? "", weight_unit: p?.weight_unit || "",
        base_unit: pl.base, reorder_level: $("#wxReorder").value || "0", vat_category: $("#wxVat").value,
        allow_decimal: pl.allowDecimal, track_expiry: isNew ? !!date : $("#wxExpiry").checked, prescription_only: !!$("#wxRx")?.checked,
        units: pl.units.map(u => ({ id: u.id, is_base: u.is_base, name: u.name, factor: u.factor, barcode: u.barcode || "", retail_price: u.retail_price, wholesale_price: u.wholesale_price })),
      };
      const btn = $("#wzSave"); btn.disabled = true;
      try {
        const saved = await Inv.rpc("save_product", { p: payload });
        const q = isNew ? Number($(".open-qty").value) : 0;
        if (q > 0) {
          const chosen = pl.units.find(u => u.key === $("#wzOpenUnit").value) || pl.units.find(u => u.is_base);
          const su = (saved.units || []).find(u => chosen.is_base ? u.is_base : u.name === chosen.name) || (saved.units || []).find(u => u.is_base);
          try {
            await Inv.rpc("receive_stock", { p: { branch_id: Inv.branchId, product_id: saved.id, unit_id: su.id, qty: q,
              unit_cost: $(".open-cost").value, expiry_date: date, note: "Opening stock" } });
          } catch (ex) {
            pn.close(); opts.onSaved?.(saved);
            await alert(`✅ Product saved.\n❌ Stock not added: ${Inv.errText(ex)}\nUse "Add stock".`);
            return;
          }
        }
        pn.close(); opts.onSaved?.(saved);
        Inv.toast(saved?.offline ? "📶 Saved on this device. It will be sent when the internet is back." : isNew ? "✅ Product saved" : "✅ Changes saved");
      } catch (ex) {
        err.textContent = Inv.isNetworkError(ex) ? "No internet. Try again." : Inv.errText(ex);
      } finally { btn.disabled = false; }
    };
    refresh();
    return pn;
  }

  // ---------- Add stock (goods received) ----------
  function addStock(p, onDone) {
    const us = [...p.units].sort((a, b) => a.factor - b.factor);
    const biggest = us[us.length - 1];
    const lastCost = Number(p.last_cost || 0);
    const html = `<form class="wizard is-edit" novalidate>
      <div class="now-have"><i class="ti ti-building-warehouse"></i><span>In stock: <b>${esc(haveWords(p, p.quantity))}</b></span></div>
      <p class="q">Unit</p>
      ${tiles("unit", us.map(u => u.name), biggest.name)}
      <p class="q">Quantity <small>(<span class="unp">${esc(plural(biggest.name, 2))}</span>)</small></p>
      ${stepper("rq", "", p.allow_decimal ? "any" : 1)}
      <p class="q">Buying price <small>(1 <span class="un">${esc(label(biggest.name))}</span>)</small></p>
      ${moneyBox("rc", lastCost ? (lastCost * Number(biggest.factor)).toFixed(2) : "")}
      <p class="hint rtotal"></p>
      ${p.track_expiry ? `<p class="q">Expiry date</p><input type="date" class="big-input" id="rExp">` : ""}
      <details class="wz-more"><summary><i class="ti ti-adjustments"></i>More</summary>
        <div class="form-grid"><div class="field"><label>Batch number</label><input id="rBatch"></div>
        <div class="field"><label>Supplier</label><input id="rNote"></div>
        ${p.track_expiry ? "" : `<div class="field"><label>Expiry date</label><input type="date" id="rExp"></div>`}</div></details>
      <p class="wz-error" role="alert"></p>
      <div class="wz-nav"><button type="button" class="btn btn-secondary btn-lg inv-cancel">Cancel</button>
        <button type="submit" class="btn btn-primary btn-lg"><i class="ti ti-plus"></i>Add to stock</button></div></form>`;
    const pn = Inv.panel(`Add stock — ${p.name}`, html, { wide: false });
    const f = pn.el.querySelector("form"), $ = s => f.querySelector(s);
    wireCommon(f);
    const unit = () => us.find(u => u.name === picked($('[data-pick="unit"]'))) || biggest;
    const upd = () => {
      const u = unit();
      f.querySelectorAll(".un").forEach(s => s.textContent = label(u.name));
      f.querySelectorAll(".unp").forEach(s => s.textContent = plural(u.name, 2));
      const q = Number($(".rq").value), c = Number($(".rc").value);
      $(".rtotal").textContent = q > 0 && c >= 0 && $(".rc").value !== "" ? `Total: ${money(q * c)} · New stock: ${haveWords(p, Number(p.quantity) + q * Number(u.factor))}` : "";
    };
    f.addEventListener("input", upd);
    f.addEventListener("pick", () => { const u = unit(); if (lastCost) $(".rc").value = (lastCost * Number(u.factor)).toFixed(2); upd(); });
    f.querySelector(".inv-cancel").onclick = pn.close;
    setTimeout(() => $(".rq").focus(), 30);
    f.onsubmit = async e => {
      e.preventDefault();
      const err = $(".wz-error"), u = unit(), q = Number($(".rq").value);
      if (!(q > 0)) { err.textContent = "Enter quantity."; return $(".rq").focus(); }
      if ($(".rc").value === "") { err.textContent = "Enter buying price."; return $(".rc").focus(); }
      if (p.track_expiry && !$("#rExp").value) { err.textContent = "Enter expiry date."; return $("#rExp").focus(); }
      try {
        const r = await Inv.rpc("receive_stock", { p: { branch_id: Inv.branchId, product_id: p.id, unit_id: u.id, qty: q, unit_cost: $(".rc").value,
          batch_no: $("#rBatch").value.trim(), expiry_date: $("#rExp")?.value || "", note: $("#rNote").value.trim() } });
        pn.close();
        Inv.toast(`${r?.offline ? "📶 Saved on this device." : "✅ Added."} You now have ${haveWords({ ...p, quantity: r.quantity }, r.quantity)}`);
        onDone?.();
      } catch (ex) { err.textContent = Inv.errText(ex); }
    };
  }

  // ---------- Count stock (stock take), counting boxes, strips and pieces separately ----------
  function countStock(p, onDone) {
    const us = [...p.units].sort((a, b) => b.factor - a.factor);
    // start from what the system thinks is there, split into packs
    let left = Number(p.quantity); const start = {};
    us.forEach(u => { const f = Number(u.factor); const n = u.is_base ? left : Math.floor(left / f + 1e-9); start[u.id] = Math.max(0, Math.round(n * 1000) / 1000); left = Math.round((left - n * f) * 1000) / 1000; });
    const html = `<form class="wizard is-edit" novalidate>
      <div class="now-have"><i class="ti ti-info-circle"></i><span>System: <b>${esc(haveWords(p, p.quantity))}</b></span></div>
      ${us.map(u => `<div class="count-row"><span class="count-label"><i class="ti ${iconFor(u.name)}"></i>${esc(label(u.name))}${u.is_base ? "" : ` <small>(${esc(qty(u.factor))} ${esc(plural(p.base_unit, u.factor))})</small>`}</span>
        ${stepper("cq", start[u.id], u.is_base && p.allow_decimal ? "any" : 1).replace('class="cq"', `class="cq" data-f="${u.factor}"`)}</div>`).join("")}
      <p class="hint ctotal"></p>
      <p class="q">Reason</p>
      <div class="chip-pick" id="cReason">${["Stock count", "Damaged", "Lost or stolen", "Used in the shop", "Other"].map((r, i) => `<button type="button" class="cpick ${i === 0 ? "on" : ""}">${r}</button>`).join("")}</div>
      <input id="cOther" class="hidden" placeholder="Reason" maxlength="120">
      <p class="wz-error" role="alert"></p>
      <div class="wz-nav"><button type="button" class="btn btn-secondary btn-lg inv-cancel">Cancel</button>
        <button type="submit" class="btn btn-primary btn-lg"><i class="ti ti-check"></i>Save count</button></div></form>`;
    const pn = Inv.panel(`Count stock — ${p.name}`, html);
    const f = pn.el.querySelector("form"), $ = s => f.querySelector(s);
    wireCommon(f);
    const total = () => Math.round([...f.querySelectorAll(".cq")].reduce((a, i) => a + (Number(i.value) || 0) * Number(i.dataset.f), 0) * 1000) / 1000;
    const upd = () => {
      const t = total(), d = Math.round((t - Number(p.quantity)) * 1000) / 1000;
      $(".ctotal").innerHTML = `Counted: <b>${esc(qty(t))} ${esc(plural(p.base_unit, t))}</b>. ` +
        (d === 0 ? "Same as the system." : d > 0 ? `<span class="good-text">${esc(qty(d))} more</span> than the system.` : `<span class="bad-text">${esc(qty(-d))} fewer</span> than the system.`);
    };
    f.addEventListener("input", upd); upd();
    f.addEventListener("click", e => {
      const c = e.target.closest(".cpick"); if (!c) return;
      f.querySelectorAll(".cpick").forEach(b => b.classList.toggle("on", b === c));
      $("#cOther").classList.toggle("hidden", c.textContent !== "Other");
    });
    f.querySelector(".inv-cancel").onclick = pn.close;
    f.onsubmit = async e => {
      e.preventDefault();
      const r = f.querySelector(".cpick.on")?.textContent;
      const reason = r === "Other" ? $("#cOther").value.trim() : r;
      if (!reason) { $(".wz-error").textContent = "Enter reason."; return; }
      try {
        const r = await Inv.rpc("adjust_stock", { p_branch: Inv.branchId, p_product: p.id, p_new_qty: total(), p_reason: reason });
        pn.close(); Inv.toast(r?.offline ? "📶 Count saved on this device. It will be sent when the internet is back." : "✅ Count saved"); onDone?.();
      } catch (ex) { $(".wz-error").textContent = Inv.errText(ex); }
    };
  }

  // small message at the bottom of the screen
  if (!Inv.toast) Inv.toast = function (msg) {
    const t = document.createElement("div");
    t.className = "inv-toast"; t.setAttribute("role", "status"); t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.classList.add("out"), 3200); setTimeout(() => t.remove(), 3700);
  };

  // shared with the Excel import, so a file and the form understand sizes the same way
  Inv.sizeKit = { MEASURE, MEASURE_BASE, MEASURE_SMALL, ITEM_UNITS, PACK_UNITS, amountOf, amountText, plural, label };

  Object.assign(Inv, { stockCard: card, stockTiles: summaryTiles, stockMatches: matchesView, stockStatus: status,
                       productWizard, addStockDialog: addStock, countStockDialog: countStock, unitLabel: label });
})();
