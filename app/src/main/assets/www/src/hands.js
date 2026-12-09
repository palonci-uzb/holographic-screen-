// Webcam and hand control. One camera stream feeds both the full-frame background
// <video id="cam"> and the hand tracker (hand-control.js reuses video.srcObject when it is
// set, so the camera is opened once). Tracking starts as soon as the camera is granted;
// G toggles it, X is record mode. The skeleton shows by default and goes with the debug
// readout (D, overlay.js). Without a camera the page keeps running on a plain studio light.
export function attachHands(api, { onCamera }) {
  const video = document.getElementById('cam');
  const overlay = document.getElementById('hand-overlay');
  let hands = null, on = false, busy = false, lastStatus = 'off';

  function status(text) {
    lastStatus = text;
  }

  async function openCamera() {
    try {
      video.srcObject = await navigator.mediaDevices.getUserMedia({
        // 2560x1440, not 4K: the picture is shown about 1700 px wide, and with a screen recorder
        // running, 4K frames starved the hand model (2 to 9 readings a second).
        video: { width: { ideal: 2560 }, height: { ideal: 1440 }, frameRate: { ideal: 30 } }, audio: false,
      });
      await video.play().catch(() => {});
      document.body.classList.add('cam');
      onCamera(true);
      return true;
    } catch (e) {
      onCamera(false);
      status(`camera unavailable (${e.name || 'error'})`);
      return false;
    }
  }

  async function toggle() {
    if (busy) return;
    busy = true;
    try {
      if (!on) {
        if (!video.srcObject && !(await openCamera())) return;
        if (!hands) {
          const { createHandControl } = await import('../hands/hand-control.js');
          hands = createHandControl({ video, engine: api, overlayCanvas: overlay, options: { zoneBottom: 0.97 },
            getMode: () => api.gestureMode(), getHover: () => api.handHover(),
            onPointers: (list) => api.handPointers(list),
            onSummon: (x0, y0, x1, y1) => api.summon(x0, y0, x1, y1),
            onOrbit: (dx, dy) => api.handOrbit(dx, dy),
            onScale: (k, dx, dy, target) => api.handScale(k, dx, dy, target),
            onDrag: (dx, dy) => api.handDrag(dx, dy),
            onPull: (dir) => api.handPull(dir),
            onPick: (hand, x, y) => api.handPick(hand, x, y), onBack: () => api.putBack(),
            onSnap: () => api.handSnap(), onGas: (on) => api.handGas(on), onEnding: () => api.handEnding(),
            onGather: (on) => api.handGather(on) });
        }
        hands.setFlip(record);   // X may have been pressed before tracking started
        const s = await hands.start();
        on = s === 'tracking';
        status(s);
      } else {
        hands.stop(); // the stream belongs to this file, so the background picture keeps running
        on = false;
        status('off');
      }
    } finally { busy = false; }
  }

  let record = false;
  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || /input|textarea/i.test(e.target.tagName)) return;
    if (e.key === 'g' || e.key === 'G') toggle();
    // X: record mode. Everything but the camera is drawn mirrored (index.html, body.record),
    // so one horizontal flip of the recording in the edit makes the camera true and the engine
    // and its lettering the right way round.
    else if (e.key === 'x' || e.key === 'X') {
      record = !record;
      document.body.classList.toggle('record', record);
      hands?.setFlip(record);
    }
  });
  const IDLE_MOTION = { orbit: false, scale: false };
  api.toggleHands = toggle;
  api.setSkeleton = (on) => hands?.setOverlay(on);
  api.getHands = () => (hands ? hands.getDebug() : { status: lastStatus });
  api.getHandMotion = () => (hands ? hands.getMotionActive() : IDLE_MOTION);
  api.tickHandOverlay = (now) => hands?.tickOverlay(now);
  api.notifySnapSound = (t) => hands?.notifySnapSound(t);
  api.unlockSnapAudio = () => hands?.unlockSnapAudio();
  return toggle(); // camera plus tracking on by default
}
