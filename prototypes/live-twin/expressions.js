// expressions.js — landmarks in, one word out.
//
// v2: roll-corrected metrics, head-turn guard, negative expressions,
// and per-signal progress values for the HUD.
//
// Public surface:
//   Expressions.update(points) -> { state, metrics, signals }
//   Expressions.reset()        -> throw away calibration, start over
//
// States: NO_FACE, CALIBRATING, HEAD_TURNED, NEUTRAL, SMILE, MOUTH_OPEN,
//         SURPRISE, WINK_LEFT, WINK_RIGHT, EYES_CLOSED, BROWS_RAISED,
//         FROWN, PUCKER
//
// signals: map of name -> progress toward that signal's threshold.
//          0 = exactly your calibrated baseline, 1.0 = threshold crossed.
//          This is what the HUD draws.

const Expressions = (() => {
  // ---- FaceMesh landmark indices (image coords, un-mirrored) ----
  // Named from the SUBJECT's point of view.
  const IDX = {
    eyeR_top: 159, eyeR_bot: 145, eyeR_out: 33,
    eyeL_top: 386, eyeL_bot: 374, eyeL_out: 263,
    browR: 105,
    browL: 334,
    lip_top: 13, lip_bot: 14,
    mouthR: 61, mouthL: 291,
    nose: 1, // nose tip — our head-pose proxy
  };

  const CALIBRATION_MS = 2500;
  const MIN_SAMPLES = 5;

  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  // ---- head roll correction ----
  // Rotate every landmark around the eye midpoint so the eye-line is
  // horizontal. Also reports the angle, so pose can expose it.
  function deroll(raw) {
    const R = raw[IDX.eyeR_out];
    const L = raw[IDX.eyeL_out];
    const angle = Math.atan2(L.y - R.y, L.x - R.x);
    const cx = (R.x + L.x) / 2;
    const cy = (R.y + L.y) / 2;
    const cos = Math.cos(-angle);
    const sin = Math.sin(-angle);
    const points = raw.map((pt) => {
      const dx = pt.x - cx;
      const dy = pt.y - cy;
      return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
    });
    return { points, angle };
  }

  function computeMetrics(raw) {
    const { points: p, angle: roll } = deroll(raw);
    const scale = dist(p[IDX.eyeR_out], p[IDX.eyeL_out]);

    const eyeR = dist(p[IDX.eyeR_top], p[IDX.eyeR_bot]) / scale;
    const eyeL = dist(p[IDX.eyeL_top], p[IDX.eyeL_bot]) / scale;

    const mouthOpen = dist(p[IDX.lip_top], p[IDX.lip_bot]) / scale;
    const mouthWidth = dist(p[IDX.mouthR], p[IDX.mouthL]) / scale;

    const lipMidY = (p[IDX.lip_top].y + p[IDX.lip_bot].y) / 2;
    const cornerY = (p[IDX.mouthR].y + p[IDX.mouthL].y) / 2;
    const cornerCurl = (lipMidY - cornerY) / scale; // + = smile, - = frown

    const browR = dist(p[IDX.browR], p[IDX.eyeR_top]) / scale;
    const browL = dist(p[IDX.browL], p[IDX.eyeL_top]) / scale;

    // Head pose proxies (roll is already corrected, these catch yaw/pitch):
    // nose tip displacement from the eye midpoint, normalized by face width.
    const eyeMidX = (p[IDX.eyeR_out].x + p[IDX.eyeL_out].x) / 2;
    const eyeMidY = (p[IDX.eyeR_out].y + p[IDX.eyeL_out].y) / 2;
    const noseYaw = (p[IDX.nose].x - eyeMidX) / scale;
    const nosePitch = (p[IDX.nose].y - eyeMidY) / scale;

    return { eyeR, eyeL, mouthOpen, mouthWidth, cornerCurl, browR, browL, noseYaw, nosePitch, roll };
  }

  // ---- calibration ----
  let samples = [];
  let baseline = null;
  let calibrationStart = null;

  function accumulate(m) {
    if (calibrationStart === null) calibrationStart = performance.now();
    samples.push(m);

    const elapsed = performance.now() - calibrationStart;
    if (elapsed >= CALIBRATION_MS && samples.length >= MIN_SAMPLES) {
      baseline = {};
      for (const key of Object.keys(samples[0])) {
        baseline[key] =
          samples.reduce((sum, s) => sum + s[key], 0) / samples.length;
      }
      samples = [];
      calibrationStart = null;
    }
  }

  function reset() {
    samples = [];
    baseline = null;
    calibrationStart = null;
  }

  // ---- thresholds (the tuning cockpit) ----
  const T = {
    eyeClosed: 0.45,   // eye opening below 45% of baseline = closed
    mouthOpen: 0.035,  // absolute rise over baseline
    smileCurl: 0.02,   // corner rise over baseline
    smileWide: 1.10,   // mouth width >= 110% of baseline
    browsUp: 1.25,     // brow-eye gap >= 125% of baseline
    frownCurl: 0.015,  // corner DROP below baseline
    pucker: 0.85,      // mouth width <= 85% of baseline
    headYaw: 0.12,     // nose drift from calibrated position = head turned
    headPitch: 0.10,
  };

  // ---- signals: progress toward each threshold, 0 = baseline, 1 = fires ----
  function computeSignals(m) {
    const b = baseline;
    const browRatio =
      (m.browR / b.browR + m.browL / b.browL) / 2; // average both brows
    return {
      head_turn: Math.abs(m.noseYaw - b.noseYaw) / T.headYaw,
      head_nod: Math.abs(m.nosePitch - b.nosePitch) / T.headPitch,
      eye_left_closed: (1 - m.eyeL / b.eyeL) / (1 - T.eyeClosed),
      eye_right_closed: (1 - m.eyeR / b.eyeR) / (1 - T.eyeClosed),
      mouth_open: (m.mouthOpen - b.mouthOpen) / T.mouthOpen,
      smile_curl: (m.cornerCurl - b.cornerCurl) / T.smileCurl,
      smile_wide: (m.mouthWidth / b.mouthWidth - 1) / (T.smileWide - 1),
      frown: (b.cornerCurl - m.cornerCurl) / T.frownCurl,
      pucker: (1 - m.mouthWidth / b.mouthWidth) / (1 - T.pucker),
      brows_up: (browRatio - 1) / (T.browsUp - 1),
    };
  }

  function classify(s) {
    const fires = (name) => s[name] >= 1;

    // Pose gate first: a turned head makes everything below unreliable.
    if (fires("head_turn") || fires("head_nod")) return "HEAD_TURNED";

    if (fires("eye_left_closed") && fires("eye_right_closed")) return "EYES_CLOSED";
    if (fires("eye_right_closed")) return "WINK_RIGHT";
    if (fires("eye_left_closed")) return "WINK_LEFT";

    const smiling = fires("smile_curl") && fires("smile_wide");
    if (fires("mouth_open") && fires("brows_up")) return "SURPRISE";
    if (smiling) return "SMILE"; // smile now outranks mouth_open: grins stay smiles
    if (fires("mouth_open")) return "MOUTH_OPEN";
    if (fires("pucker")) return "PUCKER";   // before frown: puckers drop corners too
    if (fires("frown")) return "FROWN";
    if (fires("brows_up")) return "BROWS_RAISED";
    return "NEUTRAL";
  }

  // ---- public ----
  function update(points) {
    if (!points) return { state: "NO_FACE", metrics: null, signals: null, pose: null };

    const metrics = computeMetrics(points);

    if (!baseline) {
      accumulate(metrics);
      return { state: "CALIBRATING", metrics, signals: null, pose: null };
    }

    const signals = computeSignals(metrics);
    // Pose: continuous head orientation, relative to YOUR resting pose.
    // roll in radians; yaw/pitch are normalized nose displacements.
    const pose = {
      roll: metrics.roll - baseline.roll,
      yaw: metrics.noseYaw - baseline.noseYaw,
      pitch: metrics.nosePitch - baseline.nosePitch,
    };
    return { state: classify(signals), metrics, signals, pose };
  }

  return { update, reset };
})();
