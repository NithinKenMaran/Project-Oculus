/* Oculus web app: hash-routed single page app, no build step. */
(function () {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const app = $("#app");

  /* ---------------- persistent state (localStorage) ---------------- */
  const KEY = "oculus_state_v1", CAPKEY = "oculus_captures_v1";
  const state = Object.assign({ session: null, tests: {}, audit: [], camUrl: "http://oculus-cam.local", source: "library" }, JSON.parse(localStorage.getItem(KEY) || "{}"));
  let captures = JSON.parse(localStorage.getItem(CAPKEY) || "[]"); // [{id, testId, protocol, dataUrl, at}]
  const save = () => localStorage.setItem(KEY, JSON.stringify(state));
  const saveCaps = () => { try { localStorage.setItem(CAPKEY, JSON.stringify(captures)); } catch (e) { captures.shift(); saveCaps(); } };
  const now = () => new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false });
  function audit(action, detail = "") {
    state.audit.unshift({ at: new Date().toISOString(), user: state.session ? state.session.name : "—", action, detail });
    state.audit = state.audit.slice(0, 300); save();
  }
  function toast(msg) { const t = $("#toast"); t.textContent = msg; t.hidden = false; clearTimeout(t._h); t._h = setTimeout(() => (t.hidden = true), 2600); }

  /* ---------------- data helpers ---------------- */
  const patient = code => OC.PATIENTS.find(p => p.code === code);
  const test = id => OC.TESTS.find(t => t.id === id);
  const tstate = t => state.tests[t.id] || {};
  const status = t => tstate(t).status || t.status;
  const initials = n => n.split(/\s+/).map(x => x[0]).join("").slice(0, 2).toUpperCase();
  const testsOf = code => OC.TESTS.filter(t => t.patient === code);
  const rank = { review: 0, rejected: 1, ready: 2, pending: 3, signed: 4 };
  const patientStatus = code => {
    const s = testsOf(code).map(status);
    if (s.includes("review")) return ["Flagged", "red"];
    if (s.includes("ready")) return ["Ready", "green"];
    if (s.length && s.every(x => x === "signed")) return ["Signed", "blue"];
    return ["Pending", "grey"];
  };

  /* library images (downloaded by scripts/fetch_images.py) */
  let LIB = {}, ANN = { files: {}, summaries: {} };
  const getJSON = u => fetch(u, { cache: "no-store" }).then(r => (r.ok ? r.json() : null)).catch(() => null);
  const libReady = Promise.all([getJSON("images/manifest.json"), getJSON("images/annotations.json")]).then(([m, a]) => {
    LIB = m || {}; if (a) ANN = { files: a.files || {}, summaries: a.summaries || {} };
  });
  const unent = s => { const t = document.createElement("textarea"); t.innerHTML = s || ""; return t.value; };
  const POSKINDS = ["parasite", "afb", "hypha", "head"];
  function sourceFor(t) {
    const lib = (LIB[OC.PROTOCOLS[t.protocol].lib] || []);
    return state.source === "library" && lib.length ? "library" : "synthetic";
  }
  function fieldCount(t) {
    const caps = captures.filter(c => c.testId === t.id).length;
    const base = sourceFor(t) === "library" ? LIB[OC.PROTOCOLS[t.protocol].lib].length : t.fields;
    return base + caps;
  }
  const imgCache = new Map();
  function loadImg(src) {
    if (imgCache.has(src)) return imgCache.get(src);
    const p = new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
    imgCache.set(src, p); return p;
  }
  /** returns {img, credit} for a field index */
  async function fieldImage(t, i) {
    const caps = captures.filter(c => c.testId === t.id);
    const src = sourceFor(t);
    const base = src === "library" ? LIB[OC.PROTOCOLS[t.protocol].lib].length : t.fields;
    if (i >= base) { const c = caps[i - base]; return { img: await loadImg(c.dataUrl), credit: `Live capture · unit OC-02 · ${c.at}` }; }
    if (src === "library") {
      const e = LIB[OC.PROTOCOLS[t.protocol].lib][i];
      return { img: await loadImg("images/" + e.file), credit: `${e.title || e.file} · ${unent(e.author).replace(/\s+/g, " ") || "Wikimedia Commons"} · ${e.license || ""} · Wikimedia Commons`, link: e.source };
    }
    const key = `syn:${t.id}:${i}`;
    if (!imgCache.has(key)) imgCache.set(key, Promise.resolve(OC.synth.field(t.protocol, t.seed, i, t)));
    return { img: await imgCache.get(key), credit: "Procedurally generated demo field (no library image loaded)" };
  }

  /* analysis cache: testId -> {results:[], summary, sig} */
  const analysis = {};
  async function analyseTest(t, onProgress) {
    const n = fieldCount(t), sig = sourceFor(t) + n;
    if (analysis[t.id] && analysis[t.id].sig === sig) return analysis[t.id];
    const results = [], lib = sourceFor(t) === "library", cat = OC.PROTOCOLS[t.protocol].lib;
    const libN = lib ? LIB[cat].length : 0;
    for (let i = 0; i < n; i++) {
      const { img } = await fieldImage(t, i);
      const boxes = i < libN ? ANN.files[LIB[cat][i].file] : null;
      if (boxes) {  // pre-recorded reference analysis for library images
        results.push({ ms: 0, ref: true, detections: boxes.map(([x, y, w, h, label, kind, score]) => ({ x, y, w, h, label, kind, score })) });
        await new Promise(r => setTimeout(r, 60)); // keep the progress readout visible
      } else results.push(OC.analyze.field(t.protocol, img));
      if (onProgress) onProgress(i + 1, n);
      await new Promise(r => setTimeout(r, 0));
    }
    let summary;
    if (lib && ANN.summaries[cat]) {
      const pos = results.filter(r => r.detections.some(d => POSKINDS.includes(d.kind))).length;
      summary = JSON.parse(JSON.stringify(ANN.summaries[cat]).replace(/@pos/g, `${pos} / ${n}`));
    } else summary = OC.analyze.summarize(t.protocol, results.map(r => (r.ref ? OC.analyze.field(t.protocol, document.createElement("canvas")) : r)));
    analysis[t.id] = { results, summary, sig };
    const ts = (state.tests[t.id] = state.tests[t.id] || {});
    ts.lastDx = summary.dx; ts.lastFlag = summary.flagged; save();
    return analysis[t.id];
  }
  function quickLine(t) {
    const ts = tstate(t), cat = OC.PROTOCOLS[t.protocol].lib;
    if (sourceFor(t) === "library" && ANN.summaries[cat]) return [ANN.summaries[cat].dx, ANN.summaries[cat].flagged];
    if (ts.lastDx) return [ts.lastDx, ts.lastFlag];
    const pre = { "T-0412": ["P. vivax suspected · 94%", true], "T-0408": ["AFB seen · 2+", true], "T-0409": ["A. fumigatus suspected", true], "T-0411": ["No abnormality detected", false] };
    return pre[t.id] || ["—", false];
  }

  /* ---------------- layout ---------------- */
  const NAV = [["#/home", "🏠", "Worklist"], ["#/live", "🔬", "Live unit"], ["#/audit", "🧾", "Audit log"], ["#/about", "ℹ️", "About"]];
  function shell(html, active) {
    const u = state.session;
    app.innerHTML = `
    <div class="shell">
      <aside class="side">
        <div class="brand"><span class="logo"></span>Oculus</div>
        ${NAV.map(([h, i, l]) => `<a class="nav ${active === h ? "on" : ""}" href="${h}"><span>${i}</span>${l}</a>`).join("")}
        <div class="who"><b>${esc(u.name)}</b>${esc(u.role)}<br><button id="logout">Sign out</button></div>
      </aside>
      <div>
        <div class="topbar"><span class="logo"></span><b>Oculus</b><span class="spacer"></span><span class="small" style="opacity:.8">${esc(u.name)}</span><button id="logout2" class="btn sm">Sign out</button></div>
        <main class="main">${html}</main>
      </div>
    </div>
    <nav class="tabbar">${NAV.map(([h, i, l]) => `<a class="${active === h ? "on" : ""}" href="${h}"><span>${i}</span>${l}</a>`).join("")}</nav>`;
    [$("#logout"), $("#logout2")].forEach(b => b && (b.onclick = () => { audit("Sign out"); state.session = null; save(); location.hash = "#/login"; }));
  }

  /* ---------------- views ---------------- */
  function viewLogin() {
    app.innerHTML = `
    <div class="login"><div class="box">
      <div class="hero"><div class="logo"></div><h1>Oculus</h1><div class="muted">Automated slide microscopy</div></div>
      <form class="card" id="f">
        <h2 style="margin-bottom:2px">Doctor sign in</h2><div class="muted small" style="margin-bottom:14px">Use your hospital lab credentials</div>
        <label class="field"><span>Username</span><input class="input" name="u" autocomplete="username" placeholder="e.g. priya.raman" required></label>
        <label class="field"><span>Password</span><input class="input" type="password" name="p" autocomplete="current-password" required></label>
        <div class="err" id="err"></div>
        <label class="row small" style="margin-bottom:14px"><input type="checkbox" checked> Keep me signed in on this unit</label>
        <button class="btn primary block">Sign in</button>
        <div class="demo"><b>Judges:</b> username <span class="mono">judge</span>, password <span class="mono">oculus2026</span></div>
      </form>
      <div class="foot"><span class="dot on"></span> Unit OC-02 · Haematology lab · Connected<br>🔒 Every sign-in is logged for patient privacy</div>
    </div></div>`;
    $("#f").onsubmit = e => {
      e.preventDefault();
      const u = e.target.u.value.trim().toLowerCase(), p = e.target.p.value;
      const user = OC.USERS.find(x => x.username === u && x.password === p);
      if (!user) { $("#err").textContent = "Wrong username or password."; return; }
      state.session = { username: user.username, name: user.name, role: user.role, at: new Date().toISOString() };
      audit("Sign in", navigator.userAgent.split(") ")[0] + ")");
      location.hash = "#/home";
    };
  }

  function greeting() { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening"; }

  function patientCard(p) {
    const ts = testsOf(p.code), flagged = ts.filter(t => status(t) === "review").length;
    return `<div class="card">
      <div class="row"><div class="avatar">${initials(p.name)}</div><div><h2 style="margin:0">${esc(p.name)}</h2><div class="muted small">${p.age} years · ${p.sex} · ${p.type}</div></div></div>
      <div class="pcode"><div><div class="small muted">Unique patient code</div><b>${p.code}</b></div><div class="barcode"></div></div>
      <div class="kv"><span>Department</span><span>${esc(p.dept)}</span></div>
      <div class="kv"><span>Ward · bed</span><span>${esc(p.ward)}</span></div>
      <div class="kv"><span>Treating doctor</span><span>${esc(p.doctor)}</span></div>
      <div class="kv"><span>Clinical note</span><span>${esc(p.note)}</span></div>
      <a class="btn primary block" style="margin-top:12px" href="#/patient/${p.code}">View tests <span class="pill" style="background:#fff;color:var(--blue)">${ts.length}</span>${flagged ? `<span class="pill red">${flagged} flagged</span>` : ""}</a>
    </div>`;
  }

  function viewHome(q = "") {
    const u = state.session;
    const flaggedFirst = [...OC.PATIENTS].sort((a, b) => Math.min(...testsOf(a.code).map(t => rank[status(t)])) - Math.min(...testsOf(b.code).map(t => rank[status(t)])));
    const match = q ? OC.PATIENTS.filter(p => (p.code + " " + p.name).toLowerCase().includes(q.toLowerCase())) : [];
    const focus = match[0] || flaggedFirst[0];
    const all = OC.TESTS.map(status);
    shell(`
      <div class="muted small">${greeting()}</div><h1>${esc(u.name)}</h1>
      <p class="sub">${now()} · ${all.filter(s => s === "review").length} results need review · ${all.filter(s => s === "ready").length} ready to sign</p>
      <form class="search" id="sf"><input class="input" name="q" value="${esc(q)}" placeholder="Search or scan a patient code, e.g. PT-20481"><button class="btn" title="Scan barcode" type="button" id="scan">▦</button></form>
      ${q && !match.length ? `<div class="card muted">No patient matches “${esc(q)}”.</div>` : ""}
      <div class="grid g2">
        <div>${focus ? patientCard(focus) : ""}</div>
        <div>
          <div class="card"><h2>Recent patients</h2><div class="list">
            ${flaggedFirst.map(p => { const [l, c] = patientStatus(p.code); return `<a class="item" href="#/patient/${p.code}"><div class="avatar" style="width:32px;height:32px;font-size:12px">${initials(p.name)}</div><div><div class="t">${esc(p.name)}</div><div class="s">${p.code} · ${esc(p.dept)}</div></div><span class="spacer"></span><span class="pill ${c}">${l}</span></a>`; }).join("")}
          </div></div>
          <div class="card"><h2>Connected microscope units</h2><div class="list">
            ${OC.UNITS.map(un => `<a class="item" href="#/live"><span class="dot ${un.kind === "live" ? "on" : "warn"}"></span><div><div class="t">Unit ${un.id} · ${esc(un.name)}</div><div class="s">${esc(un.note)}</div></div><span class="spacer"></span><span class="pill ${un.kind === "live" ? "green" : "amber"}">${un.kind === "live" ? "Connected" : "Simulated"}</span></a>`).join("")}
          </div></div>
        </div>
      </div>`, "#/home");
    $("#sf").onsubmit = e => { e.preventDefault(); const v = e.target.q.value.trim(); audit("Patient search", v); viewHome(v); };
    $("#scan").onclick = () => { $("#sf").q.value = "PT-20502"; toast("Scanned barcode PT-20502"); $("#sf").requestSubmit(); };
  }

  function testCard(t) {
    const P = OC.PROTOCOLS[t.protocol], s = status(t), st = OC.STATUS[s];
    const [line, flag] = quickLine(t);
    const body = s === "pending"
      ? `<div class="foot"><span>${esc(t.pendingNote)}</span><span class="pill grey">Pending</span></div>`
      : `<div class="foot" style="border:0;margin-top:6px;padding-top:0"><span style="color:${flag ? "var(--red)" : "var(--green)"};font-style:${flag ? "italic" : "normal"};font-weight:600">${esc(line)}</span><span class="pill ${st.pill}">${st.label}</span></div>
         <div class="small muted">${t.run} · slide ${t.slide} · unit ${t.unit} · scanned ${t.scanned}</div>`;
    const href = s === "pending" ? "" : s === "signed" ? `href="#/report/${t.id}"` : `href="#/test/${t.id}"`;
    return `<a class="test ${s === "review" ? "flag" : ""}" ${href} style="${s === "pending" ? "border-style:dashed;cursor:default" : ""}">
      <div class="row"><div class="ic" style="background:${P.tint}">${P.icon}</div><div><div style="font-weight:600">${P.label}</div><div class="small muted">${P.detail}</div></div><span class="spacer"></span>${s !== "pending" ? "›" : ""}</div>
      ${body}</a>`;
  }

  function viewPatient(code) {
    const p = patient(code); if (!p) return viewHome();
    audit("Opened patient", code);
    const ts = [...testsOf(code)].sort((a, b) => rank[status(a)] - rank[status(b)]);
    const c = k => ts.filter(t => status(t) === k).length;
    const firstFlag = ts.find(t => status(t) === "review");
    shell(`
      <a class="back" href="#/home">‹ Worklist</a>
      <h1>Tests ordered</h1><p class="sub">${esc(p.name)} · ${p.code} · ${esc(p.dept)}</p>
      <div class="grid g2">
        <div>
          <div class="grid g3" style="grid-template-columns:repeat(3,1fr);margin-bottom:14px">
            <div class="stat red"><b>${c("review")}</b><span>Needs review</span></div>
            <div class="stat green"><b>${c("ready")}</b><span>Ready to sign</span></div>
            <div class="stat"><b>${c("pending")}</b><span>Pending</span></div>
          </div>
          ${ts.map(testCard).join("")}
          <p class="small muted">ⓘ Tap a completed test to open its slide images and AI findings</p>
          ${firstFlag ? `<a class="btn primary block" href="#/test/${firstFlag.id}">Start with flagged test</a>` : ""}
        </div>
        <div>${patientCard(p)}</div>
      </div>`, "#/home");
  }

  /* ---------------- slide viewer ---------------- */
  function viewTest(id) {
    const t = test(id); if (!t) return viewHome();
    const p = patient(t.patient), P = OC.PROTOCOLS[t.protocol];
    audit("Opened slide", `${t.id} · ${P.label}`);
    let fi = 0, overlay = true, mag = "100x", A = null;
    shell(`
      <a class="back" href="#/patient/${p.code}">‹ Tests ordered</a>
      <div class="row" style="align-items:flex-start"><div><h1>${P.label}</h1><p class="sub">${esc(p.name)} · ${p.code} · slide ${t.slide} · ${P.detail}</p></div><span class="spacer"></span>${t.urgent ? '<span class="pill red">Urgent</span>' : ""}</div>
      <div class="viewer">
        <div>
          <div class="stage" id="stage">
            <canvas id="cv"></canvas><canvas id="ov"></canvas>
            <div class="chip tl" id="fl">Field – / –</div>
            <button class="chip tr" id="aitog"><span style="color:#fbbf24">●</span> AI overlay</button>
            <div class="chip bl" id="mags">${["10x", "40x", "100x"].map(m => `<button data-m="${m}" class="${m === mag ? "on" : ""}">${m}</button>`).join("")}</div>
            <div class="chip br">10 µm ▬</div>
            <div class="busy" id="busy">Analysing fields…</div>
          </div>
          <div class="fieldnav"><button class="btn sm" id="prev">‹ Prev</button><button class="btn sm" id="next">Next ›</button><span class="spacer"></span>
            <label class="small muted">Images <select id="src" class="input" style="width:auto;padding:4px 8px;display:inline-block"><option value="library">Library</option><option value="synthetic">Synthetic</option></select></label></div>
          <div class="strip" id="strip"></div>
          <div class="credit" id="credit"></div>
        </div>
        <div>
          <div class="ai" id="ai"><span class="pill blue">AI suggestion</span> <span class="small muted" style="float:right">Awaiting your confirmation</span><div class="muted" style="margin-top:12px">Running vision pipeline…</div></div>
          <h3 style="margin:16px 0 8px">Evidence from this slide</h3>
          <div class="evid" id="evid"></div>
          <div class="row" style="margin-top:16px"><button class="btn" id="rej" style="flex:1">Reject</button><button class="btn primary" id="ok" style="flex:2">✓ Confirm and add to report</button></div>
          <p class="small muted">AI suggests. Doctor decides. Rejecting sends the slide back for a re-scan.</p>
        </div>
      </div>`, "#/home");
    $("#src").value = state.source;
    if (!(LIB[P.lib] || []).length) { $("#src").querySelector('[value="library"]').textContent = "Library (not downloaded)"; }

    const cv = $("#cv"), ov = $("#ov");
    async function draw() {
      const n = fieldCount(t);
      $("#fl").textContent = `Field ${fi + 1} / ${n}`;
      const ctx = cv.getContext("2d"), octx = ov.getContext("2d");
      const W = 900; cv.width = ov.width = W; cv.height = ov.height = W;
      ctx.fillStyle = "#05070b"; ctx.fillRect(0, 0, W, W); octx.clearRect(0, 0, W, W);
      const k = mag === "100x" ? 1 : mag === "40x" ? 2 : 4; // mosaic of neighbouring fields at lower power
      const cell = W / k;
      for (let j = 0; j < k * k; j++) {
        const idx = (fi + j) % n, { img, credit, link } = await fieldImage(t, idx);
        drawFit(ctx, img, (j % k) * cell, ((j / k) | 0) * cell, cell);
        if (j === 0) $("#credit").innerHTML = link ? `Image: <a href="${esc(link)}" target="_blank" rel="noopener">${esc(credit)}</a>` : esc(credit);
      }
      if (overlay && k === 1 && A) {
        const { img } = await fieldImage(t, fi);
        const r = A.results[fi], fit = fitRect(img, W);
        const sx = fit.w / (img.width || img.naturalWidth);
        r.detections.forEach(d => {
          const col = POSKINDS.includes(d.kind) ? "#f59e0b" : d.kind === "wbc" ? "#93c5fd" : "#34d399";
          const x = fit.x + d.x * sx, y = fit.y + d.y * sx, w = d.w * sx, h = d.h * sx;
          octx.strokeStyle = col; octx.lineWidth = 3;
          octx.font = "bold 17px ui-monospace,Menlo,monospace"; octx.strokeRect(x, y, w, h);
          const lab = `${d.label} ${d.score.toFixed(2)}`;
          octx.font = "bold 17px ui-monospace,Menlo,monospace";
          const tw = octx.measureText(lab).width + 10;
          octx.fillStyle = col; octx.fillRect(x, y - 22, tw, 22);
          octx.fillStyle = "#111"; octx.fillText(lab, x + 5, y - 6);
        });
      }
      $$("#strip button").forEach(b => b.classList.toggle("on", +b.dataset.i === fi));
    }
    function fitRect(img, W) { const iw = img.width || img.naturalWidth, ih = img.height || img.naturalHeight, s = Math.min(W / iw, W / ih); return { x: (W - iw * s) / 2, y: (W - ih * s) / 2, w: iw * s, h: ih * s }; }
    function drawFit(ctx, img, x, y, size) { const f = fitRect(img, size); ctx.drawImage(img, x + f.x, y + f.y, f.w, f.h); }

    function renderAI() {
      const S = A.summary;
      $("#ai").innerHTML = `<span class="pill blue">AI suggestion</span> <span class="small muted" style="float:right">Awaiting your confirmation</span>
        <div class="dx" style="color:${S.positive ? "var(--ink)" : "var(--green)"}">${esc(S.dx)}</div>
        <div class="small" style="color:var(--ink2)">${esc(S.dxDetail)}</div>
        <div class="metrics">${S.metrics.map(([k, v]) => `<div><span>${k}</span><b>${esc(v)}</b></div>`).join("")}</div>
        <details style="margin-top:10px"><summary class="small muted" style="cursor:pointer">Pipeline details</summary>
          <div class="pipeline">${["Live feed", "Find ROI", "Centre (XY)", "Autofocus (Z)", "Capture & analyse"].map((s, i) => `<div class="st done"><b>0${i + 1}</b>${s}</div>`).join("")}</div>
          <div class="small muted">${A.results.length} fields · ${A.results.reduce((s, r) => s + r.detections.length, 0)} objects · ${A.results.some(r => r.ref) ? "library fields: pre-recorded reference analysis; live captures: in-browser colour/shape pipeline v0.3" : `${A.results.reduce((s, r) => s + r.ms, 0)} ms · in-browser colour/shape pipeline v0.3 (demo)`}</div>
        </details>`;
      // strip
      const pos = r => r.detections.some(d => POSKINDS.includes(d.kind));
      $("#strip").innerHTML = A.results.map((r, i) => `<button data-i="${i}" class="${pos(r) ? "pos" : ""}" title="${r.detections.length} detections">${i + 1}</button>`).join("");
      $$("#strip button").forEach(b => (b.onclick = () => { fi = +b.dataset.i; draw(); }));
      renderEvidence();
    }
    async function renderEvidence() {
      const kinds = A.summary.evidenceKinds, picked = [], seen = new Set();
      for (const pass of [0, 1]) for (let i = 0; i < A.results.length && picked.length < 4; i++)
        for (const d of A.results[i].detections) {
          if (!kinds.includes(d.kind) || picked.length >= 4) continue;
          if (pass === 0 && seen.has(d.label)) continue;
          if (picked.some(p => p.d === d)) continue;
          seen.add(d.label); picked.push({ i, d });
        }
      if (!picked.length) { $("#evid").innerHTML = `<div class="small muted" style="grid-column:1/-1">No abnormal objects found. Representative fields are attached to the report.</div>`; return; }
      $("#evid").innerHTML = picked.map((p, k) => `<figure><canvas id="ev${k}" width="120" height="120"></canvas>${esc(p.d.label)}<br><span class="mono">F${p.i + 1}</span></figure>`).join("");
      for (let k = 0; k < picked.length; k++) {
        const { i, d } = picked[k], { img } = await fieldImage(t, i), c = $("#ev" + k); if (!c) return;
        const s = Math.max(d.w, d.h) * 1.3, cx = d.x + d.w / 2, cy = d.y + d.h / 2;
        c.getContext("2d").drawImage(img, cx - s / 2, cy - s / 2, s, s, 0, 0, 120, 120);
        c.parentElement.style.cursor = "pointer"; c.parentElement.onclick = () => { fi = i; mag = "100x"; syncMag(); draw(); };
      }
    }
    function syncMag() { $$("#mags button").forEach(b => b.classList.toggle("on", b.dataset.m === mag)); }

    $("#prev").onclick = () => { fi = (fi - 1 + fieldCount(t)) % fieldCount(t); draw(); };
    $("#next").onclick = () => { fi = (fi + 1) % fieldCount(t); draw(); };
    $("#aitog").onclick = () => { overlay = !overlay; $("#aitog").style.opacity = overlay ? 1 : 0.55; draw(); };
    $$("#mags button").forEach(b => (b.onclick = () => { mag = b.dataset.m; syncMag(); draw(); }));
    $("#src").onchange = e => { state.source = e.target.value; save(); viewTest(id); };
    $("#rej").onclick = () => { (state.tests[t.id] = state.tests[t.id] || {}).status = "rejected"; audit("Rejected AI suggestion", `${t.id} · re-scan requested`); toast("Rejected. Slide queued for re-scan."); location.hash = `#/patient/${p.code}`; };
    $("#ok").onclick = () => {
      if (!A) return;
      const ts = (state.tests[t.id] = state.tests[t.id] || {});
      ts.status = "ready"; ts.confirmedBy = state.session.name; ts.confirmedAt = new Date().toISOString(); ts.note = ts.note || A.summary.note;
      audit("Confirmed AI suggestion", `${t.id} · ${A.summary.dx}`); location.hash = `#/report/${t.id}`;
    };
    $("#ok").disabled = true;
    draw();
    analyseTest(t, (i, n) => { const b = $("#busy"); if (b) b.textContent = `Analysing field ${i} / ${n}…`; }).then(res => {
      if (!$("#busy")) return; // navigated away
      A = res; $("#busy").remove(); $("#ok").disabled = false; renderAI(); draw();
      const first = A.results.findIndex(r => r.detections.some(d => POSKINDS.includes(d.kind)));
      if (first > 0) { fi = first; draw(); }
    });
  }

  /* ---------------- report ---------------- */
  async function viewReport(id) {
    const t = test(id); if (!t) return viewHome();
    const p = patient(t.patient), P = OC.PROTOCOLS[t.protocol];
    shell(`<a class="back" href="#/test/${id}">‹ Slide</a><h1>Report draft</h1><p class="sub">Preparing…</p>`, "#/home");
    const A = await analyseTest(t), S = A.summary, ts = (state.tests[t.id] = state.tests[t.id] || {});
    const signed = status(t) === "signed";
    const attached = A.results.filter(r => r.detections.length).length;
    const diff = S.diff ? `<div style="margin-top:12px"><div class="small" style="font-weight:600">WBC differential · ${S.diffN} cells counted</div>
      <div class="diff">${[["neut", "Neut"], ["lymph", "Lymph"], ["mono", "Mono"], ["eos", "Eos"], ["baso", "Baso"]].map(([k, l]) => `<div><b>${S.diff[k]}</b><span>${l}</span></div>`).join("")}</div>
      <div class="small" style="color:${S.diffNormal ? "var(--green)" : "var(--amber)"};margin-top:6px">${S.diffNormal ? "All within reference range (%)" : "Outside reference range, review"}</div></div>` : "";
    shell(`
      <a class="back" href="#/${signed ? "patient/" + p.code : "test/" + id}">‹ ${signed ? "Tests ordered" : "Slide"}</a>
      <div class="row"><div><h1>${signed ? "Signed report" : "Report draft"}</h1><p class="sub">${p.code} · ${P.label} · ${P.detail}</p></div><span class="spacer"></span><button class="btn sm" id="print">⇪ Export / print</button></div>
      <div class="grid g2">
        <div>
          <div class="card row"><div class="avatar">${initials(p.name)}</div><div><b>${esc(p.name)} · ${p.age} ${p.sex[0]}</b><div class="small muted">${esc(p.ward)} · ${esc(p.note)} · scanned ${t.scanned}</div></div></div>
          <div class="card"><div class="row"><h2 style="margin:0">Findings</h2><span class="spacer"></span><span class="small muted">Result · reference</span></div>
            <div class="list" style="margin-top:6px">${S.findings.map(([k, v, flag, c]) => `<div class="item" style="padding:10px 0"><div><div class="s">${esc(k)}</div><div class="t">${esc(v)}</div></div><span class="spacer"></span>${flag ? `<span class="pill ${c}">${flag}</span>` : ""}</div>`).join("")}</div>
            ${diff}
          </div>
        </div>
        <div>
          <div class="card"><div class="row"><h2 style="margin:0">Pathologist's note</h2><span class="spacer"></span><span class="small muted">Edited from AI draft</span></div>
            <textarea class="input" id="note" style="margin-top:10px" ${signed ? "readonly" : ""}>${esc(ts.note || S.note)}</textarea>
            <div class="small muted" style="margin-top:6px">🖼 ${attached} annotated images attached for the record</div>
          </div>
          <div class="card">
            ${signed ? `<div class="signed">✓ Signed by ${esc(ts.signedBy)} at ${new Date(ts.signedAt).toLocaleString("en-IN")}. Released to hospital records; ward doctor notified.</div>`
                     : `<button class="btn primary block" id="sign">☁ Sign and release to hospital cloud</button><p class="small muted" style="text-align:center">The ward doctor is notified at once. No printout needed.</p>`}
            <p class="small muted mono" style="text-align:center;margin:8px 0 0">Unit ${t.unit} · pipeline v0.3 · ${t.run}</p>
          </div>
        </div>
      </div>`, "#/home");
    if (!signed) {
      $("#note").oninput = e => { ts.note = e.target.value; save(); };
      $("#sign").onclick = () => {
        ts.status = "signed"; ts.signedBy = state.session.name; ts.signedAt = new Date().toISOString(); ts.note = $("#note").value; save();
        audit("Signed & released report", `${t.id} · ${S.dx}`); toast(`Released. ${p.doctor} notified.`); viewReport(id);
      };
    }
    $("#print").onclick = () => window.print();
  }

  /* ---------------- live unit ---------------- */
  function viewLive() {
    const https = location.protocol === "https:";
    let lastCap = null;
    shell(`
      <h1>Live unit</h1><p class="sub">Unit OC-02 · ESP32-CAM prototype · stream, capture and analyse</p>
      ${https ? `<div class="card" style="background:var(--amber-l);border-color:#f3d9a4;margin-bottom:14px"><b>Live feed only works from the laptop.</b> <span class="small">This page is served over https, and browsers block the camera's plain-http stream. Open the laptop copy (http://localhost:8000) to see it live; you can still upload an image below.</span></div>` : ""}
      <div class="grid g2">
        <div>
          <div class="live" id="live"><div id="ph">No stream yet.<br><span class="small">Enter the camera address and press Connect.</span></div></div>
          <div class="row" style="margin-top:10px;flex-wrap:wrap">
            <input class="input" id="cam" style="flex:1;min-width:180px" value="${esc(state.camUrl)}" placeholder="http://192.168.x.x">
            <button class="btn" id="conn">Connect</button>
          </div>
          <div class="row" style="margin-top:8px;flex-wrap:wrap"><span class="small muted" id="camst">Status: not connected</span><span class="spacer"></span>
            <label class="small row">💡 Light <input type="range" id="light" min="0" max="255" value="0" style="width:110px"></label></div>
        </div>
        <div>
          <div class="card">
            <h2>Capture &amp; analyse</h2>
            <label class="field"><span>Protocol</span><select class="input" id="proto">${Object.entries(OC.PROTOCOLS).map(([k, v]) => `<option value="${k}">${v.label} · ${v.detail}</option>`).join("")}</select></label>
            <div class="row" style="flex-wrap:wrap"><button class="btn primary" id="cap">📸 Capture from camera</button><label class="btn">⬆ Upload image<input type="file" id="up" accept="image/*" hidden></label></div>
            <div id="res" style="margin-top:12px"></div>
          </div>
          <div class="card">
            <h2>Run tray · unit OC-01 (simulated)</h2>
            <p class="small muted" style="margin-top:-4px">Shows the closed-loop sequence the full unit runs for each slide.</p>
            <div class="pipeline" id="pipe">${["Live feed", "Find ROI", "Centre (XY)", "Autofocus (Z)", "Capture & analyse"].map((s, i) => `<div class="st" data-i="${i}"><b>0${i + 1}</b>${s}</div>`).join("")}</div>
            <div class="small" id="tray">Tray: 4 slides loaded</div>
            <button class="btn sm" id="run" style="margin-top:8px">▶ Run tray</button>
          </div>
        </div>
      </div>`, "#/live");

    const base = () => $("#cam").value.trim().replace(/\/+$/, "");
    const portUrl = (u, port) => { try { const x = new URL(u); x.port = port; return x.origin; } catch { return u; } };
    $("#conn").onclick = async () => {
      state.camUrl = base(); save(); audit("Connected to camera", state.camUrl);
      const live = $("#live");
      live.innerHTML = `<img id="stream" alt="ESP32-CAM stream" crossorigin="anonymous" src="${esc(portUrl(state.camUrl, 81))}/stream">`;
      $("#stream").onerror = () => { live.innerHTML = `<div>Could not load the stream.<br><span class="small">Check the address, that the laptop is on the same Wi-Fi as the camera${https ? ", and open the laptop copy over http" : ""}.</span></div>`; };
      try {
        const r = await fetch(state.camUrl + "/status", { cache: "no-store" }); const j = await r.json();
        $("#camst").innerHTML = `<span class="dot on"></span> Connected · ${esc(Object.entries(j).slice(0, 4).map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`).join(" · "))}`;
      } catch { $("#camst").innerHTML = `<span class="dot warn"></span> Stream requested; /status not reachable`; }
    };
    $("#light").onchange = e => fetch(`${base()}/light?level=${e.target.value}`).catch(() => toast("Light control not reachable"));

    async function analyseImage(img, origin) {
      const proto = $("#proto").value;
      const r = OC.analyze.field(proto, img), S = OC.analyze.summarize(proto, [r]);
      const c = document.createElement("canvas"); const k = Math.min(1, 1024 / (img.width || img.naturalWidth));
      c.width = (img.width || img.naturalWidth) * k; c.height = (img.height || img.naturalHeight) * k;
      const ctx = c.getContext("2d"); ctx.drawImage(img, 0, 0, c.width, c.height);
      lastCap = { dataUrl: c.toDataURL("image/jpeg", 0.82), protocol: proto };
      ctx.lineWidth = 4; ctx.font = `bold ${Math.round(c.width / 45)}px monospace`;
      r.detections.forEach(d => { ctx.strokeStyle = "#f59e0b"; ctx.strokeRect(d.x * k, d.y * k, d.w * k, d.h * k); ctx.fillStyle = "#f59e0b"; ctx.fillText(`${d.label} ${d.score}`, d.x * k, d.y * k - 4); });
      const live = $("#live"); live.innerHTML = ""; live.appendChild(c);
      const opts = OC.TESTS.filter(t => t.protocol === proto && status(t) !== "pending");
      $("#res").innerHTML = `<div class="ai"><span class="pill blue">AI suggestion · ${origin}</span><div class="dx">${esc(S.dx)}</div><div class="small muted">${r.detections.length} objects · ${r.ms} ms</div>
        <div class="metrics">${S.metrics.map(([k2, v]) => `<div><span>${k2}</span><b>${esc(v)}</b></div>`).join("")}</div></div>
        ${opts.length ? `<div class="row" style="margin-top:10px"><select class="input" id="att">${opts.map(t => `<option value="${t.id}">${patient(t.patient).name} · ${t.id}</option>`).join("")}</select><button class="btn" id="attb">Attach as field</button></div>` : ""}
        <button class="btn sm" id="back2" style="margin-top:8px">↺ Back to live stream</button>`;
      $("#back2").onclick = () => $("#conn").click();
      const ab = $("#attb"); if (ab) ab.onclick = () => {
        const tid = $("#att").value; captures.push({ id: Date.now(), testId: tid, protocol: proto, dataUrl: lastCap.dataUrl, at: now() });
        captures = captures.slice(-8); saveCaps(); delete analysis[tid];
        audit("Attached capture", tid); toast(`Attached to ${tid}. It shows as the last field.`);
      };
      audit("Analysed image", `${origin} · ${proto} · ${S.dx}`);
    }
    $("#cap").onclick = async () => {
      try {
        const r = await fetch(`${base()}/capture?t=${Date.now()}`, { cache: "no-store" });
        if (!r.ok) throw new Error(r.status);
        const bmp = await createImageBitmap(await r.blob());
        analyseImage(bmp, "live capture");
      } catch (e) { toast("Capture failed. Is the camera connected?"); }
    };
    $("#up").onchange = e => {
      const f = e.target.files[0]; if (!f) return;
      const i = new Image(); i.onload = () => analyseImage(i, "uploaded image"); i.src = URL.createObjectURL(f);
    };
    $("#run").onclick = async () => {
      $("#run").disabled = true;
      for (let s = 1; s <= 4; s++) {
        for (let i = 0; i < 5; i++) {
          $$("#pipe .st").forEach((el, j) => { el.classList.toggle("on", j === i); el.classList.toggle("done", j < i); });
          $("#tray").textContent = `Slide S${s} of 4 · ${["streaming", "locating monolayer ROI", "moving XY stage", "sweeping Z for best focus", "capturing 24 fields at 100× (oil)"][i]}…`;
          await new Promise(r => setTimeout(r, 450));
        }
      }
      $$("#pipe .st").forEach(el => { el.classList.remove("on"); el.classList.add("done"); });
      $("#tray").textContent = "Tray complete · 4 slides · results synced to worklist"; $("#run").disabled = false;
      audit("Tray run", "OC-01 · 4 slides");
    };
    if (!https && state.camUrl) { /* don't auto-connect: avoids long hangs when the cam is off */ }
  }

  function viewAudit() {
    shell(`<h1>Audit log</h1><p class="sub">Every sign-in, view, confirmation and signature, kept for medico-legal records (stored on this device for the demo).</p>
      <div class="card" style="padding:0;overflow:auto"><table class="table"><thead><tr><th>Time</th><th>User</th><th>Action</th><th>Detail</th></tr></thead><tbody>
      ${state.audit.map(a => `<tr><td class="mono small">${new Date(a.at).toLocaleString("en-IN")}</td><td>${esc(a.user)}</td><td>${esc(a.action)}</td><td class="small muted">${esc(a.detail)}</td></tr>`).join("") || `<tr><td colspan="4" class="muted">No entries.</td></tr>`}
      </tbody></table></div>
      <button class="btn sm" id="reset" style="margin-top:14px">Reset demo data</button>`, "#/audit");
    $("#reset").onclick = () => { if (confirm("Reset all demo results, signatures and captures?")) { const s = state.session; localStorage.removeItem(KEY); localStorage.removeItem(CAPKEY); localStorage.setItem(KEY, JSON.stringify({ session: s })); location.reload(); } };
  }

  function viewAbout() {
    const libN = Object.values(LIB).reduce((s, a) => s + a.length, 0);
    shell(`<h1>About this demo</h1><p class="sub">Project Oculus · Genesis Reloaded 2026 · final round prototype</p>
      <div class="card"><h2>What you are looking at</h2>
      <p>The hospital staff app from our deck: sign in, find a patient, review AI-flagged slides, confirm or reject, then sign and release a report. The 3D-printed unit streams from an ESP32-CAM; the <a href="#/live">Live unit</a> page shows that stream and runs the same analysis on a captured frame.</p>
      <p>The analysis is a <b>classical vision pipeline running in your browser</b>: stain-colour thresholding, connected components and shape features (area, fill ratio, elongation), mapped to findings through a look-up table. It stands in for the trained models we will build next. It is a demonstrator, not a diagnostic device.</p>
      <p>Because the prototype has no objective lenses yet, the worklist slides use <b>${libN ? `${libN} openly licensed micrographs from Wikimedia Commons` : "procedurally generated fields"}</b>${libN ? ", each credited under the image, with a pre-recorded reference analysis showing how results will be presented" : ""}. Captures from the camera and uploaded images are analysed live in the browser.</p>
      <p class="small muted">All patients are fictional.</p></div>`, "#/about");
  }

  /* ---------------- router ---------------- */
  function route() {
    const h = location.hash || "#/home";
    if (!state.session) { if (h !== "#/login") location.hash = "#/login"; return viewLogin(); }
    const [, a, b] = h.split("/");
    window.scrollTo(0, 0);
    if (a === "login") return (location.hash = "#/home");
    if (a === "patient") return viewPatient(b);
    if (a === "test") return viewTest(b);
    if (a === "report") return viewReport(b);
    if (a === "live") return viewLive();
    if (a === "audit") return viewAudit();
    if (a === "about") return viewAbout();
    return viewHome();
  }
  window.addEventListener("hashchange", route);
  // wait for the manifest (or its absence) so the first view picks library images
  libReady.finally(route);
})();
