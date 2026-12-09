// Gesture logic, as a pure function of hand landmark frames.
// No camera, no MediaPipe, no DOM: createGestureCore().step(frame, t) takes one
// MediaPipe-shaped result and a timestamp in ms and returns the actions to apply.
// That keeps every rule testable in node with synthetic hands (test/core.test.mjs).
//
// Every action is a gesture with a physical meaning, and each has a guard that ordinary
// hand movement does not pass:
//   - Frame (two L hands at opposite corners, held still): calls the engine up.
//   - A pinch takes hold. One hand pinched and dragged turns what is shown; both hands
//     pinched carry and size it. On the drawing sheet the same pinches move and size the sheet.
//   - Two fists pulled apart take the engine apart, pushed together put it back together.
//   - Taken apart, a pinch on a lit part picks that part. One fist goes back.
//   - A finger snap starts the engine (the microphone hears the click, the hand is the guard).
//   - Running, a left pinch holds the gas. With the gas held, the right hand closed and then
//     opened is the dust ending.
//   - In the cloud and on a shape, one fist starts the next step.

// The page sets the mode every frame with setMode(); each rule acts only in its own modes.
//   empty:   nothing on screen, only the frame gesture is watched for
//   engine:  the engine stands, switched off
//   running: the engine runs
//   pick:    the engine is taken apart
//   part:    one part is shown alone
//   cloud:   the loose cloud the dust ending leaves
//   shape:   a shape stands between the cloud and the engine
//   busy:    a step between those is running, no gesture acts
export const MODES = ['empty', 'engine', 'running', 'pick', 'part', 'cloud', 'shape', 'busy'];

export const DEFAULTS = {
  aspect: 9 / 16,          // frame height over width; all distances are in frame widths
  mirror: true,            // the camera image is shown mirrored, so x is flipped to match the screen
  // Whether MediaPipe's "Left" means the person's right hand. Its docs say so for a raw webcam
  // frame, but measured on a real clip the label "Right" sat on the actual right hand in 297 of
  // 323 two-hand frames, so the default is false. The meaning is also learned live (labelVotes).
  labelIsMirrored: false,
  labelVotesMin: 20,       // clear two-hand frames before the live-learned label meaning replaces labelIsMirrored
  flipX: false,           // record mode: the page is drawn flipped, so hand x is flipped with it (sides and labels are not)
  swapSides: false,        // invert the label reading for a lone new hand
  pairSep: 0.08,           // frame widths between palms for a pair to count as clearly uncrossed
  trackJump: 0.15,         // frame widths a palm may move between detections and stay the same hand
  reacquireMs: 600,        // a hand lost this recently reappearing near its last spot keeps its side
  // One Euro filters: one for the landmarks, a calmer one for the derived control point.
  minCutoff: 0.9, beta: 14, dCutoff: 1.0,
  ctrlMinCutoff: 0.55, ctrlBeta: 22,
  ctrlDeadband: 0.00055,   // frame widths (~1 px at 1700 px) to kill still-hand micro jitter
  scaleDeadband: 0.0012,   // log-scale deadband for two-hand pinch hold
  grabOrbitGain: Math.PI * 12, // a full turn per sixth of the frame width: a 360 without carrying the hand across the screen
  maxOrbitStep: 0.12,      // frame widths max single-frame palm step; a fast sixth-of-frame flick at 20 detections/s stays under it, a tracking jump (trackJump 0.15) does not get through whole
  maxMoveStep: 0.055,
  maxScaleLog: 0.14,
  pinchOn: 0.30, pinchOff: 0.48,   // thumb tip to index tip over hand size, with hysteresis
  pinchIndexReach: 0.52,   // index tip must reach out from its knuckle to start a pinch (blocks closing fists)
  poseSettleMs: 60,        // a pose must persist this long before it counts (eats single bad frames)
  lostGraceMs: 250,        // a lost hand keeps its pose this long, its values freeze meanwhile
  zoneBottom: 0.86,        // palm must be above this fraction of frame height: hands at the sides do nothing
  zoneHyst: 0.04,          // and must drop this much further to leave the zone
  mode: 'engine',          // see MODES
  grabMoveStart: 0.3,      // hand sizes a pinched hand must travel before it starts to turn the engine
  pickHoldMs: 120,         // a pinch on a lit part takes it after this long, moving or not
  fistHoldMs: 250,         // a closed hand must stay closed this long before it counts as a fist (cloud gather)
  fistTriggerMs: 180,      // cloud and shape: closed this long is the trigger. Shorter than fistHoldMs: the filtered landmarks take a frame or two to read closed, and with 250 on top a fist tapped for 300 ms was let go before it counted
  openMs: 150,             // a hand has to read open this long to count as opened (mustOpen). A held fist can read half open for a few frames; one such frame counted as opened would let one held fist go two steps
  goneMs: 600,             // a hand out of sight this long counts as let go (mustOpen); as long as reacquireMs, so a fist lost for a moment is still the same fist
  twoFistHoldMs: 80,       // two-fist arming hold: short, both hands closed at once is already the guard
  // Closed hand from 3D joint angles. "Fold" is the mean over the middle, ring and little
  // finger of knuckle bend plus middle-joint bend, in degrees, from MediaPipe's world landmarks, so
  // it does not change with the angle the hand is seen from. About 20 open, 60 to 100 relaxed or
  // half curled, 180 to 200 in a fist. Thumb and index do not count, except a straight index (pointing).
  foldOn: 145,             // closed starts at this fold
  foldOff: 120,            // and ends below this (hysteresis)
  looseFold: 130,          // a not quite formed fist: enough for the two-fist rule and the ending
  pinchFoldMax: 115,       // a pinch may start only below this: the three fingers clearly not folded
  foldRiseMax: 200,        // degrees per second: above this (and past foldRiseFrom) the hand is closing, no pinch starts
  foldRiseFrom: 60,
  idxFoldMin: 45,          // index bend below this is a pointing finger, not a fist
  thumbOut: 0.6,           // thumb sign: thumb tip this far (3D, palm lengths) from the index knuckle and the finger joints
  fistZone: 0.88,          // and be above this fraction of the frame height (hands at rest sit lower)
  openLo: 0.5, openHi: 0.9,
  // A thumb held up or down is told apart from a fist, so it never counts as one.
  thumbStraight: 0.82,     // the thumb's two outer bones in a line
  thumbRise: 0.45,         // hand sizes the thumb tip extends vertically past its own base knuckle
  thumbClear: 0.15,        // and clear past every finger knuckle
  thumbGapMin: 0.45,       // thumb tip away from index tip so a thumb sign never overlaps a pinch
  fistBackHoldMs: 250,     // part mode: a closed hand held this long goes back to the taken-apart engine
  snapLoadGap: 0.36,       // middle tip to thumb tip (hand sizes) for snap contact
  snapReleaseGap: 0.58,    // separation after snap release
  snapReleaseDelta: 0.28,  // minimum separation jump during release
  snapLoadMinMs: 45,       // contact must last ~2 frames so single-frame crossings never load
  snapReleaseMaxMs: 220,   // fast snap release window after contact
  snapGuardMs: 400,        // a mic click starts the engine if a hand was in the snap pose within this long before it
  snapCooldownMs: 1000,
  snapRequireAudio: true,  // false when microphone is refused or missing (hand-only fallback)
  leftGasDelayMs: 200,     // delay left-pinch gas onset so a two-hand pinch never blips the gas
  endFistArmMs: 70,        // arming time for the right loose fist during left-pinch gas
  endOpenMaxMs: 680,       // opening window (fast 100-400 ms or slow/half opening)
  summonByFrame: true,     // false: in the cloud and on a shape the frame gesture is not watched for
  dustEnding: true,        // false: right fist then open during gas does nothing (the page sets it per look)
};

const N = 21;
const alphaFor = (cutoff, dt) => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const clampAbs = (v, lim) => (v > lim ? lim : v < -lim ? -lim : v);
const dist = (p, a, b) => Math.hypot(p[a * 2] - p[b * 2], p[a * 2 + 1] - p[b * 2 + 1]);

/** 1D One Euro filter for derived control values (steady when still, fast when moving). */
function makeOneEuro(minCutoff, beta, dCutoff) {
  let x = 0, dx = 0, has = false;
  return {
    reset() { has = false; dx = 0; },
    step(raw, dt, snap = false) {
      if (!has || snap || dt <= 0) { x = raw; dx = 0; has = true; return x; }
      const d = (raw - x) / dt;
      dx += alphaFor(dCutoff, dt) * (d - dx);
      const cutoff = minCutoff + beta * Math.abs(dx);
      x += alphaFor(cutoff, dt) * (raw - x);
      return x;
    },
    get value() { return x; },
  };
}

/** Angle in degrees at joint b between the bones a->b and b->c, 3D points {x, y, z}. 0 = straight. */
function bend(w, a, b, c) {
  const ux = w[b].x - w[a].x, uy = w[b].y - w[a].y, uz = w[b].z - w[a].z;
  const vx = w[c].x - w[b].x, vy = w[c].y - w[b].y, vz = w[c].z - w[b].z;
  const d = (ux * vx + uy * vy + uz * vz) / ((Math.hypot(ux, uy, uz) * Math.hypot(vx, vy, vz)) || 1e-9);
  return Math.acos(d > 1 ? 1 : d < -1 ? -1 : d) * 180 / Math.PI;
}
/** Fold of finger f (0 index .. 3 little): bend at the knuckle plus bend at the middle joint. */
const fingerFold = (w, f) => bend(w, 0, 5 + f * 4, 6 + f * 4) + bend(w, 5 + f * 4, 6 + f * 4, 7 + f * 4);
const dist3 = (w, a, b) => Math.hypot(w[a].x - w[b].x, w[a].y - w[b].y, w[a].z - w[b].z);

function makeSlot(name, cfg) {
  return {
    name,                                  // 'R' or 'L', the person's own hand
    visible: false, stale: false, wasStale: false, reanchor: false, fresh: true, lastSeen: -1e9, lastT: 0,
    pts: new Float64Array(N * 2), dPts: new Float64Array(N * 2),
    size: 0.08, palmX: 0, palmY: 0, pinchX: 0, pinchY: 0, gap: 1,
    ctrlX: 0, ctrlY: 0,
    fCtrlX: makeOneEuro(cfg.ctrlMinCutoff, cfg.ctrlBeta, cfg.dCutoff),
    fCtrlY: makeOneEuro(cfg.ctrlMinCutoff, cfg.ctrlBeta, cfg.dCutoff),
    pinching: false, inZone: false,
    sign: '', signOn: false, holdK: 0, holdValid: false,
    open: 1, ext: 0, reach: 1,
    looseFist: false, twoFistSince: 0, lastFistAt: -1e9,
    has3d: false, fold3: 0, foldRate: 0, idxFold: 0, foldedOn: false, closedOn: false, span: 0.08,
    rawMidGap: 1, rawIdxGap: 1, rawIdxCurled: false,
    snapLoadSince: 0, snapLastLoad: -1e9, snapMinGap: 1, snapLoaded: false,
    snapFreeAt: -1e9,                      // last time this hand was in the snap pose
    backSince: 0, fistSpent: false,        // part mode fist-back hold; spent = this fist already did its one action
    openSince: null,                       // since when this hand has read open without a break, while mustOpen waits for it
    mustOpen: false,                       // this hand has not been seen open (or gone for goneMs) since the last step ended: its fist triggers nothing (kept through a short tracking loss)
    rawPose: 'none', candPose: 'none', candSince: 0,
    pose: 'none', poseSince: 0, poseSettledAt: 0, // settled pose and timestamps
    usedInDuo: false,                      // took part in a two-hand gesture since its pose last changed
    mpLabel: '',                           // MediaPipe's raw label on the detection this slot took last
    grab: null,                            // running one-hand pinch
  };
}

/** Creates one gesture state machine. opts override DEFAULTS. */
export function createGestureCore(opts = {}) {
  const cfg = { ...DEFAULTS, ...opts };
  const slots = [makeSlot('R', cfg), makeSlot('L', cfg)];
  let duo = null;          // running two-hand gesture
  let lastT = null;
  let actions = [];
  const debug = { active: [], labels: ['', ''] };
  // ---- per hand: filter, features, pose ----

  function ingest(slot, lm, t, world) {
    const rawDt = slot.fresh ? 0 : (t - slot.lastT) / 1000;
    // Clamp dt so a brief tracking dropout never spikes the One Euro filter derivative.
    const dt = slot.fresh ? 0 : Math.min(0.05, Math.max(rawDt, 1e-3));
    slot.reanchor = !slot.fresh && (slot.wasStale || rawDt > 0.085);
    slot.wasStale = false;
    const aD = alphaFor(cfg.dCutoff, dt);
    for (let j = 0; j < N; j++) {
      const rx = cfg.mirror !== cfg.flipX ? 1 - lm[j].x : lm[j].x;
      const ry = lm[j].y * cfg.aspect;
      for (let c = 0; c < 2; c++) {
        const k = j * 2 + c, raw = c ? ry : rx;
        if (slot.fresh) { slot.pts[k] = raw; slot.dPts[k] = 0; continue; }
        if (slot.reanchor) slot.dPts[k] *= 0.25;
        const d = (raw - slot.pts[k]) / dt;
        slot.dPts[k] += aD * (d - slot.dPts[k]);
        slot.pts[k] += alphaFor(cfg.minCutoff + cfg.beta * Math.abs(slot.dPts[k]), dt) * (raw - slot.pts[k]);
      }
    }
    const p = slot.pts;
    slot.size = dist(p, 0, 9) || 1e-3;
    slot.gap = dist(p, 4, 8) / slot.size;
    slot.palmX = p[18]; slot.palmY = p[19];
    slot.pinchX = (p[8] + p[16]) / 2; slot.pinchY = (p[9] + p[17]) / 2;
    slot.ctrlX = slot.fCtrlX.step(slot.palmX, dt, slot.fresh || slot.reanchor);
    slot.ctrlY = slot.fCtrlY.step(slot.palmY, dt, slot.fresh || slot.reanchor);

    let curled = 0, ext = 0, reach = 0;
    const straight = [0, 0, 0, 0], isExt = [false, false, false, false], isCurled = [false, false, false, false];
    for (let f = 0; f < 4; f++) {
      const tip = 8 + f * 4, pip = 6 + f * 4, mcp = 5 + f * 4;
      straight[f] = dist(p, tip, mcp) / ((dist(p, mcp, pip) + dist(p, pip, tip - 1) + dist(p, tip - 1, tip)) || 1e-3);
      reach += straight[f] / 4;
      isExt[f] = dist(p, tip, 0) > dist(p, pip, 0) * 1.15;
      isCurled[f] = dist(p, tip, 0) < dist(p, mcp, 0) * 1.05;
      if (isCurled[f]) curled++;
      if (isExt[f]) ext++;
    }
    // Fold of the three outer fingers. With world landmarks it comes from 3D joint angles and is
    // the same from every viewing angle; without them (flat test hands) from the old 2D reading.
    const has3d = !!(world && world.length >= N);
    const wasFresh = slot.fresh || has3d !== slot.has3d;
    slot.has3d = has3d;
    if (has3d) {
      const rawFold = (fingerFold(world, 1) + fingerFold(world, 2) + fingerFold(world, 3)) / 3;
      const rawIdx = fingerFold(world, 0);
      if (wasFresh || slot.reanchor) { slot.fold3 = rawFold; slot.idxFold = rawIdx; slot.foldRate = 0; }
      else {
        // Light smoothing only: the hysteresis below does the rest, and a closing hand must be seen fast.
        const prev = slot.fold3, a = 1 - Math.exp(-dt / 0.045);
        slot.fold3 += a * (rawFold - slot.fold3);
        slot.idxFold += a * (rawIdx - slot.idxFold);
        slot.foldRate += (1 - Math.exp(-dt / 0.05)) * ((slot.fold3 - prev) / dt - slot.foldRate);
      }
    } else {
      slot.fold3 = isCurled[1] && isCurled[2] && isCurled[3] ? 180 : 0;
      slot.idxFold = isExt[0] ? 0 : 90;
      slot.foldRate = 0;
    }
    // Hand size that survives foreshortening, for the two-fist pull only (a fist pointed at the
    // camera hides its wrist to knuckle length, and a pull measured in that would fire on a tremble):
    // the picture scale of the least foreshortened palm line, times the real wrist to knuckle length.
    if (has3d) {
      let k = 0;
      for (const [a, b] of [[0, 9], [5, 17], [0, 5], [0, 17]]) k = Math.max(k, dist(p, a, b) / (dist3(world, a, b) || 1e-9));
      slot.span = Math.max(slot.size, k * dist3(world, 0, 9));
    } else slot.span = slot.size;
    // Pose geometry:
    // - thumbUp / thumbDown: all four fingers curled, thumb straight and pointing clearly up or down
    //   past all finger knuckles, well away from the index tip. With 3D data the thumb must also
    //   stand clear of the hand, so a fist seen at an angle (thumb across or beside the fingers,
    //   its flat picture pointing down) is never a thumbs down.
    // - closed: middle, ring and little finger folded; thumb and index do not matter.
    // - pinch: thumb and index tips close, the three outer fingers clearly not folded.
    const sz = slot.size;
    const thumbStr = dist(p, 2, 4) / ((dist(p, 2, 3) + dist(p, 3, 4)) || 1e-3);
    const thumbClear = !has3d
      || (slot.fold3 >= cfg.looseFold   // and the fingers really folded, not only looking short from this side
        && Math.min(dist3(world, 4, 5), dist3(world, 4, 6), dist3(world, 4, 10)) / (dist3(world, 0, 9) || 1e-9) > cfg.thumbOut);
    const thumbUp = curled === 4 && thumbStr > cfg.thumbStraight && thumbClear
      && (p[5] - p[9]) / sz > cfg.thumbRise && Math.abs(p[8] - p[4]) < (p[5] - p[9])
      && p[9] < Math.min(p[11], p[19], p[27], p[35]) - cfg.thumbClear * sz && slot.gap > cfg.thumbGapMin;
    const thumbDown = curled === 4 && thumbStr > cfg.thumbStraight && thumbClear
      && (p[9] - p[5]) / sz > cfg.thumbRise && Math.abs(p[8] - p[4]) < (p[9] - p[5])
      && p[9] > Math.max(p[11], p[19], p[27], p[35]) + cfg.thumbClear * sz && slot.gap > cfg.thumbGapMin;
    slot.sign = thumbUp ? 'thumbUp' : thumbDown ? 'thumbDown' : '';
    let fist;
    let closed = false;
    const fistZoneOk = slot.palmY / cfg.aspect < cfg.fistZone;
    const idxOk = slot.idxFold >= cfg.idxFoldMin;
    // folded: the three outer fingers alone, with hysteresis. closed (a fist) also wants the index
    // not pointing and the hand up in the frame.
    slot.foldedOn = slot.foldedOn ? slot.fold3 > cfg.foldOff : slot.fold3 >= cfg.foldOn;
    closed = slot.foldedOn && !thumbUp && !thumbDown && fistZoneOk && idxOk;
    slot.closedOn = closed;
    // Folded beats pinch, always: also a running pinch, a moved one, and a two-hand pinch.
    if (slot.foldedOn || thumbUp || thumbDown) slot.pinching = false;
    else if (slot.pinching) {
      if (slot.gap > cfg.pinchOff) slot.pinching = false;
    } else if (slot.gap < cfg.pinchOn && slot.fold3 < cfg.pinchFoldMax
      // a hand on its way to a fist passes through "thumb near index": no pinch starts while it closes
      && !(slot.foldRate > cfg.foldRiseMax && slot.fold3 > cfg.foldRiseFrom)
      && dist(p, 8, 5) / sz > cfg.pinchIndexReach) {
      slot.pinching = true;
    }
    if (closed) {
      if (!slot.fistSince) slot.fistSince = t;
      if (t - slot.fistSince >= cfg.fistHoldMs) slot.fistLock = true;
    } else { slot.fistSince = 0; slot.fistLock = false; }
    fist = !!slot.fistLock;
    const open = ext >= 3 && !slot.pinching;
    slot.ext = ext;
    slot.reach = reach;
    slot.open = clamp01((reach - cfg.openLo) / (cfg.openHi - cfg.openLo));
    // Generous fist check for the forgiving two-fist assembly and the right-fist ending
    // (a loose fist counts, while a resting/relaxed hand with curled=0 never qualifies).
    slot.looseFist = !slot.pinching && !thumbUp && !thumbDown && fistZoneOk
      && (closed || (has3d ? slot.fold3 >= cfg.looseFold && idxOk
        : (curled >= 3 && ext === 0) || (curled >= 2 && ext === 0 && reach < 0.55)));
    if (slot.looseFist || slot.fistLock || closed) {
      slot.lastFistAt = t;
      if (!slot.twoFistSince) slot.twoFistSince = t;
    } else {
      slot.twoFistSince = 0;
    }
    // Raw unsmoothed middle-to-thumb distance so fast finger-snap releases have zero filter lag.
    const rawSz = Math.hypot(lm[0].x - lm[9].x, (lm[0].y - lm[9].y) * cfg.aspect) || 1e-3;
    slot.rawMidGap = Math.hypot(lm[4].x - lm[12].x, (lm[4].y - lm[12].y) * cfg.aspect) / rawSz;
    slot.rawIdxGap = Math.hypot(lm[4].x - lm[8].x, (lm[4].y - lm[8].y) * cfg.aspect) / rawSz;
    const rawIdxTip = Math.hypot(lm[8].x - lm[0].x, (lm[8].y - lm[0].y) * cfg.aspect);
    const rawIdxMcp = Math.hypot(lm[5].x - lm[0].x, (lm[5].y - lm[0].y) * cfg.aspect);
    slot.rawIdxCurled = rawIdxTip < rawIdxMcp * 1.08;

    // Engage zone with hysteresis, on the palm height as a fraction of the frame.
    const yf = slot.palmY / cfg.aspect;
    slot.inZone = slot.inZone ? yf < cfg.zoneBottom + cfg.zoneHyst : yf < cfg.zoneBottom;

    slot.rawPose = !slot.inZone ? 'none' : slot.pinching ? 'pinch' : slot.sign ? slot.sign : fist ? 'fist' : open ? 'open' : 'other';
    slot.fresh = false;
    slot.visible = true;
    slot.stale = false;
    slot.lastSeen = slot.lastT = t;
  }

  /** Settles the pose: a new raw pose must hold for poseSettleMs before it replaces the old one. */
  function settle(slot, t) {
    if (slot.rawPose !== slot.candPose) { slot.candPose = slot.rawPose; slot.candSince = t; }
    if (slot.candPose !== slot.pose && t - slot.candSince >= cfg.poseSettleMs) {
      slot.pose = slot.candPose;
      slot.poseSince = slot.candSince;
      slot.poseSettledAt = t;
      slot.usedInDuo = false;
    }
  }

  function lose(slot, t) {
    if (!slot.visible) return;
    if (t - slot.lastSeen <= cfg.lostGraceMs) { slot.stale = true; slot.wasStale = true; return; }   // grace: hold everything
    slot.visible = false; slot.stale = false; slot.wasStale = false; slot.reanchor = false; slot.fresh = true;
    slot.pinching = false; slot.fistLock = false; slot.fistSince = 0; slot.closedOn = false; slot.foldedOn = false;
    slot.looseFist = false; slot.twoFistSince = 0;
    slot.snapLoadSince = 0; slot.snapLastLoad = -1e9; slot.snapLoaded = false;   // snapFreeAt stays: a snapping hand is often lost in its own blur
    slot.backSince = 0; slot.fistSpent = false;
    slot.sign = ''; slot.signOn = false; slot.holdK = 0; slot.holdValid = false;
    slot.fCtrlX.reset(); slot.fCtrlY.reset();
    slot.rawPose = slot.candPose = slot.pose = 'none';
    slot.poseSince = slot.candSince = t;
    slot.usedInDuo = false;
  }

  // Hand identity is sticky: a hand keeps its side by proximity from frame to frame, and the
  // MediaPipe label is read only when a hand first appears. What the label means is learned
  // live from clear pairs (screen side is the truth there). swapSides inverts the reading on top.
  const labelVotes = { same: 0, flipped: 0 };   // clear pairs: label 'Right' on the right hand, or on the left
  let pairOrdered = false;   // this continuous pair was seen uncrossed, so a later reversal is a real crossing
  const viewPos = (h) => [cfg.mirror ? 1 - h.landmarks[9].x : h.landmarks[9].x, h.landmarks[9].y * cfg.aspect];
  // Sides are judged in the mirrored view (viewPos), but the slots hold points in the page's own
  // space, which record mode flips (cfg.flipX). slotX carries a view x into that space, so a
  // detected hand is matched to the slot that really tracks it.
  const slotX = (x) => (cfg.flipX ? 1 - x : x);
  // A slot still owns a hand that reappears near where it was lost, for a little longer than the grace.
  const near = (sl, p, t) => (sl.visible || t - sl.lastSeen < cfg.reacquireMs) && Math.hypot(sl.palmX - slotX(p[0]), sl.palmY - p[1]) < cfg.trackJump;

  function labelSaysRight(label) {
    const n = labelVotes.same + labelVotes.flipped;
    // Learned meaning once there is enough evidence, the configured default before that.
    const mirrored = n >= cfg.labelVotesMin ? labelVotes.flipped > labelVotes.same : cfg.labelIsMirrored;
    const right = mirrored ? label === 'Left' : label === 'Right';
    return cfg.swapSides ? !right : right;
  }

  function assign(list, t) {
    const out = [null, null];
    const hands = list.slice(0, 2);
    const P = hands.map(viewPos);
    if (hands.length === 2) {
      const right = P[0][0] > P[1][0] ? 0 : 1;   // further to screen right in the mirrored view
      const clear = Math.abs(P[0][0] - P[1][0]) > cfg.pairSep;
      if (clear) {
        if (hands[right].handedness === 'Right') labelVotes.same++; else labelVotes.flipped++;
      }
      // Both hands continue existing tracks: keep them, unless the order is reversed on a pair
      // that was never seen uncrossed (one side came from a wrong label: screen side wins).
      const keep0 = near(slots[0], P[0], t) && near(slots[1], P[1], t), keep1 = near(slots[0], P[1], t) && near(slots[1], P[0], t);
      let rIdx = right;
      if (keep0 || keep1) {
        const d = (a, b) => Math.hypot(slots[0].palmX - slotX(P[a][0]), slots[0].palmY - P[a][1]) + Math.hypot(slots[1].palmX - slotX(P[b][0]), slots[1].palmY - P[b][1]);
        const tracked = keep0 && (!keep1 || d(0, 1) <= d(1, 0)) ? 0 : 1;
        if (!clear || tracked === right || pairOrdered) rIdx = tracked;
      } else if (!clear) {
        // Close together and at least one is new: a live slot keeps its hand, else the labels decide.
        const owner = [0, 1].find((s) => slots[s].visible && (near(slots[s], P[0], t) || near(slots[s], P[1], t)));
        if (owner !== undefined) {
          const mine = near(slots[owner], P[0], t) ? 0 : 1;
          rIdx = owner === 0 ? mine : 1 - mine;
        } else if (labelSaysRight(hands[0].handedness) !== labelSaysRight(hands[1].handedness)) rIdx = labelSaysRight(hands[0].handedness) ? 0 : 1;
      }
      if (clear && rIdx === right) pairOrdered = true;
      out[0] = hands[rIdx]; out[1] = hands[1 - rIdx];
      return out;
    }
    pairOrdered = false;
    if (hands.length === 1) {
      const h = hands[0];
      const cand = [0, 1].filter((s) => near(slots[s], P[0], t));
      if (cand.length) {
        const dist2 = (s) => Math.hypot(slots[s].palmX - slotX(P[0][0]), slots[s].palmY - P[0][1]);
        out[cand.length === 2 && dist2(1) < dist2(0) ? 1 : cand[0]] = h;
      } else out[labelSaysRight(h.handedness) ? 0 : 1] = h;
    }
    return out;
  }

  /** Flip what a lone new hand's label means; tracked hands are dropped and picked up again. */
  function swapSides(on = !cfg.swapSides) {
    cfg.swapSides = on;
    for (const s of slots) { s.lastSeen = -1e9; s.visible = true; lose(s, 0); }
  }

  /** Record mode on or off. Every point jumps to its mirrored place, so tracked hands are
   *  dropped and picked up again: the jump must not read as a drag, a swipe or a pull. */
  function setFlipX(on) {
    cfg.flipX = !!on;
    for (const s of slots) { s.lastSeen = -1e9; s.visible = true; lose(s, 0); }
  }

  // ---- gestures ----

  const fullyOn = (s) => s.visible && !s.stale;

  let hoverBy = { R: '', L: '' };   // from the page, per hand: 'pane' over the drawing sheet, 'part' on a lit part, ''
  const pair = { armed: false, d0: 0, minD: 0, maxD: 0, preSeen: false, preMinD: 0, preMaxD: 0, firedAt: -1e9 };
  let gathering = false;
  let grabModeWas = cfg.mode;         // to see the change into the shape state
  let stepEndedAt = -1e9;             // when a step (to a shape, to the engine) or a dissolve last ran
  let gas = null;                     // 'L' while left pinch holds gas in running mode, else null
  const endFist = { since: 0, armed: false, releaseAt: 0, minReach: 1, maxFold: 0 };
  let lastSnapFiredAt = -1e9;
  const GR = {
    FIST_APART_SPAN: 0.85,            // outward pull (hand sizes) to take engine apart
    FIST_TOGETHER_SPAN: 0.52,         // forgiving inward travel (hand sizes) to put engine together
    FIST_TOGETHER_MIN: 0.34,          // forgiving floor when starting close together (paired with ratio)
    FIST_TOGETHER_RATIO: 0.74,        // d / maxD when fists start already close
  };

  function resetGasAndRightExtras() {
    if (gas) { actions.push({ type: 'gas', on: false }); gas = null; }
    endFist.since = 0; endFist.armed = false; endFist.releaseAt = 0;
  }

  function resetSnap() {
    for (const s of slots) { s.snapLoadSince = 0; s.snapLastLoad = -1e9; s.snapLoaded = false; s.snapFreeAt = -1e9; }
  }

  function emitSnap(handName, t) {
    lastSnapFiredAt = t;
    const out = [
      { type: 'snap', hand: handName },
      { type: 'accept', gesture: 'snap', hand: handName },
    ];
    return out;
  }

  /**
   * Called by the microphone onset detector (hands/snap-audio.js) when a sharp click is heard.
   * The click is the trigger. The camera gives about 26 hand readings a second, too few to
   * follow a snap's finger sequence, so the hand is only the guard: one was in the snap pose
   * (see snapRule) now or within snapGuardMs before the click. Engine (off) state only.
   */
  function notifySnapSound(t) {
    if (cfg.mode !== 'engine') return [];
    if (t - lastSnapFiredAt < cfg.snapCooldownMs) return [];
    if (duo || pair.armed) return [];
    let best = null;
    for (const s of slots) if (t - s.snapFreeAt <= cfg.snapGuardMs && (!best || s.snapFreeAt > best.snapFreeAt)) best = s;
    return best ? emitSnap(best.name, t) : [];
  }

  function grabRules(t, dt) {
    const [R, L] = slots;
    for (const h of slots) { h.signOn = false; h.holdK = 0; h.holdValid = false; }

    // Nothing on screen: only the frame gesture is watched for.
    if (cfg.mode === 'empty') {
      R.grab = L.grab = null; duo = null; pair.armed = false; pair.preSeen = false;
      resetGasAndRightExtras();
      resetSnap();
      if (gathering) { actions.push({ type: 'gather', on: false }); gathering = false; }
      frameRule(t);
      debug.active = frameState.hold ? ['frame'] : [];
      debug.labels[0] = debug.labels[1] = frameState.why;
      return;
    }
    const mode = cfg.mode;
    // In the cloud and on a shape the frame gesture is watched for beside the fist. While its
    // hold runs, no fist counts: two L hands are not a trigger.
    const framing = cfg.summonByFrame && (mode === 'cloud' || mode === 'shape');
    if (framing) frameRule(t); else { frameState.hold = 0; frameState.rect = null; }
    if (mode !== 'engine') resetSnap();
    // A fist is a trigger, and the step it starts runs by itself (src/flow.js). A fist still
    // closed when a step ends does nothing: every hand has to be seen open once, or be gone,
    // before its fist counts again. So one held fist never runs from the cloud through the
    // shape on into the engine. (The change into 'shape' is checked too: the rule must hold
    // even if no camera frame fell into the step before it.)
    if (mode === 'busy' || (mode === 'shape' && grabModeWas !== 'shape')) { stepEndedAt = t; for (const s of slots) { s.mustOpen = true; s.openSince = null; } }
    grabModeWas = mode;
    if (mode !== 'busy') for (const s of slots) {
      if (!s.mustOpen) continue;
      // The settled pose must have left 'fist' too: it lags an opening hand by the settle time.
      // Gone counts from the end of the step: a fist lost in its last moments is still that fist.
      // Open means open for openMs without a break. A stale reading neither counts nor breaks it.
      if (fullyOn(s)) {
        if (s.closedOn || s.foldedOn || s.looseFist || s.pose === 'fist') s.openSince = null;
        else { if (s.openSince === null) s.openSince = t; if (t - s.openSince >= cfg.openMs) s.mustOpen = false; }
      } else if (!s.visible && t - Math.max(s.lastSeen, stepEndedAt) >= cfg.goneMs) s.mustOpen = false;
    }

    // A step is running: nothing acts, not even the fist.
    if (mode === 'busy') {
      R.grab = L.grab = null; duo = null; pair.armed = false; pair.preSeen = false;
      resetGasAndRightExtras();
      if (gathering) { gathering = false; actions.push({ type: 'gather', on: false }); }
      debug.active = [];
      debug.labels[0] = R.visible ? R.pose : '';
      debug.labels[1] = L.visible ? L.pose : '';
      return;
    }

    // Cloud state: only a closed fist does anything (it starts the next step).
    if (mode === 'cloud') {
      R.grab = L.grab = null; duo = null; pair.armed = false; pair.preSeen = false;
      resetGasAndRightExtras();
      let fistHand = null;
      for (const s of slots) {
        if (s.mustOpen || !fullyOn(s) || frameState.hold > 0) continue;
        if (triggerFist(s, t)) { s.signOn = true; if (!fistHand) fistHand = s; }
      }
      if (fistHand && !gathering) {
        gathering = true;
        actions.push({ type: 'gather', on: true });
        actions.push({ type: 'accept', gesture: 'gather', hand: fistHand.name });
      } else if (!fistHand && gathering) {
        gathering = false;
        actions.push({ type: 'gather', on: false });
      }
      debug.active = gathering ? ['gather'] : frameState.hold ? ['frame'] : [];
      debug.labels[0] = R.visible ? (R.signOn ? 'gather' : R.pose) : '';
      debug.labels[1] = L.visible ? (L.signOn ? 'gather' : L.pose) : '';
      return;
    }

    // (A shape's own fist is still being held: shapeFistRule ends it.)
    if (gathering && mode !== 'shape') { gathering = false; actions.push({ type: 'gather', on: false }); }

    // The settled pose lags a closing hand by poseSettleMs; foldedOn ends a pinch the same frame.
    const pinchy = (s) => s.visible && s.pose === 'pinch' && !s.foldedOn;

    // Both hands pinching: carry and size. Overrides left-pinch gas and the single-hand turn.
    if (duo && !(pinchy(R) && pinchy(L))) duo = null;
    if (!duo && pinchy(R) && pinchy(L) && fullyOn(R) && fullyOn(L)) {
      const onPane = hoverBy.R === 'pane' || hoverBy.L === 'pane' || slots.some((h) => h.grab && h.grab.pane);
      for (const h of slots) h.grab = null;
      resetGasAndRightExtras();
      R.usedInDuo = L.usedInDuo = true;   // a hand that stays pinched afterwards does not orbit or gas
      const rawD = Math.hypot(R.pinchX - L.pinchX, R.pinchY - L.pinchY);
      const rawMx = (R.pinchX + L.pinchX) / 2, rawMy = (R.pinchY + L.pinchY) / 2;
      const fD = makeOneEuro(cfg.ctrlMinCutoff, cfg.ctrlBeta, cfg.dCutoff);
      const fMx = makeOneEuro(cfg.ctrlMinCutoff, cfg.ctrlBeta, cfg.dCutoff);
      const fMy = makeOneEuro(cfg.ctrlMinCutoff, cfg.ctrlBeta, cfg.dCutoff);
      duo = {
        mode: 'scale', target: onPane ? 'pane' : 'object',
        d: fD.step(rawD, 0, true), mx: fMx.step(rawMx, 0, true), my: fMy.step(rawMy, 0, true),
        fD, fMx, fMy,
      };
    } else if (duo && fullyOn(R) && fullyOn(L)) {
      const rawD = Math.hypot(R.pinchX - L.pinchX, R.pinchY - L.pinchY);
      const rawMx = (R.pinchX + L.pinchX) / 2, rawMy = (R.pinchY + L.pinchY) / 2;
      const snap = R.reanchor || L.reanchor;
      const d = duo.fD.step(rawD, dt, snap);
      const mx = duo.fMx.step(rawMx, dt, snap);
      const my = duo.fMy.step(rawMy, dt, snap);
      if (snap) {
        duo.d = d; duo.mx = mx; duo.my = my;
      } else {
        let logK = Math.log(Math.max(d, 1e-4) / Math.max(duo.d, 1e-4));
        let dx = mx - duo.mx, dy = my - duo.my;
        const moved = Math.hypot(dx, dy);
        if (moved < cfg.ctrlDeadband) { dx = 0; dy = 0; }
        else { duo.mx = mx; duo.my = my; }
        if (Math.abs(logK) < cfg.scaleDeadband) { logK = 0; }
        else { duo.d = d; }
        dx = clampAbs(dx, cfg.maxMoveStep);
        dy = clampAbs(dy, cfg.maxMoveStep);
        logK = clampAbs(logK, cfg.maxScaleLog);
        if (logK !== 0 || dx !== 0 || dy !== 0) {
          actions.push({ type: 'scale', k: Math.exp(logK), dx, dy, target: duo.target });
        }
      }
    }

    // One hand pinching:
    // - Running, a LEFT pinch is only ever gas, never a turn; a RIGHT pinch dragged turns.
    // - Engine (off), taken apart and part shown: either hand pinched and dragged turns;
    //   taken apart, either hand pinches a lit part. (A shown part goes back with a fist: fistBackRule.)
    for (let i = 0; i < 2; i++) {
      const s = slots[i], other = slots[1 - i];
      const isLeftRunningGas = mode === 'running' && s.name === 'L';
      const on = !duo && !isLeftRunningGas && pinchy(s) && !s.usedInDuo;
      if (s.grab && !on) {
        s.grab = null;
      } else if (!s.grab && on && !s.stale) {
        const over = hoverBy[s.name];
        s.grab = { t0: s.poseSince, x0: s.ctrlX, y0: s.ctrlY, x: s.ctrlX, y: s.ctrlY, unit: s.size, moved: false, picked: false,
          pane: over === 'pane', canPick: mode === 'pick' && over === 'part' };
      }
      const g = s.grab;
      if (!g || s.stale) continue;
      if (s.reanchor) { g.x = s.ctrlX; g.y = s.ctrlY; continue; }
      if (g.pane) {
        const dx = clampAbs(s.ctrlX - g.x, cfg.maxMoveStep), dy = clampAbs(s.ctrlY - g.y, cfg.maxMoveStep);
        if (Math.hypot(dx, dy) >= cfg.ctrlDeadband) {
          g.x = s.ctrlX; g.y = s.ctrlY; g.moved = true;
          actions.push({ type: 'drag', dx, dy });
        }
        continue;
      }
      if (g.canPick) {
        if (!g.picked && other.pose !== 'pinch' && t - g.t0 >= cfg.pickHoldMs) {
          g.picked = true;
          actions.push({ type: 'pick', hand: s.name, x: s.pinchX, y: s.pinchY });
          actions.push({ type: 'accept', gesture: 'pick', hand: s.name });
        }
        continue;
      }
      if (!g.moved && Math.hypot(s.ctrlX - g.x0, s.ctrlY - g.y0) / g.unit > cfg.grabMoveStart) {
        g.moved = true; g.x = s.ctrlX; g.y = s.ctrlY;
      }
      if (g.moved) {
        const rawDx = s.ctrlX - g.x, rawDy = s.ctrlY - g.y;
        if (Math.hypot(rawDx, rawDy) >= cfg.ctrlDeadband) {
          g.x = s.ctrlX; g.y = s.ctrlY;
          const dx = clampAbs(rawDx, cfg.maxOrbitStep) * cfg.grabOrbitGain;
          const dy = clampAbs(rawDy, cfg.maxOrbitStep) * cfg.grabOrbitGain;
          actions.push({ type: 'orbit', dx, dy });
        }
      }
    }

    fistBackRule(t, mode);
    leftGasRule(t, mode);
    gasRightHandRule(t, mode);
    fistsRule(t, mode);
    snapRule(t, mode);
    shapeFistRule(t, mode);

    debug.active = duo ? ['resize']
      : gathering ? ['gather']
      : pair.armed ? ['fists']
      : endFist.armed ? ['gas', 'ending-arm']
      : gas ? ['gas']
      : slots.filter((s) => s.grab && s.grab.moved).map((s) => (s.grab.pane ? 'drag' : 'orbit'));
    for (let i = 0; i < 2; i++) {
      const s = slots[i], gr = s.grab;
      debug.labels[i] = !s.visible ? '' : duo ? 'resize'
        : gr ? (gr.pane ? 'drag' : gr.moved ? 'orbit' : gr.picked ? 'pick' : 'pinch')
        : gathering && s.signOn ? 'gather'
        : pair.armed ? 'fists'
        : gas === s.name ? 'gas'
        : (s.name === 'R' && endFist.armed) ? 'end fist'
        : s.pose;
    }
  }

  /**
   * A shape stands: one fist sends it on, the same trigger as in the cloud. Only a
   * hand that has been open since the shape formed counts (mustOpen), and not while the hands
   * are carrying or turning it. Besides this fist only the pinches act here (one turns the shape,
   * two move and size it): every other rule is limited to the engine's own modes.
   */
  function shapeFistRule(t, mode) {
    if (mode !== 'shape') return;
    let fistHand = null;
    for (const s of slots) {
      if (duo || s.grab || s.mustOpen || !fullyOn(s) || frameState.hold > 0) continue;
      if (triggerFist(s, t)) { s.signOn = true; if (!fistHand) fistHand = s; }
    }
    if (fistHand && !gathering) {
      gathering = true;
      actions.push({ type: 'gather', on: true });
      actions.push({ type: 'accept', gesture: 'gather', hand: fistHand.name });
    } else if (!fistHand && gathering) {
      gathering = false;
      actions.push({ type: 'gather', on: false });
    }
  }

  /**
   * Cloud and shape: is this hand's fist the trigger now? Closed (the raw reading, which the
   * settled pose lags) for fistTriggerMs. Until then the hand shows its hold filling.
   */
  function triggerFist(s, t) {
    if (!s.closedOn || !s.fistSince || !s.inZone) return false;
    const k = (t - s.fistSince) / cfg.fistTriggerMs;
    if (k >= 1) return true;
    s.holdValid = true; s.holdK = clamp01(k);
    return false;
  }

  /**
   * Back from a picked part: one closed hand, either one, held fistBackHoldMs. Once per fist:
   * fistSpent stays set until the hand has opened, also across the change to pick mode, so the
   * same held fist cannot go on to arm the two-fist rule there.
   */
  function fistBackRule(t, mode) {
    for (let i = 0; i < 2; i++) {
      const s = slots[i], other = slots[1 - i];
      // Opened: nothing fist-like left (checked in every mode, a stale reading does not count as open).
      if (s.fistSpent && fullyOn(s) && !s.closedOn && !s.foldedOn && !s.looseFist) s.fistSpent = false;
      // The hold is counted in part mode only, so a fist carried in from another state starts fresh.
      const closedHere = mode === 'part' && !duo && fullyOn(s) && s.inZone && s.closedOn && !s.fistSpent
        && !(other.visible && (other.pinching || other.grab));   // the other hand is turning the part
      if (!closedHere) { if (!s.stale) s.backSince = 0; continue; }
      if (!s.backSince) s.backSince = t;
      const held = t - s.backSince;
      if (held < cfg.fistBackHoldMs) { s.holdValid = true; s.holdK = clamp01(held / cfg.fistBackHoldMs); continue; }
      s.fistSpent = true; s.backSince = 0;
      if (other.closedOn) { other.fistSpent = true; other.backSince = 0; }   // both hands closed: still one back
      actions.push({ type: 'back' });
      actions.push({ type: 'accept', gesture: 'back', hand: s.name });
      return;   // one back, even if both hands close together
    }
  }

  /**
   * Left-hand pinch gas: only while running, only the left pinch, delayed by leftGasDelayMs
   * so starting a two-hand pinch never blips the throttle.
   */
  function leftGasRule(t, mode) {
    const [R, L] = slots;
    if (mode !== 'running' || duo) {
      if (gas) { actions.push({ type: 'gas', on: false }); gas = null; }
      return;
    }
    const rightPinching = R.visible && (R.pinching || R.rawPose === 'pinch' || R.pose === 'pinch');
    const leftPinched = L.visible && L.pose === 'pinch' && !L.usedInDuo;
    if (!leftPinched || rightPinching) {
      if (gas) { actions.push({ type: 'gas', on: false }); gas = null; }
      return;
    }
    const held = t - L.poseSince;
    if (held < cfg.leftGasDelayMs) {
      L.holdValid = true;
      L.holdK = clamp01(held / cfg.leftGasDelayMs);
      return;
    }
    L.signOn = true;
    if (!gas) {
      gas = 'L';
      actions.push({ type: 'gas', on: true });
      actions.push({ type: 'accept', gesture: 'gas', hand: 'L' });
    }
  }

  /**
   * The dust ending: while the left pinch holds the gas, the right hand closes (a loose fist
   * counts) and then opens.
   */
  function gasRightHandRule(t, mode) {
    const [R] = slots;
    if (mode !== 'running' || gas !== 'L' || duo) {
      endFist.since = 0; endFist.armed = false; endFist.releaseAt = 0;
      return;
    }

    if (!cfg.dustEnding) { endFist.since = 0; endFist.armed = false; endFist.releaseAt = 0; return; }
    if (fullyOn(R) && R.looseFist) {
      if (!endFist.since) { endFist.since = t; endFist.minReach = R.reach; endFist.maxFold = R.fold3; endFist.releaseAt = 0; }
      endFist.minReach = Math.min(endFist.minReach, R.reach);
      endFist.maxFold = Math.max(endFist.maxFold, R.fold3);
      if (t - endFist.since >= cfg.endFistArmMs) {
        endFist.armed = true;
        R.signOn = true;
      } else {
        R.holdValid = true;
        R.holdK = clamp01((t - endFist.since) / cfg.endFistArmMs);
      }
      return;
    }
    if (endFist.armed) {
      if (!R.visible || R.pinching || R.sign === 'thumbDown') {
        endFist.armed = false; endFist.since = 0; endFist.releaseAt = 0;
        return;
      }
      if (fullyOn(R)) {
        if (!endFist.releaseAt) endFist.releaseAt = t;
        // Generous opening: half opening (2+ fingers extended), open >= 0.42, or clear uncurl.
        // (With 3D data also a clear unfold, which is seen at any hand angle.)
        const opened = R.ext >= 2 || R.open >= 0.42 || (R.reach - endFist.minReach) >= 0.28
          || (R.has3d && endFist.maxFold - R.fold3 >= 55);
        if (opened && t - endFist.releaseAt <= cfg.endOpenMaxMs) {
          endFist.armed = false; endFist.since = 0; endFist.releaseAt = 0;
          gas = null;
          actions.push({ type: 'gas', on: false });
          actions.push({ type: 'ending', hand: 'R' });
          actions.push({ type: 'accept', gesture: 'ending', hand: 'R' });
          return;
        }
        if (t - endFist.releaseAt > cfg.endOpenMaxMs) {
          endFist.armed = false; endFist.since = 0; endFist.releaseAt = 0;
        }
      }
      return;
    }
    endFist.since = 0; endFist.releaseAt = 0;
  }

  /**
   * Two fists: pull apart in engine/running to take apart; a forgiving push together when taken
   * apart to assemble from any starting distance. Requires BOTH hands closed so a left pinch
   * plus right fist (the ending) can never arm this rule.
   */
  function fistsRule(t, mode) {
    const [R, L] = slots;
    const allowed = (mode === 'engine' || mode === 'running' || mode === 'pick') && !duo && !gas;
    if (!allowed) { pair.armed = false; pair.preSeen = false; return; }
    const unit = (R.span + L.span) / 2 || 1e-3;
    const d = Math.hypot(R.palmX - L.palmX, R.palmY - L.palmY);
    // No level check: fists at different heights count (the pull is measured along the line between them).
    // A fist that already went back from a part (fistSpent) must open first: it arms nothing here.
    const bothLoose = fullyOn(R) && fullyOn(L) && R.looseFist && L.looseFist && !R.fistSpent && !L.fistSpent;
    if (bothLoose && !pair.armed) {
      // Remember starting separation while fists are still closing so moving early still counts.
      if (!pair.preSeen) { pair.preSeen = true; pair.preMinD = d; pair.preMaxD = d; }
      else { pair.preMinD = Math.min(pair.preMinD, d); pair.preMaxD = Math.max(pair.preMaxD, d); }
    } else if (!bothLoose && !pair.armed && !(R.stale || L.stale)) {
      pair.preSeen = false;
    }
    const fisty = (h) => fullyOn(h) && !h.fistSpent && (h.pose === 'fist' || (h.looseFist && h.twoFistSince && t - h.twoFistSince >= cfg.twoFistHoldMs));
    const both = fisty(R) && fisty(L);
    if (both && !pair.armed) {
      Object.assign(pair, {
        armed: true, d0: d,
        minD: pair.preSeen ? Math.min(d, pair.preMinD) : d,
        maxD: pair.preSeen ? Math.max(d, pair.preMaxD) : d,
      });
    } else if (!both && pair.armed && !(R.stale || L.stale)) {
      pair.armed = false; pair.preSeen = false;
    }
    if (pair.armed && both) {
      pair.minD = Math.min(pair.minD, d);
      pair.maxD = Math.max(pair.maxD, d);
      R.signOn = L.signOn = true;
      if (t - pair.firedAt > 900) {
        const outSpan = (d - pair.minD) / unit;
        const inSpan = (pair.maxD - d) / unit;
        const inRatio = d / Math.max(pair.maxD, 1e-4);
        if (outSpan >= GR.FIST_APART_SPAN && (mode === 'engine' || mode === 'running')) {
          pair.firedAt = t; pair.d0 = d; pair.minD = d; pair.maxD = d;
          actions.push({ type: 'pull', dir: 'apart' });
          actions.push({ type: 'accept', gesture: 'apart' });
        } else if (mode === 'pick' && (inSpan >= GR.FIST_TOGETHER_SPAN || (inSpan >= GR.FIST_TOGETHER_MIN && inRatio <= GR.FIST_TOGETHER_RATIO))) {
          pair.firedAt = t; pair.d0 = d; pair.minD = d; pair.maxD = d;
          actions.push({ type: 'pull', dir: 'together' });
          actions.push({ type: 'accept', gesture: 'together' });
        }
      }
    }
  }

  /**
   * Finger snap, engine (off) state only.
   * With a microphone: this only records when each hand was last in the snap pose (middle tip on
   * the thumb); notifySnapSound fires on the click. Only that pose arms the click, so consonants
   * picked up by the microphone while talking with open hands up cannot start the engine.
   * Without one (snapRequireAudio false): the exact hand sequence alone: middle tip on thumb tip
   * with the index free, then a fast release.
   */
  function snapRule(t, mode) {
    if (mode !== 'engine' || duo || pair.armed) return;
    for (let i = 0; i < 2; i++) {
      const s = slots[i];
      if (!fullyOn(s) || !s.inZone) { s.snapLoadSince = 0; s.snapLoaded = false; continue; }
      const snapPose = !s.fistLock && s.rawMidGap < cfg.snapLoadGap && s.rawMidGap < s.rawIdxGap * 0.92;
      if (snapPose) s.snapFreeAt = t;
      if (cfg.snapRequireAudio) continue;
      if (t - lastSnapFiredAt < cfg.snapCooldownMs) continue;
      if (s.pinching || s.fistLock || s.sign !== '') {
        s.snapLoadSince = 0; s.snapLoaded = false;
        continue;
      }
      // Block loading during or right after a fist so opening a fist never false-snaps, while
      // allowing a loaded snap's release (middle slapping palm with relaxed index) to complete.
      const cleanFromFist = !s.looseFist && t - s.lastFistAt > 350;
      const touching = cleanFromFist && !s.rawIdxCurled && s.rawMidGap < cfg.snapLoadGap && s.rawMidGap < s.rawIdxGap * 0.92;
      if (touching) {
        if (!s.snapLoadSince) { s.snapLoadSince = t; s.snapMinGap = s.rawMidGap; }
        s.snapMinGap = Math.min(s.snapMinGap, s.rawMidGap);
        s.snapLastLoad = t;
        if (t - s.snapLoadSince >= cfg.snapLoadMinMs) s.snapLoaded = true;
      } else if (s.snapLoaded) {
        if (t - s.snapLastLoad <= cfg.snapReleaseMaxMs) {
          if (s.rawMidGap >= cfg.snapReleaseGap && (s.rawMidGap - s.snapMinGap) >= cfg.snapReleaseDelta) {
            s.snapLoadSince = 0; s.snapLoaded = false;
            for (const a of emitSnap(s.name, t)) actions.push(a);
            return;
          }
        } else {
          s.snapLoadSince = 0; s.snapLoaded = false;
        }
      } else if (s.snapLoadSince && t - s.snapLastLoad > 90) {
        s.snapLoadSince = 0;
      }
    }
  }

  // The frame gesture: both hands make an L with thumb and index finger at diagonally opposite
  // corners, held still. Lengths in hand sizes, frame distances in frame widths. The limits are
  // loose and the hold short: a wrong summon costs little, a refused one costs a lot.
  const FR = {
    ANGLE_MIN: 35, ANGLE_MAX: 150, THUMB_LEN: 0.32, INDEX_EXT: 0.05, STRAIGHT: 0.68, FINGER_EXT: 0.12, OPEN_MAX: 2,
    DX_MIN: 0.1, DX_MAX: 0.85, DY_MIN: 0.04, SPEED_MAX: 0.4, HOLD_MS: 220, LOST_MS: 250, BREAK_MS: 300, COOLDOWN_MS: 1000,
  };
  const frameState = { hold: 0, lastOk: -1e9, firedAt: -1e9, lastT: 0, prev: [{ x: 0, y: 0, t: 0 }, { x: 0, y: 0, t: 0 }], rect: null, why: '' };
  const fExt = (p, tip, mid, sz) => (dist(p, tip, 0) - dist(p, mid, 0)) / sz;
  const fStraight = (p, a, b, c, e) => dist(p, a, e) / (dist(p, a, b) + dist(p, b, c) + dist(p, c, e));

  /** One hand's L: { ok, why, cx, cy } with the corner between the thumb base and the index base. */
  function handL(h) {
    const p = h.pts, sz = h.size;
    const tx = p[8] - p[4], ty = p[9] - p[5];       // thumb knuckle (2) to tip (4)
    const ix = p[16] - p[10], iy = p[17] - p[11];   // index knuckle (5) to tip (8)
    const cos = (tx * ix + ty * iy) / (Math.hypot(tx, ty) * Math.hypot(ix, iy) || 1);
    const angle = Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;
    const out = { ok: false, why: '', cx: (p[4] + p[10]) / 2, cy: (p[5] + p[11]) / 2 };
    if (h.pinching) out.why = 'pinch';
    else if (dist(p, 2, 4) / sz < FR.THUMB_LEN || dist(p, 2, 4) / (dist(p, 2, 3) + dist(p, 3, 4)) < FR.STRAIGHT) out.why = 'thumb';
    else if (fExt(p, 8, 6, sz) < FR.INDEX_EXT || fStraight(p, 5, 6, 7, 8) < FR.STRAIGHT) out.why = 'index';
    else if (angle < FR.ANGLE_MIN || angle > FR.ANGLE_MAX) out.why = 'angle';
    else if ([12, 16, 20].filter((tip) => fExt(p, tip, tip - 2, sz) > FR.FINGER_EXT).length > FR.OPEN_MAX) out.why = 'open hand';
    else out.ok = true;
    return out;
  }

  function frameRule(t) {
    const f = frameState;
    const dt = f.lastT ? Math.min(t - f.lastT, 100) : 16;
    f.lastT = t;
    let why = '', A = null, B = null;
    const seen = slots.filter((h) => h.visible && t - h.lastSeen <= FR.LOST_MS);
    if (seen.length < 2) why = seen.length ? 'one hand' : 'no hands';
    else {
      const [hl, hr] = seen[0].palmX <= seen[1].palmX ? seen : [seen[1], seen[0]];
      A = handL(hl); B = handL(hr);
      const dx = Math.abs(B.cx - A.cx), dy = Math.abs(B.cy - A.cy);
      if (!A.ok) why = `left ${A.why}`;
      else if (!B.ok) why = `right ${B.why}`;
      else if (dx < FR.DX_MIN) why = 'too close';
      else if (dx > FR.DX_MAX) why = 'too wide';
      else if (dy < FR.DY_MIN) why = 'too flat';
      else {
        const speeds = [A, B].map((c, i) => {
          const q = f.prev[i], v = q.t ? Math.hypot(c.cx - q.x, c.cy - q.y) / Math.max((t - q.t) / 1000, 0.008) : 0;
          q.x = c.cx; q.y = c.cy; q.t = t;
          return v;
        });
        if (Math.max(...speeds) > FR.SPEED_MAX) why = 'moving';
      }
    }
    // Corners not measured this frame: the next speed must not be taken against stale positions.
    if (why && why !== 'moving') f.prev[0].t = f.prev[1].t = 0;
    if (!why && t - f.firedAt < FR.COOLDOWN_MS) why = 'cooldown';
    f.why = why ? `frame: ${why}` : 'frame: hold';
    // The hold grows while every check passes and survives a break of a frame or two.
    if (!why) { f.hold += dt; f.lastOk = t; } else if (t - f.lastOk > FR.BREAK_MS) f.hold = 0;
    if (f.hold > 0 && A && B) {
      f.rect = { x0: Math.min(A.cx, B.cx), y0: Math.min(A.cy, B.cy), x1: Math.max(A.cx, B.cx), y1: Math.max(A.cy, B.cy), k: Math.min(1, f.hold / FR.HOLD_MS) };
      if (f.hold >= FR.HOLD_MS) {
        actions.push({ type: 'summon', x0: f.rect.x0, y0: f.rect.y0, x1: f.rect.x1, y1: f.rect.y1 });
        f.firedAt = t; f.hold = 0; f.rect = null;
      }
    } else if (t - f.lastOk > FR.BREAK_MS) f.rect = null;
  }

  /**
   * One camera frame. frame = { hands: [{ landmarks: [{x, y}] x 21 (normalised, raw camera image),
   * world: [{x, y, z}] x 21 (MediaPipe world landmarks, optional), handedness: 'Left' | 'Right' }] }.
   * t in ms, increasing. Returns an array of actions: { type, ... }.
   */
  function step(frame, t) {
    actions = [];
    const dt = lastT === null ? 0 : Math.max(0, (t - lastT) / 1000);
    lastT = t;
    const list = (frame && frame.hands) || [];
    const got = assign(list, t);
    for (let s = 0; s < 2; s++) {
      if (got[s]) { ingest(slots[s], got[s].landmarks, t, got[s].world); slots[s].mpLabel = got[s].handedness; } else lose(slots[s], t);
      settle(slots[s], t);
    }
    grabRules(t, Math.min(0.05, Math.max(dt, 1e-3)));
    return actions;
  }

  return {
    step,
    slots,
    debug,
    swapSides,
    setFlipX,
    /** The page's mode for this frame (see MODES). */
    setMode(m) { cfg.mode = m; },
    /** The rectangle being framed ({ x0, y0, x1, y1, k: hold 0 to 1 }) or null. */
    get frame() { return frameState.rect; },
    /** What each hand ('R', 'L') points at right now: 'pane', 'part' or ''. */
    setHover(h) { hoverBy = h || { R: '', L: '' }; },
    /** True while both fists are up (take apart / put together). */
    get fistsArmed() { return pair.armed; },
    /** How far the two fists have gone toward a pull, -1 (together) to 1 (apart). */
    get fistsPull() {
      if (!pair.armed) return 0;
      const unit = (slots[0].span + slots[1].span) / 2 || 1e-3;
      const d = Math.hypot(slots[0].palmX - slots[1].palmX, slots[0].palmY - slots[1].palmY);
      const span = cfg.mode === 'pick' ? GR.FIST_TOGETHER_SPAN : GR.FIST_APART_SPAN;
      return Math.max(-1, Math.min(1, (d - pair.d0) / unit / span));
    },
    /** The hand ('L') whose pinch holds gas, or null. The overlay draws its ring as the rev gauge. */
    get gas() { return gas; },
    /** Snap audio onset notification from hands/snap-audio.js. */
    notifySnapSound,
    /** Switch the snap to hand-only when the microphone is refused or missing. */
    setSnapRequireAudio(req) { cfg.snapRequireAudio = !!req; },
    labelVotes,
    cfg,
    /** For tests and the overlay: the two-hand gesture currently running, if any. */
    get duo() { return duo && duo.mode; },
  };
}
