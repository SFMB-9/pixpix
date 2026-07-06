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
  // like face/hair/background).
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
    // ungoverned, or explicitly overridden for this pose -> stored anchor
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
    if (info && info.side === "l" && AnchorRules.isArtMirrored(info.ruleType)) {
      sourceType = `${info.ruleType}_r`;
      flip = true;
    }

    const slot = Features.getSlot(sourcePoseId, sourceType);
    const name = variantOverride || slot.active;
    let px = slot.variants[name] || slot.variants[slot.active];
    const { w, h } = Features.TYPES[type]; // display size always uses the TARGET type's own dims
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
        ctx.drawImage(scratch, placement.anchor[0], placement.anchor[1], w*placement.scale, h*placement.scale);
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
  function renderContinuous(ctx, yaw, pitch, overrides = {}, skip = []) {
    const { col, row } = yawPitchToGrid(yaw, pitch);
    ctx.clearRect(0, 0, FRAME, FRAME);
    const order = Features.TYPE_IDS.slice().sort((a,b) => Features.TYPES[a].z - Features.TYPES[b].z);
    const spritePose = spriteSourcePose(col, row);
    for (const type of order) {
      if (skip.includes(type)) continue;
      const info = ruleInfo(type);
      if (info && !AnchorRules.isOverridden(spritePose, info.ruleType)) {
        // Rule-governed: hide/show is a discrete decision (can't blend a
        // culled eye into existence), evaluated at the nearest pose —
        // same nearest-pose treatment renderContinuous already gives
        // sprite selection. Anchor position itself still uses the
        // rule's computed value for that nearest pose (not interpolated
        // across poses, since the rule already derives it from a
        // continuously-adjustable axis rather than raw stored points).
        if (AnchorRules.isHidden(spritePose, info.side, info.ruleType)) continue;
        const anchor = AnchorRules.computeAnchor(spritePose, info.side, info.ruleType);
        const scale = AnchorRules.computeSize(spritePose, info.side, info.ruleType);
        const scratch = stampFeature(ctx, spritePose, type, overrides[type]);
        if (scale === 1) ctx.drawImage(scratch, anchor[0], anchor[1]);
        else {
          const { w, h } = Features.TYPES[type];
          ctx.drawImage(scratch, anchor[0], anchor[1], w*scale, h*scale);
        }
        continue;
      }
      // ungoverned or overridden: original interpolated-anchor behavior
      const scratch = stampFeature(ctx, spritePose, type, overrides[type]);
      const anchor = interpolatedAnchor(type, col, row);
      ctx.drawImage(scratch, anchor[0], anchor[1]);
    }
    return { col, row, spritePose };
  }

  return { render, nearestPose, renderContinuous, yawPitchToGrid, interpolatedAnchor, spriteSourcePose };
})();