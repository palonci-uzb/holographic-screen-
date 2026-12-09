// Cast and moulded parts, modelled as distance fields (see sdf.js) and meshed at load.
// Every outside dimension that another part bolts to (deck, faces, bolt positions) is the
// same as in the primitive build; only the form between those datums is sculpted.
// Frames: engine frame (x driver side, y up, z front) or a bank frame (b across the
// bank toward the valley, a along the bore, z), as noted per part.
import * as THREE from 'three';
import { xf } from './sdf.js';
import { Solid, box, cyl, cone, taper, sphere, extrude, fillet, mirrorX, sweep, plane, inBank, inset, meshSolid, splitGeo } from './sdf.js';

const S2 = Math.SQRT1_2;

// Meshing is the slow part of start-up (about 5 s). check/bake.mjs runs it once in node
// and writes the results to cache/; the page hands them back here (see castcache.js).
// Keys are the part name plus its call number, and the build order is fixed, so the
// same call always gets the same key. No cache, or a stale one, just means meshing live.
let CACHE = null, SINK = null;
const seq = {};
export const setCastCache = (c) => { CACHE = c; };
export const setCastSink = (s) => { SINK = s; };
function baked(name, make) {
  const key = name + '#' + (seq[name] = (seq[name] || 0) + 1);
  if (CACHE && CACHE[key]) return CACHE[key];
  const g = make();
  if (SINK) SINK[key] = g;
  return g;
}
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const P = (s, b, a) => [s * S2 * (a - b), S2 * (a + b)]; // bank (b, a) to engine (x, y)

// Bolt boss: a cylinder that blends into the wall by k, with a machined spot face on top.
function boss(S, a, b, r, k = 6) {
  S.add(cyl(a, b, r, 1), k);
  const l = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), u = [(b[0] - a[0]) / l, (b[1] - a[1]) / l, (b[2] - a[2]) / l];
  S.mark(cyl([b[0] - u[0] * 0.3, b[1] - u[1] * 0.3, b[2] - u[2] * 0.3], [b[0] + u[0] * 0.3, b[1] + u[1] * 0.3, b[2] + u[2] * 0.3], r - 2));
}
const spline = (pts, n) => new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)), false, 'centripetal').getSpacedPoints(n).map((v) => v.toArray());

// ---------------- Block (engine frame) ----------------
export function castBlock(D, cyls, zF, zR) {
  const S = D.boreSpacing, B = new Solid();
  const sect = fillet([[0, -95], [130, -95], [136, -88], [136, 5], [130, 25.5], [74, 172], [-74, 172], [-130, 25.5], [-136, 5], [-136, -88], [-130, -95]], 9, 3);
  B.add(extrude(sect, 'z', zR, zF, 0));
  for (const s of [1, -1]) {
    // bank casting around the separate machined barrel insert (which carries the true bore)
    B.add(inBank(s, box(-80, 74, 96, D.deck - 2, zR, zF, 5)), 10);
    // rail under the deck and the water-jacket swell along the outer wall
    B.add(inBank(s, box(-87, -76, D.deck - 24, D.deck - 5, zR + 14, zF - 14, 5)), 7);
    B.add(inBank(s, box(-85, -76, 128, 190, zR + 40, zF - 40, 8)), 14);
    // W webbing from under the jacket down to the skirt, one leg to each bulkhead
    for (let j = 0; j < 5; j++) {
      const z = (2 - j) * S, top = P(s, -82, 150);
      for (const dz of [-S / 2, S / 2]) {
        if (Math.abs(z + dz) > 2 * S) continue;
        B.add(cone([top[0], top[1], z + dz], [s * 137, -40, z], 6, 8), 9);
      }
      B.add(cone([s * 136, -30, z], [s * 136, -90, z], 9, 11), 8); // bulkhead rib on the skirt
      boss(B, [s * 130, -55, z], [s * 144.6, -55, z], 13, 7); // cross-bolt boss
    }
    for (const z of [-S * 1.5, S * 0.5]) boss(B, [s * 126, 12, z], [s * 141.6, 12, z], 14, 8); // drain plug bosses
    // side bosses on the bank wall (knock sensor and bracket bosses on the real block)
    for (const z of [S + 20, 0, -S - 20]) { const a = P(s, -78, 150), b = P(s, -87.5, 150); boss(B, [a[0], a[1], z], [b[0], b[1], z], 12, 7); }
    // motor mount pads the stand bolts to
    for (const z of [-130, 130]) {
      B.add(box(s > 0 ? 128 : -146, s > 0 ? 146 : -128, -74, 14, z - 36, z + 36, 6), 10);
      B.mark(plane([s, 0, 0], 146));
    }
    // front corner bosses outside the timing cover
    for (const [x, y] of [[148, 64], [187, 110], [117, 187], [126, -60]]) B.add(cyl([s * x, y, zF - 14], [s * x, y, zF + 6.6], 12.5, 1), 7);
  }
  B.add(box(-141, 141, -98, -82, zR + 1, zF - 1, 4), 6); // pan rail
  // bellhousing flange: outline, stiffening webs back into the case, bolt bosses
  const fl = mirrorX([[0, -118], [118, -110], [192, -62], [226, 22], [236, 112], [214, 150], [150, 200], [60, 196], [0, 190]]);
  B.add(extrude(fillet(fl, 22, 4), 'z', zR - 16, zR + 6, 3), 9);
  for (const [x, y] of [[150, -88], [214, -10], [228, 80], [168, 186]]) for (const s of [1, -1]) {
    B.add(cyl([s * x, y, zR - 16], [s * x, y, zR + 14], 15, 2), 9);
    B.add(cone([s * x, y, zR - 4], [s * x * 0.62, y * 0.62 + 10, zR + 62], 8, 5), 10);
  }
  // machined faces: pan rail, front, rear
  B.clip(plane([0, -1, 0], 95)).mark(plane([0, -1, 0], 95));
  B.clip(plane([0, 0, 1], zF + 7)).clip(plane([0, 0, -1], -(zR - 16)));
  B.mark(plane([0, 0, 1], zF)).mark(plane([0, 0, 1], zF + 7)).mark(plane([0, 0, -1], -(zR - 16)));
  // the front face proper is machined flat at zF, the corner bosses stand proud of it
  // crankcase: one bay per crank throw between the main bulkheads, open to the pan
  for (let k = 0; k < 4; k++) {
    const pz = (1.5 - k) * S;
    B.cut(cyl([0, 0, pz - 43], [0, 0, pz + 43], 96, 6), 5);
    B.cut(box(-113, 113, -120, -8, pz - 43, pz + 43, 8), 5);
  }
  B.cut(box(-76, 76, -120, -2, zR + 4, zF - 4, 1)); // main cap register
  B.cut(box(-92, 92, -140, -36, zR - 30, zR + 4, 6), 4); // the flange is open under the crank, as on the real block
  B.cut(cyl([0, 0, zR - 30], [0, 0, zF - 10], 34.2)); // main bearing bore, open at the rear seal
  B.cut(box(-11, 11, -91, -69, zF - 8, zF + 8, 4), 1); // passage in the front wall for the oil pickup tube
  B.cut(cyl([0, D.camToCrank, zR + 12], [0, D.camToCrank, zF + 20], D.camBore / 2 + 0.5)); // cam tunnel
  for (const c of cyls) { // bores continue down into the crankcase
    const u = [c.s * S2, S2];
    B.cut(cyl([u[0] * 30, u[1] * 30, c.z], [u[0] * (D.deck + 5), u[1] * (D.deck + 5), c.z], D.bore / 2 + 2.2));
  }
  // lifter bores so the lifters and pushrods have real holes to leave through
  for (const c of cyls) for (const dz of [-25, 25]) {
    const a = P(c.s, 88.26, 60), b = P(c.s, 88.26, 190);
    B.cut(cyl([a[0], a[1], c.z + dz], [b[0], b[1], c.z + dz], D.lifterDia / 2 + 0.6));
  }
  return baked('block', () => meshSolid(B, 3.8));
}

// ---------------- Cylinder head (bank frame) ----------------
export function castHead(D, VT, zs, zMin, zMax) {
  const H = new Solid(), deck = D.deck + 1.5, T = VT.railTop, seat = VT.springSeatA;
  const prof = fillet([[-98, deck - 2], [86, deck - 2], [86, 328], [82, T + 2], [-106, T + 2], [-107, 326], [-107, 264]], 7, 3);
  H.add(extrude(prof, 'z', zMin, zMax, 5));
  for (const z of zs) {
    // exhaust port pad, machined to the flange face, and the plug boss beside it
    H.add(box(-116, -100, 259, 321, z - 31, z + 31, 9), 8);
    H.add(cone([-96, 257, z], [-119.5, 248.5, z], 16, 12.5), 8);
  }
  for (let i = 0; i < 3; i++) {
    const z = (zs[i] + zs[i + 1]) / 2;
    H.add(cone([-106, 242, z], [-107, 334, z], 5.5, 5.5), 6); // rib between ports
    H.cut(sphere([-116, 246, z], 17), 7); // cast relief pocket under the rib
  }
  H.add(box(-110.5, -102, 327, T, zMin + 8, zMax - 8, 4), 6); // rail under the cover flange
  // end faces: accessory bosses stand proud with a machined spot face, core plug recess
  for (const [zf, dz] of [[zMax, 1], [zMin, -1]]) {
    for (const [b, a] of [[-92, 258], [-92, 322], [44, 262], [-20, 334], [62, 322]]) boss(H, [b, a, zf - dz * 8], [b, a, zf + dz * 10.6], 13, 8);
    H.add(cyl([-34, 290, zf - dz * 6], [-34, 290, zf + dz * 3], 27, 2), 9);
    H.cut(cyl([-34, 290, zf + dz * 0.4], [-34, 290, zf + dz * 8], 21.4));
    // webs tying the bosses together across the end face
    H.add(cone([-92, 258, zf + dz * 1], [-34, 290, zf + dz * 1], 5, 5), 6);
    H.add(cone([44, 262, zf + dz * 1], [-34, 290, zf + dz * 1], 5, 5), 6);
    H.add(cone([62, 322, zf + dz * 1], [-20, 334, zf + dz * 1], 5, 5), 6);
  }
  // rocker box, then the pedestals inside it
  H.cut(box(-100, 74, seat, T + 20, zMin + 10, zMax - 10, 6));
  for (const z of zs) H.add(box(VT.pivot.b - 10, VT.pivot.b + 10, seat - 4, VT.pivot.a - 9, z - 34, z + 34, 3), 3);
  // port roofs: the ports run under the rocker box floor, which swells over each of them
  for (const z of zs) { H.add(box(52, 76, 278, 318, z - 21, z + 21, 5), 5); H.add(box(-101, -82, 286, 311, z - 20, z + 20, 5), 5); }
  // machined faces: deck, exhaust flange, intake flange, cover rail
  H.clip(plane([0, -1, 0], -deck)).clip(plane([-1, 0, 0], 112)).clip(plane([1, 0, 0], 86)).clip(plane([0, 1, 0], T));
  H.mark(plane([0, -1, 0], -deck)).mark(plane([-1, 0, 0], 112)).mark(plane([1, 0, 0], 86)).mark(plane([0, 1, 0], T));
  // Underside and ports. The chamber roof lies on the valve face plane (square to the
  // stems), each valve has a throat bored up from its seat, and both ports are real
  // tunnels from their flange face toward the throat. Exhaust valves alternate front and
  // rear along the bank (see valveZ in parts-core).
  const F = VT.face, w = VT.w, on = (t, z) => [F.b + w.b * t, F.a + w.a * t, z];
  zs.forEach((z, i) => {
    const dz = i % 2 === 0 ? 25 : -25;
    H.cut(cyl(on(-14, z), on(0.6, z), 48, 5), 1);
    H.cut(cyl(on(-4, z - dz), on(17, z - dz), 24), 1.5);
    H.cut(cyl(on(-4, z + dz), on(17, z + dz), 17), 1.5);
    H.cut(cone([-122, 290, z], [-34, 261, z + dz * 0.8], 15, 14), 2);
    H.cut(sweep([[96, 300, z], [72, 291, z], [48, 272, z - dz * 0.4], [26, 258, z - dz * 0.8]], (t) => [13, 20 - 7 * t, 6]), 2);
  });
  return baked('head', () => meshSolid(H, 2.7));
}

// ---------------- Valve cover (bank frame) ----------------
// s picks the bank-specific fittings: oil fill neck on the passenger cover, PCV stub on the driver cover.
export function castCover(VT, s, zMin, zMax, boltZ) {
  const C = new Solid(), T = VT.railTop;
  const pts = [[-107, -2], [81, -2], [81, 18], [69, 37], [50, 46], [-78, 46], [-103, 39], [-108, 22]];
  const prof = fillet(pts.map(([b, a]) => [b, T + a]), 13, 5);
  C.add(extrude(prof, 'z', zMin + 2, zMax - 2, 15));
  C.add(box(-112, 86, T - 2, T + 7, zMin - 2, zMax + 2, 3.5), 6); // flange foot
  C.add(box(-110, 84, T + 6, T + 11.5, zMin, zMax, 2.7), 4); // raised perimeter rail
  for (const z of boltZ) C.add(cyl([-12, T + 30, z], [-12, T + 51.3, z], 12.5, 2), 9); // bolt bosses grow out of the crown
  // corner hold-down ears on the flange
  for (const z of [zMin + 16, zMax - 16]) for (const b of [-104, 78]) C.add(cyl([b, T, z], [b, T + 13, z], 9.5, 2), 6);
  if (s < 0) C.add(cyl([30, T + 36, zMax - 60], [30, T + 65, zMax - 60], 27, 3), 10);
  else C.add(cone([36, T + 40, zMin + 50], [36, T + 64, zMin + 50], 11, 9), 7);
  // Hollow it: the same profile drawn deeper (so the cavity opens through the gasket
  // face) and moved in by the wall thickness. What is left is a thin die-cast shell.
  const deep = fillet(pts.map(([b, a]) => [b, T + (a < 0 ? -40 : a)]), 13, 5);
  C.cut(inset(extrude(deep, 'z', zMin + 2, zMax - 2, 15), 5), 2);
  // inside: a tube down from each bolt boss to the head, and cross ribs under the crown
  for (const z of boltZ) C.add(cyl([-12, T + 2, z], [-12, T + 44, z], 8.5, 1), 5);
  for (let i = 0; i < boltZ.length - 1; i++) { const z = (boltZ[i] + boltZ[i + 1]) / 2; C.add(box(-80, 44, T + 31, T + 43, z - 2.4, z + 2.4, 1.5), 4); }
  for (const z of boltZ) C.cut(cyl([-12, T - 6, z], [-12, T + 30, z], 3.8));
  C.clip(plane([0, -1, 0], -T)).mark(plane([0, -1, 0], -T));
  return baked('cover', () => meshSolid(C, 3));
}

// ---------------- Intake manifold (engine frame) ----------------
// Each runner is a wide, flat hump: it rises steeply off the port wall, rolls over a
// shoulder and sweeps low across to the centre spine, where it dives into the plenum.
// The two banks are staggered, so the humps shingle along the spine. A shell under the
// humps keeps the valleys between them shallow, so the body reads as one moulding.
// Centre line and section of one intake runner, shared with the parting-line bead.
export const runnerPath = (c) => spline([[c.s * 156, 266, c.z], [c.s * 146, 291, c.z], [c.s * 134, 322, c.z], [c.s * 113, 359, c.z], [c.s * 74, 386, c.z], [c.s * 30, 398, c.z], [-c.s * 12, 396, c.z], [-c.s * 44, 380, c.z]], 64);
// half width, half thickness, corner radius along the run: narrow and deep at the port,
// widest over the shoulder, thinning toward the spine
export const runnerSection = (t) => [30 + 17 * sstep(0.0, 0.32, t) - 4 * sstep(0.6, 1, t), 19 - 2 * sstep(0.1, 0.5, t) - 4 * sstep(0.6, 1, t), 17.5 - 5 * sstep(0.5, 1, t)];
export function castIntake(D, cyls) {
  const S = D.boreSpacing, I = new Solid();
  I.add(box(-72, 72, 262, 380, -228, 210, 32));
  const arch = [[150, 268], [140, 292], [126, 322], [104, 352], [66, 376], [22, 386], [0, 387]];
  const shell = fillet(mirrorX([[0, 262], [120, 262], ...arch].reverse()), 10, 3);
  I.add(extrude(shell, 'z', -222, 204, 30), 12);
  for (const c of cyls) {
    const s = c.s;
    I.add(sweep(runnerPath(c), runnerSection), 7);
  }
  for (const s of [1, -1]) {
    const zc = cyls.filter((c) => c.s === s).map((c) => c.z);
    // injector bosses on each hump shoulder, gusset webs in the valleys, rail stand-offs
    for (const z of zc) { const a = P(s, 113, 322), b = P(s, 120, 334); I.add(cyl([a[0], a[1], z], [b[0], b[1], z], 11.5, 2), 4); }
    for (let i = 0; i < 3; i++) I.add(inBank(s, box(90, 116, 296, 356, (zc[i] + zc[i + 1]) / 2 - 3.6, (zc[i] + zc[i + 1]) / 2 + 3.6, 2.5)), 5);
    const r = P(s, 134, 376);
    for (const z of [180, -10, -190]) I.add(cone([r[0] - s * 26, r[1] - 30, z], [r[0], r[1] - 12, z], 9, 7.5), 6);
  }
  // lifting lugs moulded into the spine, each with a cross hole
  for (const z of [150 - S * 0.5, 150 - S * 2.5]) { I.add(box(-4.5, 4.5, 398, 428, z - 13, z + 13, 4), 5); I.cut(cyl([-10, 417, z], [10, 417, z], 5)); }
  // spine: a low rib tying the hump ends together, with moulded bosses along it
  I.add(box(-9, 9, 384, 408, -204, 186, 7), 9);
  for (let i = 0; i < 4; i++) I.add(cyl([0, 398, 150 - i * S], [0, 414, 150 - i * S], 9, 2), 6);
  for (const s of [1, -1]) {
    const zc = cyls.filter((c) => c.s === s).map((c) => c.z);
    I.add(inBank(s, box(87.5, 101, 264, 340, zc[3] - 46, zc[0] + 46, 5)), 9); // port flange rail
    for (const z of [...zc.map((v) => v + S / 2), zc[3] - S / 2]) boss(I, [...P(s, 86, 336), z], [...P(s, 96.8, 336), z], 11, 6);
    I.clip(plane([s * S2, -S2, 0], -86.6)); // sealing face on the head, b >= 86.6
  }
  // throttle body snout with a four-ear flange, vacuum boss block under it
  I.add(cone([0, 340, 150], [0, 340, 231], 62, 58), 18);
  I.add(cyl([0, 340, 221], [0, 340, 232], 61, 2), 6);
  for (const [x, y] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) I.add(cyl([x * 44, 340 + y * 44, 216], [x * 44, 340 + y * 44, 232], 10, 2), 7);
  I.add(box(-58, 58, 284, 310, 186, 213, 6), 9);
  I.add(box(-26, 26, 338, 366, -236, -222, 5), 8); // MAP sensor pad on the rear wall
  I.add(box(-80, 80, 327, 334, -232, 214, 3), 5); // weld seam lip where the shells join
  I.clip(plane([0, 0, 1], 232)).mark(plane([0, 0, 1], 232));
  I.cut(cyl([0, 340, 150], [0, 340, 240], D.throttleDia / 2 - 1)); // throttle bore
  I.cut(box(-50, 50, 292, 372, 30, 168, 22), 10); // the plenum the bore opens into
  // Each runner is open at its port and stays a tunnel until it has turned out of sight.
  for (const c of cyls) I.cut(sweep(runnerPath(c).slice(0, 19), (t) => { const [hw, hh, r] = runnerSection(t * 18 / 64); return [hw - 5, hh - 5, Math.max(4, r - 4)]; }), 2);
  return baked('intake', () => meshSolid(I, 3.2, { normalEps: 2.5 }));
}

// ---------------- Front (timing) cover (engine frame) ----------------
export const FRONT_COVER_BOLTS = [[96, -80], [108, -20], [106, 60], [92, 140], [64, 210], [0, 226]].flatMap(([x, y]) => (x ? [[x, y], [-x, y]] : [[x, y]]));
export function castFrontCover(zF) {
  const F = new Solid();
  const half = [[0, -96], [100, -96], [114, -60], [112, 10], [100, 80], [96, 150], [78, 205], [40, 232], [0, 236]];
  const out = fillet(mirrorX(half), 16, 4);
  F.add(extrude(out, 'z', zF + 1.5, zF + 24, 8));
  F.add(extrude(out.map(([x, y]) => [x * 0.78, y * 0.78 + 14]), 'z', zF + 8, zF + 37, 11), 12); // domed centre over the chain
  F.add(taper([0, 0, zF + 14], [0, 0, zF + 46], 52, 44, 2), 12); // crank seal housing
  for (const [x, y] of FRONT_COVER_BOLTS) {
    const l = Math.hypot(x, y - 60);
    F.add(cone([x, y, zF + 29], [x - (x / l) * 46, y - ((y - 60) / l) * 46, zF + 34], 6, 6.5), 8); // rib into the dome
  }
  F.add(cyl([56, 168, zF + 18], [56, 168, zF + 43], 17, 3), 9); // cam sensor boss
  F.add(box(-22, 22, -92, -44, zF + 8, zF + 33, 9), 8); // swell over the oil pump inlet
  // Hollow behind: the flange and the dome each moved in by their wall thickness. The
  // chain, the sprockets and the oil pump live in this space.
  F.cut(inset(extrude(out, 'z', zF - 20, zF + 24, 8), 7), 3);
  F.cut(inset(extrude(out.map(([x, y]) => [x * 0.78, y * 0.78 + 14]), 'z', zF - 20, zF + 37, 11), 5), 3);
  F.cut(box(-15, 15, -87, -40, zF - 5, zF + 28.5, 6), 3); // room for the pump inlet and the pickup tube
  // bolt bosses after the cut, so inside they stand as columns against the wall
  for (const [x, y] of FRONT_COVER_BOLTS) boss(F, [x, y, zF + 2], [x, y, zF + 37.6], 10.5, 7);
  F.cut(cyl([0, 0, zF - 5], [0, 0, zF + 60], 31));
  F.clip(plane([0, 0, -1], -(zF + 1.5))).mark(plane([0, 0, -1], -(zF + 1.5))).mark(cyl([0, 0, zF + 45.7], [0, 0, zF + 46.3], 44));
  // Four sectors around the seal bore. The cover is one field, but as one mesh its bounds
  // would swallow the crank snout it slides off, and the clearance check works on bounds.
  return baked('front_cover', () => splitGeo(meshSolid(F, 2.6), (x, y) => (Math.abs(x) > Math.abs(y) ? (x > 0 ? 0 : 2) : y > 0 ? 1 : 3), 4));
}

// ---------------- Water pump (engine frame) ----------------
export const PUMP_BOLTS = [[-60, 196], [60, 196], [-50, 262], [50, 262]];
export const PUMP_FOOT_BOLTS = [[98, 244], [138, 280], [-98, 244], [-138, 280]];
export function castWaterPump() {
  const W = new Solid(), c = [0, 222];
  W.add(cyl([c[0], c[1], 289], [c[0], c[1], 319], 50, 7)); // impeller drum
  // volute: a scroll that grows around the impeller toward the outlets
  for (let i = 0; i < 28; i++) { // short steps, or the scroll shows as a row of knuckles
    const a0 = (i / 28) * Math.PI * 1.7 - 0.6, a1 = ((i + 1) / 28) * Math.PI * 1.7 - 0.6, r0 = 8 + i * 0.35, r1 = 8 + (i + 1) * 0.35;
    W.add(cone([c[0] + 48 * Math.cos(a0), c[1] + 48 * Math.sin(a0), 301], [c[0] + 48 * Math.cos(a1), c[1] + 48 * Math.sin(a1), 301], r0, r1), 5);
  }
  W.add(taper([c[0], c[1], 312], [c[0], c[1], 344], 31, 21, 2), 6); // bearing nose toward the pulley
  for (let i = 0; i < 6; i++) { // ribs from the nose out over the drum face
    const a = i * Math.PI / 3 + 0.5;
    W.add(cone([c[0] + 26 * Math.cos(a), c[1] + 26 * Math.sin(a), 322], [c[0] + 46 * Math.cos(a), c[1] + 46 * Math.sin(a), 315], 3.6, 3), 3);
  }
  for (const s of [1, -1]) { // outlet arm to each head, ending in a flat bolted foot
    W.add(sweep([[s * 36, 228, 303], [s * 70, 244, 292], [s * 100, 256, 274], [s * 118, 262, 262]], () => [14, 17, 8]), 6);
    W.add(box(s * 118 - 30, s * 118 + 30, 236, 288, 250, 261, 4), 4);
    W.mark(plane([0, 0, -1], -250));
  }
  for (const [x, y] of PUMP_FOOT_BOLTS) boss(W, [x, y, 252], [x, y, 262.6], 8, 3);
  W.add(cone([-34, 206, 302], [-74, 178, 300], 23, 22), 8); // inlet neck down to the thermostat
  W.add(cyl([-74, 180, 300], [-74, 152, 300], 22, 2), 5);
  W.add(cyl([-74, 157, 300], [-74, 150, 300], 31, 2), 4);
  for (const x of [-104, -44]) W.add(cyl([x, 158, 300], [x, 150, 300], 9, 1.5), 4);
  for (const [x, y] of PUMP_BOLTS) {
    boss(W, [x, y, 292], [x, y, 337.6], 9.5, 5);
    W.add(cone([x, y, 300], [c[0] + (x - c[0]) * 0.5, c[1] + (y - c[1]) * 0.5, 304], 5, 6), 5);
  }
  // back: the impeller chamber is open toward the block, and each foot has its port
  W.cut(cyl([c[0], c[1], 280], [c[0], c[1], 303], 39, 3), 1);
  for (const s of [1, -1]) W.cut(cyl([s * 118, 262, 244], [s * 118, 262, 264], 12, 1), 1);
  W.clip(plane([0, 0, -1], -250)).clip(plane([0, -1, 0], -150)).mark(plane([0, -1, 0], -150)).mark(plane([0, 0, -1], -289));
  return baked('water_pump', () => meshSolid(W, 2.4));
}

// ---------------- Oil pan (engine frame) ----------------
export const PAN_BAFFLE_BOLTS = [[91, 35], [-91, 35], [91, -211], [-91, -211]]; // (x, z)
export function castPan(zF, zR, boltZ) {
  const O = new Solid();
  O.add(box(-128, 128, -174, -92, zR + 10, zF - 10, 26));
  O.add(box(-106, 106, -236, -150, -226, 50, 30), 24);
  O.add(box(-140, 140, -103.5, -92, zR + 1, zF - 1, 3), 5);
  // bolt bosses under the rail; the bolt heads seat on their spot faces from below
  for (const z of boltZ) for (const sx of [1, -1]) boss(O, [sx * 134, -103, z], [sx * 134, -109.3, z], 9.5, 6);
  for (let i = 0; i < 6; i++) { // side ribs from the flange down into the wall
    const z = zF - 62 - i * (2 * zF - 124) / 5;
    for (const sx of [1, -1]) O.add(cone([sx * 132, -108, z], [sx * 117, -170, z], 5.5, 5), 6);
  }
  for (let i = 0; i < 5; i++) O.add(box(-111, 111, -230, -156, -193 + i * 55, -184 + i * 55, 4), 6); // sump ribs
  O.add(cyl([-96, -150, 180], [-96, -183.6, 180], 42, 3), 12); // filter mount
  O.add(cyl([0, -220, -80], [0, -237.6, -80], 17, 2), 9); // drain boss
  O.add(cyl([112, -140, -120], [139.6, -140, -120], 14, 2), 7); // level sensor boss
  // Hollow, open at the rail: a tray with a deep sump at the rear. Walls are 6.5 mm.
  O.cut(box(-121.5, 121.5, -167.5, -60, zR + 16.5, zF - 16.5, 20));
  O.cut(box(-99.5, 99.5, -229.5, -130, -219.5, 43.5, 24), 14);
  // inside: stiffening ribs across the shallow floor, seats for the sump baffle
  for (const z of [88, 138, 188]) O.add(box(-119, 119, -169, -159, z - 2.6, z + 2.6, 2), 5);
  for (const [x, z] of PAN_BAFFLE_BOLTS) boss(O, [x, -170, z], [x, -150, z], 8.5, 5);
  for (const z of boltZ) for (const sx of [1, -1]) O.cut(cyl([sx * 134, -104, z], [sx * 134, -90, z], 4.3)); // bolt holes through the rail
  O.clip(plane([0, 1, 0], -96.5)).mark(plane([0, 1, 0], -96.5)).mark(cyl([-96, -183.9, 180], [-96, -183.3, 180], 40));
  return baked('pan', () => meshSolid(O, 3.6));
}

// ---------------- Rear cover (engine frame) ----------------
export const REAR_COVER_BOLTS = [[70, -76], [80, 0], [66, 70], [0, 86], [0, -88]].flatMap(([x, y]) => (x ? [[x, y], [-x, y]] : [[x, y]]));
export function castRearCover(zR) {
  const C = new Solid();
  const out = fillet(mirrorX([[0, -98], [74, -96], [90, -70], [92, 20], [78, 76], [40, 96], [0, 98]]), 14, 4);
  C.add(extrude(out, 'z', zR - 26, zR - 17, 3));
  C.add(taper([0, 0, zR - 20], [0, 0, zR - 31], 67, 61, 2), 6); // seal housing
  for (const [x, y] of REAR_COVER_BOLTS) {
    boss(C, [x, y, zR - 18], [x, y, zR - 29.6], 9, 5);
    C.add(cone([x, y, zR - 25], [x * 0.72, y * 0.72, zR - 27], 4, 4), 5);
  }
  // Back (block side): a shallow pocket inside a sealing rail, ribs from the seal ring
  // out to the bolt pads. The plate is thin between them, as on the real die casting.
  C.cut(inset(extrude(out, 'z', zR - 29.5, zR + 5, 1), 8), 2);
  C.add(cyl([0, 0, zR - 24], [0, 0, zR - 17], 62, 1), 3);
  for (const [x, y] of REAR_COVER_BOLTS) {
    C.add(cyl([x, y, zR - 24], [x, y, zR - 17], 9.5, 1), 4);
    C.add(cone([x * 0.9, y * 0.9, zR - 20.5], [x * 0.55, y * 0.55, zR - 20.5], 2.6, 2.6), 3);
  }
  C.cut(cyl([0, 0, zR - 40], [0, 0, zR], 52));
  C.clip(plane([0, 0, 1], zR - 17)).mark(plane([0, 0, 1], zR - 17));
  return baked('rear_cover', () => meshSolid(C, 2.7));
}

// ---------------- Engine stand (engine frame) ----------------
// Welded tube frame: the small blend between members is the weld fillet.
export function castStand(floorY, RX) {
  const T = new Solid(), k = 5;
  for (const sx of [1, -1]) {
    T.add(box(sx * RX - 20, sx * RX + 20, floorY + 8, floorY + 48, -470, 470, 8)); // floor rail
    for (const z of [-120, 120]) {
      T.add(box(sx * RX - 18, sx * RX + 18, floorY + 40, -80, z - 18, z + 18, 6), k); // upright
      T.add(cone([sx * RX, floorY + 44, z * 3.3], [sx * RX, -150, z * 1.22], 13, 13), k); // raked brace
      // mount arm: plate on the block pad, gusset back to the saddle
      T.add(box(sx > 0 ? 146.4 : -RX - 20, sx > 0 ? RX + 20 : -146.4, -82, -36, z - 25, z + 25, 4), 3);
    }
    T.add(box(sx * RX - 20, sx * RX + 20, -94, -68, -162, 162, 7), k); // saddle rail
  }
  for (const z of [-470, 470]) T.add(cyl([-RX, floorY + 28, z], [RX, floorY + 28, z], 17), k); // cross tubes
  // eight pieces (per side: frame, front and rear mount arm; two cross tubes) so each has tight bounds
  return baked('stand', () => splitGeo(meshSolid(T, 5.5), (x, y, z) => (Math.abs(x) > 157.6 ? (x > 0 ? 0 : 3) : y < -300 ? (z > 0 ? 6 : 7) : (x > 0 ? 0 : 3) + (z > 0 ? 1 : 2)), 8));
}

// ---------------- Throttle body (local frame: bore along z, flange face at z = 0) ----------------
export function castThrottle(r0) {
  const T = new Solid();
  T.add(cyl([0, 0, 0], [0, 0, 50], r0 + 9, 2));
  T.add(cyl([0, 0, 43], [0, 0, 53], r0 + 14, 3), 4); // hose bead at the mouth
  T.add(box(-(r0 + 14), r0 + 14, -(r0 + 14), r0 + 14, 0, 9, 9), 5); // square mounting flange
  for (const [x, y] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) boss(T, [x * 44, y * 44, 2], [x * 44, y * 44, 13.6], 9.5, 5);
  // motor and gear housing cast onto the side, shaft bosses across the bore
  T.add(box(r0 + 2, r0 + 40, -46, 26, 6, 46, 10), 9);
  T.add(cyl([r0 - 4, -6, 26], [r0 + 44, -6, 26], 24, 5), 8);
  T.add(cyl([-(r0 + 20), 0, 26], [-(r0 - 4), 0, 26], 12, 3), 7);
  T.cut(cyl([0, 0, -5], [0, 0, 60], r0));
  T.clip(plane([0, 0, -1], 0)).mark(plane([0, 0, -1], 0)).mark(plane([0, 0, 1], 53));
  return baked('throttle', () => meshSolid(T, 2.2));
}

// ---------------- Small moulded and die-cast dress parts ----------------
// Coil pack body (local frame: x across the bank, y up from the bracket, z along the
// engine; the HV tower points to -x). Fins are separate thin plates, see parts-ext.
export function castCoil() {
  const C = new Solid();
  C.add(box(-19, 19, 1, 37, -20, 20, 6));
  C.add(box(-17, 17, 26, 41, -18, 18, 4), 3); // raised potting cap under the fins
  C.add(box(-13, 13, 1, 8, -31, 31, 3.5), 3); // mounting ears
  for (const z of [-26, 26]) C.add(cyl([0, 1, z], [0, 10, z], 7.5, 1), 2.5);
  C.add(cone([-17, 13, 0], [-29, 13, 0], 11.5, 9.5), 5); // HV tower
  C.add(box(-10, 10, 17, 37, 18, 33, 3), 2.5); // connector shroud
  C.cut(box(-7, 7, 20.5, 33.5, 24, 40, 1.5));
  C.clip(plane([-1, 0, 0], 31));
  return baked('coil', () => meshSolid(C, 1.9));
}

// Sealed connector plug (mates along -z at z = 0, wires leave at +z).
export function castPlug() {
  const P2 = new Solid();
  P2.add(box(-7, 7, -6.5, 6.5, -6, 12, 2.2));
  P2.add(box(-8.2, 8.2, -7.6, 7.6, 3, 7, 1.5), 1.5); // seal collar
  P2.add(box(-4.2, 4.2, 5.5, 9.5, -3, 9, 1.2), 1.2); // latch bridge
  P2.add(cyl([0, 0, 11], [0, 0, 18], 5.2, 1.5), 2); // wire seal
  for (const x of [-7.4, 7.4]) P2.add(box(x - 0.9, x + 0.9, -4, 4, -4, 2, 0.6), 0.8); // grip ribs
  return baked('plug', () => meshSolid(P2, 1.25));
}

// Fuel rail for one bank (engine frame): extruded body with cast-in injector cups,
// mounting ears and rounded end caps. cups: [[x, y, z, dirx, diry], ...]
export function castRail(rx, ry, z0, z1, cups, earZ) {
  const F = new Solid();
  F.add(box(rx - 9, rx + 9, ry - 8, ry + 8, z1, z0, 6));
  F.add(box(rx - 5, rx + 5, ry + 6, ry + 10.5, z1 + 14, z0 - 14, 2), 2.5); // top rib
  for (const [x, y, z, dx, dy] of cups) F.add(cyl([x + dx * 4, y + dy * 4, z], [x - dx * 11, y - dy * 11, z], 10.5, 2), 3.5);
  for (const z of earZ) { F.add(box(rx - 8, rx + 8, ry + 4, ry + 9.2, z - 11, z + 11, 3), 3); F.mark(cyl([rx, ry + 8.9, z], [rx, ry + 9.5, z], 8)); }
  F.add(cyl([rx, ry, z0 - 2], [rx, ry, z0 + 5], 8.5, 2), 2);
  return baked('rail', () => meshSolid(F, 1.9));
}

// Alternator case (engine frame): two die-cast shells with vent windows, mounting ears.
export function castAlternator(ax, ay) {
  const A = new Solid();
  A.add(cyl([ax, ay, 252], [ax, ay, 297], 62, 11));
  A.add(cyl([ax, ay, 301], [ax, ay, 333], 63, 9));
  A.add(taper([ax, ay, 326], [ax, ay, 341], 30, 21, 2), 6); // front bearing nose
  A.add(taper([ax, ay, 262], [ax, ay, 246], 40, 34, 2), 7); // rear bearing and rectifier dome
  for (const a of [0.4, 2.5, 4.6]) { // mounting ears with through bosses
    const c = Math.cos(a), sn = Math.sin(a);
    A.add(cone([ax + 48 * c, ay + 48 * sn, 296], [ax + 72 * c, ay + 72 * sn, 296], 16, 11), 9);
    A.add(cyl([ax + 72 * c, ay + 72 * sn, 264], [ax + 72 * c, ay + 72 * sn, 330], 10, 2), 6);
  }
  for (const a of [0.9, 3.0, 5.1]) A.add(cyl([ax + 52 * Math.cos(a), ay + 52 * Math.sin(a), 300], [ax + 52 * Math.cos(a), ay + 52 * Math.sin(a), 332.6], 6.5, 1), 4); // through-bolt lugs
  // vent windows: a ring of slots in each end face and around the front rim
  for (let i = 0; i < 14; i++) {
    const m = new THREE.Matrix4().makeTranslation(ax, ay, 0).multiply(new THREE.Matrix4().makeRotationZ((i / 14) * Math.PI * 2 + 0.1));
    A.cut(xf(box(35, 54, -4.2, 4.2, 324, 340, 3), m), 1.2);
    A.cut(xf(box(40, 56, -4.2, 4.2, 244, 259, 3), m), 1.2);
    A.cut(xf(box(54, 70, -5, 5, 306, 320, 3.5), m), 1.2);
  }
  A.cut(cyl([ax, ay, 240], [ax, ay, 350], 9.5));
  return baked('alternator', () => meshSolid(A, 2.3));
}

// Belt tensioner (engine frame): spring housing, cast arm to the pulley, base ears.
export function castTensioner() {
  const T = new Solid(), h = [-150, 50], p = [-176, 108];
  T.add(cyl([h[0], h[1], 298], [h[0], h[1], 331], 31, 7));
  T.add(cyl([h[0], h[1], 328], [h[0], h[1], 337], 19, 3), 5); // pivot cap
  for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4; T.add(cone([h[0] + 20 * Math.cos(a), h[1] + 20 * Math.sin(a), 331], [h[0] + 30 * Math.cos(a), h[1] + 30 * Math.sin(a), 322], 3, 3), 3); } // cap ribs
  T.add(sweep([[h[0], h[1], 326], [-158, 70, 331], [-168, 92, 333], [p[0], p[1], 333]], (t) => [5.5, 15 - 3 * t, 5]), 7); // arm, flat in z
  T.add(cyl([p[0], p[1], 326], [p[0], p[1], 338], 13, 2), 6); // pulley boss
  for (const [x, y] of [[-118, 30], [-170, 14]]) { T.add(cone([h[0], h[1], 302], [x, y, 302], 12, 9), 8); boss(T, [x, y, 296], [x, y, 309.6], 9, 5); }
  return baked('tensioner', () => meshSolid(T, 2.2));
}

// ---------------- Crankshaft webs (crank frame: axis along z, pin 1 up at phi = 0) ----------------
// The webs are one forging: fan shaped counterweights with rounded edges that run into
// the journals through a fillet. The journals themselves are turned cylinders drawn in
// parts-core, a hair larger than the stubs here, so only the fillets show.
export function castCrankWebs(D) {
  const S = D.boreSpacing, C = new Solid(), rm = D.mainJournal / 2 - 0.35, rp = D.rodJournal / 2 - 0.35, d = Math.PI / 180;
  for (let k = 0; k < 4; k++) {
    const phi = D.pinAngles[k], pz = (1.5 - k) * S;
    const pc = [D.crankRadius * Math.sin(phi * d), D.crankRadius * Math.cos(phi * d)];
    const pts = [];
    for (let a = phi + 112; a <= phi + 248; a += 8) pts.push([88 * Math.sin(a * d), 88 * Math.cos(a * d)]); // counterweight arc
    for (let a = phi + 290; a <= phi + 430; a += 10) pts.push([pc[0] + 38 * Math.sin(a * d), pc[1] + 38 * Math.cos(a * d)]); // cheek around the pin
    const web = fillet(pts, 9, 3);
    for (const side of [1, -1]) {
      const z0 = side > 0 ? pz + 22 : pz - 42, z1 = z0 + 20;
      C.add(extrude(web, 'z', z0, z1, 4.5));
      C.add(side > 0 ? cyl([0, 0, z1 - 6], [0, 0, z1 + 4.5], rm) : cyl([0, 0, z0 - 4.5], [0, 0, z0 + 6], rm), 6);
    }
    C.add(cyl([pc[0], pc[1], pz - 26], [pc[0], pc[1], pz + 26], rp), 6);
  }
  return baked('crank_webs', () => meshSolid(C, 3.6));
}

// ---------------- Oil pump (engine frame) ----------------
// Gerotor pump on the crank nose, behind the front cover: a flat round housing with an
// off-centre swell for the pressure side, four mounting ears and the pickup port below.
export const OIL_PUMP_BOLTS = [[58, 26], [-58, 26], [46, -34], [-46, -34]];
export function castOilPump(zF) {
  const O = new Solid(), z0 = zF + 21, z1 = zF + 30;
  O.add(cyl([0, 0, z0], [0, 0, z1], 49, 2));
  O.add(cyl([24, -22, z0], [24, -22, z1], 30, 2), 6);
  O.add(box(-13, 13, -72, -38, z0, z0 + 7.5, 3), 4); // pickup port, below the chain
  O.add(cone([-22, -34, z0 + 4.5], [-50, -6, z0 + 4.5], 7.5, 7.5), 4); // relief valve bore
  for (const [x, y] of OIL_PUMP_BOLTS) boss(O, [x, y, z0], [x, y, z0 + 5], 8.5, 5);
  O.cut(cyl([0, 0, z0 + 6.5], [0, 0, z1 + 5], 36, 1.5), 1); // cover plate recess on the front
  O.cut(cyl([0, 0, z0 - 5], [0, 0, z1 + 5], 23.5));
  O.clip(plane([0, 0, -1], -z0)).mark(plane([0, 0, -1], -z0));
  return baked('oil_pump', () => meshSolid(O, 1.9));
}
