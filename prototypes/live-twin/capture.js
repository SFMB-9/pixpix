// capture.js — decides WHEN a photo happens, then takes it.
//
// Public surface:
//   Capture.observe(state) -> feed it the classified state every frame
//
// Policy: capture when a state (a) is a real expression, (b) has held
// stable for HOLD_MS, and (c) differs from the last state we captured.
// Re-arming: returning to NEUTRAL re-arms every expression, so you can
// capture SMILE, rest, then capture a *better* SMILE.

const Capture = (() => {
  const video = document.getElementById("video");
  const gallery = document.getElementById("gallery");

  const HOLD_MS = 400;          // expression must survive this long
  const IGNORE = new Set(["NO_FACE", "CALIBRATING", "NEUTRAL", "HEAD_TURNED"]);

  // ---- stability tracking ----
  let candidate = null;     // state we're currently timing
  let candidateSince = 0;   // when it first appeared
  let lastCaptured = null;  // last state that produced a photo

  function observe(state) {
    // Neutral re-arms: after resting, any expression may fire again.
    if (state === "NEUTRAL") lastCaptured = null;

    if (IGNORE.has(state)) {
      candidate = null;
      return;
    }

    if (state !== candidate) {
      candidate = state;
      candidateSince = performance.now();
      return;
    }

    const heldLongEnough = performance.now() - candidateSince >= HOLD_MS;
    if (heldLongEnough && state !== lastCaptured) {
      lastCaptured = state;
      snap(state);
    }
  }

  // ---- taking the actual photo ----
  function snap(label) {
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;

    const ctx = canvas.getContext("2d");
    // Mirror the save so the photo matches what you saw on screen.
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, 0, 0);

    const dataUrl = canvas.toDataURL("image/png");
    addToGallery(dataUrl, label);
    flash();
  }

  // ---- gallery ----
  let counter = 0;

  function addToGallery(dataUrl, label) {
    counter++;
    const time = new Date().toTimeString().slice(0, 8).replaceAll(":", "");
    const filename = `${String(counter).padStart(3, "0")}_${label.toLowerCase()}_${time}.png`;

    const shot = document.createElement("div");
    shot.className = "shot";
    shot.innerHTML = `
      <img src="${dataUrl}" alt="${label}" />
      <div class="meta">
        <span>${label.toLowerCase()}</span>
        <a href="${dataUrl}" download="${filename}">save</a>
      </div>
    `;
    gallery.prepend(shot); // newest first
  }

  // ---- tiny visual confirmation that a capture happened ----
  function flash() {
    const stage = document.querySelector(".stage");
    stage.style.boxShadow = "0 0 0 3px var(--accent)";
    setTimeout(() => (stage.style.boxShadow = "none"), 150);
  }

  return { observe };
})();
