// tracker.js — camera in, landmarks out. Nothing else knows cameras exist.
//
// v2: migrated from MediaPipe's deprecated Solutions API to the modern
// Tasks API (FaceLandmarker) with an explicit GPU delegate.
//
// Public surface (unchanged):
//   Tracker.start()                          -> boots camera, landmarker,
//                                               and the hair segmenter
//   Tracker.onLandmarks = (pts, mask) => {}  -> called per frame with
//        landmarks (or null) and a hair mask (or null).
//
// Landmark format: array of {x, y, z}, normalized 0..1, un-mirrored.
// Mask format: { data: Float32Array|Uint8Array, width, height } where
//        each cell is the hair-class confidence 0..1 (category mask from
//        MediaPipe's multiclass selfie segmenter, hair channel). Not
//        mirrored — avatar.js mirrors to match the preview.

const Tracker = (() => {
  console.info("[tracker] TRACKER VERSION: segmenter-v3 loaded");
  const video = document.getElementById("video");
  const overlay = document.getElementById("overlay");
  const ctx = overlay.getContext("2d");
  const fpsEl = document.getElementById("fps");

  // --- fps bookkeeping ---
  let frameCount = 0;
  let lastFpsTime = performance.now();

  function tickFps() {
    frameCount++;
    const now = performance.now();
    if (now - lastFpsTime >= 1000) {
      fpsEl.textContent = `${frameCount} fps`;
      frameCount = 0;
      lastFpsTime = now;
    }
  }

  // --- debug drawing ---
  let showLandmarks = true;
  let showMask = false;

  function drawLandmarks(points) {
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    if (!showLandmarks || !points) return;
    ctx.fillStyle = "rgba(255, 210, 63, 0.55)";
    for (const p of points) {
      ctx.fillRect(p.x * overlay.width, p.y * overlay.height, 2, 2);
    }
  }

  // Class colors for the segmentation overlay (index = class id).
  const CLASS_RGBA = [
    null,                 // 0 background — leave clear
    [255, 90, 200, 150],  // 1 hair       — magenta
    [90, 160, 255, 90],   // 2 body skin  — blue
    [120, 255, 140, 90],  // 3 face skin  — green
    [255, 210, 63, 90],   // 4 clothes    — yellow
    [200, 200, 200, 70],  // 5 others     — grey
  ];

  // Draws the class mask onto the overlay, mirrored to match the mirrored
  // video (the overlay itself is CSS-mirrored, so we draw un-mirrored).
  const maskCanvas = document.createElement("canvas");
  const maskCtx = maskCanvas.getContext("2d");
  function drawMaskOverlay(rawMask) {
    if (!showMask || !rawMask) return;
    const { data, width: w, height: h } = rawMask;
    if (maskCanvas.width !== w) { maskCanvas.width = w; maskCanvas.height = h; }
    const img = maskCtx.createImageData(w, h);
    const d = img.data;
    for (let i = 0; i < data.length; i++) {
      const col = CLASS_RGBA[data[i]];
      const o = i * 4;
      if (col) { d[o] = col[0]; d[o+1] = col[1]; d[o+2] = col[2]; d[o+3] = col[3]; }
      else d[o+3] = 0;
    }
    maskCtx.putImageData(img, 0, 0);
    // scale mask up onto the overlay (already class-tinted)
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(maskCanvas, 0, 0, overlay.width, overlay.height);
  }

  // --- boot ---
  async function start() {
    // 1. Camera first (no more Camera util — plain getUserMedia)
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: 640, height: 480, facingMode: "user" },
      audio: false,
    });
    video.srcObject = stream;
    await new Promise((res) => (video.onloadedmetadata = res));

    // 2. Modern MediaPipe Tasks API, loaded as an ES module at runtime
    const { FaceLandmarker, ImageSegmenter, FilesetResolver } = await import(
      "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs"
    );

    const fileset = await FilesetResolver.forVisionTasks(
      "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm"
    );

    const landmarker = await FaceLandmarker.createFromOptions(fileset, {
      baseOptions: {
        modelAssetPath:
          "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
        delegate: "GPU", // <- the whole point of this migration
      },
      runningMode: "VIDEO",
      numFaces: 1,
    });

    // 2b. Hair/skin/background segmenter (multiclass selfie model).
    // selfie_multiclass classes: 0 background, 1 hair, 2 body-skin,
    // 3 face-skin, 4 clothes, 5 others. If it fails to load we degrade
    // gracefully: onLandmarks just receives mask = null.
    let segmenter = null;
    try {
      segmenter = await ImageSegmenter.createFromOptions(fileset, {
        baseOptions: {
          modelAssetPath:
            "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite",
          delegate: "GPU",
        },
        runningMode: "VIDEO",
        outputCategoryMask: true,
        outputConfidenceMasks: false,
      });
      console.info("[tracker] hair segmenter loaded OK");
    } catch (err) {
      console.error("[tracker] hair segmenter FAILED to load:", err);
    }
    const HAIR_CATEGORY = 1;
    let segLogged = false; // one-time diagnostic on first mask

    // 3. Our own frame pump
    let lastVideoTime = -1;

    function loop() {
      if (video.currentTime !== lastVideoTime) {
        lastVideoTime = video.currentTime;

        if (overlay.width !== video.videoWidth) {
          overlay.width = video.videoWidth;
          overlay.height = video.videoHeight;
        }

        const ts = performance.now();
        const results = landmarker.detectForVideo(video, ts);
        const faces = results.faceLandmarks;
        const points = faces && faces.length > 0 ? faces[0] : null;

        // Hair mask: run the segmenter, copy the hair channel out as a
        // plain typed array (the MediaPipe mask must be .close()'d to
        // avoid leaking GPU buffers).
        let mask = null;
        let rawMask = null; // full class-id map, for the debug overlay
        if (segmenter) {
          const seg = segmenter.segmentForVideo(video, ts);
          const cat = seg.categoryMask;
          if (cat) {
            const src = cat.getAsUint8Array(); // one byte per pixel = class id
            const w = cat.width, h = cat.height;
            // Pass the FULL class map downstream (0 bg, 1 hair, 2 body-skin,
            // 3 face-skin, 4 clothes, 5 other). Avatar frames the whole
            // person and Palette reads per-region colors from it.
            const classes = new Uint8Array(src); // copy (src is a view)
            const classHist = new Array(8).fill(0);
            for (let i = 0; i < classes.length; i++) {
              if (classes[i] < 8) classHist[classes[i]]++;
            }
            mask = { data: classes, width: w, height: h };
            rawMask = { data: classes, width: w, height: h };
            if (!segLogged) {
              segLogged = true;
              console.info(
                `[tracker] first mask ${w}x${h} — class pixel counts`,
                { background: classHist[0], hair: classHist[1], body_skin: classHist[2],
                  face_skin: classHist[3], clothes: classHist[4], others: classHist[5] }
              );
            }
            cat.close();
          }
        }
        // Debug overlay: tint the video by class when enabled.
        drawMaskOverlay(rawMask);

        tickFps();
        drawLandmarks(points);
        try {
          if (typeof api.onLandmarks === "function") api.onLandmarks(points, mask);
        } catch (err) {
          // A bug downstream shouldn't kill the camera loop.
          console.error("onLandmarks handler failed:", err);
        }
      }
      requestAnimationFrame(loop);
    }
    requestAnimationFrame(loop);
  }

  function setDebugMask(v) { showMask = !!v; }
  function setDebugLandmarks(v) { showLandmarks = !!v; }

  const api = { start, onLandmarks: null, setDebugMask, setDebugLandmarks };
  return api;
})();