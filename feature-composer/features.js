// features.js — the Feature Composer's data model, v2.
//
// CHANGES from v1:
//   - pixel storage is now PALETTE-INDEXED: each pixel is one byte, a
//     slot index (0..4) or Palette.TRANSPARENT (255). No RGBA. Editing
//     a palette slot recolors every pixel that references it, instantly,
//     everywhere — that's the whole point.
//   - anchors are CLAMPED so a feature's box can never leave the 128
//     frame (pixel-perfect, always in-bounds).
//   - features have renameable DISPLAY NAMES (context-aware default,
//     e.g. "Left Eye — 3/4 Right, Mid"), ids stay internal/stable.
//   - real FILE persistence: exportFile()/importFile() write/read a
//     single .featureproject.json a person can save anywhere, in
//     addition to the existing localStorage auto-save.
//
// Public surface:
//   Features.FRAME, TYPES, TYPE_IDS, LAYOUT, POSE_IDS, POSE_XY
//   Features.getSlot(poseId, type) -> {anchor, variants:{name:Uint8Array}, active}
//   Features.setAnchor(poseId, type, [x,y])   -- clamped in-bounds
//   Features.setActiveVariant(poseId, type, name)
//   Features.setVariantPixel(poseId, type, name, x, y, paletteIndex)
//   Features.addVariant/removeVariant(poseId, type, name)
//   Features.copyVariantFrom/copyAnchorFrom(src, dst, type[, name])
//   Features.getDisplayName(poseId, type) / setDisplayName(poseId, type, name)
//   Features.defaultDisplayName(poseId, type)
//   Features.save() / load()            -- localStorage autosave
//   Features.exportFile() / importFile(file) -- real file on disk
//   Features.onChange(fn)

const Features = (() => {
  const FRAME = 128;
  const T = Palette.TRANSPARENT;

  const TYPES = {
    background: { w: 128, h: 128, z: 0, defaults: ["main"], label: "Background", fixedAnchor: true },
    hair:   { w: 100, h: 78, z: 5,  defaults: ["main"], label: "Hair" },
    ear_l:  { w: 14,  h: 22, z: 8,  defaults: ["main"], label: "Ear" },
    ear_r:  { w: 14,  h: 22, z: 8,  defaults: ["main"], label: "Ear" },
    face:   { w: 92,  h: 100,z: 10, defaults: ["main"], label: "Face" },
    brow_l: { w: 22,  h: 10, z: 20, defaults: ["neutral","raised","angry"], label: "Brow" },
    brow_r: { w: 22,  h: 10, z: 20, defaults: ["neutral","raised","angry"], label: "Brow" },
    eye_l:  { w: 20,  h: 14, z: 21, defaults: ["open","half","closed"], label: "Eye" },
    eye_r:  { w: 20,  h: 14, z: 21, defaults: ["open","half","closed"], label: "Eye" },
    nose:   { w: 18,  h: 24, z: 18, defaults: ["main"], label: "Nose" },
    mouth:  { w: 30,  h: 18, z: 19, defaults: ["neutral","smile","frown","open","open_wide","pucker"], label: "Mouth" },
  };
  const TYPE_IDS = Object.keys(TYPES);
  const SIDE = { l: "Left", r: "Right" };

  const LAYOUT = [
    ["pl_up","ql_up","c_up","qr_up","pr_up"],
    ["pl_m","ql_m","c_m","qr_m","pr_m"],
    ["pl_dn","ql_dn","c_dn","qr_dn","pr_dn"],
  ];
  const POSE_IDS = LAYOUT.flat();
  const POSE_XY = {};
  LAYOUT.forEach((row, r) => row.forEach((id, c) => (POSE_XY[id] = { col: c, row: r })));

  // Human-readable pose context, for default display names.
  const YAW_WORD = { 0: "Full Profile Left", 1: "3/4 Left", 2: "Front", 3: "3/4 Right", 4: "Full Profile Right" };
  const PITCH_WORD = { 0: "Looking Up", 1: "Level", 2: "Looking Down" };
  function poseContext(poseId) {
    const { col, row } = POSE_XY[poseId];
    const pitch = PITCH_WORD[row];
    return pitch === "Level" ? YAW_WORD[col] : `${YAW_WORD[col]}, ${pitch}`;
  }

  function defaultDisplayName(poseId, type) {
    const t = TYPES[type];
    const side = type.match(/_([lr])$/);
    const name = side ? `${SIDE[side[1]]} ${t.label}` : t.label;
    return `${name} — ${poseContext(poseId)}`;
  }

  const BASE_ANCHORS = {
    background:[0,0],
    hair:[14,6], ear_l:[8,50], ear_r:[106,50], face:[18,18],
    brow_l:[34,44], brow_r:[72,44], eye_l:[32,54], eye_r:[76,54],
    nose:[55,56], mouth:[49,84],
  };

  function clampAnchor(type, xy) {
    const t = TYPES[type];
    if (t.fixedAnchor) return [0, 0]; // background always fills the frame exactly
    return [
      Math.max(0, Math.min(FRAME - t.w, Math.round(xy[0]))),
      Math.max(0, Math.min(FRAME - t.h, Math.round(xy[1]))),
    ];
  }

  function freshVariants(type) {
    const { w, h, defaults } = TYPES[type];
    const v = {};
    for (const name of defaults) v[name] = new Uint8Array(w * h).fill(T);
    return v;
  }
  function freshSlot(type, poseId) {
    const { col, row } = POSE_XY[poseId];
    const isFixed = TYPES[type].fixedAnchor;
    const yawShift = isFixed ? 0 : (col - 2) * 4;
    const pitchShift = isFixed ? 0 : (row - 1) * 3;
    return {
      anchor: clampAnchor(type, [BASE_ANCHORS[type][0] + yawShift, BASE_ANCHORS[type][1] + pitchShift]),
      variants: freshVariants(type),
      active: TYPES[type].defaults[0],
      displayName: null, // null = use default (computed live); set = user override
    };
  }

  const poses = {};
  for (const id of POSE_IDS) {
    poses[id] = {};
    for (const t of TYPE_IDS) poses[id][t] = freshSlot(t, id);
  }

  // ---- background singleton ----
  // ONE shared pixel buffer for "background/main" across all 15 poses by
  // default (maximally constrained). Every pose's background slot POINTS
  // at the same Uint8Array until forked. Anchor stays per-pose (though
  // background is fixedAnchor=[0,0] anyway, so it's moot for background
  // specifically, but the sharing generalizes if that ever changes).
  let backgroundShared = true;
  const SHARED_BG_VARIANT = "main";
  function relinkSharedBackground() {
    if (!backgroundShared) return;
    const master = poses[POSE_IDS[0]].background.variants[SHARED_BG_VARIANT];
    for (const id of POSE_IDS) poses[id].background.variants[SHARED_BG_VARIANT] = master;
  }
  relinkSharedBackground(); // wire the initial shared reference

  function isBackgroundShared() { return backgroundShared; }
  function setBackgroundShared(v) {
    backgroundShared = !!v;
    if (backgroundShared) {
      relinkSharedBackground(); // re-share: everyone snaps back to pose[0]'s art
    }
    // if turned OFF, each pose ALREADY has its own array reference from
    // relinkSharedBackground() sharing the same object — forking means
    // giving each pose its own COPY so future edits diverge independently
    else {
      for (const id of POSE_IDS) {
        poses[id].background.variants[SHARED_BG_VARIANT] =
          poses[id].background.variants[SHARED_BG_VARIANT].slice();
      }
    }
    emit(null, "background");
  }

  const listeners = [];
  const emit = (poseId, type) => listeners.forEach((fn) => fn(poseId, type));
  const onChange = (fn) => listeners.push(fn);

  function getSlot(poseId, type) { return poses[poseId][type]; }
  function setAnchor(poseId, type, xy) { poses[poseId][type].anchor = clampAnchor(type, xy); emit(poseId, type); }
  function setActiveVariant(poseId, type, name) { poses[poseId][type].active = name; emit(poseId, type); }

  function setVariantPixel(poseId, type, name, x, y, paletteIndex) {
    const { w, h } = TYPES[type];
    if (x < 0 || x >= w || y < 0 || y >= h) return;
    poses[poseId][type].variants[name][y * w + x] = paletteIndex;
  }

  function addVariant(poseId, type, name) {
    if (poses[poseId][type].variants[name]) return false;
    const { w, h } = TYPES[type];
    poses[poseId][type].variants[name] = new Uint8Array(w * h).fill(T);
    emit(poseId, type);
    return true;
  }
  function removeVariant(poseId, type, name) {
    const slot = poses[poseId][type];
    const names = Object.keys(slot.variants);
    if (names.length <= 1) return false;
    delete slot.variants[name];
    if (slot.active === name) slot.active = Object.keys(slot.variants)[0];
    emit(poseId, type);
    return true;
  }
  function copyVariantFrom(srcPoseId, dstPoseId, type, name) {
    const src = poses[srcPoseId][type].variants[name];
    if (!src) return false;
    if (!poses[dstPoseId][type].variants[name]) addVariant(dstPoseId, type, name);
    poses[dstPoseId][type].variants[name].set(src);
    emit(dstPoseId, type);
    return true;
  }
  function copyAnchorFrom(srcPoseId, dstPoseId, type) {
    poses[dstPoseId][type].anchor = poses[srcPoseId][type].anchor.slice();
    emit(dstPoseId, type);
  }

  function getDisplayName(poseId, type) {
    return poses[poseId][type].displayName || defaultDisplayName(poseId, type);
  }
  function setDisplayName(poseId, type, name) {
    poses[poseId][type].displayName = name && name.trim() ? name.trim() : null;
    emit(poseId, type);
  }

  // ---- serialization (shared by localStorage autosave + file export) ----
  function toB64(u8) { return btoa(String.fromCharCode(...u8)); }
  function fromB64(s) { const bin = atob(s); const a = new Uint8Array(bin.length); for (let i=0;i<bin.length;i++) a[i]=bin.charCodeAt(i); return a; }

  function isBlank(u8) {
    for (let i = 0; i < u8.length; i++) if (u8[i] !== T) return false;
    return true;
  }

  function serialize() {
    const out = { version: 2, palette: Palette.serialize(), backgroundShared, poses: {} };
    for (const id of POSE_IDS) {
      out.poses[id] = {};
      for (const t of TYPE_IDS) {
        const slot = poses[id][t];
        const variants = {};
        for (const [name, px] of Object.entries(slot.variants)) {
          // Skip fully-blank variants entirely — most start untouched
          // and this is the single biggest source of storage bloat.
          // deserialize() re-creates them blank on load (see below).
          if (isBlank(px)) continue;
          variants[name] = toB64(px);
        }
        out.poses[id][t] = { anchor: slot.anchor, active: slot.active, displayName: slot.displayName, variants };
      }
    }
    return out;
  }
  function deserialize(data) {
    if (!data || !data.poses) return false;
    if (data.palette) Palette.deserialize(data.palette);
    if (typeof data.backgroundShared === "boolean") backgroundShared = data.backgroundShared;
    for (const id of POSE_IDS) {
      if (!data.poses[id]) continue;
      for (const t of TYPE_IDS) {
        const s = data.poses[id][t];
        if (!s) continue;
        const { w, h, defaults } = TYPES[t];
        const variants = {};
        for (const name of defaults) variants[name] = new Uint8Array(w * h).fill(T);
        for (const [name, b64] of Object.entries(s.variants)) variants[name] = fromB64(b64);
        poses[id][t] = { anchor: s.anchor, active: s.active, displayName: s.displayName || null, variants };
      }
    }
    if (backgroundShared) relinkSharedBackground(); // re-establish the single shared reference
    emit(null, null);
    return true;
  }

  const KEY = "featurecomposer_v2";
  const WARN_BYTES = 3_500_000; // ~70% of a conservative 5MB quota
  let lastSaveError = null;
  function getLastSaveError() { return lastSaveError; }

  function save() {
    lastSaveError = null;
    let json;
    try { json = JSON.stringify(serialize()); }
    catch (e) { lastSaveError = "serialize failed: " + e.message; console.error("Features.save:", e); return false; }

    if (json.length > WARN_BYTES) {
      console.warn(`Features.save: payload is ${(json.length/1024).toFixed(0)}KB, approaching typical localStorage limits. Export to a file soon.`);
    }
    try {
      localStorage.setItem(KEY, json);
      return true;
    } catch (e) {
      // QuotaExceededError lands here. This is the failure mode that was
      // being silently swallowed before — now it's visible and the app
      // can tell the user their work isn't being saved to the browser.
      lastSaveError = e.name === "QuotaExceededError"
        ? "browser storage is full — export to a file to keep this work"
        : e.message;
      console.error("Features.save FAILED:", e);
      return false;
    }
  }
  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return false;
      return deserialize(JSON.parse(raw));
    } catch (e) { console.warn("Features.load failed", e); return false; }
  }

  // ---- real file persistence ----
  function exportFile(filename = "avatar.featureproject.json") {
    const blob = new Blob([JSON.stringify(serialize())], { type: "application/json" });
    const a = document.createElement("a");
    a.download = filename;
    a.href = URL.createObjectURL(blob);
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  async function importFile(file) {
    const text = await file.text();
    const data = JSON.parse(text);
    return deserialize(data);
  }

  return {
    FRAME, TYPES, TYPE_IDS, LAYOUT, POSE_IDS, POSE_XY,
    getSlot, setAnchor, setActiveVariant, setVariantPixel,
    addVariant, removeVariant, copyVariantFrom, copyAnchorFrom,
    getDisplayName, setDisplayName, defaultDisplayName,
    save, load, exportFile, importFile, onChange,
    serialize, deserialize, getLastSaveError,
    isBackgroundShared, setBackgroundShared,
  };
})();