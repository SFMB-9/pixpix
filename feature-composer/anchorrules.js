// anchorrules.js — the composition rule engine.
//
// Instead of hand-placing an anchor for every one of 15 poses per
// feature, bilateral features (eyes, brows, ears) are positioned
// relative to two per-pose anatomical reference lines — the MIDLINE
// (vertical, left/right center) and the EYE-LINE (horizontal, vertical
// eye height) — governed by a small persistent rule set PER FEATURE
// TYPE. Anchors become COMPUTED, not stored, whenever a feature's rules
// are active (the default) — manual placement and independent left-
// side art are both locked out unless explicitly unlocked per feature.
//
// ---- concepts ----
// FACE BOX: the 'face' feature's own anchor + fixed w/h (92x100) for a
//   given pose. Both reference lines are clamped to stay INSIDE this
//   box — they can never point outside the face they belong to.
//
// MIDLINE: one adjustable X, SHARED ACROSS ALL PITCH ROWS within a yaw
//   column — turning your head left/right changes it, nodding up/down
//   does not (untoggleable structural constraint, not a per-feature
//   override). 5 values total (one per yaw column: pl/ql/f/qr/pr).
//   Defaults: dead-center of the face box at front, shifting toward —
//   and landing FLUSH ON — the face box's right edge at full profile-
//   right (mirrored for full profile-left).
//
// GLABELLA LINE: one adjustable Y, SHARED ACROSS ALL YAW COLUMNS within
//   a pitch row — nodding up/down changes it, turning left/right does
//   not (also untoggleable). 3 values total (one per pitch row: up/m/dn).
//   Named for the glabella, the anatomical point between the brows
//   above the nose bridge — eye height in practice. Bilateral features
//   that care about vertical position (eyes) snap to it.
//
// FACE ORIGIN: the intersection of MIDLINE and GLABELLA LINE for a given
//   pose — literally the point between the eyes, in the nose-bridge
//   dip. Exposed as a convenience read (computeFaceOrigin), not stored
//   separately — it falls straight out of the two lines above.
//
// FEATURE RULE (per feature TYPE — eyes, brows, ears — not per pose):
//   gap:        distance from axis to the near edge of the SCREEN-RIGHT
//               instance at center pose (screen-left mirrors it)
//   farShrink:  size multiplier for the side turned AWAY from camera at
//               3/4 poses (e.g. 0.5 = half size)
//   farHideAtProfile: if true, the far-side instance is CULLED entirely
//               (not drawn) at full profile poses
//   nearProfileScale: size multiplier for the near-side instance AT
//               full profile (e.g. 0.75)
//   snapAtProfile: if true, the near-side instance snaps flush against
//               the axis at full profile (no gap) rather than keeping
//               the center-pose gap
//
// A feature's rule is either ACTIVE (anchors computed live, mirror
// locked, left-side art locked to the mirror of right-side art — the
// DEFAULT) or OVERRIDDEN per-pose (the person explicitly unlocked that
// specific pose+feature to hand-place/hand-draw it independently).
//
// Public surface:
//   AnchorRules.RULE_TYPES              -> which feature types have rules (eyes/brows/ears)
//   AnchorRules.faceBox(poseId)          -> {x0,y0,x1,y1,w,h} the face's own box
//   AnchorRules.getMidline(poseId)       -> x coordinate, clamped inside the face box
//   AnchorRules.setMidline(poseId, x)
//   AnchorRules.getGlabellaLine(poseId)  -> y coordinate, clamped inside the face box
//   AnchorRules.setGlabellaLine(poseId, y)
//   AnchorRules.computeFaceOrigin(poseId)  -> [x,y] intersection of midline + glabella line
//   AnchorRules.getRule(type)           -> {gap, farShrink, farHideAtProfile, nearProfileScale, snapAtProfile}
//   AnchorRules.setRule(type, partial)
//   AnchorRules.isOverridden(poseId, type) -> is this specific pose+feature unlocked?
//   AnchorRules.setOverridden(poseId, type, bool)
//   AnchorRules.computeAnchor(poseId, sideKey, type) -> [x,y] | null (null = hidden)
//     sideKey: "l" | "r"  (screen side, matches feature ids eye_l/eye_r etc.)
//   AnchorRules.computeSize(poseId, sideKey, type)   -> scale multiplier (1 = full size)
//   AnchorRules.isHidden(poseId, sideKey, type)      -> bool
//   AnchorRules.onChange(fn)
//   AnchorRules.serialize() / deserialize(data)

const AnchorRules = (() => {
  const FRAME = 128;

  // Which feature TYPES are governed by axis rules. (face, hair, nose,
  // mouth, background stay purely anchor-based / center-locked, no rules.)
  const RULE_TYPES = ["eye", "brow", "ear"];
  // Map a rule type to its actual l/r feature ids, e.g. "eye" -> eye_l/eye_r
  const idsFor = (type) => [`${type}_l`, `${type}_r`];

  // ---- face display widths by yaw column ----
  // At center (col 2) the face spans 50% of the frame; at 3/4 (col 1/3)
  // 66%; at full profile (col 0/4) 80%. These are the USER-VISIBLE widths;
  // the canvas drawn by the artist is always TYPES.face.w = 64 px (the
  // center/minimum width). Wider yaw poses scale the canvas up so the
  // artist draws once at front size and profile "expands" around it.
  // The rule faceWidthByYaw (default on) enforces these widths and keeps
  // the face horizontally centred; toggling it off lets the artist hand-
  // place the face at its raw canvas size (scale 1).
  const FACE_DISPLAY_W = [102, 85, 64, 85, 102]; // indices = yaw column 0..4

  function computeFaceScale(poseId) {
    if (!chainRules.faceWidthByYaw) return 1;
    return FACE_DISPLAY_W[colOf(poseId)] / Features.TYPES.face.w;
  }
  function computeFaceAnchorX(poseId) {
    if (!chainRules.faceWidthByYaw) return Features.getSlot(poseId, "face").anchor[0];
    return Math.round((FRAME - FACE_DISPLAY_W[colOf(poseId)]) / 2);
  }

  // ---- face box: the ground truth both reference lines are bound to ----
  // X: when faceWidthByYaw is on, always centred using the display width
  //    for this column; otherwise uses the stored anchor.
  // Y: when faceYLock is on, shared across all yaw columns in a pitch row
  //    (the center column is authoritative); otherwise uses the stored anchor.
  // Box width: the DISPLAYED width at this yaw (may differ from canvas w
  //    when faceWidthByYaw is on), so that midline/glabella clamping stays
  //    inside the area that's actually visible.
  function faceBox(poseId) {
    const { h } = Features.TYPES.face;
    const displayW = chainRules.faceWidthByYaw ? FACE_DISPLAY_W[colOf(poseId)] : Features.TYPES.face.w;
    const x0 = computeFaceAnchorX(poseId);
    let y0 = Features.getSlot(poseId, "face").anchor[1];
    if (chainRules.faceYLock) {
      const row = rowOf(poseId);
      const frontPoseId = Features.LAYOUT[row][2]; // col 2 = front
      y0 = Features.getSlot(frontPoseId, "face").anchor[1];
    }
    return { x0, y0, x1: x0 + displayW, y1: y0 + h, w: displayW, h };
  }

  // ---- midline: one X per YAW COLUMN (shared across all 3 pitch rows
  // in that column) — an UNTOGGLEABLE structural constraint. Turning
  // your head left/right changes it; nodding up/down never does. ----
  // Default progression across the 5 yaw columns (pl,l,f,r,pr): dead
  // center of the face box at front, sliding to sit FLUSH on the face
  // box's right edge at full profile-right (mirrored for profile-left).
  // Stored as a FRACTION of the CENTER-ROW face box's width for that
  // column (0=left edge, 1=right edge), converted to an absolute X
  // against whichever pose's own face box is being queried.
  const DEFAULT_MIDLINE_FRAC_BY_COL = [0, 0.25, 0.5, 0.75, 1]; // col 0..4

  let midlineFracByCol = DEFAULT_MIDLINE_FRAC_BY_COL.slice(); // index = yaw col 0..4

  function colOf(poseId) { return Features.POSE_XY[poseId].col; }
  function rowOf(poseId) { return Features.POSE_XY[poseId].row; }

  function getMidline(poseId) {
    const box = faceBox(poseId);
    return Math.round(box.x0 + midlineFracByCol[colOf(poseId)] * box.w);
  }
  // Setting the midline from ANY pose in a yaw column updates the whole
  // column at once (that's the point — one shared value, 5 total).
  function setMidline(poseId, x) {
    const col = colOf(poseId);
    const box = faceBox(poseId); // clamp against the pose that was dragged
    const clamped = Math.max(box.x0, Math.min(box.x1, Math.round(x)));
    midlineFracByCol[col] = box.w > 0 ? (clamped - box.x0) / box.w : 0.5;
    emit();
  }

  // ---- glabella line: one Y per PITCH ROW (shared across all 5 yaw
  // columns in that row) — also UNTOGGLEABLE. Nodding up/down changes
  // it; turning left/right never does. Named for the glabella, the
  // point between the brows above the nose bridge — eye height. ----
  const DEFAULT_GLABELLA_FRAC = 0.42;
  let glabellaFracByRow = [DEFAULT_GLABELLA_FRAC, DEFAULT_GLABELLA_FRAC, DEFAULT_GLABELLA_FRAC]; // row 0..2

  function getGlabellaLine(poseId) {
    const box = faceBox(poseId);
    return Math.round(box.y0 + glabellaFracByRow[rowOf(poseId)] * box.h);
  }
  function setGlabellaLine(poseId, y) {
    const row = rowOf(poseId);
    const box = faceBox(poseId);
    const clamped = Math.max(box.y0, Math.min(box.y1, Math.round(y)));
    glabellaFracByRow[row] = box.h > 0 ? (clamped - box.y0) / box.h : 0.42;
    emit();
  }

  // ---- face origin: intersection of midline + glabella line ----
  // The point between the eyes, in the nose-bridge dip. Pure convenience
  // read — not separately stored, falls out of the two lines above.
  function computeFaceOrigin(poseId) {
    return [getMidline(poseId), getGlabellaLine(poseId)];
  }

  // ---- per-type rules (persistent, shared defaults, editable) ----
  let rules = {
    eye:  { gap: 6,  farShrink: 0.5, farHideAtProfile: true, nearProfileScale: 0.75, snapAtProfile: true },
    brow: { gap: 6,  farShrink: 0.6, farHideAtProfile: false, nearProfileScale: 0.8,  snapAtProfile: true },
    ear:  { gap: 32, farShrink: 1.0, farHideAtProfile: true, nearProfileScale: 1.0,  snapAtProfile: false },
  };
  function getRule(type) { return { ...rules[type] }; }
  function setRule(type, partial) { rules[type] = { ...rules[type], ...partial }; emit(); }

  // ---- art mirroring: left's PIXELS mirror right's, by feature TYPE ----
  // Separate from position overrides above: this governs whether left's
  // painted art is a live horizontal flip of right's, or independently
  // paintable. On by default (max constraint); uncheck per type to let
  // left diverge visually while position still follows the shared
  // midline/glabella-line rules (unless THOSE are also unchecked).
  // Per-pose art mirroring: { def: global default, px: { poseId: bool override } }
  // isArtMirrored(type, poseId?) — poseId optional; falls back to .def
  // setArtMirrored(type, val, poseId?) — if poseId omitted, sets global default + clears overrides
  let artMirror = {
    eye:  { def: true,  px: {} },
    brow: { def: true,  px: {} },
    ear:  { def: true,  px: {} },
  };
  function isArtMirrored(type, poseId) {
    const m = artMirror[type];
    if (!m) return false;
    if (poseId !== undefined && poseId in m.px) return m.px[poseId];
    return m.def;
  }
  function setArtMirrored(type, val, poseId) {
    if (!artMirror[type]) return;
    if (poseId === undefined || poseId === null) {
      artMirror[type].def = !!val;
      artMirror[type].px = {};
    } else {
      // Store override only when it differs from default
      if (val === artMirror[type].def) {
        delete artMirror[type].px[poseId];
      } else {
        artMirror[type].px[poseId] = !!val;
      }
    }
    emit();
  }
  // Whether this pose has a per-pose override (differs from global default)
  function hasArtMirrorOverride(type, poseId) {
    return artMirror[type] ? (poseId in artMirror[type].px) : false;
  }

  // ---- per pose+feature override lock ----
  // Default: LOCKED (rule governs, mirror enforced, left side can't be
  // independently drawn). Explicitly unlocking a specific pose+type lets
  // that ONE pose's feature be hand-placed / hand-drawn independently.
  let overrides = {}; // `${poseId}:${type}` -> true if unlocked
  function key(poseId, type) { return `${poseId}:${type}`; }
  function isOverridden(poseId, type) { return !!overrides[key(poseId, type)]; }
  function setOverridden(poseId, type, val) {
    if (val) overrides[key(poseId, type)] = true;
    else delete overrides[key(poseId, type)];
    emit();
  }

  // ---- pose geometry helpers ----
  function yawInfo(poseId) {
    const { col } = Features.POSE_XY[poseId];
    // -2..+2, negative = left turn, positive = right turn (screen sense)
    const turn = col - 2;
    const isProfile = Math.abs(turn) === 2;
    const isQuarter = Math.abs(turn) === 1;
    return { turn, isProfile, isQuarter, towardRight: turn > 0, towardLeft: turn < 0 };
  }

  // For a given turn direction, which screen side is "near" (facing
  // camera, foreshortened less) and which is "far" (turned away)?
  // Turning right (toward screen-right) means the RIGHT side is nearer
  // to edge-on... actually the FAR side is the one rotating away from
  // camera, which is the side the face is turning TOWARD (it recedes).
  // Concretely, matching the spec: turning right -> right eye is far
  // (shrinks/hides), left eye is near (stays fuller, snaps to axis).
  function sides(poseId) {
    const { towardRight, towardLeft } = yawInfo(poseId);
    if (towardRight) return { near: "l", far: "r" };
    if (towardLeft) return { near: "r", far: "l" };
    return { near: null, far: null }; // front: no near/far distinction
  }

  // ---- computed geometry ----
  function computeSize(poseId, sideKey, type) {
    if (isOverridden(poseId, type)) return 1; // overridden poses use stored size, not rule
    const rule = rules[type];
    const { isProfile, isQuarter } = yawInfo(poseId);
    const { near, far } = sides(poseId);
    if (!near) return 1; // front pose: full size both sides

    if (isProfile) {
      if (sideKey === far) return 0; // hidden (see isHidden)
      if (sideKey === near) return rule.nearProfileScale;
    }
    if (isQuarter) {
      if (sideKey === far) return rule.farShrink;
      if (sideKey === near) return 1;
    }
    return 1;
  }

  function isHidden(poseId, sideKey, type) {
    if (isOverridden(poseId, type)) return false;
    const rule = rules[type];
    const { isProfile } = yawInfo(poseId);
    const { far } = sides(poseId);
    return isProfile && rule.farHideAtProfile && sideKey === far;
  }

  function computeAnchor(poseId, sideKey, type) {
    if (isHidden(poseId, sideKey, type)) return null;

    const featureType = `${type}_${sideKey}`;
    const { w, h } = Features.TYPES[featureType];
    const mid = getMidline(poseId);
    const rule = rules[type];
    const { isProfile } = yawInfo(poseId);
    const { near } = sides(poseId);
    const scale = computeSize(poseId, sideKey, type);
    const effW = w * scale, effH = h * scale;

    // Vertical position, chained per the anatomical order:
    //   glabella line -> eyes (center at-or-below it)
    //                 -> brows (bottom at-or-above eyes' top, plus gap)
    // Ears keep their own configured Y (rules only move them
    // horizontally relative to the midline).
    let baseY;
    if (type === "eye") {
      const naturalTopY = getGlabellaLine(poseId) - effH / 2; // centers ON the line by default
      baseY = clampEyeCenterBelowGlabella(poseId, naturalTopY, effH);
    } else if (type === "brow") {
      // Eyes' current box (same side, same pose) is the reference brows
      // sit above. We recurse into eye geometry directly rather than via
      // computeAnchor to avoid infinite mutual recursion.
      const eyeH = Features.TYPES[`eye_${sideKey}`].h * computeSize(poseId, sideKey, "eye");
      const eyeNaturalTopY = getGlabellaLine(poseId) - eyeH / 2;
      const eyeTopY = clampEyeCenterBelowGlabella(poseId, eyeNaturalTopY, eyeH);
      const browNaturalTopY = Features.getSlot(poseId, featureType).anchor[1];
      baseY = clampBrowAboveEyes(poseId, browNaturalTopY, effH, eyeTopY);
    } else {
      // ear — optionally snap vertical center to the glabella line (ear
      // height ≈ eye height, anatomically). effH already accounts for scale.
      baseY = (type === "ear" && chainRules.earsAtGlabella)
        ? getGlabellaLine(poseId) - effH / 2
        : Features.getSlot(poseId, featureType).anchor[1];
    }

    // At full profile with snapAtProfile: the near-side instance sits
    // FLUSH against the midline (no gap). Otherwise use the configured
    // gap, mirrored so screen-left sits left-of-midline, screen-right
    // sits right-of-midline.
    let gapNow = rule.gap;
    if (isProfile && rule.snapAtProfile && sideKey === near) gapNow = 0;

    // Screen-right side sits to the right of the midline; screen-left
    // sits to the left. At full profile-right the midline itself is
    // flush on the face box's right edge, so the near (left) eye
    // naturally lands snug against it — no special case needed.
    const x = sideKey === "r" ? mid + gapNow : mid - gapNow - effW;

    // Clamp result so the feature can never stray outside the composition
    // frame, regardless of gap slider value. The gap slider is NOT changed
    // — only the computed position is capped at the frame boundary.
    const clampedX = Math.max(0, Math.min(FRAME - effW, Math.round(x)));
    const clampedY = Math.max(0, Math.min(FRAME - effH, Math.round(baseY)));
    return [clampedX, clampedY];
  }

  // ---- single (non-bilateral) governed features: nose, mouth ----
  // Same vertical-chain idea, no midline/gap/hide logic (they're centered
  // on the midline directly, one box, not two sides).
  function computeSingleAnchor(poseId, type) {
    const { w, h } = Features.TYPES[type];
    const mid = getMidline(poseId);
    const stored = Features.getSlot(poseId, type).anchor;

    let topY = stored[1];
    if (type === "nose") {
      topY = clampNoseBelowGlabella(poseId, topY);
    } else if (type === "mouth") {
      const noseTopY = clampNoseBelowGlabella(poseId, Features.getSlot(poseId, "nose").anchor[1]);
      const noseH = Features.TYPES.nose.h;
      topY = clampMouthBelowNose(poseId, topY, noseTopY, noseH);
    }
    // Yaw shift: at profile/quarter poses the nose and mouth offset toward
    // the near (protruding) side. centerFrac is the fraction of the feature
    // width that sits LEFT of the midline — 0.5 = centered, 0 = left edge
    // flush with midline (entirely right of it at right profile), 1 = right
    // edge flush (entirely left at left profile).
    //   turn = col-2:  -2 (pl) -1 (ql) 0 (front) +1 (qr) +2 (pr)
    //   centerFrac = 0.5 - turn * shift
    // With default noseYawShift=0.25: at pr centerFrac=0 → nose exclusively
    // right of midline; at pl centerFrac=1 → exclusively left. ✓
    const { turn } = yawInfo(poseId);
    const shift = type === "nose" ? chainRules.noseYawShift : chainRules.mouthYawShift;
    // Nose protrudes toward the near/forward side: left edge at midline at
    // full profile → centerFrac = 0.5 - turn*shift.
    // Mouth recedes behind the nose tip, sitting on the far side of the
    // midline: right edge at midline at full profile → centerFrac = 0.5 + turn*shift.
    // With shift=0.25 at full right profile (turn=+2):
    //   nose: centerFrac=0  → x=mid      → left edge flush, entirely right ✓
    //   mouth: centerFrac=1 → x=mid-w    → right edge flush, entirely left ✓
    const centerFrac = type === "nose"
      ? Math.max(0, Math.min(1, 0.5 - turn * shift))
      : Math.max(0, Math.min(1, 0.5 + turn * shift));
    // Clamp to frame — nose and mouth can never go partially out of bounds
    // regardless of yaw shift or slider values.
    const x = Math.max(0, Math.min(FRAME - w, Math.round(mid - w * centerFrac)));
    const y = Math.max(0, Math.min(FRAME - h, Math.round(topY)));
    return [x, y];
  }

  // ---- vertical anatomical chain ----
  // Each stage's box is constrained relative to the one above it. All
  // ON by default (max constrained); each has its own checkbox to relax.
  //   glabella line
  //     -> EYES: box CENTER at-or-BELOW glabella line
  //     -> BROWS: box BOTTOM at-or-ABOVE eyes' box TOP, plus a gap
  //     -> NOSE: box TOP at-or-BELOW glabella line
  //        -> MOUTH: box TOP at-or-BELOW nose's box BOTTOM
  let chainRules = {
    eyesBelowGlabella: true,
    browsAboveEyes: true,
    browGap: 2,          // px between brow's bottom and eye's top, when constrained
    noseBelowGlabella: true,
    mouthBelowNose: true,
    // Yaw shift: how much the horizontal centering of nose/mouth moves per
    // turn unit (turn = col-2, range -2..+2). At shift=0.25 and full right
    // profile (turn=+2), centerFrac = 0.5 - 2*0.25 = 0 → nose left edge
    // flush with midline, entirely right of it. Mirror logic for left profile.
    noseYawShift: 0.25,
    mouthYawShift: 0.25,
    // Ear vertical: snap ear centers to the glabella line instead of using
    // their stored Y anchor. Anatomically ears sit at roughly eye height.
    earsAtGlabella: true,
    // Face Y lock: the face box's vertical position is shared across all 5
    // yaw columns within a pitch row — turning left/right doesn't move the
    // head up/down. The center column (front pose) is the authority for each
    // row's Y; all other yaw poses in that row use the same Y. The face X
    // remains free so it can shift horizontally with yaw as needed.
    faceYLock: true,
    // Face width by yaw: display the face at 64 / 85 / 102 px for center /
    // 3/4 / profile columns respectively (50 / 66 / 80% of the 128px frame),
    // always horizontally centred. The artist's canvas stays at 64 px (the
    // center width) and wider poses scale it up. Toggle off to hand-place
    // and size the face freely at its raw canvas dimensions.
    faceWidthByYaw: true,
  };
  function getChainRules() { return { ...chainRules }; }
  function setChainRule(partial) { chainRules = { ...chainRules, ...partial }; emit(); }

  // Apply the chain to a candidate Y (top-left) for a feature box of
  // height `h`, given the constraint kind. Returns a possibly-adjusted Y.
  function clampEyeCenterBelowGlabella(poseId, topY, h) {
    if (!chainRules.eyesBelowGlabella) return topY;
    const glabella = getGlabellaLine(poseId);
    const maxTopYForCenterAtGlabella = glabella - h / 2; // center == glabella
    // "center at-or-below glabella" means center >= glabella (further
    // down the frame = larger Y). So topY must be >= maxTopYForCenterAtGlabella.
    return Math.max(topY, maxTopYForCenterAtGlabella);
  }
  function clampBrowAboveEyes(poseId, browTopY, browH, eyeTopY) {
    if (!chainRules.browsAboveEyes) return browTopY;
    const browBottom = browTopY + browH;
    const maxBrowBottom = eyeTopY - chainRules.browGap;
    if (browBottom <= maxBrowBottom) return browTopY;
    return maxBrowBottom - browH;
  }
  function clampNoseBelowGlabella(poseId, noseTopY) {
    if (!chainRules.noseBelowGlabella) return noseTopY;
    const glabella = getGlabellaLine(poseId);
    return Math.max(noseTopY, glabella);
  }
  function clampMouthBelowNose(poseId, mouthTopY, noseTopY, noseH) {
    if (!chainRules.mouthBelowNose) return mouthTopY;
    const noseBottom = noseTopY + noseH;
    return Math.max(mouthTopY, noseBottom);
  }

  // ---- reset to defaults (preserves pixel art — only rules/anchors) ----
  const DEFAULT_RULES = {
    eye:  { gap: 6,  farShrink: 0.5, farHideAtProfile: true,  nearProfileScale: 0.75, snapAtProfile: true  },
    brow: { gap: 6,  farShrink: 0.6, farHideAtProfile: false, nearProfileScale: 0.8,  snapAtProfile: true  },
    ear:  { gap: 40, farShrink: 1.0, farHideAtProfile: true,  nearProfileScale: 1.0,  snapAtProfile: false },
  };
  const DEFAULT_CHAIN = {
    eyesBelowGlabella: true, browsAboveEyes: true, browGap: 2,
    noseBelowGlabella: true, mouthBelowNose: true,
    noseYawShift: 0.25, mouthYawShift: 0.25, earsAtGlabella: true, faceYLock: true, faceWidthByYaw: true,
  };
  function resetToDefaults() {
    midlineFracByCol  = DEFAULT_MIDLINE_FRAC_BY_COL.slice();
    glabellaFracByRow = [DEFAULT_GLABELLA_FRAC, DEFAULT_GLABELLA_FRAC, DEFAULT_GLABELLA_FRAC];
    rules      = JSON.parse(JSON.stringify(DEFAULT_RULES));
    chainRules = { ...DEFAULT_CHAIN };
    overrides  = {};
    artMirror  = { eye: { def: true, px: {} }, brow: { def: true, px: {} }, ear: { def: true, px: {} } };
    emit();
  }

  const listeners = [];
  function emit() { listeners.forEach((fn) => fn()); }
  function onChange(fn) { listeners.push(fn); }

  function serialize() {
    return {
      midlineFracByCol: midlineFracByCol.slice(),
      glabellaFracByRow: glabellaFracByRow.slice(),
      rules: JSON.parse(JSON.stringify(rules)),
      overrides: { ...overrides },
      artMirror: JSON.parse(JSON.stringify(artMirror)),
      chainRules: { ...chainRules },
    };
  }
  function deserialize(data) {
    if (!data) return;
    if (data.midlineFracByCol) midlineFracByCol = data.midlineFracByCol.slice();
    if (data.glabellaFracByRow) glabellaFracByRow = data.glabellaFracByRow.slice();
    if (data.rules) rules = JSON.parse(JSON.stringify(data.rules));
    if (data.overrides) overrides = { ...data.overrides };
    if (data.artMirror) {
      // Migrate old boolean format: { eye: true } → new format
      const raw = data.artMirror;
      artMirror = {};
      for (const t of ["eye","brow","ear"]) {
        if (raw[t] && typeof raw[t] === "object") {
          artMirror[t] = { def: !!raw[t].def, px: { ...(raw[t].px||{}) } };
        } else {
          artMirror[t] = { def: !!raw[t], px: {} };
        }
      }
    }
    if (data.chainRules) chainRules = { ...chainRules, ...data.chainRules };
    emit();
  }

  return {
    RULE_TYPES, idsFor, faceBox,
    getMidline, setMidline, getGlabellaLine, setGlabellaLine, computeFaceOrigin,
    getRule, setRule,
    isOverridden, setOverridden,
    isArtMirrored, setArtMirrored, hasArtMirrorOverride,
    getChainRules, setChainRule,
    computeAnchor, computeSingleAnchor, computeSize, isHidden,
    computeFaceScale, computeFaceAnchorX, FACE_DISPLAY_W,
    onChange, serialize, deserialize, resetToDefaults,
  };
})();