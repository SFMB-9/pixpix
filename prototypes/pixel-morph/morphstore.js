// morphstore.js — the shared data model for the morph studio.
//
// 15 poses, each: a 128x128 pixel image (Uint8 RGBA) + tagged point coords.
// Persisted to localStorage so paint work survives reloads.
//
// Public surface:
//   Store.POSE_IDS, Store.LAYOUT (5x3 grid of pose ids)
//   Store.getPose(id) -> { pixels: Uint8ClampedArray(128*128*4), points: [[x,y]|null x56] }
//   Store.setPixel(id, x, y, [r,g,b,a])
//   Store.setPoint(id, ptIndex, [x,y])
//   Store.save() / Store.load()
//   Store.onChange(fn)
//   Store.POINT_NAMES (from FaceRig)

const Store = (() => {
  const RES = 128;
  const POINT_NAMES = FaceRig.POINT_NAMES;

  // 5 cols (profile-L, 3/4-L, center, 3/4-R, profile-R) x 3 rows (up/mid/down)
  const LAYOUT = [
    ["pl_up","ql_up","c_up","qr_up","pr_up"],
    ["pl_m","ql_m","c_m","qr_m","pr_m"],
    ["pl_dn","ql_dn","c_dn","qr_dn","pr_dn"],
  ];
  const POSE_IDS = LAYOUT.flat();

  // grid coordinates (col,row) per pose, for the morph pad
  const POSE_XY = {};
  LAYOUT.forEach((row, r) => row.forEach((id, c) => (POSE_XY[id] = { col: c, row: r })));

  const poses = {};
  function fresh() {
    return {
      pixels: new Uint8ClampedArray(RES * RES * 4), // transparent
      points: POINT_NAMES.map(() => null),           // untagged
    };
  }
  for (const id of POSE_IDS) poses[id] = fresh();

  const listeners = [];
  const emit = (id) => listeners.forEach((fn) => fn(id));
  const onChange = (fn) => listeners.push(fn);

  const getPose = (id) => poses[id];

  function setPixel(id, x, y, rgba) {
    if (x < 0 || x >= RES || y < 0 || y >= RES) return;
    const o = (y * RES + x) * 4;
    const px = poses[id].pixels;
    px[o] = rgba[0]; px[o+1] = rgba[1]; px[o+2] = rgba[2]; px[o+3] = rgba[3];
    if (mirrorLock && MIRROR_SRC_REV[id]) syncFromSource(id);
  }
  function setPoint(id, i, xy) {
    poses[id].points[i] = xy ? [xy[0], xy[1]] : null;
    if (mirrorLock && MIRROR_SRC_REV[id]) syncFromSource(id);
    emit(id);
  }
  // reverse map: right pose -> its mirror target(s), to update on edit
  const MIRROR_SRC_REV = {};
  // (populated after MIRROR_SRC exists; see below)
  function syncFromSource(srcId) {
    const dst = MIRROR_SRC_REV[srcId];
    if (!dst) return;
    mirrorPointsInto(dst, srcId);
    mirrorPixelsInto(dst, srcId);
  }

  // ---- persistence ----
  const KEY = "morphstudio_v1";
  function save() {
    const out = {};
    for (const id of POSE_IDS) {
      out[id] = {
        pixels: btoa(String.fromCharCode(...new Uint8Array(poses[id].pixels))),
        points: poses[id].points,
      };
    }
    try { localStorage.setItem(KEY, JSON.stringify(out)); } catch (e) { console.warn("save failed", e); }
  }
  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return false;
      const data = JSON.parse(raw);
      for (const id of POSE_IDS) {
        if (!data[id]) continue;
        const bin = atob(data[id].pixels);
        const arr = new Uint8ClampedArray(bin.length);
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        poses[id].pixels = arr;
        poses[id].points = data[id].points;
      }
      return true;
    } catch (e) { console.warn("load failed", e); return false; }
  }

  // ---- mirror system ----
  // Left column (cols 0,1) mirrors right column (cols 4,3) within each row.
  // MIRROR_SRC: leftPoseId -> rightPoseId it reflects.
  const MIRROR_SRC = {};
  LAYOUT.forEach((row) => {
    const n = row.length;
    for (let c = 0; c < Math.floor(n / 2); c++) {
      MIRROR_SRC[row[c]] = row[n - 1 - c]; // pl<-pr, ql<-qr
    }
  });
  const isMirrorTarget = (id) => id in MIRROR_SRC;

  // point index mirror partner (…_left <-> …_right), from FaceRig
  const PT_MIRROR = FaceRig.MIRROR;

  function mirrorPointsInto(dstId, srcId) {
    const src = poses[srcId].points;
    const dst = poses[dstId].points;
    for (let i = 0; i < src.length; i++) {
      const partner = PT_MIRROR[i];
      const sp = src[partner];
      dst[i] = sp ? [RES - 1 - sp[0], sp[1]] : null;
    }
  }
  function mirrorPixelsInto(dstId, srcId) {
    const src = poses[srcId].pixels;
    const dst = poses[dstId].pixels;
    for (let y = 0; y < RES; y++) {
      for (let x = 0; x < RES; x++) {
        const so = (y * RES + (RES - 1 - x)) * 4;
        const dof = (y * RES + x) * 4;
        dst[dof] = src[so]; dst[dof+1] = src[so+1]; dst[dof+2] = src[so+2]; dst[dof+3] = src[so+3];
      }
    }
  }

  // One-shot bake: overwrite left column from right (destructive, detached).
  function bakeMirrors({ points = true, pixels = true } = {}) {
    for (const [dst, src] of Object.entries(MIRROR_SRC)) {
      if (points) mirrorPointsInto(dst, src);
      if (pixels) mirrorPixelsInto(dst, src);
    }
    emit(null);
  }

  // Live lock: when on, mirror targets are continuously refreshed from
  // their source and treated as read-only by the UI.
  let mirrorLock = false;
  function setMirrorLock(v) { mirrorLock = !!v; if (v) refreshLockedMirrors(); emit(null); }
  function isMirrorLock() { return mirrorLock; }
  function isLocked(id) { return mirrorLock && isMirrorTarget(id); }
  function refreshLockedMirrors() {
    if (!mirrorLock) return;
    for (const [dst, src] of Object.entries(MIRROR_SRC)) {
      mirrorPointsInto(dst, src);
      mirrorPixelsInto(dst, src);
    }
  }

  return { RES, POINT_NAMES, LAYOUT, POSE_IDS, POSE_XY, getPose, setPixel, setPoint,
           save, load, onChange,
           MIRROR_SRC, isMirrorTarget, bakeMirrors,
           setMirrorLock, isMirrorLock, isLocked, refreshLockedMirrors };
})();