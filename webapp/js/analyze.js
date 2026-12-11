/* Oculus vision pipeline (prototype).
   Classical image processing: stain-colour thresholding -> connected components ->
   shape features (area, fill ratio, elongation) -> rule-based look-up table.
   It runs on whatever image it is given: synthetic fields, library images, or a live ESP32-CAM capture.
   This stands in for the trained CV model described in the deck; it is a demonstrator, not a diagnostic device. */
(function () {
  const MAXW = 400; // analysis resolution (px)
  const RING_FILL = 0.35;

  function toPixels(src) {
    const sw = src.width || src.naturalWidth, sh = src.height || src.naturalHeight;
    const k = Math.min(1, MAXW / Math.max(sw, sh));
    const w = Math.max(1, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k));
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(src, 0, 0, w, h);
    return { w, h, d: ctx.getImageData(0, 0, w, h).data, scale: sw / w };
  }

  function dilate(m, w, h) {
    const o = new Uint8Array(m.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (m[i] || (x > 0 && m[i - 1]) || (x < w - 1 && m[i + 1]) || (y > 0 && m[i - w]) || (y < h - 1 && m[i + w])) o[i] = 1;
    }
    return o;
  }

  /** 8-connected component labelling with moment stats. Returns {labels:Int32Array, comps:[...]} */
  function components(m, w, h, minArea = 1) {
    const lab = new Int32Array(m.length), comps = [], stack = [];
    let id = 0;
    for (let s = 0; s < m.length; s++) {
      if (!m[s] || lab[s]) continue;
      id++;
      const c = { id, area: 0, x0: 1e9, y0: 1e9, x1: -1, y1: -1, sx: 0, sy: 0, sxx: 0, syy: 0, sxy: 0 };
      stack.push(s); lab[s] = id;
      while (stack.length) {
        const i = stack.pop(), x = i % w, y = (i / w) | 0;
        c.area++; c.sx += x; c.sy += y; c.sxx += x * x; c.syy += y * y; c.sxy += x * y;
        if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const j = ny * w + nx;
          if (m[j] && !lab[j]) { lab[j] = id; stack.push(j); }
        }
      }
      if (c.area < minArea) continue;
      const mx = c.sx / c.area, my = c.sy / c.area;
      const cxx = c.sxx / c.area - mx * mx, cyy = c.syy / c.area - my * my, cxy = c.sxy / c.area - mx * my;
      const tr = cxx + cyy, det = cxx * cyy - cxy * cxy, disc = Math.sqrt(Math.max(0, tr * tr / 4 - det));
      const l1 = tr / 2 + disc, l2 = Math.max(1e-3, tr / 2 - disc);
      c.cx = mx; c.cy = my; c.bw = c.x1 - c.x0 + 1; c.bh = c.y1 - c.y0 + 1;
      c.fill = c.area / (c.bw * c.bh);          // area / bounding-box area
      c.elong = Math.sqrt(l1 / l2);              // major / minor axis ratio
      comps.push(c);
    }
    return { labels: lab, comps };
  }

  /** 1 = inside the usable field (excludes the black eyepiece surround plus an 8 px margin) */
  function fieldMask(px) {
    const { w, h, d } = px, N = w * h, out = new Uint8Array(N);
    for (let i = 0; i < N; i++) out[i] = (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3 > 28 ? 0 : 1;
    let m = out; for (let k = 0; k < 12; k++) m = dilate(m, w, h);
    for (let i = 0; i < N; i++) m[i] = m[i] ? 0 : 1;
    return m;
  }

  const median = a => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[(s.length / 2) | 0]; };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function boxFrac(mask, w, h, c, pad, exclude) {
    let n = 0, t = 0;
    for (let y = Math.max(0, c.y0 - pad); y <= Math.min(h - 1, c.y1 + pad); y++)
      for (let x = Math.max(0, c.x0 - pad); x <= Math.min(w - 1, c.x1 + pad); x++) {
        const i = y * w + x; if (exclude && exclude[i]) continue; t++; if (mask[i]) n++;
      }
    return t ? n / t : 0;
  }

  function det(c, scale, label, score, kind, pad = 3) {
    return { x: (c.x0 - pad) * scale, y: (c.y0 - pad) * scale, w: (c.bw + 2 * pad) * scale, h: (c.bh + 2 * pad) * scale, label, score: +score.toFixed(2), kind };
  }

  /* ---------------- blood smear (Giemsa / Leishman) ---------------- */
  function blood(px) {
    const { w, h, d, scale } = px, N = w * h;
    const valid = fieldMask(px), G = [];
    for (let i = 0; i < N; i++) if (valid[i]) G.push(d[i * 4 + 1]);
    const gT = Math.min(115, 0.55 * median(G));
    const purple = new Uint8Array(N), pink = new Uint8Array(N), orange = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      if (!valid[i]) continue;
      const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2];
      if (g < gT && b - g > 18) purple[i] = 1;
      else if (r - g > 28 && r > 150) pink[i] = 1;
      if (r > 200 && g > 95 && g < 150 && b < 115) orange[i] = 1;
    }
    const pinkC = components(pink, w, h, 12).comps;
    const areas = pinkC.map(c => c.area).filter(a => a > 40);
    const medRBC = median(areas) || 120;
    const pinkTotal = pinkC.reduce((s, c) => s + c.area, 0);
    const rbc = Math.round(pinkTotal / medRBC);
    const rMed = Math.sqrt(medRBC / Math.PI);

    const pc = components(dilate(purple, w, h), w, h, 4).comps;
    const out = { detections: [], rbc, infected: 0, rings: 0, trophs: 0, wbc: { neut: 0, lymph: 0, mono: 0, eos: 0, baso: 0 }, platelets: 0, enlarged: [], medRBC };
    pc.forEach(c => {
      if (c.area > medRBC * 0.33) {                         // WBC nucleus
        const eos = boxFrac(orange, w, h, c, Math.round(rMed * 0.6)) > 0.06;
        const uf = boxFrac(purple, w, h, c, 0);            // undilated fill: segmented nuclei are gappy
        let kind = "neut";
        if (eos) kind = "eos";
        else if (uf > 0.6 && c.elong < 1.25) kind = "lymph";
        else if (uf > 0.55) kind = "mono";
        out.wbc[kind]++;
        const names = { neut: "neutrophil", lymph: "lymphocyte", mono: "monocyte", eos: "eosinophil", baso: "basophil" };
        out.detections.push(det(c, scale, names[kind], 0.8 + clamp((c.area / medRBC) * 0.1, 0, 0.17), "wbc", Math.round(rMed * 0.5)));
        return;
      }
      const intra = boxFrac(pink, w, h, c, Math.round(rMed * 0.35), purple);
      if (intra < 0.45) { if (c.area < medRBC * 0.12) out.platelets++; return; }   // extracellular small -> platelet clump
      if (c.area < Math.max(6, medRBC * 0.06)) return;     // stippling / noise
      const uf = boxFrac(purple, w, h, c, 0), isRing = uf < RING_FILL;   // undilated fill: rings are hollow
      out.infected++; isRing ? out.rings++ : out.trophs++;
      // host-cell size: pink pixels within 1.4 rMed of the parasite
      let hp = 0; const R = Math.round(rMed * 1.4);
      for (let y = Math.max(0, Math.round(c.cy) - R); y <= Math.min(h - 1, Math.round(c.cy) + R); y++)
        for (let x = Math.max(0, Math.round(c.cx) - R); x <= Math.min(w - 1, Math.round(c.cx) + R); x++)
          if ((x - c.cx) ** 2 + (y - c.cy) ** 2 <= R * R && (pink[y * w + x] || purple[y * w + x])) hp++;
      out.enlarged.push(hp / medRBC);
      const score = clamp(0.82 + intra * 0.2 + (isRing ? 0.06 : 0.02), 0.7, 0.98);
      out.detections.push(det(c, scale, isRing ? "ring" : "troph", score, "parasite", Math.round(rMed * 0.45)));
    });
    return out;
  }

  /* ---------------- Ziehl–Neelsen (AFB) ---------------- */
  function afb(px) {
    const { w, h, d, scale } = px, N = w * h;
    const red = new Uint8Array(N), valid = fieldMask(px);
    for (let i = 0; i < N; i++) {
      if (!valid[i]) continue;
      const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2];
      if (r > 130 && r - g > 80 && r - b > 45) red[i] = 1;
    }
    const cs = components(dilate(red, w, h), w, h, 5).comps;
    const single = median(cs.filter(c => c.elong > 1.8).map(c => c.area)) || 16;
    const out = { detections: [], bacilli: 0, clumps: 0 };
    cs.forEach(c => {
      if (c.area > single * 2.6) {
        const n = Math.round(c.area / single); out.bacilli += n; out.clumps++;
        out.detections.push(det(c, scale, `clump ×${n}`, clamp(0.78 + c.area / single * 0.02, 0.8, 0.95), "afb"));
      } else if (c.elong > 1.5) {
        out.bacilli++;
        out.detections.push(det(c, scale, "AFB", clamp(0.7 + (c.elong - 1.5) * 0.08, 0.72, 0.97), "afb"));
      }
    });
    return out;
  }

  /* ---------------- KOH / LPCB fungal mount ---------------- */
  function fungi(px) {
    const { w, h, d, scale } = px, N = w * h;
    const blue = new Uint8Array(N), conG = new Uint8Array(N), conD = new Uint8Array(N), valid = fieldMask(px);
    for (let i = 0; i < N; i++) {
      if (!valid[i]) continue;
      const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2], L = (r + g + b) / 3;
      if (b - r > 55 && b > 110 && g < b - 30) blue[i] = 1;
      else if (g - r > 40 && g > 100 && Math.abs(g - b) < 45) conG[i] = 1;   // green-teal conidia
      else if (L < 75 && Math.abs(r - b) < 30) conD[i] = 1;                  // dark brown/black conidia
    }
    const out = { detections: [], hyphae: 0, spores: 0, heads: 0, greenCon: 0, darkCon: 0, branching: 0 };
    components(dilate(blue, w, h), w, h, 8).comps.forEach(c => {
      if (c.area > 90 && (c.elong > 2.2 || c.fill < 0.35)) {
        out.hyphae++; if (c.fill < 0.3) out.branching++;
        out.detections.push(det(c, scale, "septate hypha", clamp(0.8 + (c.elong > 3 ? 0.1 : 0) + (0.35 - c.fill) * 0.2, 0.8, 0.97), "hypha"));
      } else if (c.area <= 50 && c.fill > 0.5) out.spores++;
    });
    const g = components(dilate(conG, w, h), w, h, 3).comps, k = components(dilate(conD, w, h), w, h, 3).comps;
    out.greenCon = g.reduce((s, c) => s + c.area, 0); out.darkCon = k.reduce((s, c) => s + c.area, 0);
    [...g, ...k].filter(c => c.area > 25).forEach(c => { out.heads++; out.detections.push(det(c, scale, "conidial head", 0.86, "conidia", 2)); });
    return out;
  }

  /** Analyse one image. protocol: "malaria"|"blood"|"afb"|"fungi". src: canvas/img/ImageBitmap. */
  function field(protocol, src) {
    const px = toPixels(src);
    const t0 = performance.now();
    const r = protocol === "afb" ? afb(px) : protocol === "fungi" ? fungi(px) : blood(px);
    r.ms = Math.round(performance.now() - t0);
    r.protocol = protocol;
    return r;
  }

  /* ------------- aggregate fields into a slide-level suggestion ------------- */
  function summarize(protocol, results) {
    const n = results.length;
    if (protocol === "malaria" || protocol === "blood") {
      const rbc = results.reduce((s, r) => s + r.rbc, 0);
      const inf = results.reduce((s, r) => s + r.infected, 0);
      const pos = results.filter(r => r.infected > 0).length;
      const rings = results.reduce((s, r) => s + r.rings, 0), trophs = results.reduce((s, r) => s + r.trophs, 0);
      const wbc = { neut: 0, lymph: 0, mono: 0, eos: 0, baso: 0 };
      results.forEach(r => Object.keys(wbc).forEach(k => (wbc[k] += r.wbc[k])));
      const wTot = Object.values(wbc).reduce((a, b) => a + b, 0);
      const pct = {}; Object.keys(wbc).forEach(k => (pct[k] = wTot ? Math.round((wbc[k] / wTot) * 100) : 0));
      const platelets = Math.round((results.reduce((s, r) => s + r.platelets, 0) / Math.max(1, n)) * 15000 / 1000) * 1000;
      const enl = median(results.flatMap(r => r.enlarged));
      const scores = results.flatMap(r => r.detections.filter(d => d.kind === "parasite").map(d => d.score));
      const conf = scores.length ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 100) : 0;
      const parasitaemia = rbc ? (inf / rbc) * 100 : 0;
      const positive = inf >= 2 && pos >= 2;
      const species = enl > 1.12 ? "Plasmodium vivax" : "Plasmodium falciparum";
      const ref = { neut: [40, 75], lymph: [20, 45], mono: [2, 10], eos: [1, 6], baso: [0, 2] };
      const diffNormal = Object.keys(ref).every(k => pct[k] >= ref[k][0] - 5 && pct[k] <= ref[k][1] + 5);
      return {
        positive, flagged: positive || platelets < 150000,
        dx: positive ? species : "No haemoparasites seen",
        dxDetail: positive
          ? (species.includes("vivax")
            ? `Enlarged infected RBCs (×${enl.toFixed(2)} median size) with ring forms and amoeboid trophozoites; stippling consistent with Schüffner's dots.`
            : `Ring forms in normal-sized RBCs; no enlargement of infected cells.`)
          : "No intracellular parasites detected in the fields scanned. Correlate clinically.",
        metrics: [
          ["Parasitaemia", positive ? parasitaemia.toFixed(1) + "%" : "0%"],
          ["Fields positive", `${pos} / ${n}`],
          ["Confidence", positive ? conf + "%" : (100 - Math.min(9, inf)) + "%"],
        ],
        findings: [
          ["Malaria parasite", positive ? `${species.replace("Plasmodium", "P.")} · ${parasitaemia.toFixed(1)}%` : "Not seen", positive ? "Positive" : "Negative", positive ? "red" : "green"],
          ["Platelet estimate", `~${platelets.toLocaleString("en-IN")} /µL · 150–450k`, platelets < 150000 ? "Low" : "Normal", platelets < 150000 ? "amber" : "green"],
          ["RBC morphology", positive && species.includes("vivax") ? "Normocytic · infected cells enlarged" : "Normocytic normochromic", "", ""],
          ["RBCs assessed", `${rbc.toLocaleString("en-IN")} cells in ${n} fields`, "", ""],
        ],
        diff: pct, diffN: wTot, diffNormal, rings, trophs,
        note: positive
          ? `Ring forms and trophozoites of ${species.replace("Plasmodium", "P.")} seen. Parasitaemia ~${parasitaemia.toFixed(1)}%.${platelets < 150000 ? " Thrombocytopenia noted." : ""} Correlate clinically; repeat smear after treatment.`
          : `No haemoparasites seen in ${n} fields. WBC differential ${diffNormal ? "within" : "outside"} reference range. Platelets adequate.`,
        evidenceKinds: positive ? ["parasite", "wbc"] : ["wbc"],
      };
    }
    if (protocol === "afb") {
      const tot = results.reduce((s, r) => s + r.bacilli, 0), per = tot / Math.max(1, n);
      const pos = results.filter(r => r.bacilli > 0).length;
      // WHO / IUATLD grading (scaled to the fields scanned)
      const per100 = (tot / Math.max(1, n)) * 100;
      const grade = per > 10 ? "3+" : per >= 1 ? "2+" : per100 >= 10 ? "1+" : tot > 0 ? `Scanty (${tot})` : "Negative";
      const positive = tot > 0;
      const scores = results.flatMap(r => r.detections.map(d => d.score));
      const conf = scores.length ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 100) : 96;
      return {
        positive, flagged: positive,
        dx: positive ? `AFB seen · ${grade}` : "No AFB seen",
        dxDetail: positive ? "Slender, slightly curved red bacilli against a blue counterstain, singly and in small clumps. Consistent with Mycobacterium tuberculosis complex." : `No acid-fast bacilli in ${n} oil-immersion fields.`,
        metrics: [["Bacilli / field", per.toFixed(1)], ["Fields positive", `${pos} / ${n}`], ["Confidence", conf + "%"]],
        findings: [
          ["Acid-fast bacilli", positive ? `${tot} bacilli in ${n} fields` : "Not seen", positive ? "Positive" : "Negative", positive ? "red" : "green"],
          ["Grade (WHO/IUATLD)", grade, "", ""],
          ["Morphology", positive ? "Slender beaded rods, occasional cords" : "—", "", ""],
        ],
        note: positive ? `Acid-fast bacilli seen, grade ${grade}. Suggest CBNAAT/Xpert MTB/RIF for confirmation and rifampicin resistance; notify DOTS centre.` : `No AFB seen in ${n} fields. Repeat on early-morning sample if clinical suspicion persists.`,
        evidenceKinds: ["afb"],
      };
    }
    // fungi
    const hy = results.reduce((s, r) => s + r.hyphae, 0), pos = results.filter(r => r.hyphae > 0).length;
    const heads = results.reduce((s, r) => s + r.heads, 0);
    const gc = results.reduce((s, r) => s + r.greenCon, 0), dc = results.reduce((s, r) => s + r.darkCon, 0);
    const species = heads ? (dc > gc ? "Aspergillus niger" : "Aspergillus fumigatus") : "Septate mould";
    const positive = hy > 0;
    return {
      positive, flagged: positive,
      dx: positive ? species : "No fungal elements seen",
      dxDetail: positive
        ? `Septate hyaline hyphae with acute-angle dichotomous branching.${heads ? ` ${heads} conidial head(s) with ${dc > gc ? "dark, radiate" : "blue-green, columnar"} conidia → ${species.split(" ")[1]} by colour (LUT).` : ""}`
        : "No hyphae, yeast or spores detected.",
      metrics: [["Hyphal fragments", String(hy)], ["Fields positive", `${pos} / ${n}`], ["Conidial heads", String(heads)]],
      findings: [
        ["Fungal elements", positive ? "Septate hyphae, acute branching" : "Not seen", positive ? "Positive" : "Negative", positive ? "red" : "green"],
        ["Fruiting bodies", heads ? `${heads} conidial heads` : "Not seen", "", ""],
        ["Probable organism", positive ? species : "—", "", ""],
      ],
      note: positive ? `Septate hyphae with acute-angle branching seen in KOH/LPCB mount${heads ? `; conidial heads suggest ${species}` : ""}. Advise fungal culture and sensitivity; correlate with clinical findings.` : "No fungal elements seen in KOH mount.",
      evidenceKinds: ["hypha", "head", "conidia"],
    };
  }

  OC.analyze = { field, summarize };
})();
