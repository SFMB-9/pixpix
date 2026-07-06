// morphengine.js — feature-based pixel morphing between tagged poses.
//
// Given N poses each with the same tagged control points, and a set of
// blend weights, produce a warped + cross-dissolved 128x128 image:
//   1. target geometry = weighted average of each pose's points
//   2. triangulate the target points (Delaunay)
//   3. for each pose, warp its pixels so its points land on the target
//      points (per-triangle affine), via inverse mapping
//   4. cross-dissolve the warped poses by weight
//
// Public surface:
//   MorphEngine.blend(entries) -> ImageData(128x128)
//     entries: [{ pose, weight }]  (pose = Store pose object)

const MorphEngine = (() => {
  const RES = 128;

  // ---- Delaunay (Bowyer-Watson, small N so simplicity over speed) ----
  function triangulate(pts) {
    // super-triangle
    const st = [
      { x: -1000, y: -1000 }, { x: 3000, y: -1000 }, { x: -1000, y: 3000 },
    ];
    const P = pts.concat(st);
    const n = pts.length;
    let tris = [[n, n + 1, n + 2]];

    const circum = (a, b, c) => {
      const ax = P[a].x, ay = P[a].y, bx = P[b].x, by = P[b].y, cx = P[c].x, cy = P[c].y;
      const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
      if (Math.abs(d) < 1e-9) return null;
      const ux = ((ax*ax+ay*ay)*(by-cy)+(bx*bx+by*by)*(cy-ay)+(cx*cx+cy*cy)*(ay-by))/d;
      const uy = ((ax*ax+ay*ay)*(cx-bx)+(bx*bx+by*by)*(ax-cx)+(cx*cx+cy*cy)*(bx-ax))/d;
      const r2 = (ax-ux)**2 + (ay-uy)**2;
      return { x: ux, y: uy, r2 };
    };

    for (let i = 0; i < n; i++) {
      const bad = [];
      for (const t of tris) {
        const cc = circum(t[0], t[1], t[2]);
        if (cc && (P[i].x-cc.x)**2 + (P[i].y-cc.y)**2 < cc.r2) bad.push(t);
      }
      const edges = [];
      for (const t of bad) {
        [[t[0],t[1]],[t[1],t[2]],[t[2],t[0]]].forEach((e) => {
          const idx = edges.findIndex((x) => (x[0]===e[0]&&x[1]===e[1])||(x[0]===e[1]&&x[1]===e[0]));
          if (idx >= 0) edges.splice(idx, 1); else edges.push(e);
        });
      }
      tris = tris.filter((t) => !bad.includes(t));
      for (const e of edges) tris.push([e[0], e[1], i]);
    }
    // drop triangles touching the super-triangle
    return tris.filter((t) => t.every((v) => v < n));
  }

  // barycentric coords of p in triangle a,b,c
  function bary(px, py, a, b, c) {
    const v0x = c.x - a.x, v0y = c.y - a.y;
    const v1x = b.x - a.x, v1y = b.y - a.y;
    const v2x = px - a.x, v2y = py - a.y;
    const d00 = v0x*v0x+v0y*v0y, d01 = v0x*v1x+v0y*v1y, d11 = v1x*v1x+v1y*v1y;
    const d20 = v2x*v0x+v2y*v0y, d21 = v2x*v1x+v2y*v1y;
    const denom = d00*d11 - d01*d01;
    if (Math.abs(denom) < 1e-9) return null;
    const u = (d11*d20 - d01*d21)/denom;
    const v = (d00*d21 - d01*d20)/denom;
    return { u, v, w: 1 - u - v };
  }

  function blend(entries) {
    // keep only poses that are fully tagged
    const valid = entries.filter((e) =>
      e.weight > 0.001 && e.pose.points.every((p) => p)
    );
    const wsum = valid.reduce((s, e) => s + e.weight, 0);
    if (valid.length === 0 || wsum < 1e-6) {
      // fallback: just show the heaviest pose's raw pixels
      const top = entries.slice().sort((a,b)=>b.weight-a.weight)[0];
      const img = new ImageData(RES, RES);
      if (top) img.data.set(top.pose.pixels);
      return img;
    }
    for (const e of valid) e.weight /= wsum;

    const nPts = valid[0].pose.points.length;
    // target geometry = weighted average of tagged points
    const target = [];
    for (let i = 0; i < nPts; i++) {
      let x = 0, y = 0;
      for (const e of valid) { x += e.pose.points[i][0]*e.weight; y += e.pose.points[i][1]*e.weight; }
      target.push({ x, y });
    }

    const tris = triangulate(target);

    // precompute per-pose source point arrays
    const srcPts = valid.map((e) => e.pose.points.map(([x,y]) => ({x,y})));

    const out = new ImageData(RES, RES);
    const od = out.data;

    // For each triangle, rasterize over its target bbox; for each pixel,
    // get barycentric coords, map back into each pose's source triangle,
    // sample, and accumulate weighted.
    for (const tri of tris) {
      const [ia, ib, ic] = tri;
      const A = target[ia], B = target[ib], C = target[ic];
      const minX = Math.max(0, Math.floor(Math.min(A.x,B.x,C.x)));
      const maxX = Math.min(RES-1, Math.ceil(Math.max(A.x,B.x,C.x)));
      const minY = Math.max(0, Math.floor(Math.min(A.y,B.y,C.y)));
      const maxY = Math.min(RES-1, Math.ceil(Math.max(A.y,B.y,C.y)));

      for (let y = minY; y <= maxY; y++) {
        for (let x = minX; x <= maxX; x++) {
          const bc = bary(x + 0.5, y + 0.5, A, B, C);
          if (!bc || bc.u < -0.001 || bc.v < -0.001 || bc.w < -0.001) continue;
          let r=0,g=0,b=0,a=0;
          for (let k = 0; k < valid.length; k++) {
            const sp = srcPts[k];
            const sa = sp[ia], sb = sp[ib], sc = sp[ic];
            // point in source triangle via same barycentric weights
            const sx = bc.w*sa.x + bc.v*sb.x + bc.u*sc.x;
            const sy = bc.w*sa.y + bc.v*sb.y + bc.u*sc.y;
            const sxi = Math.max(0, Math.min(RES-1, sx|0));
            const syi = Math.max(0, Math.min(RES-1, sy|0));
            const so = (syi*RES + sxi)*4;
            const px = valid[k].pose.pixels;
            const w = valid[k].weight;
            r += px[so]*w; g += px[so+1]*w; b += px[so+2]*w; a += px[so+3]*w;
          }
          const o = (y*RES + x)*4;
          od[o]=r; od[o+1]=g; od[o+2]=b; od[o+3]=a;
        }
      }
    }
    return out;
  }

  return { blend, triangulate };
})();