/* Barcode scanning for Inventra — no outside library.
 *
 *  Inv.scanner.open({ title, continuous, onCode })   camera scanner (phone or laptop camera)
 *      onCode(code) may return { ok: true|false, text: "…" } to show under the picture.
 *      Not continuous: resolves with the first code (or null if closed).
 *  Inv.scanner.listen(handler)    codes from a USB / Bluetooth barcode scanner, even when no box is selected
 *  Inv.scanner.beep(ok)           short sound (and a buzz on phones)
 *  Inv.scanner.same(a, b)         true when two codes are the same product code (0012345… = 12345…)
 *  Inv.scanner.decode(imageData)  read EAN-13, EAN-8, UPC-A and Code 128 from a picture
 *
 * Uses the phone's own barcode reader (BarcodeDetector) when it has one, and this file's reader otherwise. */
(function () {
  "use strict";

  // ======================================================================
  // 1. Reading barcodes from a picture
  // ======================================================================
  const EAN_L = ["3211", "2221", "2122", "1411", "1132", "1231", "1114", "1312", "1213", "3112"].map(s => [...s].map(Number));
  const EAN_G = EAN_L.map(p => [...p].reverse());
  const EAN_FIRST = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];
  const C128 = "212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112".split(" ").map(s => [...s].map(Number));

  // how far a set of bar widths is from a pattern (both scaled to the same number of modules)
  function err(widths, pattern, modules) {
    let total = 0; for (const w of widths) total += w;
    let e = 0;
    for (let i = 0; i < pattern.length; i++) e += Math.abs(widths[i] * modules / total - pattern[i]);
    return e;
  }
  function best(widths, table, modules, limit) {
    let bi = -1, be = 1e9;
    for (let i = 0; i < table.length; i++) { const e = err(widths, table[i], modules); if (e < be) { be = e; bi = i; } }
    return be <= limit ? { i: bi, e: be } : null;
  }
  const eanCheck = d => { let s = 0; for (let i = 0; i < d.length - 1; i++) s += d[d.length - 2 - i] * (i % 2 === 0 ? 3 : 1); return (10 - s % 10) % 10 === d[d.length - 1]; };

  // runs: widths of alternating bars/spaces; dark[i] tells whether run i is a bar
  function tryEAN13(w, i) {
    const n = 59; if (i + n > w.length) return null;
    let sum = 0; for (let k = i; k < i + n; k++) sum += w[k];
    const m = sum / 95;
    if (i > 0 && w[i - 1] < m * 3) return null;                           // quiet zone before
    for (const k of [0, 1, 2, 27, 28, 29, 30, 31, 56, 57, 58]) { const r = w[i + k] / m; if (r < 0.4 || r > 1.9) return null; }
    const digits = [], parity = [];
    for (let d = 0; d < 6; d++) {
      const s = w.slice(i + 3 + d * 4, i + 7 + d * 4);
      const l = best(s, EAN_L, 7, 1.7), g = best(s, EAN_G, 7, 1.7);
      if (!l && !g) return null;
      if (l && (!g || l.e <= g.e)) { digits.push(l.i); parity.push("L"); } else { digits.push(g.i); parity.push("G"); }
    }
    for (let d = 0; d < 6; d++) {
      const r = best(w.slice(i + 32 + d * 4, i + 36 + d * 4), EAN_L, 7, 1.7);
      if (!r) return null; digits.push(r.i);
    }
    const first = EAN_FIRST.indexOf(parity.join(""));
    if (first < 0) return null;
    const all = [first, ...digits];
    return eanCheck(all) ? all.join("") : null;
  }
  function tryEAN8(w, i) {
    const n = 43; if (i + n > w.length) return null;
    let sum = 0; for (let k = i; k < i + n; k++) sum += w[k];
    const m = sum / 67;
    if (i > 0 && w[i - 1] < m * 3) return null;
    for (const k of [0, 1, 2, 19, 20, 21, 22, 23, 40, 41, 42]) { const r = w[i + k] / m; if (r < 0.4 || r > 1.9) return null; }
    const digits = [];
    for (let d = 0; d < 4; d++) { const r = best(w.slice(i + 3 + d * 4, i + 7 + d * 4), EAN_L, 7, 1.7); if (!r) return null; digits.push(r.i); }
    for (let d = 0; d < 4; d++) { const r = best(w.slice(i + 24 + d * 4, i + 28 + d * 4), EAN_L, 7, 1.7); if (!r) return null; digits.push(r.i); }
    return eanCheck(digits) ? digits.join("") : null;
  }
  function tryCode128(w, i) {
    if (i + 6 + 6 + 7 > w.length) return null;
    const start = best(w.slice(i, i + 6), C128.slice(0, 106), 11, 1.8);
    if (!start || start.i < 103) return null;
    const m = (w.slice(i, i + 6).reduce((a, b) => a + b, 0)) / 11;
    if (i > 0 && w[i - 1] < m * 4) return null;
    const vals = [start.i];
    let k = i + 6;
    while (k + 7 <= w.length && vals.length < 80) {
      const stop = err(w.slice(k, k + 7), C128[106], 13);
      if (stop < 2.2 && vals.length >= 3) {
        // looks like the end: accept only if the check character agrees, otherwise keep reading
        const data = vals.slice(0, -1), check = vals[vals.length - 1];
        let s = data[0]; for (let j = 1; j < data.length; j++) s += data[j] * j;
        if (s % 103 === check) return c128Text(data);
      }
      const c = best(w.slice(k, k + 6), C128.slice(0, 106), 11, 1.8);
      if (!c) return null;
      vals.push(c.i); k += 6;
    }
    return null;
  }
  function c128Text(vals) {
    let set = vals[0] === 103 ? "A" : vals[0] === 104 ? "B" : "C", out = "", shift = false;
    for (let j = 1; j < vals.length; j++) {
      const v = vals[j], cur = shift ? (set === "A" ? "B" : "A") : set; shift = false;
      if (cur === "C") {
        if (v < 100) out += String(v).padStart(2, "0");
        else if (v === 100) set = "B"; else if (v === 101) set = "A";
        continue;
      }
      if (v === 98) { shift = true; continue; }
      if (v === 99) { set = "C"; continue; }
      if (v === 100 && cur === "A") { set = "B"; continue; }
      if (v === 101 && cur === "B") { set = "A"; continue; }
      if (v >= 96) continue;                                    // FNC codes
      out += cur === "B" ? String.fromCharCode(v + 32) : v < 64 ? String.fromCharCode(v + 32) : String.fromCharCode(v - 64);
    }
    return out.length ? out : null;
  }

  // one line of brightness values → bars and spaces (with sub-pixel edges) → codes
  function runsOf(v, win, bandPart) {
    const n = v.length, pre = new Float64Array(n + 1);
    for (let x = 0; x < n; x++) pre[x + 1] = pre[x] + v[x];
    let lo = 255, hi = 0; for (let x = 0; x < n; x++) { if (v[x] < lo) lo = v[x]; if (v[x] > hi) hi = v[x]; }
    if (hi - lo < 30) return null;
    // threshold half-way between the darkest and lightest nearby pixel
    // (an average would be pulled up by the white margin and swallow the first thin bars)
    const d = new Float32Array(n), bandAt = new Float32Array(n);
    for (let x = 0; x < n; x++) {
      const a = Math.max(0, x - win), b = Math.min(n - 1, x + win);
      let mn = 255, mx = 0;
      for (let k = a; k <= b; k++) { const q = v[k]; if (q < mn) mn = q; if (q > mx) mx = q; }
      if (mx - mn < 24) { d[x] = 50; bandAt[x] = 2; continue; }             // flat area: paper
      d[x] = v[x] - (mn + mx) / 2;
      bandAt[x] = Math.max(2, (mx - mn) * bandPart);
    }
    const edges = [0], isBar = [];
    let state = d[0] < 0 ? 1 : 0;
    isBar.push(state === 1);
    for (let x = 1; x < n; x++) {
      const next = d[x] < -bandAt[x] ? 1 : d[x] > bandAt[x] ? 0 : state;
      if (next !== state) {
        // where the brightness crossed the local average, between two pixels
        let k = x; while (k > 1 && (d[k - 1] < 0) === (next === 1)) k--;
        const a = d[k - 1], c = d[k];
        edges.push(a !== c ? (k - 1) + a / (a - c) : k - 0.5);
        state = next; isBar.push(state === 1);
      }
    }
    edges.push(n);
    const widths = [];
    for (let i = 0; i < isBar.length; i++) widths.push(Math.max(0.2, edges[i + 1] - edges[i]));
    return { widths, isBar };
  }
  function decodeLine(v) {
    if (v.length < 60) return null;
    if (v.length < 700) {                                        // small picture: look at it twice as large
      const up = new Uint8Array(v.length * 2);
      for (let x = 0; x < v.length; x++) { const a = v[x], c = x + 1 < v.length ? v[x + 1] : a; up[2 * x] = a; up[2 * x + 1] = (a + c) >> 1; }
      v = up;
    }
    const n = v.length;
    for (const [win, band] of [[Math.max(6, Math.round(n / 40)), 0.06], [Math.max(10, Math.round(n / 20)), 0.04], [Math.max(4, Math.round(n / 80)), 0.08]]) {
      const r = runsOf(v, win, band);
      if (!r) return null;
      for (const dir of [1, -1]) {
        const w = dir === 1 ? r.widths : [...r.widths].reverse(), b = dir === 1 ? r.isBar : [...r.isBar].reverse();
        for (let i = 0; i < w.length; i++) {
          if (!b[i]) continue;
          const c = tryEAN13(w, i) || tryCode128(w, i) || tryEAN8(w, i);
          if (c) return c;
        }
      }
    }
    return null;
  }

  /** Read a barcode from ImageData (or {data,width,height}). Returns the code, or null. */
  function decode(img) {
    const { data, width: W, height: H } = img;
    const gray = new Uint8Array(W * H);
    for (let p = 0, q = 0; p < gray.length; p++, q += 4) gray[p] = (data[q] * 77 + data[q + 1] * 150 + data[q + 2] * 29) >> 8;
    const votes = new Map();
    const vote = c => { if (!c) return null; const n = (votes.get(c) || 0) + 1; votes.set(c, n); return n; };
    const line = new Uint8Array(Math.max(W, H));
    // across (rows) — the usual way a barcode is held
    const rows = 24;
    for (let k = 0; k < rows; k++) {
      const y = Math.round(H * (0.2 + 0.6 * ((k % 2 ? rows - k : k) / rows)));
      for (let x = 0; x < W; x++) { const a = y > 0 ? gray[(y - 1) * W + x] : gray[y * W + x], c = gray[y * W + x], d = y < H - 1 ? gray[(y + 1) * W + x] : c; line[x] = (a + 2 * c + d) >> 2; }
      const code = decodeLine(line.subarray(0, W));
      if (vote(code) >= 2) return code;
    }
    // up-and-down (columns) — barcode held on its side
    for (let k = 0; k < 12; k++) {
      const x = Math.round(W * (0.25 + 0.5 * k / 12));
      for (let y = 0; y < H; y++) line[y] = gray[y * W + x];
      const code = decodeLine(line.subarray(0, H));
      if (vote(code) >= 2) return code;
    }
    // a single clean reading still counts when its check digit agreed
    let top = null, tn = 0; for (const [c, n] of votes) if (n > tn) { top = c; tn = n; }
    return top;
  }

  // ======================================================================
  // 2. Small helpers
  // ======================================================================
  let audio = null;
  function beep(ok = true) {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      const o = audio.createOscillator(), g = audio.createGain();
      o.type = "square"; o.frequency.value = ok ? 1760 : 220;
      g.gain.setValueAtTime(0.06, audio.currentTime); g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + (ok ? 0.12 : 0.3));
      o.connect(g); g.connect(audio.destination); o.start(); o.stop(audio.currentTime + (ok ? 0.12 : 0.3));
    } catch (_) {}
    try { navigator.vibrate?.(ok ? 60 : [80, 60, 80]); } catch (_) {}
  }
  const clean = c => String(c ?? "").trim().replace(/\s+/g, "");
  const core = c => { const s = clean(c); return /^\d+$/.test(s) ? s.replace(/^0+(?=\d)/, "") : s.toLowerCase(); };
  const same = (a, b) => !!clean(a) && core(a) === core(b);

  // ======================================================================
  // 3. USB / Bluetooth scanners ("keyboard" scanners)
  // A scanner types the code very fast and presses Enter. When nobody is typing in a box,
  // those keys are caught here so the code is not lost.
  // ======================================================================
  function listen(handler) {
    let buf = "", times = [];
    const editable = el => el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) && !el.dataset.scanTarget;
    document.addEventListener("keydown", e => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (document.querySelector(".inv-overlay, #inventra-modal-overlay, .scan-overlay")) { buf = ""; return; }
      if (editable(e.target)) { buf = ""; return; }
      const now = performance.now();
      if (times.length && now - times[times.length - 1] > 80) { buf = ""; times = []; }
      if (e.key === "Enter") {
        const fast = times.length >= 4 && (times[times.length - 1] - times[0]) / (times.length - 1) < 45;
        if (fast && buf.length >= 4) { e.preventDefault(); handler(clean(buf)); }
        buf = ""; times = [];
        return;
      }
      if (e.key.length === 1) { buf += e.key; times.push(now); }
    }, true);
  }

  // ======================================================================
  // 4. Camera scanner
  // ======================================================================
  function open(opts = {}) {
    const { title = "Scan barcode", continuous = false, onCode } = opts;
    return new Promise(resolve => {
      const wrap = document.createElement("div");
      wrap.className = "scan-overlay";
      wrap.setAttribute("role", "dialog"); wrap.setAttribute("aria-modal", "true"); wrap.setAttribute("aria-label", title);
      wrap.innerHTML = `
        <div class="scan-top"><b>${Inv.esc(title)}</b>
          <button type="button" class="scan-close" aria-label="Close"><i class="ti ti-x"></i></button></div>
        <div class="scan-view">
          <video playsinline muted autoplay></video>
          <div class="scan-frame"><span class="scan-line"></span></div>
          <p class="scan-tip">Hold the barcode inside the box</p>
          <div class="scan-msg" aria-live="polite"></div>
        </div>
        <div class="scan-bottom">
          <button type="button" class="scan-torch hidden" aria-label="Light"><i class="ti ti-bulb"></i><span>Light</span></button>
          <form class="scan-type"><input inputmode="numeric" placeholder="Or type the code" aria-label="Type the code" autocomplete="off">
            <button type="submit" class="btn btn-primary">OK</button></form>
          ${continuous ? '<button type="button" class="btn btn-secondary scan-done">Done</button>' : ""}
        </div>`;
      document.body.appendChild(wrap);
      const video = wrap.querySelector("video"), msg = wrap.querySelector(".scan-msg");
      const canvas = document.createElement("canvas"), ctx = canvas.getContext("2d", { willReadFrequently: true });
      let stream = null, timer = null, closed = false, busy = false, last = { code: "", at: 0 }, pending = { code: "", n: 0 };
      let detector = null;

      const say = (text, ok) => { msg.textContent = text; msg.className = "scan-msg show " + (ok === false ? "bad" : ok ? "good" : ""); };
      function close(result = null) {
        if (closed) return; closed = true;
        clearTimeout(timer);
        stream?.getTracks().forEach(t => t.stop());
        wrap.remove();
        document.removeEventListener("keydown", onKey, true);
        resolve(result);
      }
      const onKey = e => { if (e.key === "Escape") { e.preventDefault(); close(null); } };
      document.addEventListener("keydown", onKey, true);
      wrap.querySelector(".scan-close").onclick = () => close(null);
      wrap.querySelector(".scan-done")?.addEventListener("click", () => close(null));
      wrap.querySelector(".scan-type").onsubmit = e => { e.preventDefault(); const i = e.target.querySelector("input"); const c = clean(i.value); i.value = ""; if (c) found(c, true); };

      async function found(code, typed) {
        const now = Date.now();
        // the same item still in front of the camera is counted once; take it away and show it again to add another
        if (!typed && code === last.code && now - last.at < 1500) { last.at = now; return; }
        last = { code, at: now };
        if (!continuous) { beep(true); close(code); return; }
        busy = true;
        try {
          const r = onCode ? await onCode(code) : { ok: true, text: code };
          beep(r?.ok !== false);
          say(r?.text || code, r?.ok !== false);
        } catch (e) { beep(false); say(String(e.message || e), false); }
        finally { busy = false; }
      }

      async function tick() {
        if (closed) return;
        if (!busy && video.readyState >= 2 && video.videoWidth) {
          try {
            let code = null;
            if (detector) {
              const r = await detector.detect(video);
              code = r?.[0]?.rawValue || null;
            } else {
              // read only the area inside the box, at most 800 pixels wide
              const vw = video.videoWidth, vh = video.videoHeight;
              const cw = Math.round(vw * 0.86), ch = Math.round(vh * 0.5), cx = (vw - cw) / 2, cy = (vh - ch) / 2;
              const scale = Math.min(1, 800 / cw);
              canvas.width = Math.round(cw * scale); canvas.height = Math.round(ch * scale);
              ctx.drawImage(video, cx, cy, cw, ch, 0, 0, canvas.width, canvas.height);
              code = decode(ctx.getImageData(0, 0, canvas.width, canvas.height));
            }
            if (code) {
              // our own reader: the same code twice in a row before accepting it
              if (detector || pending.code === code) { pending = { code: "", n: 0 }; await found(clean(code)); }
              else pending = { code, n: 1 };
            }
          } catch (_) {}
        }
        timer = setTimeout(tick, detector ? 150 : 90);
      }

      (async () => {
        if (!navigator.mediaDevices?.getUserMedia) {
          say(location.protocol === "http:" && location.hostname !== "localhost" ? "The camera needs the secure (https) address of Inventra. Type the code below." : "This device has no camera access. Type the code below.", false);
          wrap.querySelector(".scan-type input").focus(); return;
        }
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } } });
        } catch (e) {
          say(e.name === "NotAllowedError" ? "Camera blocked. Allow the camera for this site in the browser settings, or type the code below."
              : e.name === "NotFoundError" ? "No camera found. Type the code below." : "The camera could not start. Type the code below.", false);
          wrap.querySelector(".scan-type input").focus(); return;
        }
        if (closed) { stream.getTracks().forEach(t => t.stop()); return; }
        video.srcObject = stream;
        try { await video.play(); } catch (_) {}
        try {
          if ("BarcodeDetector" in window) {
            const want = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "itf", "qr_code"];
            const have = await window.BarcodeDetector.getSupportedFormats();
            const fm = want.filter(f => have.includes(f));
            if (fm.includes("ean_13")) detector = new window.BarcodeDetector({ formats: fm });
          }
        } catch (_) { detector = null; }
        const track = stream.getVideoTracks()[0];
        try {
          if (track.getCapabilities?.().torch) {
            const tb = wrap.querySelector(".scan-torch"); let on = false;
            tb.classList.remove("hidden");
            tb.onclick = async () => { on = !on; try { await track.applyConstraints({ advanced: [{ torch: on }] }); tb.classList.toggle("on", on); } catch (_) {} };
          }
          if (track.getCapabilities?.().focusMode?.includes("continuous")) track.applyConstraints({ advanced: [{ focusMode: "continuous" }] }).catch(() => {});
        } catch (_) {}
        tick();
      })();
    });
  }

  /** A camera button for an input: scanning fills the input (and fires "input" and "change"). */
  function button(input, opts = {}) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "scan-btn"; b.title = "Scan with camera"; b.setAttribute("aria-label", "Scan with camera");
    b.innerHTML = '<i class="ti ti-camera"></i>';
    b.onclick = async () => {
      const code = await open({ title: opts.title || "Scan barcode" });
      if (!code) return;
      input.value = code;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      opts.after?.(code);
    };
    return b;
  }

  Inv.scanner = { open, listen, beep, same, core, decode, button };
})();
