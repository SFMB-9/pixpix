// palette.js — the portrait's color identity.
//
// During calibration we sample real colors from the masked video (skin,
// hair, shirt, background-ish shades) and quantize them into a small,
// EDITABLE set of swatches. After that, the pixelated feed maps every
// pixel to its nearest palette entry — realistic-derived, but stable and
// art-directable. The editor exposes these swatches to tweak live.
//
// Public surface:
//   Palette.beginCalibration()          -> start collecting samples
//   Palette.sample(r,g,b, classId)      -> feed a pixel during calib
//   Palette.finishCalibration()         -> quantize -> locked swatches
//   Palette.isReady()                   -> swatches locked?
//   Palette.nearest(r,g,b)              -> [r,g,b] closest swatch
//   Palette.getSwatches()               -> [{id, rgb, label}]
//   Palette.setSwatch(id, rgb)          -> edit one (from the UI)
//   Palette.onChange(fn)                -> notified when swatches change

const Palette = (() => {
  // We keep a few buckets per semantic region so a face isn't one flat
  // tone — e.g. skin gets a mid + shadow, hair gets a base + highlight.
  // classId matches the segmenter: 1 hair, 2 body-skin, 3 face-skin,
  // 4 clothes, 0/5 other.
  const REGIONS = {
    skin: { classes: [2, 3], count: 3, label: "skin" },
    hair: { classes: [1], count: 2, label: "hair" },
    shirt: { classes: [4], count: 2, label: "shirt" },
  };

  let collecting = false;
  let buckets = {}; // region -> array of [r,g,b] samples
  let swatches = []; // locked: [{id, rgb, label, region}]
  let ready = false;
  const listeners = [];

  function beginCalibration() {
    collecting = true;
    ready = false;
    buckets = {};
    for (const r of Object.keys(REGIONS)) buckets[r] = [];
  }

  function regionOf(classId) {
    for (const [name, def] of Object.entries(REGIONS)) {
      if (def.classes.includes(classId)) return name;
    }
    return null;
  }

  function sample(r, g, b, classId) {
    if (!collecting) return;
    const region = regionOf(classId);
    if (!region) return;
    // subsample: keep it light, one in ~4
    if ((Math.random() * 4) | 0) return;
    buckets[region].push([r, g, b]);
  }

  // k-means-lite: pick k spread starting colors, a few Lloyd iterations.
  function quantize(samples, k) {
    if (samples.length === 0) return [];
    if (samples.length <= k) return samples.slice();
    // init: sort by luminance, pick evenly spaced
    const lum = (c) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
    const sorted = [...samples].sort((a, b) => lum(a) - lum(b));
    let centers = [];
    for (let i = 0; i < k; i++) {
      centers.push(sorted[Math.floor((i + 0.5) * sorted.length / k)].slice());
    }
    const d2 = (a, b) => (a[0]-b[0])**2 + (a[1]-b[1])**2 + (a[2]-b[2])**2;
    for (let iter = 0; iter < 6; iter++) {
      const sums = centers.map(() => [0, 0, 0, 0]);
      for (const s of samples) {
        let best = 0, bd = Infinity;
        for (let c = 0; c < centers.length; c++) {
          const dd = d2(s, centers[c]);
          if (dd < bd) { bd = dd; best = c; }
        }
        sums[best][0] += s[0]; sums[best][1] += s[1]; sums[best][2] += s[2]; sums[best][3]++;
      }
      centers = sums.map((sm, i) =>
        sm[3] ? [sm[0]/sm[3], sm[1]/sm[3], sm[2]/sm[3]] : centers[i]
      );
    }
    return centers.map((c) => c.map(Math.round));
  }

  function finishCalibration() {
    collecting = false;
    swatches = [];
    let id = 0;
    for (const [region, def] of Object.entries(REGIONS)) {
      const cols = quantize(buckets[region], def.count);
      // fallbacks if a region saw nothing
      const fallback = region === "skin" ? [200,160,130]
                    : region === "hair" ? [60,45,35] : [110,150,190];
      const chosen = cols.length ? cols : [fallback];
      chosen.forEach((rgb, i) => {
        swatches.push({
          id: `${region}${i}`,
          rgb,
          region,
          label: def.count > 1 ? `${def.label} ${i + 1}` : def.label,
        });
      });
    }
    ready = true;
    emit();
  }

  const d2 = (a, b) => (a[0]-b[0])**2 + (a[1]-b[1])**2 + (a[2]-b[2])**2;
  function nearest(r, g, b) {
    if (!ready || swatches.length === 0) return [r, g, b];
    let best = swatches[0].rgb, bd = Infinity;
    const c = [r, g, b];
    for (const s of swatches) {
      const dd = d2(c, s.rgb);
      if (dd < bd) { bd = dd; best = s.rgb; }
    }
    return best;
  }

  function getSwatches() { return swatches.map((s) => ({ ...s, rgb: s.rgb.slice() })); }
  function setSwatch(id, rgb) {
    const s = swatches.find((x) => x.id === id);
    if (s) { s.rgb = rgb.slice(); emit(); }
  }
  function bySemantic(region, index = 0) {
    const list = swatches.filter((s) => s.region === region);
    return (list[index] || list[0])?.rgb || [128,128,128];
  }

  function isReady() { return ready; }
  function onChange(fn) { listeners.push(fn); }
  function emit() { for (const fn of listeners) fn(getSwatches()); }

  return {
    beginCalibration, sample, finishCalibration, isReady,
    nearest, getSwatches, setSwatch, bySemantic, onChange,
  };
})();