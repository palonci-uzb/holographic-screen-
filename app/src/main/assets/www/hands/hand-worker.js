// Off-main-thread MediaPipe HandLandmarker worker.
// Running detectForVideo here keeps 15 to 35 ms inference calls off the main render thread
// so the 60 Hz animation loop does not drop frames. Uses a classic worker (not type: 'module')
// so MediaPipe's importScripts loader for vision_wasm_internal.js exposes ModuleFactory globally.

// Two copies of the model, one on the GPU and one on the CPU; each camera frame says
// which one reads it (hand-control.js). On the GPU the model queues behind the page's own
// drawing, which is cheap with the points and costly with the metal engine; on the CPU it does
// not care what is drawn.
const marks = { GPU: null, CPU: null };
let ready = false;
const DETECT_W = 1280;
let small = null;
let sctx = null;

self.onmessage = async (e) => {
  const msg = e.data;
  if (!msg) return;

  if (msg.type === 'init') {
    try {
      const vendor = msg.vendor;
      const { FilesetResolver, HandLandmarker } = await import(vendor + 'vision_bundle.mjs');
      const fileset = await FilesetResolver.forVisionTasks(vendor + 'wasm');
      const opts = (delegate) => ({
        baseOptions: { modelAssetPath: vendor + 'hand_landmarker.task', delegate },
        runningMode: 'VIDEO',
        numHands: 2,
        // Match the main-thread thresholds tuned on real hands.
        minHandDetectionConfidence: 0.6,
        minHandPresenceConfidence: 0.6,
        minTrackingConfidence: 0.5,
      });
      let delegate = 'GPU';
      try {
        marks.GPU = await HandLandmarker.createFromOptions(fileset, opts('GPU'));
      } catch {
        delegate = 'CPU';
        marks.CPU = await HandLandmarker.createFromOptions(fileset, opts('CPU'));
      }
      ready = true;
      self.postMessage({ type: 'ready', delegate });
      // The CPU copy loads after tracking has started; until it is there the GPU copy reads every frame.
      if (!marks.CPU) HandLandmarker.createFromOptions(fileset, opts('CPU')).then((m) => { marks.CPU = m; }, () => {});
    } catch (err) {
      self.postMessage({ type: 'error', message: err && err.message ? err.message : String(err) });
    }
    return;
  }

  if (msg.type === 'frame') {
    const frame = msg.frame;
    try {
      const delegate = msg.cpu && marks.CPU ? 'CPU' : marks.GPU ? 'GPU' : 'CPU';
      const landmarker = marks[delegate];
      if (!ready || !landmarker || !frame) return;
      const d0 = performance.now();
      let src = frame;
      let inW = msg.width, inH = msg.height;
      if (inW > DETECT_W && typeof OffscreenCanvas !== 'undefined') {
        const h = Math.round(inH * DETECT_W / inW);
        if (!small || small.width !== DETECT_W || small.height !== h) {
          small = new OffscreenCanvas(DETECT_W, h);
          sctx = small.getContext('2d');
        }
        sctx.drawImage(frame, 0, 0, DETECT_W, h);
        src = small;
        inW = DETECT_W;
        inH = h;
      }
      const res = landmarker.detectForVideo(src, msg.ts);
      const took = performance.now() - d0;
      self.postMessage({
        type: 'result',
        landmarks: res.landmarks || [],
        // 3D landmarks in metres: the fist test reads joint angles from these (angle independent).
        world: res.worldLandmarks || [],
        handedness: res.handedness || res.handednesses || [],
        took, delegate,
        input: `${inW}x${inH}`,
      });
    } catch (err) {
      self.postMessage({ type: 'frameError', message: err && err.message ? err.message : String(err) });
    } finally {
      // Always release VideoFrame / ImageBitmap GPU backing immediately to avoid memory leaks.
      if (frame && typeof frame.close === 'function') frame.close();
    }
    return;
  }

  if (msg.type === 'close') {
    ready = false;
    marks.GPU?.close?.(); marks.CPU?.close?.();
    marks.GPU = marks.CPU = null;
  }
};
