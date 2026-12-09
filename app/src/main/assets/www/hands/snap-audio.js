// Microphone snap detector. The click is what starts the engine; the hand is only a
// loose guard in gesture-core.js.
// Captures raw audio with echoCancellation, noiseSuppression and autoGainControl OFF (each of
// them flattens a 5 ms click), and looks for a sharp, bright jump over the room's own noise floor
// in blocks of about 2.7 ms.
// Every level is relative to the measured floor. With fixed levels, a click had to reach fixed
// levels (peak 0.085 of full scale, rms 0.015, and a floor that could not drop under 0.003). With
// gain control off, a snap at arm's length from a quiet microphone can stay under those, however
// silent the room is, and only the loudest snaps got through.
// Only listens while the engine is assembled and off (setActive(true)); if the mic is refused
// or missing, triggers onFallback so the gesture core falls back to the hand snap event alone.

const BLOCK_S = 128 / 48000;   // block length in seconds; in samples it follows the real sample rate
const PRE_LEN = 6;             // ~16 ms lookback for the onset ratio
const FLOOR_MIN = 0.0002;      // the tracked floor never goes below this (digital silence would make every ratio infinite)
const PEAK_MIN = 0.006;        // -44 dBFS: under this it is converter noise, not a snap
const BRIGHT_HZ = 1200;        // a click's energy sits above this, a voiced sound's below

/** Pure onset detector state (unit-testable in node). sampleRate: 48000 built in, 44100, or 16000 to 24000 on a headset mic. */
export function createSnapDetectorState(sampleRate = 48000) {
  return {
    block: Math.max(32, Math.round(BLOCK_S * sampleRate)),
    // First difference gain at BRIGHT_HZ: hf / rms above this means the block is mostly above BRIGHT_HZ.
    brightMin: 2 * Math.sin(Math.PI * BRIGHT_HZ / sampleRate),
    bgRms: 0.002,
    bgHf: 0.001,
    ring: new Float32Array(PRE_LEN).fill(0.002),
    ringIdx: 0,
    lastCallAt: -1e9,
    lastFireAt: -1e9,
    muteUntil: 0,
    lastPeak: 0,
    lastHfRatio: 0,
  };
}

/**
 * Scans the newest sampleCount samples for a snap click.
 * Returns true if one occurred in this chunk, false otherwise.
 */
export function detectSnapSamples(samples, st, nowMs, sampleCount = samples.length) {
  const BLOCK = st.block;
  const n = Math.min(samples.length, Math.max(0, sampleCount));
  if (n < BLOCK + 2) return false;
  // Reset short-term pre-onset lookback after a pause so stale blocks cannot mask a new click.
  if (nowMs - st.lastCallAt > 250) st.ring.fill(st.bgRms);
  st.lastCallAt = nowMs;
  const start = samples.length - n;
  let fired = false;

  for (let off = start; off + BLOCK <= samples.length; off += BLOCK) {
    let sumSq = 0, hfSq = 0, peak = 0;
    for (let i = 0; i < BLOCK; i++) {
      const k = off + i;
      const x = samples[k];
      const ax = x < 0 ? -x : x;
      if (ax > peak) peak = ax;
      sumSq += x * x;
      // First difference: passes a snap's 1.5 to 8 kHz, nearly removes voice fundamentals, desk thumps and hum.
      const x1 = k >= 1 ? samples[k - 1] : x;
      const hf = x - x1;
      hfSq += hf * hf;
    }
    const rms = Math.sqrt(sumSq / BLOCK);
    const hfRms = Math.sqrt(hfSq / BLOCK);
    // Measure onset against the quietest of the last ~16 ms.
    let preRms = st.ring[0];
    for (let r = 1; r < PRE_LEN; r++) if (st.ring[r] < preRms) preRms = st.ring[r];
    const hfRatio = hfRms / (rms + 1e-9);
    const crest = peak / (rms + 1e-9);
    const onsetRatio = rms / Math.max(FLOOR_MIN, preRms);

    st.lastPeak = peak;
    st.lastHfRatio = hfRatio;

    const quiet = rms < Math.max(FLOOR_MIN * 4, st.bgRms * 2.4);
    if (nowMs >= st.muteUntil && nowMs - st.lastFireAt >= 220) {
      const loud = peak >= PEAK_MIN && rms >= st.bgRms * 5;      // well over the room, whatever the room is
      // Only 3x on the bright part: microphone hiss is itself bright, so its floor there is high.
      const crisp = hfRms >= st.bgHf * 3 && hfRatio >= st.brightMin;
      const sharp = onsetRatio >= 4.0 && crest >= 1.8;            // there within 16 ms, and an impulse
      if (loud && crisp && sharp) {
        st.lastFireAt = nowMs;
        fired = true;
      }
    }

    // The floor follows quiet blocks at once, so a click never raises it. Under unbroken sound it
    // creeps up instead, or a fan switched on would leave it stuck low for good.
    // While muted (the first quarter second after the mic switches on) every block counts: that
    // is the room being measured, so the first snap already meets the right floor.
    if (quiet || nowMs < st.muteUntil) {
      st.bgRms += (Math.max(FLOOR_MIN, rms) - st.bgRms) * 0.04;
      st.bgHf += (Math.max(FLOOR_MIN / 2, hfRms) - st.bgHf) * 0.04;
    } else {
      st.bgRms *= 1.004;   // doubles in about 0.5 s of unbroken sound: steady noise becomes the floor
      st.bgHf *= 1.004;
    }
    st.ring[st.ringIdx] = rms;
    st.ringIdx = (st.ringIdx + 1) % PRE_LEN;
  }
  return fired;
}

export function createSnapAudio({ onSnapSound, onFallback }) {
  let stream = null;
  let ctx = null;
  let analyser = null;
  let buf = null;
  let status = 'idle'; // idle | starting | ready | fallback
  let active = false;
  let lastTickAt = 0;
  let fallbackReported = false;
  let det = createSnapDetectorState();

  function fail(reason) {
    status = 'fallback';
    if (!fallbackReported) {
      fallbackReported = true;
      onFallback?.(reason);
    }
  }

  async function init() {
    if (status !== 'idle') return status;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      fail('no mic');
      return status;
    }
    status = 'starting';
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        video: false,
      });
      const tracks = stream.getAudioTracks();
      if (!tracks.length) { fail('no mic'); return status; }
      for (const tr of tracks) tr.enabled = active;
      ctx = new AudioContext();
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      const src = ctx.createMediaStreamSource(stream);
      analyser = ctx.createAnalyser();
      // 170 ms of history at 48 kHz: a frame that comes late (a hitch) still finds the whole click.
      // At 2048 (43 ms) anything longer than two dropped frames lost audio.
      analyser.fftSize = 8192;
      analyser.smoothingTimeConstant = 0;
      src.connect(analyser);
      buf = new Float32Array(analyser.fftSize);
      det = createSnapDetectorState(ctx.sampleRate);   // a headset mic may run at 16 or 24 kHz
      det.muteUntil = performance.now() + 260;
      status = 'ready';
      return status;
    } catch (e) {
      fail(e?.name || 'mic refused');
      return status;
    }
  }

  function unlock() {
    if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
  }

  /** Only listens while the engine is assembled and off (engine mode). */
  function setActive(on) {
    const want = !!on;
    if (want === active) return;
    active = want;
    if (stream) {
      for (const tr of stream.getAudioTracks()) tr.enabled = active;
    }
    if (active) {
      if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
      // Ignore brief unmute transient on hardware mic enable.
      det.muteUntil = performance.now() + 240;
      lastTickAt = performance.now();
    }
  }

  /** Polled at 60 Hz from the frame loop; reads overlapping time-domain audio when active. */
  function tick(now) {
    if (!active || status !== 'ready' || !analyser || !ctx || ctx.state !== 'running') return;
    analyser.getFloatTimeDomainData(buf);
    const dtSec = lastTickAt ? Math.max(0.008, (now - lastTickAt) / 1000) : 0.02;
    lastTickAt = now;
    // Everything since the last tick plus two blocks of overlap, so no click falls between two reads.
    const sampleCount = Math.min(buf.length, Math.ceil(dtSec * ctx.sampleRate) + 2 * det.block);
    if (detectSnapSamples(buf, det, now, sampleCount)) {
      onSnapSound?.(now);
    }
  }

  function dispose() {
    active = false;
    if (stream) { for (const tr of stream.getTracks()) tr.stop(); stream = null; }
    if (ctx) { ctx.close().catch(() => {}); ctx = null; }
    analyser = null;
  }

  return {
    init, unlock, setActive, tick, dispose,
    get status() { return status; },
    get active() { return active; },
    get lastPeak() { return det.lastPeak; },
  };
}
