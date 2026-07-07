// composer.js — draw a pose by stamping each feature's active variant
// (now palette-indexed pixels) at its anchor, in z-order.
//
// Public surface:
//   Composer.render(ctx, poseId, overrides?)
//   Composer.renderContinuous(ctx, yaw, pitch, overrides?)
//   Composer.nearestPose(yaw, pitch)
//   Composer.yawPitchToGrid / interpolatedAnchor / spriteSourcePose

const Composer = (() => {
  const FRAME = Features.FRAME;
  const hexToRgb = (hex) => [
    parseInt(hex.slice(1,3),16), parseInt(hex.slice(3,5),16), parseInt(hex.slice(5,7),16),
  ];

  // Convert a palette-indexed Uint8Array into an ImageData, resolving
  // each index through Palette.colorOf() at draw time. This is WHY
  // recoloring a slot updates every pixel instantly — nothing is baked.
  function toImageData(indices, w, h) {
    const img = new ImageData(w, h);
    const d = img.data;
    // cache hex->rgb per palette slot for this frame's draw
    const cache = new Map();
    for (let i = 0; i < indices.length; i++) {
      const idx = indices[i];
      const o = i * 4;
      if (idx === Palette.TRANSPARENT) { d[o+3] = 0; continue; }
      const hex = Palette.colorOf(idx);
      if (!hex) { d[o+3] = 0; continue; }
      let rgb = cache.get(hex);
      if (!rgb) { rgb = hexToRgb(hex); cache.set(hex, rgb); }
      d[o]=rgb[0]; d[o+1]=rgb[1]; d[o+2]=rgb[2]; d[o+3]=255;
    }
    return img;
  }

  // Does this feature type belong to a rule-governed group (eye_l -> "eye"),
  // and if so which screen side is it? Returns null if ungoverned.
  function ruleInfo(type) {
    const m = type.match(/^(eye|brow|ear)_(l|r)$/);
    return m ? { ruleType: m[1], side: m[2] } : null;
  }

  // Resolve where a feature actually goes: rule-computed anchor/scale
  // when governed and not overridden for this pose, else the feature's
  // own stored anchor/full-size (also the path for ungoverned types
  // like hair/background).
  const SINGLE_CHAIN_TYPES = ["nose", "mouth"];
  function resolvePlacement(poseId, type) {
    const info = ruleInfo(type);
    if (info && !AnchorRules.isOverridden(poseId, info.ruleType)) {
      if (AnchorRules.isHidden(poseId, info.side, info.ruleType)) return null;
      const anchor = AnchorRules.computeAnchor(poseId, info.side, info.ruleType);
      const scale = AnchorRules.computeSize(poseId, info.side, info.ruleType);
      return { anchor, scale };
    }
    if (SINGLE_CHAIN_TYPES.includes(type) && !AnchorRules.isOverridden(poseId, type)) {
      return { anchor: AnchorRules.computeSingleAnchor(poseId, type), scale: 1 };
    }
    // Face: position and scale both come from the anchor rules so that
    // faceYLock and faceWidthByYaw both feed into sprite placement.
    if (type === "face") {
      const box = AnchorRules.faceBox(poseId);
      const scale = AnchorRules.computeFaceScale(poseId);
      return { anchor: [box.x0, box.y0], scale };
    }
    // ungoverned (hair, background, etc.) -> stored anchor
    return { anchor: Features.getSlot(poseId, type).anchor, scale: 1 };
  }

  // Horizontally flip a palette-index buffer (row-reverse), for art
  // mirroring: left's PIXELS become a live flip of right's.
  function flipIndices(px, w, h) {
    const out = new Uint8Array(px.length);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        out[y * w + x] = px[y * w + (w - 1 - x)];
      }
    }
    return out;
  }

  function stampFeature(ctx, poseId, type, variantOverride) {
    const info = ruleInfo(type);
    let sourcePoseId = poseId, sourceType = type, flip = false;

    // Art mirroring: if this is the LEFT side of a rule-governed type
    // and mirroring is on for that type, source the pixels from the
    // RIGHT side (same pose) and flip them, instead of using left's
    // own stored art.
    if (info && info.side === "l" && AnchorRules.isArtMirrored(info.ruleType, poseId)) {
      sourceType = `${info.ruleType}_r`;
      flip = true;
    }

    const slot = Features.getSlot(sourcePoseId, sourceType);
    const name = variantOverride || slot.active;
    // Defensive: a blank active variant that wasn't saved will be missing from
    // slot.variants after load. Fall through to any available array rather than
    // letting px be undefined (which would crash toImageData).
    let px = slot.variants[name] ?? slot.variants[slot.active] ?? Object.values(slot.variants)[0];
    const { w, h } = Features.TYPES[type]; // display size always uses the TARGET type's own dims
    if (!px) px = new Uint8Array(w * h).fill(Palette.TRANSPARENT); // last resort: blank
    if (flip) px = flipIndices(px, w, h);

    const scratch = stampFeature._scratch || (stampFeature._scratch = document.createElement("canvas"));
    scratch.width = w; scratch.height = h;
    scratch.getContext("2d").putImageData(toImageData(px, w, h), 0, 0);
    return scratch;
  }

  function render(ctx, poseId, overrides = {}, skip = []) {
    ctx.clearRect(0, 0, FRAME, FRAME);
    const order = Features.TYPE_IDS.slice().sort((a,b) => Features.TYPES[a].z - Features.TYPES[b].z);
    for (const type of order) {
      if (skip.includes(type)) continue;
      const placement = resolvePlacement(poseId, type);
      if (!placement) continue; // hidden by rule (e.g. far eye at full profile)
      const scratch = stampFeature(ctx, poseId, type, overrides[type]);
      if (placement.scale === 1) {
        ctx.drawImage(scratch, placement.anchor[0], placement.anchor[1]);
      } else {
        const { w, h } = Features.TYPES[type];
        // Face scales in WIDTH only — height stays at canvas h regardless of yaw column.
        const dh = type === "face" ? h : h * placement.scale;
        ctx.drawImage(scratch, placement.anchor[0], placement.anchor[1], w * placement.scale, dh);
      }
    }
  }

  // ---- continuous position, discrete sprite (unchanged logic) ----
  const YAW_BOUNDS = [-0.13, -0.06, 0.06, 0.13];
  const PITCH_BOUNDS = [-0.09, 0.09];
  function bucketIndex(v, bounds) { let i=0; for (;i<bounds.length;i++) if (v<bounds[i]) break; return i; }
  function nearestPose(yaw, pitch) {
    const col = bucketIndex(yaw * -1, YAW_BOUNDS);
    const row = bucketIndex(pitch, PITCH_BOUNDS);
    return Features.LAYOUT[row][col];
  }

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  function yawPitchToGrid(yaw, pitch) {
    const YAW_MIN=-0.20, YAW_MAX=0.20, PITCH_MIN=-0.16, PITCH_MAX=0.16;
    const col = clamp(4 - ((yaw-YAW_MIN)/(YAW_MAX-YAW_MIN))*4, 0, 4);
    const row = clamp(((pitch-PITCH_MIN)/(PITCH_MAX-PITCH_MIN))*2, 0, 2);
    return { col, row };
  }
  function interpolatedAnchor(type, col, row) {
    const c0=Math.floor(col), r0=Math.floor(row), c1=Math.min(4,c0+1), r1=Math.min(2,r0+1);
    const tx=col-c0, ty=row-r0;
    const a00=Features.getSlot(Features.LAYOUT[r0][c0],type).anchor;
    const a10=Features.getSlot(Features.LAYOUT[r0][c1],type).anchor;
    const a01=Features.getSlot(Features.LAYOUT[r1][c0],type).anchor;
    const a11=Features.getSlot(Features.LAYOUT[r1][c1],type).anchor;
    const lerp=(p,q,t)=>p+(q-p)*t;
    const topX=lerp(a00[0],a10[0],tx), topY=lerp(a00[1],a10[1],tx);
    const botX=lerp(a01[0],a11[0],tx), botY=lerp(a01[1],a11[1],tx);
    return [lerp(topX,botX,ty), lerp(topY,botY,ty)];
  }
  function spriteSourcePose(col, row) {
    return Features.LAYOUT[Math.round(clamp(row,0,2))][Math.round(clamp(col,0,4))];
  }
  // Resolve the display anchor for a single type in continuous space,
  // consistent with how render() places it in discrete mode.
  function continuousAnchor(type, col, row, spritePose) {
    const info = ruleInfo(type);
    if (info && !AnchorRules.isOverridden(spritePose, info.ruleType)) {
      return AnchorRules.computeAnchor(spritePose, info.side, info.ruleType);
    }
    if (SINGLE_CHAIN_TYPES.includes(type) && !AnchorRules.isOverridden(spritePose, type)) {
      return AnchorRules.computeSingleAnchor(spritePose, type);
    }
    if (type === "face") {
      // Both X and Y come from the nearest pose's faceBox — this picks up
      // faceWidthByYaw (centred X) and faceYLock (shared Y per pitch row).
      const box = AnchorRules.faceBox(spritePose);
      return [box.x0, box.y0];
    }
    return interpolatedAnchor(type, col, row);
  }

  // Bilinearly interpolate the DISPLAYED anchor AND scale across the 4
  // surrounding discrete poses. Returns { anchor, scale } or null if all
  // 4 corners are hidden.
  //
  // Key subtlety for left-side bilateral features: the anchor top-left X
  // is `mid - gap - effW`, which depends on scale (effW = w*scale). If we
  // naively interpolate top-lefts computed at different scales we get a
  // positional error. Instead we interpolate the NEAR EDGE (right edge =
  // anchor_x + w*scale = mid - gap regardless of scale) and recompute the
  // top-left after interpolating the scale. Right-side and ungoverned types
  // use the top-left directly (it equals mid+gap, scale-independent).
  //
  // Frame clamping is applied to the final interpolated position — this
  // catches cases where a transition between clamped corners produces an
  // out-of-bounds result.
  function interpolatedDisplayScaleAndAnchor(type, col, row) {
    const c0 = Math.floor(col), r0 = Math.floor(row);
    const c1 = Math.min(4, c0 + 1), r1 = Math.min(2, r0 + 1);
    const tx = col - c0, ty = row - r0;
    const lerp = (p, q, t) => p + (q - p) * t;
    const info = ruleInfo(type);
    const { w, h } = Features.TYPES[type];
    const leftSide = info && info.side === "l";

    function dataAt(c, r) {
      const poseId = Features.LAYOUT[r][c];
      if (info && !AnchorRules.isOverridden(poseId, info.ruleType)) {
        if (AnchorRules.isHidden(poseId, info.side, info.ruleType)) return null;
        const sc  = AnchorRules.computeSize(poseId, info.side, info.ruleType);
        const anc = AnchorRules.computeAnchor(poseId, info.side, info.ruleType);
        if (!anc) return null;
        // Left-side: refX = near (right) edge = anc_x + w*sc = mid - gap.
        // Right-side: refX = top-left = anc_x = mid + gap  (scale-independent).
        return { refX: leftSide ? anc[0] + w * sc : anc[0], topY: anc[1], sc };
      }
      if (SINGLE_CHAIN_TYPES.includes(type) && !AnchorRules.isOverridden(poseId, type)) {
        const anc = AnchorRules.computeSingleAnchor(poseId, type);
        return { refX: anc[0], topY: anc[1], sc: 1 };
      }
      if (type === "face") {
        const box = AnchorRules.faceBox(poseId);
        return { refX: box.x0, topY: box.y0, sc: AnchorRules.computeFaceScale(poseId) };
      }
      const anc = Features.getSlot(poseId, type).anchor;
      return { refX: anc[0], topY: anc[1], sc: 1 };
    }

    const d00 = dataAt(c0, r0), d10 = dataAt(c1, r0);
    const d01 = dataAt(c0, r1), d11 = dataAt(c1, r1);
    if (!d00 && !d10 && !d01 && !d11) return null; // all hidden
    // Fill null corners (hidden at profile) with nearest non-null fallback.
    const fb = d00 || d10 || d01 || d11;
    const [b00, b10, b01, b11] = [d00||fb, d10||fb, d01||fb, d11||fb];

    const scale = lerp(lerp(b00.sc, b10.sc, tx), lerp(b01.sc, b11.sc, tx), ty);
    const refX  = lerp(lerp(b00.refX, b10.refX, tx), lerp(b01.refX, b11.refX, tx), ty);
    const topY  = lerp(lerp(b00.topY, b10.topY, tx), lerp(b01.topY, b11.topY, tx), ty);

    // Convert reference X back to top-left.
    const topX = leftSide ? refX - w * scale : refX;

    const effW = w * scale;
    // Face scales in width only — clamp Y against unscaled height.
    const effH = type === "face" ? h : h * scale;
    const anchorX = Math.max(0, Math.min(FRAME - Math.max(effW, 1), topX));
    const anchorY = Math.max(0, Math.min(FRAME - Math.max(effH, 1), topY));
    return { anchor: [anchorX, anchorY], scale };
  }

  // Backward-compat wrapper — returns just the anchor.
  function interpolatedDisplayAnchor(type, col, row) {
    const r = interpolatedDisplayScaleAndAnchor(type, col, row);
    return r ? r.anchor : null;
  }

  // displayMode: "interp"  — nearest-pose art, anchors bilinearly interpolated
  //                          from the actual displayed values at each discrete pose
  //                          (rule-computed for governed features, stored for others).
  //                          This is the DEFAULT — position moves smoothly through
  //                          the real composition values at all 15 keyframes.
  //              "morph"   — bilinear blend of the 4 surrounding poses' pixel art
  //              "anchors" — anchors only, no art drawn
  //              "sprite"  — legacy: nearest-pose art at that pose's rule-computed
  //                          anchors (no interpolation between poses)
  // renderContinuous(ctx, yaw, pitch, overrides?, skip?, blendFactor?)
  // blendFactor 0..1 — 0=nearest-sprite art at interpolated anchors (sharp),
  //                     1=full bilinear pixel morph between 4 surrounding poses.
  //                     Values between smoothly blend both approaches.
  function renderContinuous(ctx, yaw, pitch, overrides = {}, skip = [], blendFactor = 0) {
    const { col, row } = yawPitchToGrid(yaw, pitch);
    ctx.clearRect(0, 0, FRAME, FRAME);
    const spritePose = spriteSourcePose(col, row);
    const blend = Math.max(0, Math.min(1, blendFactor));

    const order = Features.TYPE_IDS.slice().sort((a,b) => Features.TYPES[a].z - Features.TYPES[b].z);

    // Bilinear corner weights for morph
    const c0=Math.floor(col), r0=Math.floor(row);
    const c1=Math.min(4,c0+1), r1=Math.min(2,r0+1);
    const tx=col-c0, ty=row-r0;
    const corners = [
      { pose: Features.LAYOUT[r0][c0], w: (1-tx)*(1-ty) },
      { pose: Features.LAYOUT[r0][c1], w:    tx *(1-ty) },
      { pose: Features.LAYOUT[r1][c0], w: (1-tx)*ty     },
      { pose: Features.LAYOUT[r1][c1], w:    tx *ty     },
    ].filter(c => c.w > 0.005);

    for (const type of order) {
      if (skip.includes(type)) continue;

      // Anchor and scale are always bilinearly interpolated (the base "interp" behavior)
      const result = interpolatedDisplayScaleAndAnchor(type, col, row);
      if (!result) continue;
      const { anchor, scale } = result;
      if (scale < 0.01) continue;
      const { w, h } = Features.TYPES[type];
      const dh = type === "face" ? h : h * scale;

      if (blend < 0.005) {
        // Pure nearest-sprite — draw once at full opacity
        const scratch = stampFeature(ctx, spritePose, type, overrides[type]);
        ctx.drawImage(scratch, anchor[0], anchor[1], w * scale, dh);
      } else if (blend > 0.995) {
        // Pure morph — draw each corner at bilinear weight
        for (const { pose, w: alpha } of corners) {
          ctx.globalAlpha = alpha;
          const scratch = stampFeature(ctx, pose, type, overrides[type]);
          ctx.drawImage(scratch, anchor[0], anchor[1], w * scale, dh);
        }
        ctx.globalAlpha = 1;
      } else {
        // Mixed: nearest sprite at (1-blend), morph corners at blend
        ctx.globalAlpha = 1 - blend;
        const nearScratch = stampFeature(ctx, spritePose, type, overrides[type]);
        ctx.drawImage(nearScratch, anchor[0], anchor[1], w * scale, dh);
        for (const { pose, w: alpha } of corners) {
          ctx.globalAlpha = alpha * blend;
          const scratch = stampFeature(ctx, pose, type, overrides[type]);
          ctx.drawImage(scratch, anchor[0], anchor[1], w * scale, dh);
        }
        ctx.globalAlpha = 1;
      }
    }
    return { col, row, spritePose };
  }

  return { render, nearestPose, renderContinuous, yawPitchToGrid,
    interpolatedAnchor, interpolatedDisplayAnchor, interpolatedDisplayScaleAndAnchor, spriteSourcePose };
})();