// sprites.js — the feature atlas + the variant resolution system.
//
// Public surface:
//   Sprites.SPRITES                     -> the atlas (runtime-editable)
//   Sprites.blit(ctx, rows, x, y, palette, flip)
//   Sprites.resolve(group, bucket)      -> { rows, flip }
//   Sprites.mirror(rows)                -> horizontally flipped copy
//   Sprites.mirrorYaw(yawId)            -> l<->r, pl<->pr
//   Sprites.setSymmetry(bool) / Sprites.isSymmetry()
//
// ORIENTATION BUCKETS: `${yaw}_${pitch}`
//   yaw:   pl | l | f | r | pr     (screen direction, mirrored preview)
//   pitch: uu | u | m | d | dd
//
// A "group" is an object whose keys are bucket ids and values are
// sprite rows. Groups are SPARSE by design: resolve() falls back
// exact -> milder pitch -> milder yaw -> f_m. With the symmetry lock ON
// (default), right-side buckets are served the mirrored left-side art;
// stored right-side variants are used only when the lock is OFF.
//
// Palette keys: k ink, w white, m mouth interior, n nose shade,
//               d deep shade, h hair. '.' = transparent.

const Sprites = (() => {
  const SPRITES = {
    // Orientation-independent state sprites (for now — any of these can
    // be converted to a bucket-keyed group later without code changes).
    eye: {
      wide: {
        open:   ["kw", "kk"],
        half:   ["..", "kk"],
        closed: ["...", "kkk"],
      },
      narrow: {
        open:   ["k", "k"],
        half:   [".", "k"],
        closed: ["..", "kk"],
      },
    },

    brow: {
      neutral: ["kkkk"],
      raised:  ["kkkk", "...."],
      angry:   ["...k", "kkk."],
    },

    mouth: {
      neutral:   ["....", "kkkk"],
      smile:     ["k..k", ".kk."],
      frown:     [".kk.", "k..k"],
      open:      ["kkkkk", "kmmmk", ".kkk."],
      open_wide: ["kkkkk", "kmmmk", "kmmmk", ".kkk."],
      pucker:    ["kk", "kk"],
    },

    // Bucket-keyed groups. Note: NO right-side variants stored — the
    // symmetry lock serves mirrored left art for r/pr automatically.
    nose: {
      tip: {
        f_m:  ["nnn", "d.d"],
        l_m:  ["nn", "d."],
        pl_m: ["n.", "nn", "d."],
      },
    },

    hair: {
      f_m: [
        ".hh.hhhh.hh...",
        "hhhhhhhhhhhhh.",
        "hhhhhhhhhhhhhh",
      ],
      l_m: [
        "hhhh.hhh......",
        "hhhhhhhhhhh...",
        "hhhhhhhhhhhhhh",
      ],
      pl_m: [
        "hhhhhh........",
        "hhhhhhhhhh....",
        "hhhhhhhhhhhhhh",
      ],
      f_u: [
        "..hhhhhhhhhh..",
        "hhhhhhhhhhhhhh",
      ],
      f_d: [
        ".hh.hhhh.hh...",
        "hhhhhhhhhhhhh.",
        "hhhhhhhhhhhhhh",
        ".hhh.hh.hhh...",
      ],
    },
  };

  // ---- symmetry lock ----
  let symmetry = true;
  const setSymmetry = (v) => (symmetry = !!v);
  const isSymmetry = () => symmetry;

  const mirror = (rows) => rows.map((r) => [...r].reverse().join(""));
  const MIRROR_YAW = { r: "l", pr: "pl", l: "r", pl: "pr", f: "f" };
  const mirrorYaw = (y) => MIRROR_YAW[y] || y;

  // ---- fallback resolution ----
  const YAW_FB = { pl: ["pl", "l", "f"], l: ["l", "f"], f: ["f"], r: ["r", "f"], pr: ["pr", "r", "f"] };
  const PITCH_FB = { uu: ["uu", "u", "m"], u: ["u", "m"], m: ["m"], d: ["d", "m"], dd: ["dd", "d", "m"] };

  function lookup(group, yaw, pitch) {
    for (const y of YAW_FB[yaw]) {
      for (const p of PITCH_FB[pitch]) {
        const key = `${y}_${p}`;
        if (group[key]) return group[key];
      }
    }
    return null;
  }

  function resolve(group, bucket) {
    const [yaw, pitch] = bucket.split("_");
    const rightSide = yaw === "r" || yaw === "pr";

    if (rightSide && symmetry) {
      // Lock ON: the mirror IS canonical for the right side.
      const rows = lookup(group, mirrorYaw(yaw), pitch) || Object.values(group)[0];
      return { rows, flip: true };
    }

    if (rightSide) {
      // Lock OFF: prefer stored right-side art (strictly right keys),
      // then mirrored left, then front.
      const strict = yaw === "pr" ? ["pr", "r"] : ["r"];
      for (const y of strict) {
        for (const p of PITCH_FB[pitch]) {
          const key = `${y}_${p}`;
          if (group[key]) return { rows: group[key], flip: false };
        }
      }
      const m = lookup(group, mirrorYaw(yaw), pitch);
      if (m) return { rows: m, flip: true };
      const f = lookup(group, "f", pitch);
      if (f) return { rows: f, flip: false };
      return { rows: Object.values(group)[0], flip: false };
    }

    const rows = lookup(group, yaw, pitch);
    return { rows: rows || Object.values(group)[0], flip: false };
  }

  function blit(ctx, rows, x, y, palette, flip = false) {
    rows.forEach((row, ry) => {
      for (let cx = 0; cx < row.length; cx++) {
        const ch = row[cx];
        if (ch === ".") continue;
        const color = palette[ch];
        if (!color) continue;
        const gx = flip ? row.length - 1 - cx : cx;
        ctx.fillStyle = color;
        ctx.fillRect(Math.round(x) + gx, Math.round(y) + ry, 1, 1);
      }
    });
  }

  return { SPRITES, blit, resolve, mirror, mirrorYaw, setSymmetry, isSymmetry };
})();