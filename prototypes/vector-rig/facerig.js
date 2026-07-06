// facerig.js — the art-first face rig. No camera. Pure geometry.
//
// A face is 56 named control points on a 128x128 canvas. Curves connect
// subsets of them into features (silhouette, hair, brows, eyes, nose,
// lips, jaw, neck). A POSE is one full set of point positions. Morphing
// = interpolating point positions between poses; the curves redraw.
//
// Public surface:
//   FaceRig.POINT_NAMES        -> ordered list of 56 names
//   FaceRig.FEATURES           -> curve topology (which points, how drawn)
//   FaceRig.POSES              -> { poseId: {name, points:[[x,y]...]} }
//   FaceRig.blankPose()        -> a copy of the front pose to edit
//   FaceRig.mirrorPose(pose)   -> horizontal mirror (right -> left column)

const FaceRig = (() => {
  // 56 points, index-aligned with the user's morph map.
  const POINT_NAMES = [
    "head_top",              // 0
    "forehead_center",       // 1
    "forehead_left",         // 2
    "forehead_right",        // 3
    "temple_left",           // 4
    "temple_right",          // 5
    "parietal_left",         // 6
    "parietal_right",        // 7
    "occipital_back",        // 8
    "hairline_center",       // 9
    "hairline_left",         // 10
    "hairline_right",        // 11
    "top_volume",            // 12
    "back_volume",           // 13
    "sideburn_left",         // 14
    "sideburn_right",        // 15
    "neck_left",             // 16
    "neck_right",            // 17
    "throat_center",         // 18
    "brow_inner_left",       // 19
    "brow_inner_right",      // 20
    "brow_arch_left",        // 21
    "brow_arch_right",       // 22
    "brow_outer_left",       // 23
    "brow_outer_right",      // 24
    "eye_inner_left",        // 25
    "eye_inner_right",       // 26
    "eye_outer_left",        // 27
    "eye_outer_right",       // 28
    "eye_lid_peak_left",     // 29
    "eye_lid_peak_right",    // 30
    "eye_lid_trough_left",   // 31
    "eye_lid_trough_right",  // 32
    "pupil_center_left",     // 33
    "pupil_center_right",    // 34
    "bridge_top",            // 35
    "nose_tip",              // 36
    "nose_base_center",      // 37
    "ala_left",              // 38
    "ala_right",             // 39
    "cheekbone_left",        // 40
    "cheekbone_right",       // 41
    "nasolabial_start_left", // 42
    "nasolabial_start_right",// 43
    "cupid_center",          // 44
    "upper_lip_peak_left",   // 45
    "upper_lip_peak_right",  // 46
    "mouth_corner_left",     // 47
    "mouth_corner_right",    // 48
    "lower_lip_center",      // 49
    "mouth_cavity_center",   // 50
    "jaw_angle_left",        // 51
    "jaw_angle_right",       // 52
    "chin_border_left",      // 53
    "chin_border_right",     // 54
    "chin_bottom",           // 55
  ];

  const NI = {}; // name -> index
  POINT_NAMES.forEach((n, i) => (NI[n] = i));

  // Mirror partners: for the horizontal flip, left<->right swap.
  // Built by name convention (…_left <-> …_right).
  const MIRROR = POINT_NAMES.map((name, i) => {
    if (name.endsWith("_left")) return NI[name.replace(/_left$/, "_right")];
    if (name.endsWith("_right")) return NI[name.replace(/_right$/, "_left")];
    return i; // center points map to themselves
  });

  // ---- feature topology ----
  // Each feature is a curve (or closed shape) through named points, with a
  // draw style. type: "closed" fills, "open" strokes, "poly" straight.
  // smooth: use Catmull-Rom through the points for organic curves.
  const F = (points, opts = {}) => ({ points: points.map((n) => NI[n]), ...opts });

  const FEATURES = {
    // Head silhouette: forehead -> temple -> cheek -> jaw -> chin, both sides.
    head: F(
      ["head_top","forehead_right","temple_right","cheekbone_right",
       "jaw_angle_right","chin_border_right","chin_bottom",
       "chin_border_left","jaw_angle_left","cheekbone_left","temple_left",
       "forehead_left"],
      { type: "closed", smooth: true, fill: "skin", z: 10 }
    ),
    // Hair mass: crown volume over the top, down to sideburns.
    hair: F(
      ["sideburn_right","hairline_right","hairline_center","hairline_left",
       "sideburn_left","temple_left","parietal_left","top_volume",
       "back_volume","parietal_right","temple_right"],
      { type: "closed", smooth: true, fill: "hair", z: 5 }
    ),
    neck: F(
      ["neck_right","throat_center","neck_left","chin_border_left",
       "chin_bottom","chin_border_right"],
      { type: "closed", smooth: true, fill: "skin", z: 8 }
    ),
    brow_left: F(
      ["brow_outer_left","brow_arch_left","brow_inner_left"],
      { type: "open", smooth: true, stroke: "ink", width: 2, z: 20 }
    ),
    brow_right: F(
      ["brow_outer_right","brow_arch_right","brow_inner_right"],
      { type: "open", smooth: true, stroke: "ink", width: 2, z: 20 }
    ),
    eye_left: F(
      ["eye_outer_left","eye_lid_peak_left","eye_inner_left","eye_lid_trough_left"],
      { type: "closed", smooth: true, fill: "white", stroke: "ink", width: 1, z: 21 }
    ),
    eye_right: F(
      ["eye_outer_right","eye_lid_peak_right","eye_inner_right","eye_lid_trough_right"],
      { type: "closed", smooth: true, fill: "white", stroke: "ink", width: 1, z: 21 }
    ),
    pupil_left: F(["pupil_center_left"], { type: "dot", r: 2, fill: "ink", z: 22 }),
    pupil_right: F(["pupil_center_right"], { type: "dot", r: 2, fill: "ink", z: 22 }),
    nose: F(
      ["bridge_top","nose_tip","ala_right","nose_base_center","ala_left"],
      { type: "open", smooth: true, stroke: "shade", width: 1, z: 18 }
    ),
    lips: F(
      ["mouth_corner_left","upper_lip_peak_left","cupid_center",
       "upper_lip_peak_right","mouth_corner_right","lower_lip_center"],
      { type: "closed", smooth: true, fill: "lip", stroke: "ink", width: 1, z: 19 }
    ),
  };

  // ---- POSES ----
  // Seeded from the user's maps. Index i -> [x, y] on a 128-grid.
  // mid_center and mid_right are the user's actual data; the others are
  // sensible starting positions to be refined in the authoring tool.

  function P(arr) {
    // arr is [[x,y] or null]; null = inherit front pose position.
    return { points: arr };
  }

  const mid_center = [
    [63,16],[63,41],[49,41],[77,41],[32,48],[94,48],[23,43],[103,43],
    [63,16],[63,25],[46,27],[80,27],[63,4],[63,4],[33,71],[93,71],
    [41,115],[85,115],[63,127],[57,56],[69,56],[43,50],[83,50],[38,53],
    [88,53],[52,64],[74,64],[42,64],[84,64],[47,61],[79,61],[47,65],
    [79,65],[47,63],[79,63],[63,56],[63,78],[63,83],[55,82],[71,82],
    [32,75],[94,75],[53,83],[73,83],[63,90],[58,89],[68,89],[51,94],
    [75,94],[63,97],[63,94],[39,104],[87,104],[52,113],[74,113],[63,115],
  ];

  const mid_right = [
    [82,16],[92,41],[78,41],[101,41],[53,48],[105,48],[31,43],[103,43],
    [63,16],[88,25],[71,27],[92,27],[65,4],[50,4],[46,71],[93,71],
    [39,115],[80,115],[63,127],[88,56],[97,57],[71,50],[104,52],[67,53],
    [106,53],[84,64],[99,64],[70,62],[107,66],[78,60],[103,62],[78,65],
    [103,66],[78,63],[103,65],[93,56],[101,77],[98,83],[89,82],[103,82],
    [43,75],[107,75],[87,83],[103,83],[97,89],[91,88],[101,88],[84,94],
    [100,94],[97,97],[96,94],[59,110],[96,110],[86,113],[96,113],[91,115],
  ];

  // profile_right: strong turn — far side collapses toward center.
  // Starting approximation; refine in-tool.
  const profile_right = mid_right.map(([x, y], i) => {
    // push everything further right, collapse left-side features inward
    const name = POINT_NAMES[i];
    let nx = x + (x - 63) * 0.35;
    if (name.endsWith("_left")) nx = 63 + (nx - 63) * 0.15; // far side vanishes
    return [Math.round(Math.max(0, Math.min(127, nx))), y];
  });

  // Up / down rows: shift vertical positions to suggest pitch.
  const pitchShift = (base, dy, foreshorten) =>
    base.map(([x, y]) => [x, Math.round(Math.max(0, Math.min(127, y + dy + (y - 63) * foreshorten)))]);

  const POSES = {
    mid_center:   { name: "center",        points: mid_center },
    mid_right:    { name: "¾ right",       points: mid_right },
    profile_right:{ name: "profile right", points: profile_right },
    up_center:    { name: "center up",     points: pitchShift(mid_center, -6, -0.12) },
    up_right:     { name: "¾ right up",    points: pitchShift(mid_right, -6, -0.12) },
    up_profile:   { name: "profile up",    points: pitchShift(profile_right, -6, -0.12) },
    down_center:  { name: "center down",   points: pitchShift(mid_center, 6, 0.12) },
    down_right:   { name: "¾ right down",  points: pitchShift(mid_right, 6, 0.12) },
    down_profile: { name: "profile down",  points: pitchShift(profile_right, 6, 0.12) },
  };

  function blankPose() {
    return { name: "new", points: mid_center.map((p) => p.slice()) };
  }

  function mirrorPose(pose) {
    const src = pose.points;
    const out = new Array(src.length);
    for (let i = 0; i < src.length; i++) {
      const partner = MIRROR[i];
      const [px, py] = src[partner];
      out[i] = [127 - px, py]; // flip x across the 128 grid
    }
    return { name: pose.name + " (mirror)", points: out };
  }

  return { POINT_NAMES, NI, MIRROR, FEATURES, POSES, blankPose, mirrorPose };
})();