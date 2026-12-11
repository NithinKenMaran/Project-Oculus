/* Procedural "micrographs". Used when no library image is available for a case,
   so the demo always works offline. Each (protocol, seed, field) is deterministic. */
(function () {
  const S = 800; // canvas size in px

  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const rgb = (r, g, b, a = 1) => `rgba(${r | 0},${g | 0},${b | 0},${a})`;

  function shuffled(n, seed) {
    const r = rng(seed), a = [...Array(n).keys()];
    for (let i = n - 1; i > 0; i--) { const j = (r() * (i + 1)) | 0; [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }

  // Poisson-ish placement of discs without heavy overlap
  function scatter(R, count, rad, minGap, pad = 0) {
    const pts = [];
    let tries = 0;
    while (pts.length < count && tries < count * 60) {
      tries++;
      const x = pad + R() * (S - 2 * pad), y = pad + R() * (S - 2 * pad);
      if (pts.every(p => (p.x - x) ** 2 + (p.y - y) ** 2 > (rad * minGap) ** 2)) pts.push({ x, y });
    }
    return pts;
  }

  function vignette(ctx) {
    // eyepiece field stop
    const g = ctx.createRadialGradient(S / 2, S / 2, S * 0.40, S / 2, S / 2, S * 0.5);
    g.addColorStop(0, "rgba(0,0,0,0)"); g.addColorStop(1, "rgba(0,0,0,0.35)");
    ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
    ctx.save(); ctx.globalCompositeOperation = "destination-in"; ctx.fillStyle = "#000";
    ctx.beginPath(); ctx.arc(S / 2, S / 2, S * 0.485, 0, Math.PI * 2); ctx.fill(); ctx.restore();
    ctx.save(); ctx.globalCompositeOperation = "destination-over"; ctx.fillStyle = "#000"; ctx.fillRect(0, 0, S, S); ctx.restore();
  }

  function noise(ctx, R, amt) {
    const im = ctx.getImageData(0, 0, S, S), d = im.data;
    for (let i = 0; i < d.length; i += 4) {
      const n = (R() - 0.5) * amt;
      d[i] += n; d[i + 1] += n; d[i + 2] += n;
    }
    ctx.putImageData(im, 0, 0);
  }

  function rbc(ctx, x, y, r, pale = 0) {
    const g = ctx.createRadialGradient(x, y, r * 0.1, x, y, r);
    g.addColorStop(0, rgb(242 - pale * 6, 196 + pale * 10, 200 + pale * 8));
    g.addColorStop(0.45, rgb(236, 168, 176));
    g.addColorStop(0.85, rgb(222, 122, 138));
    g.addColorStop(1, rgb(214, 110, 128, 0.9));
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }

  function ring(ctx, x, y, r) {
    ctx.strokeStyle = rgb(92, 38, 132); ctx.lineWidth = 3.2;
    ctx.beginPath(); ctx.arc(x, y, r, 0.4, Math.PI * 2 - 0.2); ctx.stroke();
    ctx.fillStyle = rgb(70, 18, 110); ctx.beginPath(); ctx.arc(x + r * 0.95, y - r * 0.3, 3.6, 0, Math.PI * 2); ctx.fill();
  }

  function troph(ctx, R, x, y, r) {
    ctx.fillStyle = rgb(96, 42, 138);
    for (let k = 0; k < 6; k++) {
      const a = R() * Math.PI * 2, d = R() * r * 0.55;
      ctx.beginPath(); ctx.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, r * (0.28 + R() * 0.2), 0, Math.PI * 2); ctx.fill();
    }
    ctx.fillStyle = rgb(150, 110, 60); // haemozoin pigment
    ctx.beginPath(); ctx.arc(x + 2, y + 1, 2, 0, Math.PI * 2); ctx.fill();
  }

  function schuffner(ctx, R, x, y, r) {
    ctx.fillStyle = rgb(206, 92, 120, 0.8);
    for (let k = 0; k < 22; k++) {
      const a = R() * Math.PI * 2, d = Math.sqrt(R()) * r * 0.9;
      ctx.beginPath(); ctx.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, 1.1, 0, Math.PI * 2); ctx.fill();
    }
  }

  function wbc(ctx, R, x, y, kind) {
    const cr = kind === "lymph" ? 30 : 42;
    ctx.fillStyle = kind === "eos" ? rgb(236, 190, 170) : rgb(222, 208, 230);
    ctx.beginPath(); ctx.arc(x, y, cr, 0, Math.PI * 2); ctx.fill();
    if (kind === "eos") {
      ctx.fillStyle = rgb(226, 120, 80, 0.85);
      for (let k = 0; k < 70; k++) { const a = R() * 6.28, d = Math.sqrt(R()) * cr * 0.9; ctx.beginPath(); ctx.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, 2.2, 0, 6.28); ctx.fill(); }
    }
    ctx.fillStyle = rgb(84, 36, 122); ctx.strokeStyle = rgb(84, 36, 122);
    if (kind === "neut" || kind === "eos") {
      const lobes = kind === "eos" ? 2 : 3 + ((R() * 2) | 0);
      const a0 = R() * 6.28; let px = null, py = null;
      for (let k = 0; k < lobes; k++) {
        const a = a0 + k * (Math.PI * 1.3 / lobes), lx = x + Math.cos(a) * 18, ly = y + Math.sin(a) * 18;
        ctx.beginPath(); ctx.arc(lx, ly, 10.5, 0, 6.28); ctx.fill();
        if (px !== null) { ctx.lineWidth = 4; ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(lx, ly); ctx.stroke(); }
        px = lx; py = ly;
      }
    } else if (kind === "lymph") {
      ctx.beginPath(); ctx.arc(x + 2, y, 25, 0, 6.28); ctx.fill();
    } else { // mono: kidney nucleus
      const a = R() * 3;
      ctx.beginPath(); ctx.ellipse(x, y, 30, 20, a, 0, 6.28); ctx.fill();
      ctx.fillStyle = rgb(222, 208, 230); ctx.beginPath(); ctx.arc(x + Math.cos(a + 1.57) * 22, y + Math.sin(a + 1.57) * 22, 7, 0, 6.28); ctx.fill();
    }
  }

  function bloodField(ctx, R, opt) {
    ctx.fillStyle = rgb(246, 238, 234); ctx.fillRect(0, 0, S, S);
    const r = 25;
    const pts = scatter(R, 150, r, 1.85, 10);
    const nInf = opt.infected || 0;
    const infIdx = new Set(shuffled(pts.length, (R() * 1e9) | 0).slice(0, nInf));
    // WBCs replace a few RBC slots
    const wbcs = [];
    (opt.wbc || []).forEach(kind => {
      const k = pts.findIndex(p => (p.x - S / 2) ** 2 + (p.y - S / 2) ** 2 < (S * 0.36) ** 2 && wbcs.every(w => (w.x - p.x) ** 2 + (w.y - p.y) ** 2 > 120 ** 2));
      if (k >= 0) wbcs.push({ ...pts.splice(k, 1)[0], kind });
    });
    pts.forEach((p, i) => {
      const inf = infIdx.has(i);
      const rr = inf && opt.species === "vivax" ? r * 1.22 : r * (0.92 + R() * 0.14);
      rbc(ctx, p.x, p.y, rr, inf ? 1 : 0);
      if (inf) {
        if (opt.species === "vivax") schuffner(ctx, R, p.x, p.y, rr);
        if (R() < 0.6) ring(ctx, p.x - 3, p.y + 2, rr * 0.36); else troph(ctx, R, p.x, p.y, rr * 0.42);
      }
    });
    wbcs.forEach(w => wbc(ctx, R, w.x, w.y, w.kind));
    // platelets
    ctx.fillStyle = rgb(130, 80, 160, 0.9);
    const np = opt.platelets ?? 6;
    let placed = 0, guard = 0;
    while (placed < np && guard++ < 400) {
      const x = 40 + R() * (S - 80), y = 40 + R() * (S - 80);
      if (pts.some(p => (p.x - x) ** 2 + (p.y - y) ** 2 < (r + 9) ** 2) || wbcs.some(w => (w.x - x) ** 2 + (w.y - y) ** 2 < 52 ** 2)) continue;
      placed++;
      for (let j = 0; j < 3; j++) { ctx.beginPath(); ctx.arc(x + R() * 6, y + R() * 6, 1.8, 0, 6.28); ctx.fill(); }
    }
    noise(ctx, R, 7);
  }

  function rod(ctx, R, x, y, len, ang, col) {
    ctx.strokeStyle = col; ctx.lineWidth = 3.4; ctx.lineCap = "round";
    const bend = (R() - 0.5) * 0.5;
    ctx.beginPath(); ctx.moveTo(x, y);
    const mx = x + Math.cos(ang) * len / 2 + Math.cos(ang + 1.57) * bend * len * 0.3;
    const my = y + Math.sin(ang) * len / 2 + Math.sin(ang + 1.57) * bend * len * 0.3;
    ctx.quadraticCurveTo(mx, my, x + Math.cos(ang) * len, y + Math.sin(ang) * len); ctx.stroke();
  }

  function afbField(ctx, R, opt) {
    ctx.fillStyle = rgb(206, 220, 238); ctx.fillRect(0, 0, S, S);
    // counter-stained debris / pus cells / epithelial
    for (let k = 0; k < 70; k++) {
      const x = R() * S, y = R() * S, rr = 8 + R() * 30;
      ctx.fillStyle = rgb(90 + R() * 40, 130 + R() * 40, 200 + R() * 30, 0.25 + R() * 0.35);
      ctx.beginPath(); ctx.ellipse(x, y, rr, rr * (0.6 + R() * 0.4), R() * 3, 0, 6.28); ctx.fill();
      if (R() < 0.5) { ctx.fillStyle = rgb(60, 90, 170, 0.55); ctx.beginPath(); ctx.arc(x, y, rr * 0.3, 0, 6.28); ctx.fill(); }
    }
    const n = opt.bacilli || 0;
    for (let k = 0; k < n; k++) {
      const x = 80 + R() * (S - 160), y = 80 + R() * (S - 160);
      const col = rgb(205 + R() * 30, 30 + R() * 25, 70 + R() * 30);
      if (R() < 0.15) { // small clump / cord
        for (let j = 0; j < 4; j++) rod(ctx, R, x + R() * 10, y + R() * 10, 14 + R() * 6, R() * 6.28, col);
        k += 3;
      } else rod(ctx, R, x, y, 13 + R() * 9, R() * 6.28, col);
    }
    noise(ctx, R, 8);
  }

  function fungiField(ctx, R, opt) {
    ctx.fillStyle = rgb(236, 240, 247); ctx.fillRect(0, 0, S, S);
    for (let k = 0; k < 25; k++) { // keratin debris
      ctx.fillStyle = rgb(200, 210, 228, 0.5); ctx.beginPath();
      ctx.ellipse(R() * S, R() * S, 20 + R() * 40, 10 + R() * 20, R() * 3, 0, 6.28); ctx.fill();
    }
    const hyCol = rgb(58, 82, 176), septCol = rgb(30, 45, 120);
    function hypha(x, y, ang, len, depth) {
      const steps = Math.max(3, (len / 18) | 0);
      ctx.lineCap = "round";
      let cx = x, cy = y;
      for (let i = 0; i < steps; i++) {
        ang += (R() - 0.5) * 0.18;
        const nx = cx + Math.cos(ang) * 18, ny = cy + Math.sin(ang) * 18;
        ctx.strokeStyle = hyCol; ctx.lineWidth = 7; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(nx, ny); ctx.stroke();
        if (i % 3 === 2) { // septum
          ctx.strokeStyle = septCol; ctx.lineWidth = 1.6; ctx.beginPath();
          ctx.moveTo(nx + Math.cos(ang + 1.57) * 4, ny + Math.sin(ang + 1.57) * 4);
          ctx.lineTo(nx - Math.cos(ang + 1.57) * 4, ny - Math.sin(ang + 1.57) * 4); ctx.stroke();
        }
        if (depth < 3 && R() < 0.12) hypha(nx, ny, ang + (R() < 0.5 ? 0.75 : -0.75), len * 0.55, depth + 1); // acute-angle dichotomous branch
        cx = nx; cy = ny;
      }
      return { x: cx, y: cy, ang };
    }
    const nh = opt.hyphae || 0;
    const ends = [];
    for (let k = 0; k < nh; k++) ends.push(hypha(120 + R() * 560, 120 + R() * 560, R() * 6.28, 180 + R() * 220, 0));
    // conidial heads (Aspergillus): vesicle + columnar chain of conidia
    const heads = opt.heads || 0;
    const conCol = opt.species === "niger" ? rgb(40, 30, 28) : rgb(70, 140, 120);
    for (let hd = 0; hd < heads; hd++) {
      // conidiophore: a stalk ending in a vesicle, placed well inside the field
      const sx = 220 + R() * 360, sy = 220 + R() * 360, ang = R() * 6.28;
      ctx.strokeStyle = hyCol; ctx.lineWidth = 6; ctx.beginPath(); ctx.moveTo(sx, sy);
      const e = { x: sx + Math.cos(ang) * 70, y: sy + Math.sin(ang) * 70, ang };
      ctx.lineTo(e.x, e.y); ctx.stroke();
      const vx = e.x + Math.cos(e.ang) * 10, vy = e.y + Math.sin(e.ang) * 10;
      ctx.fillStyle = rgb(70, 92, 180); ctx.beginPath(); ctx.arc(vx, vy, 13, 0, 6.28); ctx.fill();
      const spread = opt.species === "niger" ? 3.2 : 1.3;  // fumigatus = columnar, niger = radiate
      for (let c = 0; c < 18; c++) {
        const a = e.ang + (R() - 0.5) * spread;
        for (let j = 0; j < 4; j++) {
          ctx.fillStyle = conCol; ctx.beginPath();
          ctx.arc(vx + Math.cos(a) * (16 + j * 6), vy + Math.sin(a) * (16 + j * 6), 2.8, 0, 6.28); ctx.fill();
        }
      }
    }
    noise(ctx, R, 6);
  }

  /** Make a field image. protocol: "malaria"|"blood"|"afb"|"fungi". Returns HTMLCanvasElement (800x800). */
  function field(protocol, seed, index, test) {
    const c = document.createElement("canvas"); c.width = c.height = S;
    const ctx = c.getContext("2d");
    const R = rng(seed * 1000 + index * 7919 + 1);
    const exp = (test && test.expect) || {};
    const n = (test && test.fields) || 24;
    if (protocol === "malaria") {
      const posSet = new Set(shuffled(n, seed).slice(0, exp.infectedFields ?? 9));
      const infected = posSet.has(index) ? 3 + ((R() * 4) | 0) : 0;
      const wbcPool = ["neut", "neut", "lymph", "neut", "mono", "lymph", "neut", "neut", "lymph", "neut"];
      const wbcs = R() < 0.55 ? [wbcPool[(index + seed) % wbcPool.length]] : [];
      bloodField(ctx, R, { infected, species: exp.species || "vivax", wbc: wbcs, platelets: 5 + ((R() * 3) | 0) });
    } else if (protocol === "blood") {
      const wbcPool = ["neut", "lymph", "neut", "neut", "mono", "lymph", "neut", "eos", "neut", "lymph"];
      bloodField(ctx, R, { infected: 0, wbc: [wbcPool[(index * 3 + seed) % wbcPool.length], ...(R() < 0.5 ? [wbcPool[(index + 5) % wbcPool.length]] : [])], platelets: 13 + ((R() * 6) | 0) });
    } else if (protocol === "afb") {
      const g = exp.grade || "2+";
      const per = g === "3+" ? 14 + R() * 10 : g === "2+" ? 2 + R() * 7 : g === "1+" ? (R() < 0.4 ? 1 : 0) : 0;
      afbField(ctx, R, { bacilli: Math.round(per) });
    } else if (protocol === "fungi") {
      fungiField(ctx, R, { hyphae: 2 + ((R() * 3) | 0), heads: index % 2 === 0 ? 1 + ((R() * 2) | 0) : 0, species: exp.species || "fumigatus" });
    } else {
      ctx.fillStyle = "#eee"; ctx.fillRect(0, 0, S, S);
    }
    vignette(ctx);
    return c;
  }

  OC.synth = { field, size: S };
})();
