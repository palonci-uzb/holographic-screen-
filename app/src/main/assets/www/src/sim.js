// Engine state and its time model (start, rpm response, gas, taking apart, thermal lag).
// No rendering here: main.js reads the state each frame and applies it to the scene.
import { mod } from './kinematics.js';
import { runFactor, STOP_ANGLE, waveEase } from './teardown.js';

const START_CRANK_S = 0.45, START_CRANK_RPM = 240, START_FLARE_RPM = 2600, START_FLARE_S = 0.9;
const TEARDOWN_DUR_S = 2.0;   // one soft cinematic wave (slow start, long settle)
const GAS_TAU_S = 0.38;       // smooth ~0.4 s throttle follow for left-hand pinch gas

export function createSim(D) {
  const st = {
    // The engine is off until it is started: on is false, the crank stands still.
    on: false, starting: null,
    rpmTarget: 0, rpm: 0, throttle: 0.05,
    gasTarget: 0, gas: 0,
    theta: 0, explodeTarget: 0, explode: 0,
    xrayTarget: 0, xray: 0,
    explodeRate: 3.5, xrayRate: 5,
    heat: 0.08,
  };
  let explodeTween = null;
  let softStopRate = 0;

  function update(dt) {
    // Start: the starter turns the crank slowly, the engine catches and flares, then settles
    // to idle. Off: the target is zero whatever else was asked.
    if (st.starting) {
      st.starting.t += dt;
      const t = st.starting.t;
      st.rpmTarget = t < START_CRANK_S ? START_CRANK_RPM : t < START_CRANK_S + START_FLARE_S ? START_FLARE_RPM : D.idle;
      if (t >= START_CRANK_S) st.on = true;
      if (t >= START_CRANK_S + START_FLARE_S) st.starting = null;
    } else if (!st.on) st.rpmTarget = 0;
    // Smooth gas follower (~0.4 s rise and fall back to idle on release).
    const gTgt = st.on ? st.gasTarget : 0;
    st.gas += (gTgt - st.gas) * (1 - Math.exp(-dt / GAS_TAU_S));
    if (Math.abs(gTgt - st.gas) < 1e-4) st.gas = gTgt;
    // Rpm follows the target: smooth rise under throttle, gentle coast down. During the soft
    // ending stop, revs fall smoothly to zero over ~1 s rather than cutting abruptly.
    const err = st.rpmTarget - st.rpm;
    const rate = st.starting && !st.on ? 900
      : !st.on && softStopRate > 0 ? softStopRate
      : err > 0 ? 5800 : st.on ? 3600 : 1500;
    st.rpm += Math.sign(err) * Math.min(Math.abs(err), rate * dt);
    if (!st.on && st.rpm <= 1) { st.rpm = 0; softStopRate = 0; }
    // Throttle estimate: load to hold the speed plus the push to accelerate and live gas input.
    const hold = 0.04 + 0.36 * Math.pow(Math.max(0, (st.rpm - D.idle) / (D.redline - D.idle)), 1.4);
    const push = Math.max(0, Math.min(1, err / 1200));
    const thrTarget = Math.min(1, Math.max(hold + push, st.gas * 0.92));
    st.throttle += (thrTarget - st.throttle) * Math.min(1, dt * 8);

    // One-wave teardown and assembly tween using waveEase (slow start, long soft settle).
    if (explodeTween) {
      if (Math.abs(st.explode - st.explodeTarget) < 1e-5 && explodeTween.t > 0) {
        explodeTween = null;
      } else {
        explodeTween.t += dt;
        const u = Math.min(1, explodeTween.t / explodeTween.dur);
        st.explode = explodeTween.from + (explodeTween.to - explodeTween.from) * waveEase(u);
        if (u >= 1) { st.explode = explodeTween.to; explodeTween = null; }
      }
    } else if (Math.abs(st.explodeTarget - st.explode) >= 1e-4) {
      st.explode += (st.explodeTarget - st.explode) * Math.min(1, dt * st.explodeRate);
      if (Math.abs(st.explodeTarget - st.explode) < 1e-4) st.explode = st.explodeTarget;
    }
    st.xray += (st.xrayTarget - st.xray) * Math.min(1, dt * st.xrayRate);

    // The crank turns at rpm while assembled; it coasts to a stop at STOP_ANGLE
    // before the internals come apart (see teardown.js).
    const run = runFactor(st.explode);
    if (run > 0.02) {
      st.theta += (st.rpm * run / 60) * 360 * dt;
    } else {
      const target = st.theta + mod(STOP_ANGLE - st.theta, 360);
      const diff = target - st.theta;
      // Snap once settled so st.theta stops drifting by tiny deltas and triggering depth redraws in apart mode.
      st.theta = Math.abs(diff) < 1e-3 ? target : st.theta + diff * Math.min(1, dt * 2.5);
    }
    st.running = run > 0.02 && st.rpm > 40;

    // Exhaust heat: first-order lag toward a load-driven target, slower to cool.
    // 0..1 maps to roughly 100-950 C exhaust gas, a display model, not a measurement.
    const load = Math.max(0, (st.rpm - D.idle) / (D.redline - D.idle));
    const target = st.running ? Math.min(1, 0.12 + 0.55 * load + 0.4 * st.throttle * load) : 0.05;
    const tau = target > st.heat ? 2.8 : 7;
    st.heat += (target - st.heat) * Math.min(1, dt / tau);
  }

  const api = {
    setRpm(n) { if (!st.on) return; st.rpmTarget = Math.max(D.idle, Math.min(D.redline, +n)); },
    setGas(v) { st.gasTarget = Math.max(0, Math.min(1, +v)); },
    /** Starter, catch, idle. Does nothing while running or already starting. */
    start() { if (!st.on && !st.starting) { softStopRate = 0; st.starting = { t: 0 }; } },
    stop() { st.on = false; st.starting = null; st.gasTarget = 0; softStopRate = 0; },
    /** Soft stop for the ending: revs fall smoothly to zero over dur seconds without a hard cut. */
    stopSoft(dur = 1.0) {
      st.on = false; st.starting = null; st.gasTarget = 0;
      softStopRate = Math.max(800, st.rpm / Math.max(0.2, dur));
    },
    // One-wave teardown tween: both 0->1 and 1->0 follow waveEase (slow start, long soft settle).
    setExplode(v, rate = 3.5) {
      const target = Math.max(0, Math.min(1, +v));
      const changed = Math.abs(target - st.explodeTarget) > 1e-5;
      st.explodeTarget = target;
      st.explodeRate = rate;
      if (changed && rate < 10) {
        const span = Math.abs(target - st.explode);
        explodeTween = span > 1e-4 ? { from: st.explode, to: target, t: 0, dur: Math.max(0.35, span * TEARDOWN_DUR_S) } : null;
      } else if (rate >= 10) {
        explodeTween = null;
      }
    },
    // The metal looks' teardown: a plain ease at rate per second, no wave tween.
    setExplodeEased(v, rate = 3.5) { explodeTween = null; st.explodeTarget = Math.max(0, Math.min(1, +v)); st.explodeRate = rate; },
    snapExplode() { explodeTween = null; st.explode = st.explodeTarget; },
    setXray(v, rate = 5) { st.xrayTarget = Math.max(0, Math.min(1, +v)); st.xrayRate = rate; },
    /** How far up the rev range the engine is: 0 at idle (and below), 1 at the limit. */
    revs() { return Math.max(0, Math.min(1, (st.rpm - D.idle) / (D.redline - D.idle))); },
  };
  return { st, update, api };
}
