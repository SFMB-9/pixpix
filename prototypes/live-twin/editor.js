// editor.js — the atlas workshop, v4.
//
// Layout: [5x5 orientation matrix] [feature-picker head] [sprite panel]
//
// v4 changes:
//   - The dropdown is gone. The panel opens with a VISUAL BROWSER:
//     every sprite in the atlas rendered as a live thumbnail, grouped
//     by feature. Click a thumbnail to edit it; thumbnails repaint as
//     you paint.
//   - The matrix cell for your LIVE head pose is highlighted much more
//     prominently, with a "live" readout under the matrix.
//
// Everything else holds: matrix picks orientation, head picks feature,
// symmetry lock mirrors left -> right, "copy JSON" exports the atlas.

const Editor = (() => {
  const root = document.getElementById("editor");
  const S = Sprites.SPRITES;

  const CHARS = [".", "k", "w", "m", "n", "d", "h"];
  const SWATCH = {
    ".": "transparent", k: "#3b2f27", w: "#f5f5f5",
    m: "#4a1f23", n: "#c99f82", d: "#8f6f5a", h: "#5a4436",
  };
  const NAMES = { ".": "erase", k: "ink", w: "white", m: "mouth", n: "nose", d: "shade", h: "hair" };

  const YAWS = ["pl", "l", "f", "r", "pr"];
  const PITCHES = ["uu", "u", "m", "d", "dd"];
  const YAW_I = { pl: -2, l: -1, f: 0, r: 1, pr: 2 };
  const PITCH_I = { uu: -2, u: -1, m: 0, d: 1, dd: 2 };

  // ---- state ----
  let selYaw = "f";
  let selPitch = "m";
  const selBucket = () => `${selYaw}_${selPitch}`;
  let brush = "k";
  let painting = false;
  let leaves = [];
  let current = null;
  const thumbs = {}; // label -> { canvas, btn }

  // ---- leaf discovery ----
  function walk(node, path) {
    for (const [key, value] of Object.entries(node)) {
      if (Array.isArray(value)) {
        leaves.push({ label: [...path, key].join(" / "), container: node, key });
      } else {
        walk(value, [...path, key]);
      }
    }
  }

  const rows = () => current.container[current.key];
  const setRows = (r) => {
    current.container[current.key] = r;
    renderGrid();
    drawThumb(current.label);
  };
  function paintCell(ry, cx, ch) {
    const copy = rows().slice();
    copy[ry] = copy[ry].slice(0, cx) + ch + copy[ry].slice(cx + 1);
    current.container[current.key] = copy;
  }

  // ---- visual sprite browser ----
  const browser = document.createElement("div");
  browser.className = "ed-browser";

  function drawThumb(label) {
    const entry = thumbs[label];
    const leaf = leaves.find((l) => l.label === label);
    if (!entry || !leaf) return;
    const r = leaf.container[leaf.key];
    const w = r[0].length;
    const h = r.length;
    const scale = Math.max(2, Math.floor(30 / Math.max(w, h)));
    const cv = entry.canvas;
    cv.width = w * scale;
    cv.height = h * scale;
    const c = cv.getContext("2d");
    r.forEach((row, ry) => {
      [...row].forEach((ch, cx) => {
        if (ch === ".") return;
        c.fillStyle = SWATCH[ch] ?? "transparent";
        c.fillRect(cx * scale, ry * scale, scale, scale);
      });
    });
  }

  function buildBrowser() {
    browser.innerHTML = "";
    for (const key of Object.keys(thumbs)) delete thumbs[key];

    const groups = {};
    for (const leaf of leaves) {
      const g = leaf.label.split(" / ")[0];
      (groups[g] = groups[g] || []).push(leaf);
    }
    for (const [g, items] of Object.entries(groups)) {
      const section = document.createElement("div");
      section.className = "ed-bgroup";
      const head = document.createElement("span");
      head.className = "ed-bhead";
      head.textContent = g;
      const wrap = document.createElement("div");
      wrap.className = "ed-bthumbs";
      for (const leaf of items) {
        const btn = document.createElement("button");
        btn.className = "ed-thumb";
        btn.title = leaf.label;
        const cv = document.createElement("canvas");
        const cap = document.createElement("span");
        cap.textContent = leaf.label.slice(g.length + 3) || g;
        btn.append(cv, cap);
        btn.onclick = () => selectLeaf(leaf.label);
        wrap.appendChild(btn);
        thumbs[leaf.label] = { canvas: cv, btn };
        drawThumb(leaf.label);
      }
      section.append(head, wrap);
      browser.appendChild(section);
    }
    refreshBrowserSel();
  }

  function refreshBrowserSel() {
    for (const [label, t] of Object.entries(thumbs)) {
      t.btn.classList.toggle("sel", current && label === current.label);
    }
  }

  function rebuildLeaves(keepLabel) {
    leaves = [];
    walk(S, []);
    current = leaves.find((l) => l.label === keepLabel) || leaves[0];
    buildBrowser();
  }

  function selectLeaf(label) {
    const leaf = leaves.find((l) => l.label === label);
    if (!leaf) return;
    current = leaf;
    renderGrid();
    refreshBrowserSel();
  }

  // ---- placeholder head drawing ----
  function drawHeadIcon(c, s, yi, pi) {
    c.clearRect(0, 0, s, s);
    const cx = s / 2 + yi * s * 0.05;
    const cy = s / 2 + pi * s * 0.05;
    c.fillStyle = "#4a4a56";
    c.beginPath();
    c.roundRect(cx - s * 0.3, cy - s * 0.36, s * 0.6, s * 0.72, s * 0.2);
    c.fill();
    if (yi !== 0) {
      c.fillStyle = "#3c3c46";
      const ex = yi > 0 ? cx - s * 0.36 : cx + s * 0.28;
      c.fillRect(ex, cy - s * 0.06, s * 0.08, s * 0.15);
    }
    c.fillStyle = "#e8e8ea";
    const sq = Math.max(2, s * 0.06);
    const eyeY = cy - s * 0.1 + pi * s * 0.03;
    if (yi > -2) c.fillRect(cx - s * 0.14 + yi * s * 0.04, eyeY, sq, sq);
    if (yi < 2) c.fillRect(cx + s * 0.14 - sq + yi * s * 0.04, eyeY, sq, sq);
    c.strokeStyle = "#c9c9cf";
    c.lineWidth = Math.max(1, s * 0.03);
    c.beginPath();
    c.moveTo(cx, cy - s * 0.02);
    c.lineTo(cx + yi * s * 0.09, cy + s * 0.07 + pi * s * 0.05);
    c.stroke();
    c.fillStyle = "#c9c9cf";
    c.fillRect(cx - s * 0.1 + yi * s * 0.03, cy + s * 0.2 + pi * s * 0.04, s * 0.2, Math.max(1, s * 0.03));
  }

  // ---- matrix + live readout ----
  const matrixWrap = document.createElement("div");
  matrixWrap.className = "ed-matrixwrap";
  const matrix = document.createElement("div");
  matrix.className = "ed-matrix";
  const liveEl = document.createElement("div");
  liveEl.className = "ed-live";
  liveEl.textContent = "live: —";
  matrixWrap.append(matrix, liveEl);

  const cells = {};
  for (const pitch of PITCHES) {
    for (const yaw of YAWS) {
      const bucket = `${yaw}_${pitch}`;
      const cell = document.createElement("button");
      cell.className = "ed-mcell";
      cell.title = bucket;
      const cv = document.createElement("canvas");
      cv.width = cv.height = 38;
      drawHeadIcon(cv.getContext("2d"), 38, YAW_I[yaw], PITCH_I[pitch]);
      cell.appendChild(cv);
      cell.onclick = () => {
        selYaw = yaw;
        selPitch = pitch;
        refreshSelection();
      };
      cells[bucket] = cell;
      matrix.appendChild(cell);
    }
  }
  function refreshSelection() {
    for (const [b, cell] of Object.entries(cells)) {
      cell.classList.toggle("sel", b === selBucket());
    }
    drawHeadIcon(pickCtx, 130, YAW_I[selYaw], PITCH_I[selPitch]);
    status(`designing for ${selBucket()}`);
  }
  function setPose(bucket) {
    for (const [b, cell] of Object.entries(cells)) {
      cell.classList.toggle("live", b === bucket);
    }
    liveEl.textContent = `live: ${bucket || "—"}`;
  }

  // ---- picker head with hotspots ----
  const pick = document.createElement("div");
  pick.className = "ed-headpick";
  const pickCv = document.createElement("canvas");
  pickCv.width = pickCv.height = 130;
  const pickCtx = pickCv.getContext("2d");
  pick.appendChild(pickCv);

  const HOTSPOTS = [
    { f: "hair", top: "2%", left: "15%", width: "70%", height: "20%" },
    { f: "eye", top: "30%", left: "18%", width: "64%", height: "15%" },
    { f: "ear", top: "38%", left: "1%", width: "15%", height: "20%" },
    { f: "nose", top: "46%", left: "37%", width: "26%", height: "17%" },
    { f: "mouth", top: "65%", left: "28%", width: "44%", height: "12%" },
  ];
  for (const h of HOTSPOTS) {
    const b = document.createElement("button");
    b.className = "ed-hot";
    b.title = h.f;
    Object.assign(b.style, { top: h.top, left: h.left, width: h.width, height: h.height });
    b.onclick = () => featureClick(h.f);
    pick.appendChild(b);
  }

  function ensureVariant(group, bucket) {
    if (group[bucket]) return false;
    const r = Sprites.resolve(group, bucket);
    group[bucket] = r.flip ? Sprites.mirror(r.rows) : r.rows.slice();
    return true;
  }

  function featureClick(f) {
    if (f === "ear") {
      status("ears are procedural (landmark-anchored) — not sprite-editable yet");
      return;
    }
    if (f === "eye") {
      selectLeaf("eye / wide / open");
      status("eyes are state sprites (orientation-independent for now)");
      return;
    }
    if (f === "mouth") {
      selectLeaf("mouth / neutral");
      status("mouths are state sprites (orientation-independent for now)");
      return;
    }
    const groupName = f === "hair" ? "hair" : "nose / tip";
    const group = f === "hair" ? S.hair : S.nose.tip;
    let yaw = selYaw;
    let note = "";
    if ((yaw === "r" || yaw === "pr") && Sprites.isSymmetry()) {
      yaw = Sprites.mirrorYaw(yaw);
      note = " — symmetry lock: editing the left counterpart (right mirrors it)";
    }
    const bucket = `${yaw}_${selPitch}`;
    const created = ensureVariant(group, bucket);
    if (created) rebuildLeaves(`${groupName} / ${bucket}`);
    selectLeaf(`${groupName} / ${bucket}`);
    status(`${groupName} / ${bucket}${created ? " (new variant)" : ""}${note}`);
  }

  // ---- status ----
  const statusEl = document.createElement("div");
  statusEl.className = "ed-status";
  const status = (msg) => (statusEl.textContent = msg);

  // ---- toggles ----
  const toggles = document.createElement("div");
  toggles.className = "ed-toggles";
  const symToggle = document.createElement("label");
  const symCb = document.createElement("input");
  symCb.type = "checkbox";
  symCb.checked = Sprites.isSymmetry();
  symCb.onchange = () => {
    Sprites.setSymmetry(symCb.checked);
    status(symCb.checked
      ? "symmetry lock ON — right side mirrors left"
      : "symmetry lock OFF — right-side variants can be forked and edited");
  };
  symToggle.append(symCb, document.createTextNode(" symmetry lock (mirror left → right)"));

  const mapToggle = document.createElement("label");
  const mapCb = document.createElement("input");
  mapCb.type = "checkbox";
  mapCb.onchange = () => Avatar.setDebug(mapCb.checked);
  mapToggle.append(mapCb, document.createTextNode(" show sprite mapping on twin"));
  toggles.append(symToggle, mapToggle);

  // ---- segmentation debug overlay on the live video ----
  const segToggle = document.createElement("label");
  const segCb = document.createElement("input");
  segCb.type = "checkbox";
  segCb.onchange = () => {
    if (typeof Tracker.setDebugMask === "function") {
      Tracker.setDebugMask(segCb.checked);
    } else {
      status("segmentation debug needs the updated tracker.js — re-download it");
      segCb.checked = false;
    }
  };
  segToggle.append(segCb, document.createTextNode(" show segmentation on video (magenta=hair)"));
  toggles.append(segToggle);

  // ---- hair paint mode: click the TWIN to add/remove hair cells ----
  // The hair silhouette is a live 64x64 grid; painting sets per-cell
  // overrides (force-hair / force-bald) on top of the segmentation mask.
  const hairToggle = document.createElement("label");
  const hairCb = document.createElement("input");
  hairCb.type = "checkbox";
  hairToggle.append(hairCb, document.createTextNode(" paint hair on twin"));

  const hairTools = document.createElement("span");
  hairTools.className = "ed-hairtools";
  hairTools.style.display = "none";
  let hairBrush = 1; // 1 = add hair, 2 = remove
  const addBtn = document.createElement("button");
  addBtn.textContent = "+hair";
  addBtn.className = "sel";
  const rmBtn = document.createElement("button");
  rmBtn.textContent = "−hair";
  const resetBtn = document.createElement("button");
  resetBtn.textContent = "reset to mask";
  addBtn.onclick = () => { hairBrush = 1; addBtn.classList.add("sel"); rmBtn.classList.remove("sel"); };
  rmBtn.onclick = () => { hairBrush = 2; rmBtn.classList.add("sel"); addBtn.classList.remove("sel"); };
  resetBtn.onclick = () => { Avatar.clearHairPaint(); status("hair overrides cleared — following mask"); };
  hairTools.append(addBtn, rmBtn, resetBtn);

  const avatarCanvas = document.getElementById("avatar");
  let hairPainting = false;
  function avatarToGrid(ev) {
    const r = avatarCanvas.getBoundingClientRect();
    const gx = Math.floor(((ev.clientX - r.left) / r.width) * 64);
    const gy = Math.floor(((ev.clientY - r.top) / r.height) * 64);
    return [gx, gy];
  }
  function hairPaintAt(ev) {
    const [gx, gy] = avatarToGrid(ev);
    // brush a small 2x2 for usability
    for (let dy = 0; dy < 2; dy++)
      for (let dx = 0; dx < 2; dx++)
        Avatar.paintHair(gx + dx, gy + dy, hairBrush);
  }
  hairCb.onchange = () => {
    hairTools.style.display = hairCb.checked ? "inline-flex" : "none";
    avatarCanvas.style.cursor = hairCb.checked ? "crosshair" : "";
    status(hairCb.checked
      ? "hair paint ON — click/drag the twin to sculpt the hairline"
      : "hair paint off");
  };
  avatarCanvas.addEventListener("pointerdown", (e) => {
    if (!hairCb.checked) return;
    hairPainting = true;
    hairPaintAt(e);
  });
  avatarCanvas.addEventListener("pointermove", (e) => {
    if (hairPainting) hairPaintAt(e);
  });
  window.addEventListener("pointerup", () => (hairPainting = false));

  toggles.append(hairToggle, hairTools);

  // ---- palette editor: swatches locked at calibration, tweakable live ----
  const paletteRow = document.createElement("div");
  paletteRow.className = "ed-paletterow";
  const paletteLabel = document.createElement("span");
  paletteLabel.className = "ed-plabel";
  paletteLabel.textContent = "portrait palette:";
  const paletteSwatches = document.createElement("span");
  paletteSwatches.className = "ed-pswatches";
  paletteRow.append(paletteLabel, paletteSwatches);

  function renderPalette(swatches) {
    paletteSwatches.innerHTML = "";
    if (!swatches || !swatches.length) {
      paletteSwatches.textContent = " (calibrating…)";
      return;
    }
    for (const sw of swatches) {
      const wrap = document.createElement("label");
      wrap.className = "ed-pswatch";
      wrap.title = sw.label;
      const input = document.createElement("input");
      input.type = "color";
      const hex = "#" + sw.rgb.map((v) => v.toString(16).padStart(2, "0")).join("");
      input.value = hex;
      input.oninput = () => {
        const r = parseInt(input.value.slice(1, 3), 16);
        const g = parseInt(input.value.slice(3, 5), 16);
        const b = parseInt(input.value.slice(5, 7), 16);
        Palette.setSwatch(sw.id, [r, g, b]);
      };
      const cap = document.createElement("span");
      cap.textContent = sw.label;
      wrap.append(input, cap);
      paletteSwatches.appendChild(wrap);
    }
  }
  Palette.onChange(renderPalette);
  renderPalette(Palette.getSwatches());

  // ---- sprite panel ----
  const panel = document.createElement("div");
  panel.className = "ed-spritepanel";

  const mkBtn = (label, onClick) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.onclick = onClick;
    return b;
  };
  const controls = document.createElement("div");
  controls.className = "ed-controls";
  controls.append(
    mkBtn("+row", () => setRows([...rows(), ".".repeat(rows()[0].length)])),
    mkBtn("-row", () => rows().length > 1 && setRows(rows().slice(0, -1))),
    mkBtn("+col", () => setRows(rows().map((r) => r + "."))),
    mkBtn("-col", () => rows()[0].length > 1 && setRows(rows().map((r) => r.slice(0, -1)))),
    mkBtn("copy JSON", async () => {
      await navigator.clipboard.writeText(JSON.stringify(S, null, 2));
      status("atlas copied to clipboard — paste keepers into sprites.js");
    })
  );

  const picker = document.createElement("div");
  picker.className = "ed-picker";
  const swatchEls = {};
  for (const ch of CHARS) {
    const sw = document.createElement("button");
    sw.className = "ed-swatch";
    sw.style.background = SWATCH[ch];
    sw.title = NAMES[ch];
    if (ch === ".") sw.classList.add("erase");
    sw.onclick = () => {
      brush = ch;
      Object.values(swatchEls).forEach((el) => el.classList.remove("active"));
      sw.classList.add("active");
    };
    swatchEls[ch] = sw;
    picker.appendChild(sw);
  }
  swatchEls[brush].classList.add("active");

  const grid = document.createElement("div");
  grid.className = "ed-grid";
  grid.addEventListener("pointerdown", () => (painting = true));
  window.addEventListener("pointerup", () => (painting = false));

  function renderGrid() {
    const r = rows();
    grid.style.gridTemplateColumns = `repeat(${r[0].length}, 18px)`;
    grid.innerHTML = "";
    r.forEach((row, ry) => {
      [...row].forEach((ch, cx) => {
        const cell = document.createElement("button");
        cell.className = "ed-cell";
        cell.style.background = SWATCH[ch] ?? "transparent";
        const apply = (c) => {
          paintCell(ry, cx, c);
          cell.style.background = SWATCH[c] ?? "transparent";
          drawThumb(current.label);
        };
        cell.onpointerdown = (e) => apply(e.button === 2 ? "." : brush);
        cell.onpointerenter = () => painting && apply(brush);
        cell.oncontextmenu = (e) => {
          e.preventDefault();
          apply(".");
        };
        grid.appendChild(cell);
      });
    });
  }

  const legend = document.createElement("div");
  legend.className = "ed-legend";
  legend.textContent =
    "matrix picks the orientation, head picks the feature, thumbnails pick the sprite — click/drag paints, right-click erases";

  panel.append(browser, controls, picker, grid);

  // ---- assemble ----
  const layout = document.createElement("div");
  layout.className = "ed-layout";
  layout.append(matrixWrap, pick, panel);
  root.append(toggles, paletteRow, layout, statusEl, legend);

  rebuildLeaves("hair / f_m");
  renderGrid();
  refreshSelection();

  return { setPose };
})();