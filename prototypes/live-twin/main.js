console.info("[main] MAIN VERSION: mask-wired-v2");
// main.js — the whole pipeline, wired.

const statusEl = document.getElementById("currentExpression");

const video = document.getElementById("video");

// Palette calibration piggybacks on the expression calibration window:
// while CALIBRATING we feed masked pixels to Palette, then lock it.
let paletteStarted = false;
let paletteLocked = false;

Tracker.onLandmarks = (points, mask) => {
  const { state, signals, pose } = Expressions.update(points);
  statusEl.textContent = state;
  HUD.update(signals);

  // --- palette calibration lifecycle ---
  if (state === "CALIBRATING") {
    if (!paletteStarted) { Palette.beginCalibration(); paletteStarted = true; }
    if (mask && video.videoWidth) feedPaletteSamples(mask);
  } else if (paletteStarted && !paletteLocked) {
    Palette.finishCalibration();
    paletteLocked = true;
  }

  const bucket = Avatar.update(points, signals, pose, mask, video);
  Editor.setPose(bucket);
  Capture.observe(state);
};

// Sample a scattering of masked video pixels into the palette collector.
const _pcanvas = document.createElement("canvas");
const _pctx = _pcanvas.getContext("2d", { willReadFrequently: true });
function feedPaletteSamples(mask) {
  const mw = mask.width, mh = mask.height;
  if (_pcanvas.width !== mw) { _pcanvas.width = mw; _pcanvas.height = mh; }
  _pctx.drawImage(video, 0, 0, mw, mh);
  const img = _pctx.getImageData(0, 0, mw, mh).data;
  // sample a sparse grid
  for (let y = 0; y < mh; y += 6) {
    for (let x = 0; x < mw; x += 6) {
      const cls = mask.data[y * mw + x];
      if (cls === 0) continue;
      const o = (y * mw + x) * 4;
      Palette.sample(img[o], img[o + 1], img[o + 2], cls);
    }
  }
}

Tracker.start().catch((err) => {
  statusEl.textContent = "CAMERA ERROR";
  console.error("Could not start camera:", err);
});

// Press R to recalibrate (do it with a neutral face!)
document.addEventListener("keydown", (e) => {
  if (e.key.toLowerCase() === "r") {
    Expressions.reset();
  }
});