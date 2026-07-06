// facerender.js — draw a rig pose onto a canvas as smooth curves.
//
// Public surface:
//   FaceRender.draw(ctx, pose, palette, size)  -> render one pose
//   FaceRender.PALETTES.default
//
// The rig gives point positions on a 128 grid; we scale to `size` and
// stroke/fill each feature. Curves use Catmull-Rom for organic edges,
// which is what makes hand-placed points read as a face, not a polygon.

const FaceRender = (() => {
  const GRID = 128;

  const PALETTES = {
    default: {
      skin: "#c99f82",
      hair: "#3a2a20",
      ink: "#2a2020",
      white: "#f4f0ea",
      shade: "#a37a5f",
      lip: "#b56b63",
      bg: "transparent",
    },
  };

  // Catmull-Rom -> bezier segments through pts (array of {x,y}).
  function catmullRom(ctx, pts, closed) {
    if (pts.length < 2) return;
    const p = pts.slice();
    if (closed) { p.unshift(pts[pts.length - 1]); p.push(pts[0], pts[1]); }
    else { p.unshift(pts[0]); p.push(pts[pts.length - 1]); }

    ctx.moveTo(p[1].x, p[1].y);
    for (let i = 1; i < p.length - 2; i++) {
      const p0 = p[i - 1], p1 = p[i], p2 = p[i + 1], p3 = p[i + 2];
      const cp1x = p1.x + (p2.x - p0.x) / 6;
      const cp1y = p1.y + (p2.y - p0.y) / 6;
      const cp2x = p2.x - (p3.x - p1.x) / 6;
      const cp2y = p2.y - (p3.y - p1.y) / 6;
      ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2.x, p2.y);
    }
  }

  function fepts(feature, pose, s) {
    const k = s / GRID;
    return feature.points.map((idx) => ({
      x: pose.points[idx][0] * k,
      y: pose.points[idx][1] * k,
    }));
  }

  function draw(ctx, pose, palette, size) {
    const pal = palette || PALETTES.default;
    ctx.clearRect(0, 0, size, size);

    // sort features by z so silhouette sits behind, eyes/lips in front
    const feats = Object.entries(FaceRig.FEATURES)
      .sort((a, b) => (a[1].z || 0) - (b[1].z || 0));

    for (const [, f] of feats) {
      const pts = fepts(f, pose, size);

      if (f.type === "dot") {
        ctx.beginPath();
        ctx.fillStyle = pal[f.fill] || "#000";
        ctx.arc(pts[0].x, pts[0].y, (f.r || 2) * (size / GRID), 0, Math.PI * 2);
        ctx.fill();
        continue;
      }

      ctx.beginPath();
      if (f.smooth) catmullRom(ctx, pts, f.type === "closed");
      else {
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      }
      if (f.type === "closed") ctx.closePath();

      if (f.fill) { ctx.fillStyle = pal[f.fill] || "#000"; ctx.fill(); }
      if (f.stroke) {
        ctx.strokeStyle = pal[f.stroke] || "#000";
        ctx.lineWidth = (f.width || 1) * (size / GRID);
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.stroke();
      }
    }
  }

  return { draw, PALETTES, GRID };
})();