// avatar.js — the pixel twin, v6: "pixelated portrait + sprite overlay".
//
// NEW MODEL (overhaul):
//   1. The segmentation mask defines the BODY. Every non-background
//      pixel of the video is pixelated into the 64x64 grid — hair, face,
//      neck, shoulders, exactly as the camera sees them. No hull, no
//      crown reconstruction. The mask knows your real outline.
//   2. Colors map through Palette (locked during calibration), so the
//      portrait is realistic-derived but stable and art-directable.
//   3. Landmarks are ONLY puppet strings now: they place expression
//      sprites (eyes, brows, mouth) on top of the pixel portrait.
//
// Head roll still rotates the composited head as a bitmap (crisp).
//
// Public surface:
//   Avatar.update(points, signals, pose, mask, video) -> bucket
//   Avatar.setDebug(bool)

const Avatar = (() => {
  const W = 64;
  const H = 64;
  const SHOW_MASK_DIAG = false;
  console.info("[avatar] AVATAR VERSION: portrait-overhaul-v6");

  const canvas = document.getElementById("avatar");
  canvas.width = W;
  canvas.height = H;
  const screen = canvas.getContext("2d", { willReadFrequently: true });

  // buffers
  const buf = document.createElement("canvas");
  buf.width = W; buf.height = H;
  const comp = buf.getContext("2d", { willReadFrequently: true });
  comp.imageSmoothingEnabled = false;

  const headBuf = document.createElement("canvas");
  headBuf.width = W; headBuf.height = H;
  const ctx = headBuf.getContext("2d", { willReadFrequently: true });

  // downscale scratch: draw the video small, read pixels
  const small = document.createElement("canvas");
  small.width = W; small.height = H;
  const sctx = small.getContext("2d", { willReadFrequently: true });

  const IDX = {
    eyeR_top: 159, eyeR_bot: 145, eyeR_out: 33, eyeR_in: 133,
    eyeL_top: 386, eyeL_bot: 374, eyeL_out: 263, eyeL_in: 362,
    browR: 105, browL: 334,
    lip_top: 13, lip_bot: 14,
    forehead: 10, chin: 152,
  };

  const YAW_QUARTER = 0.06, YAW_PROFILE = 0.13;
  const PITCH_D1 = 0.07, PITCH_D2 = 0.14, PITCH_U1 = 0.06, PITCH_U2 = 0.12;

  function poseBucket(pose) {
    let yaw = "f";
    if (pose.yaw > YAW_PROFILE) yaw = "pl";
    else if (pose.yaw > YAW_QUARTER) yaw = "l";
    else if (pose.yaw < -YAW_PROFILE) yaw = "pr";
    else if (pose.yaw < -YAW_QUARTER) yaw = "r";
    let pitch = "m";
    if (pose.pitch > PITCH_D2) pitch = "dd";
    else if (pose.pitch > PITCH_D1) pitch = "d";
    else if (pose.pitch < -PITCH_U2) pitch = "uu";
    else if (pose.pitch < -PITCH_U1) pitch = "u";
    return `${yaw}_${pitch}`;
  }

  // ---- framing: where the person sits in the grid ----
  // We compute the mask bbox (person extent) and fit it into the grid
  // with a little headroom, so the portrait is centered and consistent.
  let frame = null; // {ox, oy, scale} mapping video-norm -> grid

  function computeFrame(mask) {
    if (!mask) { frame = null; return; }
    const { data, width: mw, height: mh } = mask;
    let minX = mw, maxX = 0, minY = mh, maxY = 0, any = false;
    // mask class ids: 0 bg, else person. sample coarsely for speed.
    for (let y = 0; y < mh; y += 2) {
      for (let x = 0; x < mw; x += 2) {
        if (data[y * mw + x] !== 0) {
          any = true;
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
      }
    }
    if (!any) { frame = null; return; }
    // normalized bbox
    const nx0 = minX / mw, nx1 = maxX / mw, ny0 = minY / mh, ny1 = maxY / mh;
    const bw = nx1 - nx0, bh = ny1 - ny0;
    // fit with headroom; person occupies ~86% of the grid, top-biased
    const pad = 0.07;
    const span = Math.max(bw, bh) / (1 - pad * 2);
    const scale = 1 / span; // norm units -> grid fraction
    const cx = (nx0 + nx1) / 2, cy = (ny0 + ny1) / 2;
    frame = { cx, cy, scale, mw, mh };
  }

  // ---- pixelate the masked feed into headBuf ----
  const CLASS_BG = 0;
  function drawPortrait(video, mask) {
    if (!frame || !mask) return;
    const { data, width: mw, height: mh } = mask;

    // draw whole video into the small canvas ONCE (downscaled), read it
    sctx.imageSmoothingEnabled = true; // smooth downsample = averaged pixels
    // We draw the framed sub-region of the video so the person fills grid.
    // source rect in video pixels:
    const sw = video.videoWidth, sh = video.videoHeight;
    const halfN = 0.5 / frame.scale; // half-span in norm units
    const sx0 = (frame.cx - halfN) * sw;
    const sy0 = (frame.cy - halfN) * sh;
    const sSize = (1 / frame.scale) * sw; // square-ish crop (sw~sh assumed close)
    const sSizeY = (1 / frame.scale) * sh;

    // mirror horizontally to match preview: flip via negative scale
    sctx.save();
    sctx.clearRect(0, 0, W, H);
    sctx.translate(W, 0);
    sctx.scale(-1, 1);
    sctx.drawImage(video, sx0, sy0, sSize, sSizeY, 0, 0, W, H);
    sctx.restore();

    const img = sctx.getImageData(0, 0, W, H);
    const d = img.data;

    // For each grid pixel, find the corresponding mask pixel; if it's
    // background, make transparent; else map its color through Palette.
    for (let gy = 0; gy < H; gy++) {
      for (let gx = 0; gx < W; gx++) {
        const o = (gy * W + gx) * 4;
        // grid pixel -> normalized (mirrored) -> mask pixel
        // mirror: the small canvas was flipped, so grid gx corresponds
        // to un-flipped source column (W-1-gx).
        const srcGx = W - 1 - gx;
        const nX = frame.cx - halfN + (srcGx / W) / frame.scale;
        const nY = frame.cy - halfN + (gy / H) / frame.scale;
        const mx = (nX * mw) | 0, my = (nY * mh) | 0;
        let bg = true;
        if (mx >= 0 && mx < mw && my >= 0 && my < mh) {
          bg = data[my * mw + mx] === CLASS_BG;
        }
        if (bg) { d[o + 3] = 0; continue; }
        const mapped = Palette.isReady()
          ? Palette.nearest(d[o], d[o + 1], d[o + 2])
          : [d[o], d[o + 1], d[o + 2]];
        d[o] = mapped[0]; d[o + 1] = mapped[1]; d[o + 2] = mapped[2]; d[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  // ---- landmark -> grid mapping (same framing as the portrait) ----
  function lm(pt) {
    // pt normalized un-mirrored; portrait is mirrored, so mirror x.
    const halfN = 0.5 / frame.scale;
    const nx = 1 - pt.x, ny = pt.y;
    return {
      x: (nx - (frame.cx - halfN)) * frame.scale * W,
      y: (ny - (frame.cy - halfN)) * frame.scale * H,
    };
  }

  // ---- palette-driven sprite colors ----
  function spritePalette() {
    const skin = Palette.bySemantic("skin", 0);
    const hair = Palette.bySemantic("hair", 0);
    const darken = (c, m) => c.map((v) => Math.round(v * m));
    const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;
    return {
      k: rgb(darken(hair, 0.5)),
      w: "rgb(245,245,245)",
      m: "rgb(70,30,35)",
      n: rgb(darken(skin, 0.72)),
      d: rgb(darken(skin, 0.5)),
      h: rgb(hair),
    };
  }

  // ---- expression sprite overlays (landmarks place them) ----
  const rect = (x, y, w, h, color) => { ctx.fillStyle = color; ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)); };

  function drawEyes(dp, signals, palette) {
    const { SPRITES, blit } = Sprites;
    const eyes = [
      { top: IDX.eyeR_top, bot: IDX.eyeR_bot, out: IDX.eyeR_out, inn: IDX.eyeR_in, closed: signals.eye_right_closed },
      { top: IDX.eyeL_top, bot: IDX.eyeL_bot, out: IDX.eyeL_out, inn: IDX.eyeL_in, closed: signals.eye_left_closed },
    ];
    const widths = eyes.map((e) => Math.abs(lm(dp[e.out]).x - lm(dp[e.inn]).x));
    const maxW = Math.max(...widths, 0.0001);
    eyes.forEach((e, i) => {
      const ratio = widths[i] / maxW;
      if (ratio < 0.4) return;
      const t = lm(dp[e.top]), b = lm(dp[e.bot]);
      const cx = (t.x + b.x) / 2, cy = (t.y + b.y) / 2;
      const level = e.closed >= 1 ? "closed" : e.closed >= 0.5 ? "half" : "open";
      const width = ratio < 0.75 ? "narrow" : "wide";
      const sprite = SPRITES.eye[width][level];
      blit(ctx, sprite, cx - sprite[0].length / 2, cy - 1, palette);
    });
  }

  function drawBrows(dp, signals, palette) {
    const { SPRITES, blit } = Sprites;
    const level = signals.brows_up >= 1 ? "raised" : signals.frown >= 1 ? "angry" : "neutral";
    const sprite = SPRITES.brow[level];
    const lift = signals.brows_up >= 1 ? 2 : signals.brows_up >= 0.5 ? 1 : 0;
    for (const i of [IDX.browR, IDX.browL]) {
      const p = lm(dp[i]);
      blit(ctx, sprite, p.x - sprite[0].length / 2, p.y - lift, palette);
    }
  }

  function drawMouth(dp, signals, palette) {
    const { SPRITES, blit } = Sprites;
    const top = lm(dp[IDX.lip_top]), bot = lm(dp[IDX.lip_bot]);
    const cx = (top.x + bot.x) / 2, cy = (top.y + bot.y) / 2;
    let sprite;
    if (signals.pucker >= 1) sprite = SPRITES.mouth.pucker;
    else if (signals.mouth_open >= 2) sprite = SPRITES.mouth.open_wide;
    else if (signals.mouth_open >= 1) sprite = SPRITES.mouth.open;
    else if (signals.smile_curl >= 1) sprite = SPRITES.mouth.smile;
    else if (signals.frown >= 1) sprite = SPRITES.mouth.frown;
    else sprite = SPRITES.mouth.neutral;
    blit(ctx, sprite, cx - sprite[0].length / 2, cy - sprite.length / 2, palette);
  }

  let debug = false;
  function setDebug(v) { debug = !!v; }

  // ---- public ----
  function update(points, signals, pose, mask, video) {
    if (!points || !signals || !pose || !video) {
      canvas.classList.add("dim");
      return null;
    }
    canvas.classList.remove("dim");

    computeFrame(mask);
    if (!frame) { screen.clearRect(0, 0, W, H); return poseBucket(pose); }

    const bucket = poseBucket(pose);
    const palette = spritePalette();
    const dp = points; // no deroll needed; portrait is mirrored feed

    // 1. pixel portrait (body) from the masked feed
    ctx.clearRect(0, 0, W, H);
    drawPortrait(video, mask);

    // 2. expression sprites on top, placed by landmarks
    drawBrows(dp, signals, palette);
    drawEyes(dp, signals, palette);
    drawMouth(dp, signals, palette);

    // 3. rotate the whole composite by head roll (bitmap, crisp)
    let roll = Math.max(-0.6, Math.min(0.6, -pose.roll));
    if (Math.abs(roll) < 0.05) roll = 0;
    roll = Math.round(roll / 0.09) * 0.09;
    const PIVOT = { x: W / 2, y: H - 2 };
    comp.clearRect(0, 0, W, H);
    comp.save();
    comp.translate(PIVOT.x, PIVOT.y);
    comp.rotate(roll);
    comp.translate(-PIVOT.x, -PIVOT.y);
    comp.drawImage(headBuf, 0, 0);
    comp.restore();

    // 4. alpha snap + present
    const out = comp.getImageData(0, 0, W, H);
    const od = out.data;
    for (let i = 3; i < od.length; i += 4) od[i] = od[i] >= 128 ? 255 : 0;
    screen.putImageData(out, 0, 0);

    return bucket;
  }

  return { update, setDebug };
})();