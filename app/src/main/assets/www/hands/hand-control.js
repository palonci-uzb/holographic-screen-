// Hand gesture control: webcam plus MediaPipe Hand Landmarker in, calls on the page out.
// All gesture rules live in gesture-core.js (pure, node tested); this file only runs the
// camera and the model, applies the actions and draws the overlay.
//
// The MediaPipe library, wasm and model are stored in ./vendor next to this file, so nothing
// is fetched from the internet.

import { createGestureCore } from './gesture-core.js';
import { createSnapAudio } from './snap-audio.js';
import { drawSkeletons } from './cursors.js';

const VENDOR = new URL('./vendor/', import.meta.url).href;

// The hand model only needs a small frame: bigger camera frames are scaled down.
const DETECT_W = 1280;
// The rev gauge on the gas ring: a clean signal red, no glow.
const REV_RED = '#FF2D2D';

/**
 * video: a <video> element; if it has no stream yet, start() opens the webcam into it.
 * engine: the page's API (gestureFlags, handsOnCpu, revs).
 * overlayCanvas: canvas laid exactly over the video (object-fit: cover is handled).
 * options: gesture-core overrides. The on... callbacks receive the gesture actions.
 */
export function createHandControl({ video, engine, overlayCanvas, options = {},
  getMode, getHover, onOrbit, onScale, onDrag, onPick, onBack, onPointers, onSummon, onPull, onGas,
  onGather, onSnap, onEnding, onMicFallback }) {
  let core = null;
  let micFallback = false;
  const snapAudio = createSnapAudio({
    onSnapSound: (now) => {
      if (!core || !running) return;
      if (getMode) core.setMode(getMode());
      const acts = core.notifySnapSound(now);
      if (acts.length) apply(acts, now);
    },
    onFallback: (reason) => {
      micFallback = true;
      core?.setSnapRequireAudio(false);
      onMicFallback?.(reason);
    },
  });
  let landmarker = null;
  let worker = null;
  let workerFailed = false;
  let inFlight = false;
  let pendingFrame = false;
  let useBitmap = false;
  let vfcId = null;
  let ownStream = null;
  let running = false;
  let showOverlay = !!overlayCanvas;
  let overlayDirty = false;
  let small = null, sctx = null;
  let lastTs = -1;
  // Brief thin white line pulses at the exact instant a gesture is accepted (no glow, no colour).
  const acceptPulses = [];
  const PULSE_MS = 280;
  // fps: detections per second. detectMs: smoothed time of one detectForVideo call (offloaded to
  // hand-worker.js when supported so the main thread keeps rendering). detectMax: worst call in
  // the last second.
  const stats = { status: 'idle', delegate: '', fps: 0, detectMs: 0, detectMax: 0, frames: 0, lastActions: [], input: '',
    // Handedness check on two-hand frames, where the screen side tells which hand is which:
    // which MediaPipe label lands on the right hand. Counts only, for getDebug().
    // One-hand frames: is the slot it got on the same side of the screen centre as the hand?
    handed: { twoHandFrames: 0, mpRightIsHisRight: 0, mpLeftIsHisRight: 0, oneHandFrames: 0, oneHandSlotMatchesSide: 0 } };
  let fpsT = 0, fpsN = 0, maxRun = 0;

  // Core points (mirrored view, frame widths) to CSS pixels of the full-window overlay, like
  // object-fit: cover. One frame width of the camera is vw * sc pixels on both axes.
  function mapping() {
    const cw = overlayCanvas ? overlayCanvas.clientWidth : window.innerWidth;
    const ch = overlayCanvas ? overlayCanvas.clientHeight : window.innerHeight;
    const vw = video.videoWidth || 1, vh = video.videoHeight || 1;
    const sc = Math.max(cw / vw, ch / vh);
    const offX = (cw - vw * sc) / 2, offY = (ch - vh * sc) / 2;
    const aspect = core ? core.cfg.aspect : vh / vw;
    return { X: (x) => offX + x * vw * sc, Y: (y) => offY + (y / aspect) * vh * sc, unit: vw * sc };
  }

  function pushAcceptPulse(handName, now, atPinch) {
    if (!core) return;
    const m = mapping();
    const targets = handName ? core.slots.filter((s) => s.name === handName && s.visible) : core.slots.filter((s) => s.visible);
    for (const s of targets) {
      // (Gas is accepted at the pinch, where its ring is; everything else at the palm.)
      acceptPulses.push({ x: m.X(atPinch ? s.pinchX : s.palmX), y: m.Y(atPinch ? s.pinchY : s.palmY), t0: now });
    }
    if (acceptPulses.length > 8) acceptPulses.splice(0, acceptPulses.length - 8);
  }

  function apply(actions, now) {
    const m = mapping();
    for (const a of actions) {
      if (a.type === 'orbit') onOrbit?.(a.dx, a.dy);
      else if (a.type === 'scale') onScale?.(a.k, a.dx * m.unit, a.dy * m.unit, a.target);
      else if (a.type === 'drag') onDrag?.(a.dx * m.unit, a.dy * m.unit);
      else if (a.type === 'gather') onGather?.(a.on);
      else if (a.type === 'snap') onSnap?.(a.hand);
      else if (a.type === 'ending') onEnding?.(a.hand);
      else if (a.type === 'gas') onGas?.(a.on);
      else if (a.type === 'pull') onPull?.(a.dir);
      else if (a.type === 'back') onBack?.();
      else if (a.type === 'pick') onPick?.(a.hand, m.X(a.x), m.Y(a.y));
      else if (a.type === 'summon') onSummon?.(m.X(a.x0), m.Y(a.y0), m.X(a.x1), m.Y(a.y1));
      else if (a.type === 'accept') pushAcceptPulse(a.hand, now, a.gesture === 'gas');
    }
    if (actions.length) stats.lastActions = actions;
  }

  function detectSource() {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (vw <= DETECT_W) { stats.input = `${vw}x${vh}`; return video; }
    const h = Math.round(vh * DETECT_W / vw);
    if (!small || small.height !== h) { small = new OffscreenCanvas(DETECT_W, h); sctx = small.getContext('2d'); }
    sctx.drawImage(video, 0, 0, DETECT_W, h);
    stats.input = `${DETECT_W}x${h}`;
    return small;
  }

  function handleResult(lms, handed, took, input, now, world = []) {
    stats.input = input;
    stats.detectMs += 0.1 * (took - stats.detectMs);
    if (took > maxRun) maxRun = took;
    if (lms.length === 2) {
      // Screen side in the mirrored view: the hand further right on screen is the right hand.
      const label = (i) => handed[i]?.[0]?.categoryName;
      const rightIdx = lms[0][9].x < lms[1][9].x ? 0 : 1;
      stats.handed.twoHandFrames++;
      if (label(rightIdx) === 'Right' && label(1 - rightIdx) === 'Left') stats.handed.mpRightIsHisRight++;
      if (label(rightIdx) === 'Left' && label(1 - rightIdx) === 'Right') stats.handed.mpLeftIsHisRight++;
    }
    let frame = { hands: lms.map((landmarks, i) => ({ landmarks, world: world[i] || null, handedness: handed[i]?.[0]?.categoryName || 'Right' })) };
    // Check scripts only: window.__synthHands(t) returns a synthetic frame that replaces the
    // model's answer, so gestures can be driven headless with a camera that shows no hands.
    if (window.__synthHands) frame = window.__synthHands(now);
    if (getMode) core.setMode(getMode());
    // Gestures that belong to one look only (the dust ending: points look).
    if (engine?.gestureFlags) Object.assign(core.cfg, engine.gestureFlags());
    if (getHover) core.setHover(getHover());
    apply(core.step(frame, now), now);
    if (onPointers) {
      const m = mapping();
      onPointers(core.slots.filter((s) => s.visible).map((s) => ({ hand: s.name, x: m.X(s.pinchX), y: m.Y(s.pinchY), pinching: s.pinching, pose: s.pose, gap: s.gap })));
    }
    if (lms.length === 1) {
      const onRight = 1 - lms[0][9].x > 0.5;   // view x, mirrored
      stats.handed.oneHandFrames++;
      if (core.slots[onRight ? 0 : 1].lastSeen === now) stats.handed.oneHandSlotMatchesSide++;
    }
    stats.frames++;
    fpsN++;
    if (now - fpsT > 1000) { stats.fps = Math.round(fpsN * 1000 / (now - fpsT)); fpsN = 0; fpsT = now; stats.detectMax = maxRun; maxRun = 0; }
    drawOverlay(now);
  }

  // Which copy of the model reads the next frame. With the metal engine drawn, one call on the
  // GPU took 70 to 100 ms (10 to 14 readings a second) because it waits behind the page's
  // drawing, so the engine followed the hand in steps; on the CPU it takes about 30 ms whatever
  // is drawn. With the points up the GPU copy is as fast and stays in use.
  const modelOnCpu = () => !!engine?.handsOnCpu?.();

  function sendToWorker(now) {
    if (video.readyState < 2 || !video.videoWidth) return;
    if (inFlight) { pendingFrame = true; return; }
    // detectForVideo needs strictly increasing timestamps.
    const ts = now > lastTs ? now : lastTs + 1;
    lastTs = ts;
    const vw = video.videoWidth, vh = video.videoHeight;
    inFlight = true;
    pendingFrame = false;
    // Prefer zero-copy VideoFrame transfer so the main thread does not pay for pixel copies.
    if (!useBitmap && typeof VideoFrame !== 'undefined') {
      try {
        const vf = new VideoFrame(video);
        worker.postMessage({ type: 'frame', frame: vf, ts, width: vw, height: vh, cpu: modelOnCpu() }, [vf]);
        return;
      } catch {
        useBitmap = true;
      }
    }
    createImageBitmap(video).then((bmp) => {
      if (!running || !worker) { bmp.close(); inFlight = false; return; }
      worker.postMessage({ type: 'frame', frame: bmp, ts, width: bmp.width, height: bmp.height, cpu: modelOnCpu() }, [bmp]);
    }, () => { inFlight = false; });
  }

  function onFrame(now) {
    if (!running) return;
    if (worker) {
      // Re-arm immediately; if a frame is already in flight, mark pending so the freshest video
      // frame is sent as soon as the worker finishes without queueing stale frames.
      vfcId = video.requestVideoFrameCallback(onFrame);
      sendToWorker(now);
      return;
    }
    const ts = now > lastTs ? now : lastTs + 1;
    lastTs = ts;
    const d0 = performance.now();
    const res = landmarker.detectForVideo(detectSource(), ts);
    const took = performance.now() - d0;
    handleResult(res.landmarks || [], res.handedness || res.handednesses || [], took, stats.input, now, res.worldLandmarks || []);
    vfcId = video.requestVideoFrameCallback(onFrame);
  }

  const skelPts = [new Float32Array(42), new Float32Array(42)];

  function drawOverlay(now = performance.now()) {
    if (!overlayCanvas) return;
    if (!core || !running) {
      acceptPulses.length = 0;
      if (overlayDirty) {
        const ctx = overlayCanvas.getContext('2d');
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
        overlayDirty = false;
      }
      syncCursors([]);
      return;
    }
    // Prune finished acceptance pulses.
    for (let i = acceptPulses.length - 1; i >= 0; i--) {
      if (now - acceptPulses[i].t0 >= PULSE_MS) acceptPulses.splice(i, 1);
    }
    // Core points are in the mirrored view, in frame widths; mapped into CSS pixels here.
    const { X, Y } = mapping();
    const hands = [];
    for (let i = 0; i < core.slots.length; i++) {
      const s = core.slots[i];
      if (!s.visible) continue;
      let pts = null;
      if (showOverlay) {
        pts = skelPts[hands.length] || new Float32Array(42);
        for (let k = 0; k < 42; k += 2) { pts[k] = X(s.pts[k]); pts[k + 1] = Y(s.pts[k + 1]); }
      }
      // The gas hand's ring (and the hold arc that fills before it) sits on the pinch, the point
      // between thumb tip and index tip where the pinch cursor is. Fists and the rest stay on the palm.
      const onPinch = core.gas === s.name || (s.holdValid && s.pose === 'pinch');
      hands.push({
        visible: true, pts, x: X(s.pinchX), y: Y(s.pinchY), pinching: s.pinching,
        accepted: s.signOn, holdValid: s.holdValid, holdK: s.holdK,
        px: X(onPinch ? s.pinchX : s.palmX), py: Y(onPinch ? s.pinchY : s.palmY),
        // The ring of the hand that holds gas is a rev gauge (0 at idle, 1 at the limit).
        revs: s.signOn && core.gas === s.name ? Math.max(0, Math.min(1, +engine?.revs?.() || 0)) : 0,
      });
    }
    // Thin white line acceptance cues only: a subtle progress arc while holding toward a valid
    // gesture, a crisp 1 px white ring once accepted, a 1 px hairline between two armed fists,
    // and a brief expanding 1 px ring at the instant of acceptance. No glow, no colour.
    const accepted = hands.filter((h) => h.accepted);
    const holding = hands.filter((h) => h.holdValid && h.holdK > 0.02);
    const needCanvas = accepted.length > 0 || holding.length > 0 || acceptPulses.length > 0 || (showOverlay && hands.length > 0);
    // Avoid clearing a full-window 2D canvas 30 times/s when nothing is visible on it.
    if (needCanvas || overlayDirty) {
      const ctx = overlayCanvas.getContext('2d');
      const dpr = window.devicePixelRatio || 1;
      const cw = overlayCanvas.clientWidth, ch = overlayCanvas.clientHeight;
      if (overlayCanvas.width !== Math.round(cw * dpr) || overlayCanvas.height !== Math.round(ch * dpr)) {
        overlayCanvas.width = Math.round(cw * dpr); overlayCanvas.height = Math.round(ch * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cw, ch);
      if (holding.length) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255,255,255,0.48)';
        ctx.lineWidth = 1;
        for (const h of holding) {
          ctx.beginPath();
          ctx.arc(h.px, h.py, 24, -Math.PI / 2, -Math.PI / 2 + h.holdK * Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
      }
      if (accepted.length) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255,255,255,0.88)'; ctx.fillStyle = '#fff'; ctx.lineWidth = 1;
        // The gas hand's ring: the revs run round it in red, drawn like the hold arc above (same
        // radius, weight, start and direction); the white ring is what is left of the circle.
        for (const h of accepted) { ctx.beginPath(); ctx.arc(h.px, h.py, 24, -Math.PI / 2 + h.revs * Math.PI * 2, Math.PI * 1.5); ctx.stroke(); }
        ctx.strokeStyle = REV_RED;
        for (const h of accepted) {
          if (h.revs <= 0.002) continue;
          ctx.beginPath();
          ctx.arc(h.px, h.py, 24, -Math.PI / 2, -Math.PI / 2 + h.revs * Math.PI * 2);
          ctx.stroke();
        }
        ctx.strokeStyle = 'rgba(255,255,255,0.88)';
        if (core.fistsArmed && accepted.length === 2) {
          ctx.lineWidth = 1 + 0.6 * Math.abs(core.fistsPull);   // firms up slightly as the pull nears threshold
          ctx.beginPath(); ctx.moveTo(accepted[0].px, accepted[0].py); ctx.lineTo(accepted[1].px, accepted[1].py); ctx.stroke();
          for (const h of accepted) { ctx.beginPath(); ctx.arc(h.px, h.py, 3, 0, Math.PI * 2); ctx.fill(); }
        }
        ctx.restore();
      }
      if (acceptPulses.length) {
        ctx.save();
        ctx.lineWidth = 1;
        for (const p of acceptPulses) {
          const k = Math.min(1, (now - p.t0) / PULSE_MS);
          const r = 24 + 18 * (1 - (1 - k) * (1 - k));
          ctx.strokeStyle = `rgba(255,255,255,${(0.9 * (1 - k)).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
      }
      if (showOverlay && hands.length) drawSkeletons(ctx, hands);
      ctx.globalAlpha = 1;
      overlayDirty = needCanvas;
    }
    const fr = core.frame;
    const hideCursors = core.cfg.mode === 'empty' || core.cfg.mode === 'cloud' || core.cfg.mode === 'busy';
    syncCursors(hideCursors ? [] : hands);
    if (frameEl) {
      const nextOp = fr ? (0.25 + 0.75 * fr.k).toFixed(3) : '0';
      if (frameEl.style.opacity !== nextOp) frameEl.style.opacity = nextOp;
      if (fr) {
        frameEl.style.transform = `translate3d(${X(fr.x0).toFixed(1)}px,${Y(fr.y0).toFixed(1)}px,0)`;
        frameEl.style.width = `${(X(fr.x1) - X(fr.x0)).toFixed(1)}px`;
        frameEl.style.height = `${(Y(fr.y1) - Y(fr.y0)).toFixed(1)}px`;
      }
    }
  }

  // Pinch cursors as elements: a ring that closes into a dot.
  const frameEl = document.getElementById('frameRect');
  const cursorLayer = document.getElementById('glassCursors');
  const cursorEls = cursorLayer ? [0, 1].map(() => cursorLayer.appendChild(Object.assign(document.createElement('div'), { className: 'cursor' }))) : [];
  let lastFs = '';
  const cursorCache = [{ op: '', tr: '', pi: '' }, { op: '', tr: '', pi: '' }];
  function syncCursors(hands) {
    if (!cursorLayer) return;
    // The cursor size follows the window: 4 percent of a 16:9 stage height.
    const stageH = Math.min(window.innerHeight, window.innerWidth * 9 / 16);
    const fs = `${Math.round(Math.round(stageH * 0.026) * 0.04 / 0.026)}px`;
    if (fs !== lastFs) { lastFs = fs; cursorLayer.style.setProperty('--fs', fs); }
    cursorEls.forEach((c, i) => {
      const p = hands[i], cache = cursorCache[i];
      const op = p ? '1' : '0';
      if (cache.op !== op) { cache.op = op; c.style.opacity = op; }
      if (!p) return;
      const tr = `translate3d(${p.x.toFixed(1)}px,${p.y.toFixed(1)}px,0)`;
      if (cache.tr !== tr) { cache.tr = tr; c.style.transform = tr; }
      const pi = p.pinching ? '1' : '0';
      if (cache.pi !== pi) { cache.pi = pi; c.style.setProperty('--pinch', pi); }
    });
  }

  function initWorker() {
    return new Promise((resolve, reject) => {
      let w;
      try {
        w = new Worker(new URL('./hand-worker.js', import.meta.url));
      } catch (e) {
        return reject(e);
      }
      const onInit = (e) => {
        const m = e.data;
        if (!m) return;
        if (m.type === 'ready') {
          w.removeEventListener('message', onInit);
          w.removeEventListener('error', onErr);
          resolve({ w, delegate: m.delegate });
        } else if (m.type === 'error') {
          w.terminate();
          reject(new Error(m.message || 'worker init failed'));
        }
      };
      const onErr = (e) => {
        w.terminate();
        reject(new Error(e.message || 'worker error'));
      };
      w.addEventListener('message', onInit);
      w.addEventListener('error', onErr);
      w.postMessage({ type: 'init', vendor: VENDOR });
    });
  }

  async function start() {
    if (running) return stats.status;
    if (!video.srcObject) {
      try {
        ownStream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 3840 }, height: { ideal: 2160 }, frameRate: { ideal: 30 } }, audio: false,
        });
        video.srcObject = ownStream;
      } catch (e) {
        return (stats.status = `camera unavailable (${e.name || 'error'})`);
      }
    }
    video.muted = true;
    video.playsInline = true;
    await video.play().catch(() => {});
    if (!video.videoWidth) await new Promise((r) => video.addEventListener('loadedmetadata', r, { once: true }));
    if (!core) {
      core = createGestureCore({ ...options, flipX: flipPref, aspect: video.videoHeight / video.videoWidth });
      if (micFallback) core.setSnapRequireAudio(false);
    }
    // Open microphone in the background for snap onset detection (falls back to hand-only if refused).
    snapAudio.init();

    if (!worker && !landmarker && !workerFailed && typeof Worker !== 'undefined') {
      try {
        const res = await initWorker();
        worker = res.w;
        stats.delegate = res.delegate;
        worker.onmessage = (e) => {
          const m = e.data;
          if (!m) return;
          if (m.type === 'result') {
            inFlight = false;
            if (!running) return;
            const now = performance.now();
            if (m.delegate) stats.delegate = m.delegate;
            handleResult(m.landmarks, m.handedness, m.took, m.input, now, m.world);
            if (pendingFrame && running) sendToWorker(now);
          } else if (m.type === 'frameError') {
            // If VideoFrame is rejected by the worker WebGL context, fall back to ImageBitmap.
            useBitmap = true;
            inFlight = false;
            if (pendingFrame && running) sendToWorker(performance.now());
          }
        };
        worker.onerror = () => { inFlight = false; };
      } catch {
        workerFailed = true;
      }
    }

    if (!worker && !landmarker) {
      const { FilesetResolver, HandLandmarker } = await import(VENDOR + 'vision_bundle.mjs');
      const fileset = await FilesetResolver.forVisionTasks(VENDOR + 'wasm');
      const opts = (delegate) => ({
        baseOptions: { modelAssetPath: VENDOR + 'hand_landmarker.task', delegate },
        runningMode: 'VIDEO', numHands: 2,
        minHandDetectionConfidence: 0.6, minHandPresenceConfidence: 0.6, minTrackingConfidence: 0.5,
      });
      try {
        landmarker = await HandLandmarker.createFromOptions(fileset, opts('GPU'));
        stats.delegate = 'GPU';
      } catch {
        try {
          landmarker = await HandLandmarker.createFromOptions(fileset, opts('CPU'));
          stats.delegate = 'CPU';
        } catch (e) {
          return (stats.status = `hand model failed to load (${e.message})`);
        }
      }
    }
    running = true;
    inFlight = false;
    pendingFrame = false;
    fpsT = performance.now(); fpsN = 0; maxRun = 0;
    vfcId = video.requestVideoFrameCallback(onFrame);
    return (stats.status = 'tracking');
  }

  function stop() {
    running = false;
    inFlight = false;
    pendingFrame = false;
    if (vfcId !== null && typeof video.cancelVideoFrameCallback === 'function') {
      video.cancelVideoFrameCallback(vfcId);
      vfcId = null;
    }
    // Never leave the engine revving because a hand held the gas when tracking stopped.
    if (core && core.gas) onGas?.(false);
    if (ownStream) { for (const t of ownStream.getTracks()) t.stop(); ownStream = null; video.srcObject = null; }
    if (overlayCanvas && overlayDirty) {
      const ctx = overlayCanvas.getContext('2d');
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
      overlayDirty = false;
    }
    syncCursors([]);
    stats.status = 'stopped';
  }

  function getDebug() {
    return {
      status: stats.status, delegate: stats.delegate, fps: stats.fps, detectMs: +stats.detectMs.toFixed(1), detectMax: +stats.detectMax.toFixed(1), frames: stats.frames,
      input: stats.input, handed: { ...stats.handed },
      camera: video.videoWidth ? `${video.videoWidth}x${video.videoHeight}` : '', cameraFps: video.srcObject?.getVideoTracks?.()[0]?.getSettings?.().frameRate || 0,
      active: core ? [...core.debug.active] : [],
      hands: core ? core.slots.map((s) => ({ hand: s.name, visible: s.visible, stale: s.stale, pose: s.pose, gap: +s.gap.toFixed(2), fold: Math.round(s.fold3), closed: s.foldedOn, open: s.open, label: core.debug.labels[s.name === 'R' ? 0 : 1], mp: s.mpLabel })) : [],
      swapSides: !!core?.cfg.swapSides, labelVotes: core ? { ...core.labelVotes } : null,
      micStatus: snapAudio.status, micActive: snapAudio.active,
      lastActions: stats.lastActions,
      overlay: showOverlay,
    };
  }

  function dispose() {
    stop();
    snapAudio.dispose();
    if (worker) { worker.postMessage({ type: 'close' }); worker.terminate(); worker = null; }
    landmarker?.close?.();
    landmarker = null;
  }

  /** Zero-allocation read of active pinch motion channels for the 60 Hz smoother. */
  const motionFlags = { orbit: false, scale: false };
  function getMotionActive() {
    if (!core || !running) { motionFlags.orbit = false; motionFlags.scale = false; return motionFlags; }
    const a = core.debug.active;
    motionFlags.orbit = a.includes('orbit');
    motionFlags.scale = a.includes('resize');
    return motionFlags;
  }

  /** Polls snap audio (only when engine is assembled and off) and animates acceptance pulses at 60 Hz. */
  function tickOverlay(now) {
    const mode = getMode ? getMode() : '';
    snapAudio.setActive(running && mode === 'engine');
    snapAudio.tick(now);
    // (Also every frame while gas is held: the rev arc on its ring follows the engine, not the camera's frame rate.)
    if (acceptPulses.length || (running && core && core.gas)) drawOverlay(now);
  }

  function notifySnapSound(now = performance.now()) {
    if (!core || !running) return false;
    if (getMode) core.setMode(getMode());
    const acts = core.notifySnapSound(now);
    if (acts.length) { apply(acts, now); return true; }
    return false;
  }

  function unlockSnapAudio() { snapAudio.unlock(); }

  /** Skeleton on or off (the page's D key). */
  function setOverlay(on) { showOverlay = on; drawOverlay(); }

  /** Record mode (X key): hand positions follow the flipped page (gesture-core setFlipX). */
  function setFlip(on) { flipPref = on; core?.setFlipX(on); }
  let flipPref = false;

  return { start, stop, getDebug, getMotionActive, tickOverlay, setOverlay, setFlip, notifySnapSound, unlockSnapAudio, dispose };
}
