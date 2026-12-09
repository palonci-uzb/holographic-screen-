// 60 Hz weighted follow and release inertia for hand-driven orbit, move, and resize.
// Hand tracking runs at ~30 Hz while WebGL renders at 60 Hz; feeding raw 30 Hz deltas straight
// into camera transforms creates visible alternate-frame judder and instant stops on release.
// Each axis uses a critically damped second-order follower (zero overshoot, lag ~36 ms) while
// held, then decays its tracked velocity gently on release and snaps to zero when settled so
// idle frames do not trigger unnecessary depth redraws.

function makeAxis(followTau, velTau, coastTau, stopEps) {
  let rem = 0;
  let vel = 0;
  let wasActive = false;

  return {
    push(delta) {
      rem += delta;
    },
    step(dt, active) {
      const h = Math.min(0.05, Math.max(1e-4, dt));
      if (active) {
        const vTarget = rem / followTau;
        const a = 1 - Math.exp(-h / velTau);
        vel += (vTarget - vel) * a;
        const out = vel * h;
        rem -= out;
        wasActive = true;
        return out;
      }
      if (wasActive) {
        // Release: drop any stale unconsumed target error and let current velocity coast down softly.
        rem = 0;
        wasActive = false;
      }
      if (vel === 0) return 0;
      const decay = Math.exp(-h / coastTau);
      const out = vel * coastTau * (1 - decay);
      vel *= decay;
      if (Math.abs(vel) < stopEps) {
        vel = 0;
        return 0;
      }
      return out;
    },
    reset() {
      rem = 0;
      vel = 0;
      wasActive = false;
    },
    get active() {
      return vel !== 0 || rem !== 0;
    },
  };
}

export const SMOOTH_DEFAULTS = {
  orbitFollowTau: 0.048,
  orbitVelTau: 0.018,
  orbitCoastTau: 0.14,
  orbitStopEps: 0.004,    // rad/s (~0.004 deg/frame at 60 Hz)
  moveFollowTau: 0.045,
  moveVelTau: 0.018,
  moveCoastTau: 0.070,
  moveStopEps: 0.0005,
  scaleFollowTau: 0.048,
  scaleVelTau: 0.018,
  scaleCoastTau: 0.070,
  scaleStopEps: 0.001,
};

export function createMotionSmoother(opts = {}) {
  const cfg = { ...SMOOTH_DEFAULTS, ...opts };
  const ox = makeAxis(cfg.orbitFollowTau, cfg.orbitVelTau, cfg.orbitCoastTau, cfg.orbitStopEps);
  const oy = makeAxis(cfg.orbitFollowTau, cfg.orbitVelTau, cfg.orbitCoastTau, cfg.orbitStopEps);
  const mx = makeAxis(cfg.moveFollowTau, cfg.moveVelTau, cfg.moveCoastTau, cfg.moveStopEps);
  const my = makeAxis(cfg.moveFollowTau, cfg.moveVelTau, cfg.moveCoastTau, cfg.moveStopEps);
  const sk = makeAxis(cfg.scaleFollowTau, cfg.scaleVelTau, cfg.scaleCoastTau, cfg.scaleStopEps);

  return {
    pushOrbit(dx, dy) {
      ox.push(dx);
      oy.push(dy);
    },
    pushScale(logK, dx, dy) {
      sk.push(logK);
      mx.push(dx);
      my.push(dy);
    },
    step(dt, orbitActive = false, scaleActive = false) {
      return {
        orbitX: ox.step(dt, orbitActive),
        orbitY: oy.step(dt, orbitActive),
        logK: sk.step(dt, scaleActive),
        moveX: mx.step(dt, scaleActive),
        moveY: my.step(dt, scaleActive),
      };
    },
    reset() {
      ox.reset(); oy.reset(); mx.reset(); my.reset(); sk.reset();
    },
  };
}
