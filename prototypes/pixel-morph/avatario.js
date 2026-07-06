// avatario.js — load / save the avatar as a portable file.
//
// FORMATS:
//   Bundle  (.avatar.json) — everything in one file:
//     { version, grid:{cols,rows,cell}, poseIds:[...],
//       points:{ poseId:[[x,y]|null x56] },
//       pointNames:[...],
//       atlas:"data:image/png;base64,..."  (640x384 sprite sheet) }
//   Split   — atlas.png (640x384) + points.json, for editing elsewhere.
//
// The atlas lays the 15 poses out in the SAME 5x3 grid as the morph pad,
// so cell (col,row) in the PNG == pose LAYOUT[row][col].
//
// Public surface:
//   AvatarIO.buildAtlasCanvas()          -> 640x384 canvas from Store
//   AvatarIO.exportBundle()              -> downloads one .avatar.json
//   AvatarIO.exportSplit()               -> downloads atlas.png + points.json
//   AvatarIO.importBundleFile(file)      -> Promise, loads into Store
//   AvatarIO.importAtlasPNG(file, pts?)  -> Promise, slices a 640x384 png
//   AvatarIO.applyAtlasImage(img)        -> slice an already-loaded image

const AvatarIO = (() => {
  const CELL = Store.RES;                 // 128
  const COLS = Store.LAYOUT[0].length;    // 5
  const ROWS = Store.LAYOUT.length;       // 3
  const AW = CELL * COLS;                 // 640
  const AH = CELL * ROWS;                 // 384

  function buildAtlasCanvas() {
    const cv = document.createElement("canvas");
    cv.width = AW; cv.height = AH;
    const ctx = cv.getContext("2d");
    Store.LAYOUT.forEach((row, r) => row.forEach((id, c) => {
      const pose = Store.getPose(id);
      const img = new ImageData(new Uint8ClampedArray(pose.pixels), CELL, CELL);
      ctx.putImageData(img, c * CELL, r * CELL);
    }));
    return cv;
  }

  function collectPoints() {
    const points = {};
    for (const id of Store.POSE_IDS) points[id] = Store.getPose(id).points;
    return points;
  }

  function download(name, blobOrUrl) {
    const a = document.createElement("a");
    a.download = name;
    a.href = typeof blobOrUrl === "string" ? blobOrUrl : URL.createObjectURL(blobOrUrl);
    a.click();
    if (typeof blobOrUrl !== "string") setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function exportBundle() {
    const atlas = buildAtlasCanvas().toDataURL("image/png");
    const bundle = {
      version: 1,
      grid: { cols: COLS, rows: ROWS, cell: CELL },
      poseIds: Store.POSE_IDS,
      pointNames: Store.POINT_NAMES,
      points: collectPoints(),
      atlas,
    };
    download("face.avatar.json", new Blob([JSON.stringify(bundle)], { type: "application/json" }));
  }

  function exportSplit() {
    buildAtlasCanvas().toBlob((b) => download("atlas.png", b), "image/png");
    const pts = { version: 1, grid: { cols: COLS, rows: ROWS, cell: CELL },
                  poseIds: Store.POSE_IDS, pointNames: Store.POINT_NAMES, points: collectPoints() };
    download("points.json", new Blob([JSON.stringify(pts, null, 2)], { type: "application/json" }));
  }

  // ---- import helpers ----
  function applyAtlasImage(img) {
    const cv = document.createElement("canvas");
    cv.width = AW; cv.height = AH;
    const ctx = cv.getContext("2d");
    ctx.drawImage(img, 0, 0, AW, AH);
    Store.LAYOUT.forEach((row, r) => row.forEach((id, c) => {
      const data = ctx.getImageData(c * CELL, r * CELL, CELL, CELL).data;
      Store.getPose(id).pixels.set(data);
    }));
  }

  function applyPoints(pointsObj) {
    if (!pointsObj) return;
    for (const id of Store.POSE_IDS) {
      if (pointsObj[id]) {
        pointsObj[id].forEach((xy, i) => Store.setPoint(id, i, xy || null));
      }
    }
  }

  function loadImage(src) {
    return new Promise((res, rej) => {
      const img = new Image();
      img.onload = () => res(img);
      img.onerror = rej;
      img.src = src;
    });
  }

  async function importBundleFile(file) {
    const text = await file.text();
    const bundle = JSON.parse(text);
    if (bundle.atlas) {
      const img = await loadImage(bundle.atlas);
      applyAtlasImage(img);
    }
    applyPoints(bundle.points);
    return bundle;
  }

  async function importAtlasPNG(file, pointsFile) {
    const url = URL.createObjectURL(file);
    try {
      const img = await loadImage(url);
      if (img.width !== AW || img.height !== AH) {
        throw new Error(`atlas must be ${AW}x${AH}, got ${img.width}x${img.height}`);
      }
      applyAtlasImage(img);
    } finally { URL.revokeObjectURL(url); }
    if (pointsFile) {
      const pj = JSON.parse(await pointsFile.text());
      applyPoints(pj.points || pj);
    }
  }

  async function importPointsFile(file) {
    const pj = JSON.parse(await file.text());
    // accept either {points:{...}} or a bare {poseId:[...]} map
    applyPoints(pj.points || pj);
    return pj;
  }

  return { buildAtlasCanvas, exportBundle, exportSplit,
           importBundleFile, importAtlasPNG, importPointsFile,
           applyAtlasImage, AW, AH };
})();