// Cloud, gyroid, engine: where the points are. Two numbers say it: shapeK, how gathered they
// are into the shape that stands between cloud and engine (0 the free cloud, 1 the formed shape),
// and g, how gathered they are into the engine (0 the free cloud, 1 the formed engine).
//
// A fist (or the C key) is a trigger, not a hold: trigger() starts the next step forward and the
// step then runs to its end by itself. Nothing interrupts or reverses it. (A fist that had to
// stay closed for the whole step dropped out of tracking and the step fell back.)
//   cloud, fist: the gyroid forms and stands;
//   fist: the gyroid lets go into dust and the dust gathers into the engine.
// Every fist is exactly one step forward. There is no step back from a shape and no state in
// which a released or repeated fist settles as the cloud again.
// The one step back is from the formed engine: releaseSoft() (the dust ending), which lets the
// whole engine go at once on one shared soft wave (waveEase) into the cloud. From the cloud the
// sequence starts again.
import { waveEase } from './teardown.js';

// The shapes that stand between cloud and engine, in order. Each entry is a shape number of
// shapes.js (it builds one, the gyroid, number 0). Each fist goes one on; an empty list is the
// plain cloud to engine.
export const SHAPE_SEQUENCE = [0];

export const GATHER_S = 1.55;     // cloud (or dust) to engine
const GATHER_STAGED_S = 2.1;      // with inside-out build order on: six stages appear in turn
const SHAPE_S = 1.55;             // cloud (or dust) to a shape, the same pace
const SWITCH_S = 0.6;             // a shape to dust on the way to the next shape
export const DUST_S = 0.9;        // the last shape to dust on the way to the engine
export const BREATH_S = 0.3;      // that dust hangs for a breath before it gathers into the engine
const SOFT_RELEASE_S = 2.0;       // the dust ending: one soft movement
export const SHUTTER_S = 1 / 28;  // streak length, see particles.js

/** sequence: shape numbers in the order they appear (the tests pass their own). */
export function createFlow(sequence = SHAPE_SEQUENCE) {
  const seq = [...sequence];
  const f = { g: 0, gWas: 0, formed: false, gathering: false, softReleasing: false, staged: false,
    // shape: which shape the points are placed on (number in shapes.js). It only changes while shapeK is 0.
    shapeK: 0, shapeKWas: 0, shape: seq.length ? seq[0] : 0, shapeFormed: false, rising: false, dusting: false };
  let at = 0;              // place in the sequence of the shape that is forming or stands
  let softT = 0;
  let dustT = 0;           // time since the shape let go
  let pending = '';        // event of a step started since the last update

  /** A step forward or a dissolve is running: hands and keys do nothing until it has ended. */
  f.busy = () => f.rising || f.dusting || f.gathering || f.softReleasing;

  /**
   * One fist or one press of C: the next step forward starts. From the cloud the first shape
   * forms (with no shapes in the sequence: the engine gathers); from a standing shape it lets go
   * into dust, which forms the next shape or, after the last one, the engine. False (and nothing
   * happens) while anything is running or the engine is formed.
   */
  f.trigger = () => {
    if (f.formed || f.busy()) return false;
    if (f.shapeFormed) {
      f.shapeFormed = false; f.dusting = true; dustT = 0;
      // (Only the dust that goes on to the engine is an event: the page turns the view back for it.)
      if (at + 1 >= seq.length) pending = 'dust';
    } else if (seq.length) {
      at = 0; f.shape = seq[0]; f.rising = true;
    } else f.gathering = true;
    return true;
  };

  /** The dust ending: every point of the formed engine lets go at once into loose dust on waveEase. */
  f.releaseSoft = () => {
    if (!f.formed || f.softReleasing) return false;
    f.formed = false;
    f.softReleasing = true;
    softT = 0;
    return true;
  };

  const rest = () => { f.gathering = f.softReleasing = f.rising = f.dusting = f.shapeFormed = false; f.shapeK = f.shapeKWas = 0; at = 0; pending = ''; };
  /** The engine stands formed at once, no gather (called while the points are not drawn: the engine was called up as metal). */
  f.setFormed = () => { rest(); f.g = f.gWas = 1; f.formed = true; };
  /** Back to the start at once (called while the points are not drawn: the metal engine was sent away). */
  f.setCloud = () => { rest(); f.g = f.gWas = 0; f.formed = false; if (seq.length) f.shape = seq[0]; };

  /**
   * Advances the running step by dt. Open hands never affect it.
   * Returns on the frame it happens: 'stood' (a shape has formed), 'dust' (the last shape starts
   * to let go, on its way to the engine) or 'latched' (the engine has formed).
   */
  f.update = (dt) => {
    const before = f.g, shapeBefore = f.shapeK;
    let event = pending;
    pending = '';
    if (f.softReleasing) {
      softT += dt;
      const u = Math.min(1, softT / SOFT_RELEASE_S);
      f.g = 1 - waveEase(u);
      if (u >= 1) { f.g = 0; f.softReleasing = false; }
    } else if (f.dusting) {
      dustT += dt;
      const last = at + 1 >= seq.length;
      const len = last ? DUST_S : SWITCH_S;
      f.shapeK = 1 - waveEase(Math.min(1, dustT / len));
      if (!last) {
        // All dust: the points take their places on the next shape (the page swaps them when it
        // sees f.shape change) and rise, with no wait in between.
        if (dustT >= len) { f.shapeK = 0; f.dusting = false; at++; f.shape = seq[at]; f.rising = true; }
      } else if (dustT >= DUST_S + BREATH_S) { f.shapeK = 0; f.dusting = false; f.gathering = true; }
    } else if (f.gathering) {
      f.g = Math.min(1, f.g + dt / (f.staged ? GATHER_STAGED_S : GATHER_S));
      if (f.g >= 0.999) { f.g = 1; f.formed = true; f.gathering = false; event = 'latched'; }
    } else if (f.rising) {
      f.shapeK = Math.min(1, f.shapeK + dt / SHAPE_S);
      if (f.shapeK >= 0.999) { f.shapeK = 1; f.shapeFormed = true; f.rising = false; event = 'stood'; }
    }
    f.gWas = dt > 0 ? f.g - (f.g - before) / dt * SHUTTER_S : f.g;
    // (shapeK never jumps: the dust has brought it to 0 before the next shape or the engine starts.)
    f.shapeKWas = dt > 0 ? f.shapeK - (f.shapeK - shapeBefore) / dt * SHUTTER_S : f.shapeK;
    return event;
  };
  return f;
}
