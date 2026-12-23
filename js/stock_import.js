/* Add many products at once from an Excel (.xlsx) or CSV file.
 * 1 Choose file  →  2 Check the rows  →  3 Save (in batches, through import_products on the server). */
(function () {
  "use strict";
  const { esc, money, qty } = Inv;

  // ---------- the columns ----------
  // One row per size. Rows with the same product name are one product.
  // key: field; head: text in the template; alias: other headings people use
  const COLS = [
    { key: "name",      head: "Product name",      alias: ["name", "product", "item", "item name", "description", "product description"] },
    { key: "size",      head: "Size",              alias: ["amount", "size amount", "variation", "variant"] },
    { key: "unit",      head: "Unit",              alias: ["sold as", "unit of measure", "uom", "base unit", "selling unit", "measure"] },
    { key: "contains",  head: "Pack contains",     alias: ["contains", "pieces in pack", "pack size", "pieces per pack", "units per pack", "in pack", "qty in pack"] },
    { key: "price",     head: "Selling price",     alias: ["price", "retail price", "sale price", "sp"] },
    { key: "cost",      head: "Buying price",      alias: ["cost", "cost price", "purchase price", "bp", "unit cost"] },
    { key: "qty",       head: "Quantity",          alias: ["qty", "stock", "quantity in stock", "opening stock", "in stock", "balance"] },
    { key: "expiry",    head: "Expiry date",       alias: ["expiry", "exp", "exp date", "expires", "best before"] },
    { key: "category",  head: "Category",          alias: ["group", "department", "type"] },
    { key: "company",   head: "Brand",             alias: ["company", "manufacturer", "make"] },
    { key: "barcode",   head: "Barcode",           alias: ["bar code", "ean", "upc"] },
    { key: "wholesale", head: "Wholesale price",   alias: ["wholesale", "trade price"] },
    { key: "sku",       head: "Product code",      alias: ["code", "sku", "item code", "product id"] },
    { key: "reorder",   head: "Reorder level",     alias: ["reorder", "minimum stock", "min stock", "reorder point"] },
    { key: "vat",       head: "VAT",               alias: ["vat category", "tax", "vat type"] },
    { key: "rx",        head: "Prescription only", alias: ["prescription", "rx", "pom"] },
    // the earlier template (one row per product, with Pack columns) still imports
    { key: "pack1",  head: "Pack",                 alias: ["pack name", "pack 1", "pack1", "bigger pack"] },
    { key: "pack1n", head: "Pieces in pack 1",     alias: ["pack 1 size"] },
    { key: "pack1p", head: "Pack selling price",   alias: ["pack price", "pack 1 price", "pack 1 selling price", "price per pack"] },
    { key: "pack2",  head: "Pack 2",               alias: ["pack2", "second pack", "pack 2 name"] },
    { key: "pack2n", head: "Pieces in pack 2",     alias: ["pack 2 size", "pieces per pack 2", "units per pack 2"] },
    { key: "pack2p", head: "Pack 2 selling price", alias: ["pack 2 price", "price per pack 2"] },
  ];
  const norm = s => String(s ?? "").toLowerCase().replace(/\*/g, "").replace(/\(.*?\)/g, "").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

  const UNIT_WORDS = {
    pcs: ["pc", "pcs", "piece", "pieces", "item", "items", "each", "ea", "unit", "units", "no", "nos", "number"],
    tablet: ["tab", "tabs", "tablet", "tablets"], capsule: ["cap", "caps", "capsule", "capsules"],
    kg: ["kg", "kgs", "kilo", "kilos", "kilogram", "kilograms"], g: ["g", "gm", "gms", "gram", "grams", "grm"],
    litre: ["l", "lt", "ltr", "ltrs", "litre", "litres", "liter", "liters"], ml: ["ml", "mls", "millilitre", "milliliter", "millilitres"],
    metre: ["m", "metre", "metres", "meter", "meters", "mtr"], bottle: ["bottle", "bottles", "btl"], packet: ["packet", "packets", "pkt", "pkts"],
    sachet: ["sachet", "sachets"], tube: ["tube", "tubes"], vial: ["vial", "vials"], can: ["can", "cans"],
    tin: ["tin", "tins"], pair: ["pair", "pairs"], roll: ["roll", "rolls"], bar: ["bar", "bars"],
  };
  const PACK_WORDS = { Box: ["box", "boxes", "bx"], Strip: ["strip", "strips"], Carton: ["carton", "cartons", "ctn", "ctns"],
    Crate: ["crate", "crates"], Bale: ["bale", "bales"], Bag: ["bag", "bags"], Dozen: ["dozen", "dozens", "doz"], Tray: ["tray", "trays"],
    Card: ["card", "cards"], Jerrycan: ["jerrycan", "jerrycans", "jerican"], Sack: ["sack", "sacks"] };
  const UNIT_OF = {}, PACK_OF = {};
  Object.entries(UNIT_WORDS).forEach(([k, ws]) => ws.forEach(w => UNIT_OF[w] = k));
  Object.entries(PACK_WORDS).forEach(([k, ws]) => ws.forEach(w => PACK_OF[w] = k));
  const DECIMAL_UNITS = ["kg", "g", "litre", "ml", "metre"];
  /** "Kgs" → {unit:"kg"} · "boxes" → {pack:"Box"} · "Bundle" → {pack:"Bundle"} · "" → {unit:"pcs"} */
  function unitOf(v) {
    const s = norm(v);
    if (!s) return { unit: "pcs" };
    if (UNIT_OF[s]) return { unit: UNIT_OF[s] };
    if (PACK_OF[s]) return { pack: PACK_OF[s] };
    const raw = String(v).trim();
    return { pack: raw.charAt(0).toUpperCase() + raw.slice(1) };          // something else: treat as a pack name
  }
  const packLabel = v => { const s = String(v ?? "").trim(); return s ? (PACK_OF[norm(s)] || s.charAt(0).toUpperCase() + s.slice(1)) : ""; };

  function num(v) {
    if (v === "" || v == null) return null;
    if (typeof v === "number") return isFinite(v) ? v : NaN;
    const s = String(v).replace(/ksh|kes|sh/ig, "").replace(/[,\s]/g, "");
    if (s === "" || s === "-") return null;
    return /^-?\d*\.?\d+$/.test(s) ? Number(s) : NaN;
  }
  function dateOf(v) {
    if (v === "" || v == null) return null;
    if (typeof v === "number") {                                       // a date typed as a number in a CSV
      if (v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10);
      return "bad";
    }
    let s = String(v).trim(), m;
    if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) return iso(+m[1], +m[2], +m[3]);
    if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/))) return iso(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);  // day first
    if ((m = s.match(/^(\d{1,2})[-/.](\d{4})$/))) return iso(+m[2], +m[1], 0);                          // 01/2028 → end of month
    const MON = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    if ((m = s.toLowerCase().match(/^(\d{1,2})?[\s-]*([a-z]{3})[a-z]*[\s,-]*(\d{2,4})$/))) {
      const mo = MON.indexOf(m[2]) + 1, y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
      if (mo) return iso(y, mo, m[1] ? +m[1] : 0);
    }
    return "bad";
  }
  function iso(y, mo, d) {                       // d = 0 means the last day of the month
    if (mo < 1 || mo > 12 || y < 2000 || y > 2100) return "bad";
    if (!d) return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
    const dt = new Date(Date.UTC(y, mo - 1, d));
    return dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d ? dt.toISOString().slice(0, 10) : "bad";
  }
  const yes = v => /^(y|yes|true|1|rx|x|✓)$/i.test(String(v ?? "").trim());

  // ---------- template ----------
  // A ready Excel file (dropdowns, notes on each heading, an Example sheet and short help) kept with the app.
  function template() {
    const a = document.createElement("a");
    a.href = "./templates/Inventra-products-template.xlsx";
    a.download = "Inventra products template.xlsx";
    document.body.appendChild(a); a.click(); a.remove();
  }
  function save(blob, name) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  // ---------- reading the file into rows ----------
  async function readFile(file) {
    const isCSV = /\.(csv|txt)$/i.test(file.name) || file.type === "text/csv";
    if (/\.xls$/i.test(file.name)) throw new Error("Old Excel (.xls) files can't be read. In Excel choose File → Save As → Excel Workbook (.xlsx), then try again.");
    let rows;
    if (isCSV) rows = XLSXLite.readCSV(await file.text());
    else {
      const sheets = await XLSXLite.read(await file.arrayBuffer());
      // the "Products" sheet if there is one; never the template's Example or help sheets
      const hasData = s => s.rows.slice(1).some(r => r.some(v => String(v ?? "").trim() !== ""));
      const usable = sheets.filter(s => !/example|sample|how to|help|instruction/i.test(s.name));
      const sheet = usable.find(s => /^\s*products?\s*$/i.test(s.name)) || usable.find(hasData) || usable[0] || sheets[0];
      rows = sheet ? sheet.rows : [];
    }
    // the heading row: the first row (of the first 10) that has a "name" column
    let hi = -1, map = null;
    for (let i = 0; i < Math.min(10, rows.length) && hi < 0; i++) {
      const m = {};
      (rows[i] || []).forEach((h, ci) => {
        const n = norm(h);
        if (!n) return;
        const c = COLS.find(c => norm(c.head) === n) || COLS.find(c => c.alias.includes(n));
        if (c && m[c.key] == null) m[c.key] = ci;
      });
      if (m.name != null && (m.price != null || m.qty != null)) { hi = i; map = m; }
    }
    if (hi < 0) throw new Error("Could not find the column headings. The first row needs at least “Product name” and “Selling price”. Download the template to see the layout.");
    const headings = rows[hi];
    const data = [];
    for (let i = hi + 1; i < rows.length; i++) {
      const r = rows[i] || [];
      if (!r.some(v => String(v ?? "").trim() !== "")) continue;            // empty line
      const get = k => map[k] == null ? "" : r[map[k]];
      data.push({ line: i + 1, raw: r, get });
    }
    return { headings, data, map };
  }

  /** Read every line, group lines with the same product name, and work out each product's sizes.
   *  Returns one entry per product: { line, lines, raws, row (for the server), problems, exists, sizesText }. */
  function buildProducts(parsed, existing) {
    const K = Inv.sizeKit;
    const legacy = parsed.map.size == null && parsed.map.unit != null && (parsed.map.pack1 != null || parsed.map.contains == null);
    const groups = new Map();
    for (const d of parsed.data) {
      const g = k => { const v = d.get(k); return typeof v === "string" ? v.trim() : v; };
      const name = String(g("name") ?? "").trim().replace(/\s+/g, " ");
      const key = name.toLowerCase() || `#line${d.line}`;
      if (!groups.has(key)) groups.set(key, { name, lines: [], raws: [], sizes: [], fields: {}, problems: [] });
      const P = groups.get(key);
      P.lines.push(d.line); P.raws.push(d.raw);
      const where = P.lines.length > 1 ? ` (row ${d.line})` : "";
      // product details: the first row that has them
      for (const k of ["expiry", "category", "company", "sku", "reorder", "vat", "rx"]) {
        const v = g(k);
        if (P.fields[k] == null && v !== "" && v != null) P.fields[k] = v;
      }
      const price = num(g("price")), cost = num(g("cost")), q = num(g("qty")), whole = num(g("wholesale"));
      const barcode = (() => { const v = d.get("barcode"); return typeof v === "number" ? String(BigInt(Math.round(v))) : String(v ?? "").trim(); })();
      const base = { line: d.line, price, cost, qty: q, whole, barcode };
      if (legacy) {
        // earlier template: "Sold as" + Pack columns on one row
        const u = unitOf(g("unit"));
        P.sizes.push({ ...base, amount: 1, ...(u.unit ? { unit: u.unit } : { unit: "pcs" }) });
        for (const [nk, ck, pk] of [["pack1", "contains", "pack1p"], ["pack1", "pack1n", "pack1p"], ["pack2", "pack2n", "pack2p"]]) {
          const pn = packLabel(g(nk)), n = num(g(ck)), pp = num(g(pk));
          if (!pn || P.sizes.some(s => s.pack === pn)) continue;
          P.sizes.push({ line: d.line, pack: pn, n, price: pp ?? (n > 0 && price >= 0 ? Math.round(n * price * 100) / 100 : null), whole: null, barcode: "" });
        }
      } else {
        // one size per row: Size + Unit (+ Pack contains for packs). "1kg" or "500 ml" in the Size box also works.
        let sizeText = String(g("size") ?? "").trim(), unitText = String(g("unit") ?? "").trim(), m;
        if (!unitText && (m = sizeText.match(/^([\d.,/\s½¼¾]+)\s*([a-zA-Z]+)$/))) { sizeText = m[1].trim(); unitText = m[2]; }
        const u = unitOf(unitText);
        if (u.pack) {
          const n = num(g("contains")) ?? (sizeText && K.amountOf(sizeText) > 1 ? K.amountOf(sizeText) : null);
          P.sizes.push({ ...base, pack: u.pack, n });
          if (!(n > 0)) P.problems.push(`Pack contains missing for ${u.pack}${where}`);
        } else {
          const a = sizeText === "" ? 1 : (typeof d.get("size") === "number" ? d.get("size") : K.amountOf(sizeText));
          if (!(a > 0)) P.problems.push(`Size not understood${where} (use 1, ½, 0.25 or 50)`);
          P.sizes.push({ ...base, amount: a, unit: u.unit });
        }
      }
      if (price == null) P.problems.push(`Selling price missing${where}`); else if (isNaN(price) || price < 0) P.problems.push(`Selling price is not a number${where}`);
      if (cost != null && (isNaN(cost) || cost < 0)) P.problems.push(`Buying price is not a number${where}`);
      if (q != null && (isNaN(q) || q < 0)) P.problems.push(`Quantity is not a number${where}`);
      if (q > 0 && cost == null) P.problems.push(`Buying price missing${where}`);
    }

    const seenBarcodes = new Map();
    return [...groups.values()].map(P => {
      const problems = [...new Set(P.problems)];
      if (!P.name) problems.push("Product name missing");
      // ---- sizes → stock unit and factors (same rules as the Add product form)
      const plain = P.sizes.filter(s => !s.pack);
      const first = plain[0];
      const famOf = u => K.MEASURE[u]?.[0] || "item:" + u;
      const fam = first ? famOf(first.unit) : "item:pcs";
      const baseUnit = fam.startsWith("item:") ? fam.slice(5) : K.MEASURE_BASE[fam];
      const units = [];
      for (const sz of P.sizes) {
        let factor, name;
        if (sz.pack) { factor = sz.n; name = sz.pack; }
        else {
          if (famOf(sz.unit) !== fam) problems.push(`Sizes can't mix ${first.unit} and ${sz.unit}. Use a pack (like Box) instead.`);
          factor = (sz.amount || 0) * (K.MEASURE[sz.unit]?.[1] || 1);
          name = famOf(sz.unit).startsWith("item:") ? (sz.amount === 1 ? sz.unit : `${K.amountText(sz.amount)} ${K.plural(sz.unit, sz.amount).toLowerCase()}`) : `${K.amountText(sz.amount)} ${sz.unit}`;
        }
        factor = Math.round((factor || 0) * 1e6) / 1e6;
        units.push({ ...sz, factor, name });
      }
      const fk = new Set();
      units.forEach(u => { const k = u.factor + "|" + (u.pack ? u.name.toLowerCase() : ""); if (fk.has(k)) problems.push(`The same size is listed twice (${u.name})`); fk.add(k); });
      units.filter(u => u.pack).forEach(u => { if (units.filter(x => x.pack && x.name === u.name).length > 1) u.name = `${u.name} ${qty(u.factor)}`; });
      let baseRow = units.find(u => !u.pack && Math.abs(u.factor - 1) < 1e-9), derived = null;
      if (!baseRow && units.length) {
        const smallest = units.filter(u => u.factor > 0 && u.price >= 0).sort((a, b) => a.factor - b.factor)[0];
        if (smallest) derived = Math.round(smallest.price / smallest.factor * 100) / 100;
      }
      const allowDecimal = !fam.startsWith("item:") || units.some(u => Math.abs(u.factor - Math.round(u.factor)) > 1e-9);
      // ---- opening stock: every row's quantity, counted in the stock unit
      let qtyBase = 0, costTotal = 0;
      for (const u of units) if (u.qty > 0 && u.factor > 0) { qtyBase += u.qty * u.factor; costTotal += u.qty * (u.cost || 0); }
      qtyBase = Math.round(qtyBase * 1e6) / 1e6;
      if (qtyBase > 0 && !allowDecimal && Math.abs(qtyBase - Math.round(qtyBase)) > 1e-9) problems.push(`Quantity must be whole ${K.plural(baseUnit, 2).toLowerCase()}`);
      const ex = dateOf(P.fields.expiry);
      if (ex === "bad") problems.push("Expiry date not understood (use 31/12/2027)");
      else if (ex && ex < Inv.today()) problems.push("Already expired");
      // ---- barcodes must not repeat
      for (const u of units) if (u.barcode) {
        if (seenBarcodes.has(u.barcode) && seenBarcodes.get(u.barcode) !== P.name) problems.push(`Barcode ${u.barcode} is also on ${seenBarcodes.get(u.barcode)}`);
        seenBarcodes.set(u.barcode, P.name);
      }
      const f = P.fields;
      const vat = norm(f.vat);
      let vatCat;
      if (vat) {
        vatCat = /^(std|standard|16|vatable|yes|y)/.test(vat) ? "standard" : /^(zero|0|zero rated)/.test(vat) ? "zero" : /^(exempt|ex|e|no|n)/.test(vat) ? "exempt" : null;
        if (!vatCat) problems.push("VAT must be standard, zero or exempt");
      }
      const ro = num(f.reorder);
      const key = P.name.toLowerCase();
      const exists = !problems.length && (existing.names.has(key) || (f.sku && existing.skus.has(String(f.sku).toLowerCase())) ||
                     units.some(u => u.barcode && existing.barcodes.has(u.barcode)));
      const row = {
        row: P.lines[0], name: P.name, base_unit: baseUnit,
        // the stock unit's own price; left out when it was only worked out and the product already exists
        price: baseRow ? String(baseRow.price) : (derived != null && !exists ? String(derived) : ""),
        cost: qtyBase > 0 ? String(Math.round(costTotal / qtyBase * 10000) / 10000) : "",
        qty: qtyBase > 0 ? String(qtyBase) : "",
        packs: units.filter(u => u !== baseRow).map(u => ({ name: u.name, factor: String(u.factor), price: String(u.price ?? ""),
                 wholesale_price: u.whole != null && !isNaN(u.whole) ? String(u.whole) : "", barcode: u.barcode || "" })),
        barcode: baseRow?.barcode || "", wholesale_price: baseRow && baseRow.whole != null && !isNaN(baseRow.whole) ? String(baseRow.whole) : "",
        allow_decimal: allowDecimal,
        ...(ex && ex !== "bad" ? { expiry_date: ex } : {}),
        ...(f.category ? { category: String(f.category).trim() } : {}), ...(f.company ? { company: String(f.company).trim() } : {}),
        ...(f.sku ? { sku: String(f.sku).trim() } : {}), ...(ro != null && !isNaN(ro) && ro >= 0 ? { reorder_level: String(ro) } : {}),
        ...(vatCat ? { vat_category: vatCat } : {}), ...(String(f.rx ?? "").trim() ? { prescription_only: yes(f.rx) } : {}),
      };
      const sizesText = units.map(u => `${/^[\d¼½¾]/.test(u.name) ? u.name : (u === baseRow ? "1 " + (u.name === "pcs" ? "piece" : u.name) : u.pack ? `${u.name} (${qty(u.factor)})` : u.name)} · ${u.price != null && !isNaN(u.price) ? money(u.price) : "—"}`);
      if (derived != null && !exists) sizesText.unshift(`1 ${baseUnit === "pcs" ? "piece" : baseUnit} (loose) · ${money(derived)}`);
      return { line: P.lines[0], lines: P.lines, raws: P.raws, raw: P.raws[0], row, problems: [...new Set(problems)], exists, sizesText,
               stockText: qtyBase > 0 ? `${qty(qtyBase)} ${K.plural(baseUnit, qtyBase).toLowerCase()}` : "" };
    });
  }

  // ---------- the dialog ----------
  function open(products, onDone) {
    const existing = {
      names: new Set(products.map(x => x.name.trim().toLowerCase())),
      skus: new Set(products.map(x => (x.sku || "").toLowerCase()).filter(Boolean)),
      barcodes: new Set(products.flatMap(x => (x.units || []).map(u => u.barcode)).filter(Boolean)),
    };
    const pn = Inv.panel("Add many products", `<div class="imp"><div class="imp-body"></div></div>`, { wide: true });
    pn.el.querySelector(".inv-dialog").classList.add("imp-dialog");
    const body = pn.el.querySelector(".imp-body");
    let file = null, parsed = null, checked = [], mode = "skip", view = "all";

    function stepChoose(err) {
      body.innerHTML = `
        <div class="imp-steps">
          <div class="imp-step">
            <span class="imp-num">1</span>
            <div><b>Get the template</b><span>Type your products in it and save.</span></div>
            <button type="button" class="btn btn-secondary btn-lg" id="impTpl"><i class="ti ti-download"></i>Download template</button>
          </div>
          <div class="imp-step">
            <span class="imp-num">2</span>
            <div><b>Choose the filled file</b><span>.xlsx or .csv</span></div>
          </div>
        </div>
        <label class="drop" tabindex="0">
          <input type="file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" hidden>
          <i class="ti ti-file-upload" aria-hidden="true"></i>
          <b>Choose Excel file</b>
          <span>or drop it here</span>
        </label>
        ${err ? `<p class="wz-error">${esc(err)}</p>` : ""}`;
      const drop = body.querySelector(".drop"), input = drop.querySelector("input");
      input.onchange = () => input.files[0] && load(input.files[0]);
      drop.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } });
      ["dragenter", "dragover"].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add("over"); }));
      ["dragleave", "drop"].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove("over"); }));
      drop.addEventListener("drop", e => e.dataTransfer.files[0] && load(e.dataTransfer.files[0]));
      body.querySelector("#impTpl").onclick = template;
    }

    async function load(f) {
      file = f;
      body.innerHTML = `<div class="empty-state">Reading ${esc(f.name)}…</div>`;
      try {
        parsed = await readFile(f);
        if (!parsed.data.length) throw new Error("No products found. Type them on the “Products” sheet under the headings, save, and try again.");
        if (parsed.data.length > 5000) throw new Error("The file has more than 5,000 products. Split it into smaller files.");
        checked = buildProducts(parsed, existing);
        view = checked.some(c => c.problems.length) ? "problems" : "all";
        stepCheck();
      } catch (e) { stepChoose(e.message || String(e)); }
    }

    function stepCheck() {
      const ok = checked.filter(c => !c.problems.length), bad = checked.filter(c => c.problems.length), ex = ok.filter(c => c.exists);
      const willSave = mode === "skip" ? ok.length - ex.length : ok.length;
      const list = view === "problems" ? bad : view === "exists" ? ex : checked;
      const shown = list.slice(0, 300);
      body.innerHTML = `
        <div class="imp-file"><i class="ti ti-file-spreadsheet"></i><b>${esc(file.name)}</b> <span>${checked.length} product${checked.length === 1 ? "" : "s"} from ${parsed.data.length} rows</span>
          <button type="button" class="btn btn-ghost btn-sm" id="impOther">Choose another file</button></div>
        <div class="stiles">
          <button type="button" class="stile ${view === "all" ? "on" : ""}" data-v="all"><i class="ti ti-circle-check" style="color:var(--green)"></i><b>${ok.length - ex.length}</b><span>New</span></button>
          ${ex.length ? `<button type="button" class="stile t-soon ${view === "exists" ? "on" : ""}" data-v="exists"><i class="ti ti-refresh"></i><b>${ex.length}</b><span>Already in list</span></button>` : ""}
          ${bad.length ? `<button type="button" class="stile t-out ${view === "problems" ? "on" : ""}" data-v="problems"><i class="ti ti-alert-triangle"></i><b>${bad.length}</b><span>Problems</span></button>` : ""}
        </div>
        ${ex.length ? `<div class="imp-mode"><span>Already in list:</span>
          <div class="seg" role="group">
            <button type="button" data-mode="skip" aria-pressed="${mode === "skip"}">Skip them</button>
            <button type="button" data-mode="update" aria-pressed="${mode === "update"}">Update prices and add quantity</button></div></div>` : ""}
        ${bad.length ? `<p class="hint">Rows with problems will be skipped.</p>` : ""}
        ${checked.some(c => Number(c.row.qty) > 0) ? `<p class="imp-where">Stock goes to <b>${esc(Inv.branchName(Inv.branchId))}</b></p>` : ""}
        <div class="table-wrap imp-table"><table>
          <thead><tr><th>Row</th><th>Product</th><th>Sizes and selling prices</th><th>Stock</th><th>Expiry</th><th></th></tr></thead>
          <tbody>${shown.map(c => `<tr class="${c.problems.length ? "bad" : c.exists ? "exists" : ""}">
            <td>${c.lines.length > 1 ? `${c.lines[0]}–${c.lines[c.lines.length - 1]}` : c.line}</td>
            <td><b>${esc(c.row.name || "—")}</b>${c.row.category ? `<br><small>${esc(c.row.category)}</small>` : ""}</td>
            <td>${c.sizesText.map(esc).join("<br>")}</td>
            <td class="nowrap">${esc(c.stockText || "—")}</td>
            <td class="nowrap">${esc(c.row.expiry_date ? c.row.expiry_date.split("-").reverse().join("/") : "—")}</td>
            <td>${c.problems.length ? `<span class="imp-bad">${c.problems.map(esc).join("<br>")}</span>` : c.exists ? `<span class="imp-ex">${mode === "skip" ? "Skip" : "Update"}</span>` : `<span class="imp-ok">Ready</span>`}</td></tr>`).join("")
            || `<tr><td colspan="6" class="no-data">Nothing here.</td></tr>`}</tbody></table></div>
        ${list.length > shown.length ? `<p class="hint">Showing the first 300 of ${list.length}.</p>` : ""}
        <div class="wz-nav">
          <button type="button" class="btn btn-secondary btn-lg" id="impCancel">Cancel</button>
          <button type="button" class="btn btn-primary btn-lg" id="impGo" ${willSave ? "" : "disabled"}><i class="ti ti-upload"></i>Import ${willSave} product${willSave === 1 ? "" : "s"}</button>
        </div>`;
      body.querySelector("#impOther").onclick = () => stepChoose();
      body.querySelector("#impCancel").onclick = pn.close;
      body.querySelectorAll(".stile[data-v]").forEach(b => b.onclick = () => { view = b.dataset.v; stepCheck(); });
      body.querySelectorAll(".imp-mode [data-mode]").forEach(b => b.onclick = () => { mode = b.dataset.mode; stepCheck(); });
      body.querySelector("#impGo").onclick = () => run(ok.filter(c => mode === "update" || !c.exists));
    }

    async function run(todo) {
      const results = new Map();                         // line → {status, message}
      const total = todo.length;
      let stopped = null;
      const draw = done => {
        body.innerHTML = `<div class="imp-progress">
          <p class="q big">Saving ${done} of ${total}…</p>
          <div class="bar"><span style="width:${Math.round(done / total * 100)}%"></span></div>
          <p class="hint">Keep this window open.</p></div>`;
      };
      draw(0);
      const SIZE = 50;
      for (let i = 0; i < todo.length; i += SIZE) {
        const batch = todo.slice(i, i + SIZE);
        try {
          const res = await Inv.rpc("import_products", { p: { branch_id: Inv.branchId, mode, rows: batch.map(c => c.row) } });
          (res || []).forEach(r => results.set(Number(r.row), r));
        } catch (e) {
          stopped = Inv.isNetworkError(e) ? "The internet connection was lost." : Inv.errText(e);
          break;
        }
        draw(Math.min(i + SIZE, total));
      }
      finish(todo, results, stopped);
    }

    function finish(todo, results, stopped) {
      const by = s => [...results.values()].filter(r => r.status === s).length;
      const failed = todo.filter(c => results.get(c.line)?.status === "error");
      const notSent = todo.filter(c => !results.has(c.line));
      const fileProblems = checked.filter(c => c.problems.length);
      const problemRows = [...fileProblems.map(c => [c, c.problems.join("; ")]), ...failed.map(c => [c, results.get(c.line).message])];
      body.innerHTML = `
        <div class="imp-done">
          <i class="ti ${stopped ? "ti-alert-triangle" : "ti-circle-check"}" aria-hidden="true"></i>
          <p class="q big">${stopped ? "Import stopped" : "Import finished"}</p>
          ${stopped ? `<p class="wz-error">${esc(stopped)}</p>` : ""}
          <ul class="imp-sum">
            ${by("added") ? `<li class="ok"><b>${by("added")}</b> added</li>` : ""}
            ${by("updated") ? `<li class="ok"><b>${by("updated")}</b> updated</li>` : ""}
            ${by("skipped") ? `<li><b>${by("skipped")}</b> skipped (already in list)</li>` : ""}
            ${problemRows.length ? `<li class="bad"><b>${problemRows.length}</b> not saved</li>` : ""}
            ${notSent.length ? `<li class="bad"><b>${notSent.length}</b> not sent yet</li>` : ""}
          </ul>
          ${failed.length ? `<div class="table-wrap imp-table small"><table><thead><tr><th>Row</th><th>Product</th><th>Problem</th></tr></thead><tbody>
            ${failed.slice(0, 50).map(c => `<tr class="bad"><td>${c.line}</td><td>${esc(c.row.name)}</td><td>${esc(results.get(c.line).message)}</td></tr>`).join("")}</tbody></table></div>` : ""}
        </div>
        <div class="wz-nav">
          ${problemRows.length ? `<button type="button" class="btn btn-secondary" id="impErr"><i class="ti ti-download"></i>Download rows not saved</button>` : "<span></span>"}
          <div style="display:flex;gap:8px">
            ${notSent.length ? `<button type="button" class="btn btn-secondary btn-lg" id="impRetry"><i class="ti ti-refresh"></i>Try again</button>` : ""}
            <button type="button" class="btn btn-primary btn-lg" id="impDone">Done</button></div>
        </div>`;
      body.querySelector("#impDone").onclick = pn.close;
      body.querySelector("#impRetry")?.addEventListener("click", () => run(notSent));
      body.querySelector("#impErr")?.addEventListener("click", () => {
        const head = [...(parsed.headings || []).map(h => String(h ?? "")), "Problem"];
        const rows = problemRows.sort((a, b) => a[0].line - b[0].line).flatMap(([c, msg]) =>
          c.raws.map((raw, j) => [...Array.from({ length: head.length - 1 }, (_, i) => raw[i] ?? ""), j === 0 ? msg : ""]));
        save(XLSXLite.write([{ name: "Not saved", rows: [head, ...rows], widths: head.map((_, i) => i === head.length - 1 ? 45 : 16) }]),
             "Inventra products not saved.xlsx");
      });
      onDone?.();
    }

    stepChoose();
  }

  Inv.importProducts = open;
  Inv.importTemplate = template;
})();
