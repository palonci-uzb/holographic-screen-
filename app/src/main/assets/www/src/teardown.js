// Teardown driven by one value e in 0..1, in two manners that end in the same parked layout.
// One wave (the points look): every part leaves at the same moment along its
// total displacement vector on one shared slow-start, long-soft-settle easing curve.
// Staged (the metal looks): a mechanic's order, each entry moves along straight
// segments in its parent's frame; bolts back out first, then ride with the part they hold.
// At e = 0 and e = 1 both give the same picture, so the manner may change there and only there
// (setStaged, called by main.js when a move starts).

const smooth = (a, b, e) => {
  const t = Math.min(1, Math.max(0, (e - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// Shared cinematic curve: zero velocity at start (slow lift-off), peak glide in the first half,
// and a long decelerating settle into rest (zero velocity and curvature at 1).
export function waveEase(t) {
  const c = Math.min(1, Math.max(0, t));
  const u = 1 - Math.pow(1 - c, 1.45);
  return u * u * (3 - 2 * u);
}

export const STAGES = [
  { at: 0.0, label: 'Fuel rails and injectors' },
  { at: 0.07, label: 'Intake manifold' },
  { at: 0.14, label: 'Coil packs and plug wires' },
  { at: 0.2, label: 'Valve covers' },
  { at: 0.26, label: 'Belt and accessories' },
  { at: 0.34, label: 'Rocker arms' },
  { at: 0.4, label: 'Pushrods' },
  { at: 0.44, label: 'Headers' },
  { at: 0.52, label: 'Cylinder heads' },
  { at: 0.65, label: 'Lifters, balancer, flexplate' },
  { at: 0.7, label: 'Front cover, timing set' },
  { at: 0.74, label: 'Oil pan, oil pump' },
  { at: 0.8, label: 'Rod caps, pistons and rods' },
  { at: 0.9, label: 'Main caps' },
  { at: 0.92, label: 'Camshaft, crankshaft' },
];

let staged = false;
// One wave: all rod phases run together across 0..1 so rods, caps, and pistons move on the same single wave.
const ROD_WAVE = { capOff: [0, 1], align: [0, 1], up: [0, 1] };
// Staged: phases the kinematics needs to know about (rods leave their pins).
const ROD_STAGED = { capOff: [0.8, 0.83], align: [0.83, 0.86], up: [0.86, 0.92] };
export const ROD_PHASES = { ...ROD_WAVE };
/** Which manner the next move uses. Only to be changed while e is exactly 0 or 1. */
export function setStaged(on) { staged = !!on; Object.assign(ROD_PHASES, staged ? ROD_STAGED : ROD_WAVE); }
export const isStaged = () => staged;
// One wave: linear mapping inside a phase range because st.explode already carries waveEase (avoids double-S lag).
export const smoothRange = (r, e) => (staged ? smooth(r[0], r[1], e) : Math.min(1, Math.max(0, (e - r[0]) / (r[1] - r[0]))));
// One wave: rotation coasts to a stop right as the engine begins opening so internals never spin
// while separating. Staged: the engine coasts to a stop before anything inside it is touched.
export const runFactor = (e) => (staged ? 1 - smooth(0.24, 0.34, e) : 1 - smooth(0.0, 0.14, e));
// Crank angle (mod 360) the engine turns toward as it comes apart.
export const STOP_ANGLE = 45;

export function buildTeardown(R) {
  const S2 = Math.SQRT1_2;
  const VT = R.VT;
  const entries = [];
  const add = (obj, segs) => {
    if (!obj) return;
    let vx = 0, vy = 0, vz = 0;
    for (const s of segs) { vx += s.v[0]; vy += s.v[1]; vz += s.v[2]; }
    entries.push({ obj, base: obj.position.clone(), segs, total: [vx, vy, vz] });
  };
  const seg = (a, b, x, y, z) => ({ a, b, v: [x, y, z] });

  const rails = seg(0.0, 0.08, 0, 560, 0);
  const intake = seg(0.07, 0.17, 0, 400, 0);
  add(R.root.getObjectByName('fuel_rails'), [rails]);
  add(R.root.getObjectByName('intake_manifold'), [intake]);
  R.intakeBolts.forEach((b, i) => { const s = i === 0 ? 1 : -1; add(b, [seg(0.03, 0.08, -s * S2 * 45, S2 * 45, 0), intake]); });

  for (const tag of ['L', 'R']) {
    const s = tag === 'L' ? 1 : -1;
    add(R.coils[tag], [seg(0.14, 0.24, 0, 640, 0)]);
    const cover = seg(0.22, 0.32, 0, 520, 0);
    add(R.coverBolts[tag], [seg(0.2, 0.23, 0, 40, 0), cover]);
    add(R.covers[tag], [cover]);
    add(R['rockers' + tag], [seg(0.34, 0.42, 60, 340, 0)]);
    add(R['pushrods' + tag], [seg(0.4, 0.5, VT.p.b * 470, VT.p.a * 470, 0)]);
    const out = seg(0.46, 0.56, s * S2 * 240, -S2 * 240, 0);
    add(R.headerBolts[tag], [seg(0.44, 0.47, s * S2 * 30, -S2 * 30, 0), out]);
    add(R.headers[tag], [out]);
    const head = seg(0.55, 0.65, 0, 220, 0);
    add(R['headBolts' + tag], [seg(0.52, 0.56, 0, 90, 0), head]);
    add(R.heads[tag], [head]);
    // What the head carries comes apart as it lifts: plugs unscrew along their own axis,
    // springs with their retainers lift off the stems, the valves drop a little out of
    // their guides (no further: the pistons park just below). The gasket is left
    // floating over the deck, where the pistons later pass through its bores.
    add(R.plugs[tag], [seg(0.57, 0.63, -0.94 * 70, -0.34 * 70, 0), head]);
    add(R.valveSets[tag].springs, [seg(0.59, 0.65, VT.w.b * 45, VT.w.a * 45, 0), head]);
    add(R.valveSets[tag].valves, [seg(0.59, 0.65, -VT.w.b * 25, -VT.w.a * 25, 0), head]);
    add(R.headGaskets[tag], [seg(0.57, 0.65, 0, 30, 0)]);
    // Lifters come straight up their bores (parallel to the bank, beside the barrels)
    // once the head is gone; they park below where the head is parked.
    add(R['lifters' + tag], [seg(0.65, 0.71, VT.d.b * 165, VT.d.a * 165, 0)]);
  }
  add(R.belt.mesh, [seg(0.26, 0.32, 0, 0, 380)]);
  add(R.accessories, [seg(0.3, 0.38, 0, 0, 300), seg(0.38, 0.42, 0, 150, 0)]); // lifted clear of the cam's exit line
  // The balancer steps down and the timing set sideways after coming off the snout, which keeps
  // the cam's exit path along its own axis free.
  add(R.balancer, [seg(0.66, 0.71, 0, 0, 230), seg(0.71, 0.75, 0, -200, 0)]);
  add(R.flexplate, [seg(0.66, 0.72, 0, 0, -200)]);
  add(R.rearCover, [seg(0.76, 0.8, 0, 0, -110)]);
  const fc = [seg(0.72, 0.77, 0, 0, 120), seg(0.77, 0.8, 0, -250, 0)];
  add(R.frontCoverBolts, [seg(0.7, 0.73, 0, 0, 30), ...fc]);
  add(R.root.getObjectByName('front_cover'), fc);
  // The oil pump sits in front of the crank sprocket, so it comes off the snout before
  // the timing set, and its pickup hangs where the rod caps come down, so it has to be
  // gone before they move: forward once the pan has dropped clear of the pickup, then
  // straight down behind the parked front cover.
  add(R.oilPump, [seg(0.775, 0.8, 0, 0, 80), seg(0.8, 0.83, 0, -260, 0)]);
  add(R.root.getObjectByName('timing_set'), [seg(0.83, 0.86, 0, 0, 90), seg(0.86, 0.88, 260, 0, 0)]);
  // The pan (with its filter hanging under it) drops clear of the rail, then slides out
  // to the rear so the caps and crank have room to come down. It is down before the
  // oil pump moves, because the pickup reaches into its sump.
  const pan = [seg(0.74, 0.775, 0, -150, 0), seg(0.78, 0.87, 0, 0, -560)];
  add(R.panBolts, [seg(0.72, 0.75, 0, -25, 0), ...pan]);
  add(R.pan, pan);
  // Pistons with rods go out the top of the bores (after the caps are off, see animate.js).
  for (const c of R.cyls) add(R.cylCarriers[c.n], [seg(ROD_STAGED.up[0], ROD_STAGED.up[1], c.s * S2 * 120, S2 * 120, 0)]);
  for (const { cap, bolts } of R.mainCaps) {
    const cs = seg(0.9, 0.95, 0, -230, 0);
    add(bolts, [seg(0.88, 0.91, 0, -30, 0), cs]);
    add(cap, [cs]);
  }
  add(R.crank, [seg(0.94, 1.0, 0, -140, 0)]);
  // Camshaft slides out the front through its bearings once lifters and timing set are off.
  add(R.cam, [seg(0.92, 1.0, 0, 0, 560)]);

  function apply(e) {
    if (staged) {
      for (const en of entries) {
        let x = en.base.x, y = en.base.y, z = en.base.z;
        for (const s of en.segs) {
          const k = smooth(s.a, s.b, e);
          x += s.v[0] * k; y += s.v[1] * k; z += s.v[2] * k;
        }
        en.obj.position.set(x, y, z);
      }
      return;
    }
    // One movement: every part shares the same normalized progress e along its full vector.
    for (const en of entries) {
      en.obj.position.set(
        en.base.x + en.total[0] * e,
        en.base.y + en.total[1] * e,
        en.base.z + en.total[2] * e,
      );
    }
  }
  function stageAt(e) {
    let cur = STAGES[0].label;
    for (const s of STAGES) if (e >= s.at) cur = s.label;
    return e <= 0.001 ? 'Assembled' : cur;
  }
  return { apply, entries, stageAt };
}
