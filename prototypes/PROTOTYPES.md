# Pixel Avatar — Prototype Log

This project has gone through several architectural approaches while
figuring out the right one. Nothing is deleted — each prototype still
runs standalone — so we can switch back or borrow ideas at any point.
This file is the map.

## Current best approach: Feature Composer (active)

Files: `features.js`, `composer.js`, `featurestudio.html`, and the live
twin (`index.html` + co.) once wired to it.

**Model:** each of the 15 head poses (5 yaw × 3 pitch, matching the
earlier grid) is a composition of small, independently-drawn features
— hair, brows, eyes, nose, mouth, ears. Each feature type has a FIXED
canvas size (e.g. eyes are always drawn on a 24×12 box) so that
swapping variants never breaks alignment. Each feature, per pose, has:

- an **anchor** — where its box sits in the 128×128 pose frame
- one or more **variants** — e.g. mouth has `neutral`, `smile`,
  `frown`, `open`, each a hand-painted sprite on the fixed canvas

Composing a pose = stamping each feature's currently-active variant at
its anchor, in z-order. Live pose (yaw/pitch) snaps to the NEAREST of
the 15 poses (no morphing yet — that's future work, see below). Live
expression signals (mouth_open, smile_curl, eye_closed, etc.) pick
which variant of each feature is active.

This is the "sweet spot" identified after the morph-studio detour:
independently designed features, composed by position, matching how
the original sprite system (v3-ish) felt — but organized per-pose with
a real per-feature editor instead of one shared full-frame canvas.

## Archived prototype: Vector rig (rig.html)

Files: `facerig.js`, `facerender.js`, `rig.html`.

56 named control points (forehead, brow arch, eye corners, nose
bridge, lip peaks, jaw, etc.) connected into curves (Catmull-Rom
splines) and filled as vector shapes — a procedural, not hand-drawn,
face. You can drag points and the face redraws live. Good for fast
iteration on PROPORTIONS across the 9 unique poses (mirrors handled by
`FaceRig.mirrorPose`), bad for actually looking like hand-crafted
pixel art — it reads as "vector face," not "character sprite."

Still runs standalone: open `rig.html`. Doesn't touch or depend on
anything in the Feature Composer.

## Archived prototype: Pixel morph studio (studio.html)

Files: `morphstore.js`, `morphengine.js`, `avatario.js`, `studio.html`.

Took the same 56-point idea but made each of the 15 poses a full
128×128 hand-painted pixel canvas, with all 56 points tagged as pixel
coordinates on top. A 2D pad let you drag continuously between poses;
`morphengine.js` triangulated the blended point cloud (Delaunay) and
warped+cross-dissolved the surrounding poses' pixels to match — real
feature-based image morphing (Beier–Neely / mesh-warp family).

This is the most technically ambitious prototype and the one to
revisit when we want SMOOTH continuous morphing instead of nearest-
pose snapping. It works (triangulation + warp verified), but the UI
around it — one shared paint canvas, 56 draggable points, a generic
color picker, mirror-lock/bake system — grew into a general-purpose
texture painter and lost the "facial feature" framing that made the
sprite system pleasant to use. The engine (`morphengine.js`) is worth
keeping; the UI is what we moved away from.

Still runs standalone: open `studio.html`. Has its own localStorage key
(`morphstudio_v1`) and file I/O (`.avatar.json` bundle format, or split
atlas.png + points.json) — see `avatario.js` for the format if you want
to resurrect it later. Doesn't touch or depend on the Feature Composer.

## Archived prototype: Live sprite twin (index.html + tracker/avatar/etc.)

Files: `index.html`, `tracker.js`, `expressions.js`, `capture.js`,
`hud.js`, `sprites.js`, `avatar.js`, `editor.js`, `palette.js`,
`main.js`.

The original build: MediaPipe FaceLandmarker (+ later ImageSegmenter
for hair) drives a live pixel-art twin directly from the camera. Went
through several iterations — hull-based silhouette, mask-based
"pixelated photo" portrait, sprite overlays for eyes/brows/mouth keyed
by a 5×5 pose-bucket system with a live-highlighting editor. This is
the one with the working camera pipeline (tracker.js's FaceLandmarker +
ImageSegmenter setup is solid and reusable) and the in-browser sprite
editor UX (visual thumbnail browser, pose matrix with live highlight)
that the Feature Composer's editor borrows from directly.

Still runs: open `index.html` via the local server. The camera/tracking
plumbing in `tracker.js` is what the Feature Composer will eventually
plug into for the "map to live feed" step.

## Where things are headed

1. Build the Feature Composer's editor + data model (this step).
2. Get it looking right as a standalone tool — no camera — using the
   nearest-of-15 pose grid, hand-painted features, anchors.
3. Wire `tracker.js`'s existing camera pipeline into it: live yaw/pitch
   -> nearest pose, live signals -> variant selection.
4. Once nearest-neighbor snapping feels good, revisit smooth morphing
   using ideas (or code) from `morphengine.js`.