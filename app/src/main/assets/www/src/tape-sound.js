// Engine sound as tape: pieces of one real V8 dyno recording (a Camaro SS 6.2), played back
// untouched at their recorded speed. Nothing is synthesised and nothing is pitch shifted, so
// there is no processing to hear. The price: the sound cannot follow an arbitrary rpm, so the
// page turns it round and lets the revs on screen follow the recording (rpm()).
//   start-idle.wav     the start followed by 32 s of idle. It plays as ONE voice from its first
//                      sample and then loops only its idle part, so the start cannot sit louder
//                      than the idle it lands in and there is no join between the two.
//   pull.wav           the full throttle pull and its coast-down
//   pull-rpm-map.json  seconds in pull.wav to rpm

const FADE_IN = 0.26, FADE_OUT = 0.40;   // seconds: throttle crossfade between idle and pull
const DIE_S = 1.8;                       // seconds: the fade of the dust ending
const IDLE_LOOP = [2.0, 34.6275];        // seconds in start-idle.wav: where its idle part starts and ends

export function createTapeSound({ startIdleUrl, pullUrl, mapUrl, pullFrom = 0, volume = 1 }) {
  let ctx = null, master = null, buf = null, map = null, loading = null;
  let idle = null, pull = null;                // each { src, gain } while it plays
  let pullAt = 0, pullOff = 0;                 // context time and file offset the pull started at
  let wantIdle = false, live = 1;
  let dying = [];                              // voices still fading after dieDown, with their end times

  const load = async (url) => ctx.decodeAudioData(await (await fetch(url)).arrayBuffer());

  /** Needs a click or key press first: browsers allow no sound before one. */
  function unlock() {
    if (loading) { if (ctx.state === 'suspended') ctx.resume(); return loading; }
    ctx = new AudioContext();
    master = ctx.createGain();
    master.gain.value = volume * live;
    master.connect(ctx.destination);
    loading = Promise.all([load(startIdleUrl), load(pullUrl), fetch(mapUrl).then((r) => r.json())])
      .then(([s, p, m]) => {
        buf = { startIdle: s, pull: p };
        map = m;
        if (wantIdle) idleOn(0.3);
      })
      .catch((e) => console.warn('[tape-sound] load failed:', e));
    return loading;
  }

  function play(b, { loop = false, loopStart = 0, loopEnd = 0, offset = 0, level = 1, fade = 0.02 } = {}) {
    const src = ctx.createBufferSource(), gain = ctx.createGain();
    src.buffer = b; src.loop = loop;
    src.loopStart = loopStart; src.loopEnd = loopEnd;
    gain.gain.setValueAtTime(0, ctx.currentTime);
    gain.gain.linearRampToValueAtTime(level, ctx.currentTime + fade);
    src.connect(gain); gain.connect(master);
    src.start(0, offset);
    return { src, gain };
  }
  function fadeOut(v, s) {
    if (!v) return;
    const t = ctx.currentTime;
    v.gain.gain.cancelScheduledValues(t);
    v.gain.gain.setValueAtTime(v.gain.gain.value, t);
    v.gain.gain.linearRampToValueAtTime(0, t + s);
    v.src.onended = null;
    v.src.stop(t + s + 0.02);
  }
  function dieVoice(v, s) {
    if (!v) return;
    const t = ctx.currentTime;
    v.gain.gain.cancelScheduledValues(t);
    v.gain.gain.setValueAtTime(v.gain.gain.value, t);
    v.gain.gain.linearRampToValueAtTime(0, t + s);
    // Drop playback rate gently as volume fades so the engine revs audibly fall and die.
    v.src.playbackRate.cancelScheduledValues(t);
    v.src.playbackRate.setValueAtTime(Math.max(0.25, v.src.playbackRate.value), t);
    v.src.playbackRate.exponentialRampToValueAtTime(0.46, t + s);
    v.src.onended = null;
    v.src.stop(t + s + 0.04);
  }
  /** The idle voice. fromStart plays the file's start first; the voice then runs on into the idle part and stays inside it. */
  function idleVoice(fade, fromStart = false) {
    return play(buf.startIdle, { loop: true, loopStart: IDLE_LOOP[0], loopEnd: IDLE_LOOP[1], offset: fromStart ? 0 : IDLE_LOOP[0], fade });
  }
  function idleOn(fade) {
    wantIdle = true;
    if (!buf || idle) return;
    idle = idleVoice(fade);
  }
  const idleLevel = (level, s) => { if (idle) { const t = ctx.currentTime; idle.gain.gain.cancelScheduledValues(t); idle.gain.gain.setValueAtTime(idle.gain.gain.value, t); idle.gain.gain.linearRampToValueAtTime(level, t + s); } };

  /** rpm at a time in the pull file, and the first time the pull reaches an rpm on its way up. */
  function rpmAt(t) {
    for (const m of map) if (t <= m.t1) return m.rpm0 + (m.rpm1 - m.rpm0) * Math.max(0, (t - m.t0) / (m.t1 - m.t0));
    return map[map.length - 1].rpm1;
  }
  function timeOf(rpm) {
    for (const m of map) if (m.rpm1 > m.rpm0 && rpm >= m.rpm0 && rpm <= m.rpm1) return m.t0 + (m.t1 - m.t0) * (rpm - m.rpm0) / (m.rpm1 - m.rpm0);
    return pullFrom;
  }

  return {
    unlock,
    get ready() { return !!buf; },
    /** The engine catches: the file's own start, then its idle, as one voice. */
    start() {
      if (!buf) { wantIdle = true; return; }
      // A tail of the ending still fading: let it go fast, so two engines never sound at once.
      for (const d of dying) if (d.until > ctx.currentTime) fadeOut(d.v, 0.06);
      dying = [];
      fadeOut(pull, 0.05); pull = null;
      if (idle) fadeOut(idle, 0.05);
      wantIdle = true;
      idle = idleVoice(0.005, true);   // the file carries its own fade in
    },
    /** Engine off. */
    stop() {
      wantIdle = false;
      if (!buf) return;
      fadeOut(pull, 0.25); fadeOut(idle, 0.25);
      pull = idle = null;
    },
    /** The dust ending: revs fall and fade out with no hard cut. */
    dieDown(dur = DIE_S) {
      wantIdle = false;
      if (!buf) return;
      const until = ctx.currentTime + dur;
      for (const v of [pull, idle]) if (v) dying.push({ v, until });
      dieVoice(pull, dur); dieVoice(idle, dur);
      pull = idle = null;
    },
    /** Throttle held: the pull plays from where the revs are now. Let go: back to the idle. */
    throttle(on, rpmNow = 0) {
      if (!buf) return;
      if (on && !pull) {
        pullOff = Math.max(pullFrom, timeOf(rpmNow));
        pullAt = ctx.currentTime;
        pull = play(buf.pull, { offset: pullOff, fade: FADE_IN });
        const p = pull;
        // Held to the end of the recording: it has its own lift-off, then the idle returns.
        p.src.onended = () => { if (pull === p) { pull = null; idleLevel(1, 0.2); } };
        idleLevel(0, FADE_IN);
      } else if (!on && pull) {
        fadeOut(pull, FADE_OUT); pull = null;
        idleOn(FADE_OUT); idleLevel(1, FADE_OUT);
      }
    },
    /** rpm the pull is at right now, or null when it is not playing. */
    rpm() { return pull && map ? rpmAt(pullOff + ctx.currentTime - pullAt) : null; },
    /** 0 to 1 on top of the volume: the page fades the sound as the engine comes apart. */
    setLive(k) { live = k; if (master) master.gain.setTargetAtTime(volume * k, ctx.currentTime, 0.05); },
  };
}
