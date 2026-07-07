// features.js — the Feature Composer's data model, v2.
//
// CHANGES from v1:
//   - pixel storage is now PALETTE-INDEXED: each pixel is one byte, a
//     slot index (0..4) or Palette.TRANSPARENT (255). No RGBA. Editing
//     a palette slot recolors every pixel that references it, instantly,
//     everywhere — that's the whole point.
//   - anchors are CLAMPED so a feature's box can never leave the 128 px frame.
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
    hair:       { w: 100, h: 78, z: 5,  defaults: ["main"], label: "Hair" },
    hair_front: { w: 100, h: 78, z: 30, defaults: ["main"], label: "Hair (front)" },
    ear_l:  { w: 14,  h: 22, z: 8,  defaults: ["main"], label: "Ear" },
    ear_r:  { w: 14,  h: 22, z: 8,  defaults: ["main"], label: "Ear" },
    face:   { w: 64,  h: 100,z: 10, defaults: ["main"], label: "Face" },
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
    // fixedAnchor features (background) are shared across all poses — no
    // pose context in the name, it would just be noise.
    if (t.fixedAnchor) return t.label;
    const side = type.match(/_([lr])$/);
    const name = side ? `${SIDE[side[1]]} ${t.label}` : t.label;
    return `${name} — ${poseContext(poseId)}`;
  }

  const BASE_ANCHORS = {
    background:[0,0],
    hair:[14,6], hair_front:[14,6], ear_l:[8,50], ear_r:[106,50], face:[18,18],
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
  // Face X defaults: the face is horizontally centred at each yaw column,
  // using the displayed width from the faceWidthByYaw rule (102/85/64/85/102
  // for profile/quarter/center/quarter/profile). The canvas itself is 64 px;
  // wider yaw poses are drawn by scaling up in the compositor.
  //   anchor_x = round((FRAME - FACE_DISPLAY_W[col]) / 2)  [FRAME=128]
  // These are also the stored defaults when the rule is OFF, so toggling the
  // rule off leaves the face in roughly the right place.
  const FACE_X_BY_COL = [13, 22, 32, 22, 13]; // profile, quarter, center, quarter, profile

  function freshSlot(type, poseId) {
    const { col, row } = POSE_XY[poseId];
    const isFixed = TYPES[type].fixedAnchor;
    const pitchShift = isFixed ? 0 : (row - 1) * 3;
    let anchorX, anchorY;
    if (isFixed) {
      anchorX = 0; anchorY = 0;
    } else if (type === "face") {
      // Proportional defaults: face shifts across the frame as yaw changes.
      anchorX = FACE_X_BY_COL[col];
      anchorY = BASE_ANCHORS.face[1] + pitchShift;
    } else {
      const yawShift = (col - 2) * 4;
      anchorX = BASE_ANCHORS[type][0] + yawShift;
      anchorY = BASE_ANCHORS[type][1] + pitchShift;
    }
    return {
      anchor: clampAnchor(type, [anchorX, anchorY]),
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
  // Re-establish shared Uint8Array references and active name across all 15
  // poses for EVERY background variant (not just "main"). Called after
  // deserialize, after addVariantAllPoses, and after undo/redo restores raw
  // arrays — any time per-pose copies might have drifted from pose[0].
  function relinkSharedBackground() {
    if (!backgroundShared) return;
    const master = poses[POSE_IDS[0]].background;
    for (const id of POSE_IDS.slice(1)) {
      const slot = poses[id].background;
      // Point every variant to master's array reference
      for (const name of Object.keys(master.variants)) {
        slot.variants[name] = master.variants[name];
      }
      // Remove any stray variants that exist in slave but not master
      for (const name of Object.keys(slot.variants)) {
        if (!(name in master.variants)) delete slot.variants[name];
      }
      // Sync active variant name
      slot.active = master.active;
    }
  }
  relinkSharedBackground(); // wire the initial shared reference

  function isBackgroundShared() { return backgroundShared; }
  function setBackgroundShared(v) {
    backgroundShared = !!v;
    if (backgroundShared) {
      relinkSharedBackground(); // re-share: everyone snaps back to pose[0]'s art
    }
    // if turned OFF, fork ALL variants so future edits diverge independently
    else {
      for (const id of POSE_IDS) {
        const slot = poses[id].background;
        const forked = {};
        for (const [name, arr] of Object.entries(slot.variants)) forked[name] = arr.slice();
        slot.variants = forked;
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

  // Return both sides' type ids for a bilateral feature, or null for singletons.
  function getBilateralPair(type) {
    const m = type.match(/^(eye|brow|ear)_(l|r)$/);
    return m ? [`${m[1]}_l`, `${m[1]}_r`] : null;
  }

  // Add a variant across ALL 15 poses for this type (and its bilateral
  // partner if applicable). Existing pixel data is preserved; new poses
  // get a blank (transparent) pixel buffer for the new variant name.
  // For background in shared mode: ONE Uint8Array is created and the same
  // reference is stored in every pose, so painting in any pose updates all.
  function addVariantAllPoses(type, name) {
    const types = getBilateralPair(type) || [type];
    let changed = false;
    for (const t of types) {
      const { w, h } = TYPES[t];
      if (t === "background" && backgroundShared) {
        // Shared background: one buffer, same reference in every pose
        if (!poses[POSE_IDS[0]][t].variants[name]) {
          const buf = new Uint8Array(w * h).fill(T);
          for (const id of POSE_IDS) poses[id][t].variants[name] = buf;
          changed = true;
        }
      } else {
        for (const id of POSE_IDS) {
          if (!poses[id][t].variants[name]) {
            poses[id][t].variants[name] = new Uint8Array(w * h).fill(T);
            changed = true;
          }
        }
      }
    }
    if (changed) emit(null, null);
    return changed;
  }

  // Set the active variant across ALL 15 poses for this type (and bilateral
  // partner). Only switches poses that actually have that variant.
  function setActiveVariantAllPoses(type, name) {
    const types = getBilateralPair(type) || [type];
    for (const t of types) {
      for (const id of POSE_IDS) {
        if (poses[id][t].variants[name]) poses[id][t].active = name;
      }
    }
    emit(null, null);
  }

  // Remove a variant from ALL 15 poses for this type (and bilateral partner).
  // Refuses if it's the last variant in any pose. Active is moved to first
  // remaining variant wherever the removed one was active.
  function removeVariantAllPoses(type, name) {
    const types = getBilateralPair(type) || [type];
    // Guard: refuse if removing would leave any pose with zero variants.
    for (const t of types) {
      for (const id of POSE_IDS) {
        if (Object.keys(poses[id][t].variants).length <= 1) return false;
      }
    }
    for (const t of types) {
      for (const id of POSE_IDS) {
        delete poses[id][t].variants[name];
        if (poses[id][t].active === name)
          poses[id][t].active = Object.keys(poses[id][t].variants)[0];
      }
      // For background in shared mode, relink so all poses agree on the new
      // active name and don't hold a dead reference to the removed variant.
      if (t === "background") relinkSharedBackground();
    }
    emit(null, null);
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
        // Background in shared mode: all 15 poses share the same Uint8Arrays,
        // so only serialize the pixel data for POSE_IDS[0]. Other poses store
        // only anchor/active/displayName; on deserialize, relinkSharedBackground
        // re-establishes the shared reference from pose[0].
        const isBgSlave = t === "background" && backgroundShared && id !== POSE_IDS[0];
        const variants = {};
        if (!isBgSlave) {
          for (const [name, px] of Object.entries(slot.variants)) {
            // Always save the ACTIVE variant even if blank — on load we need
            // to know the name to restore slot.active correctly. Other blank
            // variants can be skipped (deserialize re-creates them transparent).
            if (isBlank(px) && name !== slot.active) continue;
            variants[name] = toB64(px);
          }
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
        for (const [name, b64] of Object.entries(s.variants)) {
          const loaded = fromB64(b64);
          // Guard against canvas dimension changes (e.g. face.w 92→64): if
          // the saved pixel array is the wrong length, discard it rather than
          // corrupt the geometry.
          if (loaded.length === w * h) variants[name] = loaded;
          else console.warn(`Features.deserialize: ${t}/${name} size mismatch (${loaded.length} vs ${w*h}) — discarded`);
        }
        const activeKey = variants[s.active] ? s.active : Object.keys(variants)[0];
        poses[id][t] = { anchor: s.anchor, active: activeKey, displayName: s.displayName || null, variants };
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

  // ---- reset anchors to defaults (preserves pixel art, variants, display names) ----
  function resetAnchors() {
    for (const id of POSE_IDS) {
      for (const t of TYPE_IDS) {
        poses[id][t].anchor = freshSlot(t, id).anchor;
      }
    }
    emit(null, null);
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
    addVariant, removeVariant, addVariantAllPoses, removeVariantAllPoses, setActiveVariantAllPoses,
    copyVariantFrom, copyAnchorFrom,
    getDisplayName, setDisplayName, defaultDisplayName,
    save, load, exportFile, importFile, onChange,
    serialize, deserialize, getLastSaveError,
    isBackgroundShared, setBackgroundShared, relinkSharedBackground,
    resetAnchors,
  };
})();