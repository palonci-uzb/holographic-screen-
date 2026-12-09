// Core long block: block, crank, rods, pistons, cam, valvetrain, heads.
// Everything is built in millimetres in the engine frame (see kinematics.js).
// Bank parts live inside a "bank frame" group whose local x = b (across the bank,
// + toward the valley), y = a (along the bore from the crank centre), z = engine z.
import {
  THREE, DEG, mesh, group, rbox, rboxAt, cyl, lathe, roundRectShape, circlePath,
  extrude, boltGeo, instanced, mergeGeometries, bankToXY, arcSolid, plateXZ,
} from './geom.js';
import { cylinderLayout, camProfile, tappetLift } from './kinematics.js';
import { castBlock, castHead, castCrankWebs } from './cast.js';
import { castMark } from './materials.js';
import { tube } from './geom.js';

// Valvetrain layout in the bank (b, a) plane. Pushrod length, rocker ratio, cam
// position and valve angle come from the spec; cam base circle, lifter length and
// the rocker's pushrod-side arm are estimates (not published), flagged in the report.
// The lifter bores run parallel to the cylinder bank through the cam centre, so the
// lifters sit in the valley wall beside the barrels and can be pulled straight up
// their bores once the head is off. The pushrod runs from the lifter cup to the
// rocker at its own angle, as on a real pushrod engine.
export function valvetrainLayout(D) {
  const h = D.bankAngle / 2 * DEG;
  const cam = { b: D.camToCrank * Math.sin(h), a: D.camToCrank * Math.cos(h) };
  const baseR = 19, lifterLen = 60, armP = 22, armV = armP * D.rockerRatio, bQ = 30;
  const d = { b: 0, a: 1 }; // lifter bore axis
  const cup = { b: cam.b, a: cam.a + baseR + lifterLen }; // pushrod seat at zero lift
  const db = bQ - cup.b;
  const aQ = cup.a + Math.sqrt(D.pushrodLength * D.pushrodLength - db * db);
  const p = { b: db / D.pushrodLength, a: (aQ - cup.a) / D.pushrodLength }; // pushrod axis
  const pivot = { b: bQ - armP, a: aQ };
  const tip = { b: pivot.b - armV, a: aQ };
  const w = { b: -Math.sin(D.valveAngle * DEG), a: Math.cos(D.valveAngle * DEG) }; // stem axis
  const deck = D.deck;
  const faceA = deck + 9;
  const stemLen = (tip.a - faceA) / w.a;
  const face = { b: tip.b - w.b * stemLen, a: faceA };
  const springSeatA = deck + 65;
  return { cam, baseR, lifterLen, armP, armV, Q: { b: bQ, a: aQ }, d, p, cup, pivot, tip, w, stemLen, face, springSeatA,
    headTop: springSeatA, railTop: aQ - 2 };
}

// Lifter axis as a world angle (clockwise from up) for a bank, used to cut the lobes.
function lifterWorldAngle(s, VT) {
  const [x, y] = bankToXY(s, VT.cam.b + VT.d.b, VT.cam.a + VT.d.a);
  const [cx, cy] = bankToXY(s, VT.cam.b, VT.cam.a);
  return Math.atan2(x - cx, y - cy) / DEG;
}

export function bankFrame(name, s, half = 45) {
  const outer = group(name);
  outer.rotation.z = -s * half * DEG;
  const inner = group(name + '_frame');
  inner.scale.x = -s;
  outer.add(inner);
  return { outer, inner };
}

// Valve z positions per cylinder: exhaust / intake alternate in pairs along a bank.
export function valveZ(cylZ, orderInBank, kind) {
  const exFront = orderInBank % 2 === 0;
  const front = (kind === 'ex') === exFront;
  return cylZ + (front ? 25 : -25);
}

export function buildCore(D, M, R) {
  const S = D.boreSpacing;
  const zF = 2 * S + 28, zR = -zF;
  const cyls = cylinderLayout(D);
  const VT = valvetrainLayout(D);
  const P = camProfile(D);
  R.cyls = cyls; R.VT = VT; R.profile = P; R.zF = zF; R.zR = zR;
  const root = R.root;

  // ---------------- Block ----------------
  const block = group('block');
  root.add(block);
  {
    // One sculpted casting: crankcase, bank jackets, webbing, bosses, pan rail and the
    // bellhousing flange, hollowed into crank bays (see cast.js).
    block.add(mesh(castBlock(D, cyls, zF, zR), M.aluCast, 'block_crankcase'));
    // Valley cover: ribbed plate between the lifter rows, with its bolts.
    const vc = [rboxAt(-44, 44, 174, 181, zR + 26, zF - 26, 3), rboxAt(-36, 36, 180, 184, zR + 40, zF - 40, 2)];
    for (let i = 0; i < 7; i++) vc.push(rboxAt(-34, 34, 183, 187, -180 + i * 60 - 3, -180 + i * 60 + 3, 1.5));
    const vb = [];
    for (let i = 0; i < 5; i++) for (const x of [-38, 38]) { const z = zR + 44 + i * (zF - zR - 88) / 4; vc.push(cyl(8, 3, 'y', [x, 181.5, z], 20)); vb.push({ p: [x, 183, z], dir: [0, 1, 0] }); }
    block.add(mesh(mergeGeometries(vc.map((g) => (g.index ? g.toNonIndexed() : g))), M.aluPlate, 'block_valley'));
    block.add(instanced(boltGeo(8), M.bolt, 'block_valley_bolts', vb));
    // Cup plugs pressed into the front and rear faces of each bank, and the cam plug.
    const cup = lathe([[0, 1.0], [15, 1.0], [17.5, 2.6], [19, 2.6], [19, -2]], 36);
    const cups = [];
    for (const s of [1, -1]) for (const [zf, dz] of [[zF, 1], [zR - 16, -1]]) { const [x, y] = bankToXY(s, -30, 150); cups.push({ p: [x, y, zf], dir: [0, 0, dz], spin: 0 }); }
    block.add(instanced(cup, M.steelZinc, 'block_cup_plugs', cups));
    const fc = [[148, 64], [187, 110], [117, 187], [126, -60]].flatMap(([x, y]) => [[x, y], [-x, y]]);
    block.add(instanced(boltGeo(10), M.bolt, 'block_front_boss_bolts', fc.map(([x, y]) => ({ p: [x, y, zF + 7], dir: [0, 0, 1] }))));
    block.add(instanced(boltGeo(11), M.brass, 'block_drain_plugs', [1, -1].flatMap((sx) => [-S * 1.5, S * 0.5].map((z) => ({ p: [sx * 142, 12, z], dir: [sx, 0, 0] })))));
    block.add(instanced(boltGeo(9), M.bolt, 'block_side_boss_bolts', [1, -1].flatMap((sx) => [S + 20, 0, -S - 20].map((z) => { const [x, y] = bankToXY(sx, -88, 150); return { p: [x, y, z], dir: [sx * Math.SQRT1_2, -Math.SQRT1_2, 0] }; }))));
    // oil gallery plugs in the bank end faces, front and rear
    const gal = [];
    for (const s of [1, -1]) for (const [zf, dz] of [[zF, 1], [zR - 16, -1]]) for (const [b, a] of [[24, 122], [-58, 204], [44, 206]]) { const [x, y] = bankToXY(s, b, a); gal.push({ p: [x, y, zf], dir: [0, 0, dz] }); }
    block.add(instanced(boltGeo(7), M.steelZinc, 'block_gallery_plugs', gal));
    // alloy mark cast into each skirt wall, between two bulkheads
    for (const sx of [1, -1]) block.add(mesh(new THREE.PlaneGeometry(56, 14).rotateY(sx * Math.PI / 2), castMark('A356'), 'block_cast_mark_' + (sx > 0 ? 'L' : 'R'), { pos: [sx * 136.5, -66, S / 2], cast: false }));
    // Engine harness: a corrugated loom clipped along each bank under the exhaust ports,
    // with a short branch to a knock sensor on the middle side boss.
    for (const s of [1, -1]) {
      const at = (b, a, z) => [...bankToXY(s, b, a), z];
      const path = [at(-96, 212, zF - 30), at(-97, 214, 120), at(-97, 213, 0), at(-97, 214, -120), at(-94, 210, zR + 40), at(-80, 196, zR + 14)];
      block.add(mesh(tube(path, 5.2, 80, 12), M.loom, 'block_loom_' + (s > 0 ? 'L' : 'R')));
      const curve = new THREE.CatmullRomCurve3(path.map((p) => new THREE.Vector3(...p)));
      const rings = [];
      for (let k = 0; k <= 80; k++) { const P = curve.getPointAt(k / 80), T = curve.getTangentAt(k / 80); rings.push({ p: [P.x, P.y, P.z], dir: [T.x, T.y, T.z] }); }
      block.add(instanced(new THREE.TorusGeometry(5.3, 1.0, 4, 10).rotateX(Math.PI / 2), M.loom, 'block_loom_ribs_' + (s > 0 ? 'L' : 'R'), rings));
      block.add(instanced(rbox(15, 9, 12, 2), M.plasticBlack, 'block_loom_clips_' + (s > 0 ? 'L' : 'R'), [180, 60, -60, -180].map((z) => ({ p: at(-93, 213, z), dir: [-s * Math.SQRT1_2, Math.SQRT1_2, 0], spin: 0 }))));
      block.add(mesh(tube([at(-97, 213, 0), at(-100, 190, -6), at(-96, 162, -2), at(-93, 152, 0)], 3, 20, 8), M.loom, 'knock_sensor_lead_' + (s > 0 ? 'L' : 'R')));
      block.add(mesh(cyl(11, 9, 'x', [0, 0, 0], 20).applyMatrix4(new THREE.Matrix4().makeRotationZ(-s * Math.PI / 4)).translate(...at(-94, 150, 0)), M.plastic, 'knock_sensor_' + (s > 0 ? 'L' : 'R')));
    }
    const cross = [];
    for (let j = 0; j < 5; j++) for (const sx of [1, -1]) cross.push({ p: [sx * 145, -55, (2 - j) * S], dir: [sx, 0, 0] });
    block.add(instanced(boltGeo(12), M.bolt, 'block_crossbolts', cross));
    const flb = [[150, -88], [214, -10], [228, 80], [-150, -88], [-214, -10], [-228, 80], [168, 186], [-168, 186]];
    block.add(instanced(boltGeo(12), M.bolt, 'block_bell_dowels', flb.map(([x, y]) => ({ p: [x, y, zR - 16], dir: [0, 0, -1] }))));
  }
  // Cylinder banks with real bores, deck faces and head bolt holes.
  for (const s of [1, -1]) {
    const tag = s > 0 ? 'L' : 'R';
    const { outer, inner } = bankFrame('block_bank_' + tag, s);
    block.add(outer);
    const bankCyl = cyls.filter((c) => c.s === s);
    const sh = roundRectShape(-74, -(zF - 3), 70, -(zR + 3), 8);
    // Extrude bevels shrink holes by the bevel size, so cut the hole that much larger:
    // the bore wall ends up at exactly bore/2 with a small chamfer at the deck.
    for (const c of bankCyl) sh.holes.push(circlePath(0, -c.z, D.bore / 2 + 2.5));
    const boltZ = [bankCyl[0].z + S / 2, ...bankCyl.map((c) => c.z - S / 2)];
    for (const z of boltZ) for (const b of [-60, 60]) sh.holes.push(circlePath(b, -z, 6.5));
    const g = extrude(sh, D.deck - 110, 2.5, 0, 40);
    g.rotateX(-Math.PI / 2);
    g.translate(0, 110, 0);
    const barrel = mesh(g, [M.aluFace, M.alu], 'block_barrel_' + tag);
    inner.add(barrel);
    R['blockBank' + tag] = inner;
  }

  // ---------------- Crankshaft ----------------
  const crank = group('crankshaft');
  root.add(crank);
  R.crank = crank;
  {
    const rm = D.mainJournal / 2, rp = D.rodJournal / 2, parts = [], holes = [];
    // Oil hole in a journal: a chamfer ring in the steel and a dark drilling inside it.
    const oilHole = (r, ang, z, cx = 0, cy = 0) => {
      const m = new THREE.Matrix4().makeTranslation(cx, cy, z).multiply(new THREE.Matrix4().makeRotationZ(-ang * DEG)).multiply(new THREE.Matrix4().makeTranslation(0, r, 0));
      parts.push(new THREE.TorusGeometry(2.7, 0.6, 6, 16).rotateX(Math.PI / 2).applyMatrix4(m));
      holes.push(new THREE.CircleGeometry(2.5, 16).rotateX(-Math.PI / 2).translate(0, 0.12, 0).applyMatrix4(m));
    };
    // Journals run a little into the webs each side; the webs carry the fillets (cast.js).
    for (let j = 0; j < D.mainBearings; j++) { parts.push(cyl(rm, 28.6, 'z', [0, 0, (2 - j) * S], 56)); oilHole(rm, 40 + j * 72, (2 - j) * S); }
    for (let k = 0; k < 4; k++) {
      const phi = D.pinAngles[k], pz = (1.5 - k) * S;
      const pc = [D.crankRadius * Math.sin(phi * DEG), D.crankRadius * Math.cos(phi * DEG)];
      parts.push(cyl(rp, 45, 'z', [pc[0], pc[1], pz], 48));
      for (const dz of [-11, 11]) oilHole(rp, phi + 35, pz + dz, pc[0], pc[1]); // one drilling per rod
    }
    // snout with a chamfered nose and the key that drives the sprocket and the oil pump
    parts.push(lathe([[0, 100], [18.5, 100], [22, 96.5], [22, 0], [0, 0]], 40).rotateX(Math.PI / 2).translate(0, 0, 2 * S + 13));
    parts.push(rboxAt(-2.4, 2.4, 19, 23.4, 2 * S + 30, 2 * S + 58, 1.2));
    // rear flange out to the flexplate: seal surface, then the bolt face with its six
    // threaded holes and the pilot bore
    parts.push(cyl(50, 44, 'z', [0, 0, -2 * S - 13 - 22], 56));
    const face = new THREE.Shape(); face.absarc(0, 0, 49.4, 0, Math.PI * 2, false);
    for (let i = 0; i < 6; i++) face.holes.push(circlePath(36 * Math.cos(i * Math.PI / 3), 36 * Math.sin(i * Math.PI / 3), 5));
    face.holes.push(circlePath(0, 0, 17));
    parts.push(extrude(face, 8.6, 0.6, -2 * S - 13 - 52, 20));
    crank.add(mesh(mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g))), M.crankJournal, 'crank_journals'));
    crank.add(mesh(mergeGeometries(holes.map((g) => g.toNonIndexed())), M.rubber, 'crank_oil_holes', { cast: false }));
    crank.add(mesh(castCrankWebs(D), M.crankSteel, 'crank_webs'));
    // 58X reluctor ring near the rear main
    const rel = lathe([[60, -3], [74, -3], [74, 3], [60, 3]], 58 * 2);
    rel.rotateX(Math.PI / 2); rel.translate(0, 0, -1.5 * S - 50);
    crank.add(mesh(rel, M.steelDark, 'crank_reluctor_58x'));
  }

  // ---------------- Main caps ----------------
  R.mainCaps = [];
  for (let j = 0; j < D.mainBearings; j++) {
    const z = (2 - j) * S;
    const cap = group('main_cap_' + (j + 1));
    const sh = new THREE.Shape();
    sh.moveTo(-72, -62); sh.lineTo(72, -62); sh.lineTo(72, -2); sh.lineTo(D.mainJournal / 2 + 1, -2);
    sh.absarc(0, 0, D.mainJournal / 2 + 1, -0.06, -Math.PI + 0.06, true);
    sh.lineTo(-72, -2); sh.lineTo(-72, -62);
    cap.add(mesh(extrude(sh, 24, 2, z - 12, 16), M.iron, 'main_cap_' + (j + 1) + '_body'));
    // lower main bearing shell, bronze-toned so it reads in x-ray
    cap.add(mesh(lathe([[D.mainJournal / 2, -10], [D.mainJournal / 2 + 1.6, -10], [D.mainJournal / 2 + 1.6, 10], [D.mainJournal / 2, 10]], 40).rotateX(Math.PI / 2).translate(0, 0, z), M.bearing, 'main_bearing_' + (j + 1)));
    root.add(cap);
    const bolts = instanced(boltGeo(12), M.bolt, 'main_cap_' + (j + 1) + '_bolts',
      [-54, -26, 26, 54].map((x) => ({ p: [x, -62, z], dir: [0, -1, 0] })));
    root.add(bolts);
    R.mainCaps.push({ cap, bolts });
  }

  // ---------------- Pistons and rods ----------------
  R.pistons = []; R.rods = []; R.cylCarriers = [];
  const ch = D.compressionHeight, br = D.bore / 2 - 0.25;
  const pinR = D.wristPin / 2, nonIdx = (g) => (g.index ? g.toNonIndexed() : g);
  // Slipper-skirt piston, hollow below the crown. Local frame: y up the bore, z along
  // the wrist pin, x across (the thrust faces). Built from turned and extruded pieces
  // because eight sculpted castings would cost more triangles than the block.
  const pistonGeo = (() => {
    const g = [];
    // ring belt, crown underside and the dished floor the valve reliefs sit on
    const p = [[0, ch - 1.6], [br - 1.4, ch - 1.6], [br - 0.2, ch - 2.8]];
    for (const y of [ch - 6, ch - 11, ch - 16]) p.push([br, y + 1.6], [br - 3.2, y + 1.6], [br - 3.2, y - 0.4], [br, y - 0.4]);
    p.push([br, ch - 21], [br - 1, ch - 22], [br - 8, ch - 22], [br - 9.5, ch - 13], [br - 14, ch - 9.5], [0, ch - 9]);
    g.push(lathe(p, 72));
    // crown face: a plate with the two valve reliefs cut through it, so they are real pockets
    const crown = new THREE.Shape(); crown.absarc(0, 0, br - 1.8, 0, Math.PI * 2, false);
    crown.holes.push(circlePath(5, -26, 21), circlePath(5, 27, 16));
    g.push(plateXZ(crown, ch - 1.6, 1.6, 0.4, 28));
    // two skirt panels on the thrust faces
    const skirt = [[br, ch - 21.5], [br - 0.3, -8], [br - 0.9, -27], [br - 1.8, -30], [br - 4, -30], [br - 4.6, -10], [br - 5, ch - 21.5]];
    const half = Math.asin(34 / br);
    for (const mid of [Math.PI / 2, -Math.PI / 2]) g.push(arcSolid(skirt, mid - half, mid + half, 18));
    // pin towers: a wall from skirt to skirt each side, the boss around the pin, a strut to the crown
    const wall = new THREE.Shape([[-37, ch - 9.2], [37, ch - 9.2], [37, -6], [29, -21], [-29, -21], [-37, -6]].map(([x, y]) => new THREE.Vector2(x, y)));
    wall.holes.push(circlePath(0, 0, pinR + 0.3));
    const ring = lathe([[pinR + 0.3, 13], [17.5, 13], [17.5, 30.5], [pinR + 0.3, 30.5]], 36).rotateX(Math.PI / 2);
    for (const sz of [1, -1]) {
      g.push(extrude(wall, 4, 0.6, sz > 0 ? 30 : -34, 24));
      g.push(sz > 0 ? ring : ring.clone().rotateY(Math.PI));
      g.push(rboxAt(-11, 11, 14, ch - 9, sz > 0 ? 13 : -30, sz > 0 ? 30 : -13, 2));
    }
    return mergeGeometries(g.map((x) => { const n = nonIdx(x); for (const k of Object.keys(n.attributes)) if (!['position', 'normal', 'uv'].includes(k)) n.deleteAttribute(k); return n; }));
  })();
  const ringGeo = (() => {
    const gs = [];
    for (const y of [ch - 6, ch - 11, ch - 16]) {
      const g = lathe([[br - 3, y - 0.2], [br + 0.15, y - 0.2], [br + 0.15, y + 1.4], [br - 3, y + 1.4]], 64);
      gs.push(g);
    }
    return mergeGeometries(gs.map((g) => g.toNonIndexed()));
  })();
  // hollow floating pin, held by a wire clip in each boss
  const pinGeo = lathe([[7.2, -31], [pinR - 0.8, -31], [pinR, -30.2], [pinR, 30.2], [pinR - 0.8, 31], [7.2, 31]], 32).rotateX(Math.PI / 2);
  const clipGeo = mergeGeometries([-1, 1].map((sz) => new THREE.TorusGeometry(pinR - 0.6, 0.8, 6, 28, Math.PI * 1.8).translate(0, 0, sz * 32).toNonIndexed()));
  const L = D.rodLength, bigR = D.rodJournal / 2;
  const rodGeo = (() => {
    // Upper half of the big end as an arch shape.
    const arch = new THREE.Shape();
    arch.moveTo(bigR + 14, 0); arch.absarc(0, 0, bigR + 14, 0, Math.PI, false);
    arch.lineTo(-bigR, 0); arch.absarc(0, 0, bigR, Math.PI, 0, true); arch.lineTo(bigR + 14, 0);
    const big = extrude(arch, 21, 1.5, -10.5, 24);
    const beamSh = new THREE.Shape([
      new THREE.Vector2(-15, bigR + 6), new THREE.Vector2(15, bigR + 6),
      new THREE.Vector2(9, L - 14), new THREE.Vector2(-9, L - 14)]);
    const beam = extrude(beamSh, 12, 1, -6, 4);
    const railL = new THREE.Shape([new THREE.Vector2(-15, bigR + 6), new THREE.Vector2(-11, bigR + 6), new THREE.Vector2(-5.5, L - 14), new THREE.Vector2(-9, L - 14)]);
    const railR = new THREE.Shape([new THREE.Vector2(15, bigR + 6), new THREE.Vector2(11, bigR + 6), new THREE.Vector2(5.5, L - 14), new THREE.Vector2(9, L - 14)]);
    const rails = [extrude(railL, 19, 1, -9.5, 4), extrude(railR, 19, 1, -9.5, 4)];
    const small = new THREE.Shape(); small.absarc(0, L, 18, 0, Math.PI * 2, false);
    small.holes.push(circlePath(0, L, D.wristPin / 2 + 1.7));
    const smallG = extrude(small, 21, 1.5, -10.5, 24);
    const bosses = [rboxAt(bigR + 2, bigR + 15, -2, 14, -10.5, 10.5, 2), rboxAt(-bigR - 15, -bigR - 2, -2, 14, -10.5, 10.5, 2)];
    return mergeGeometries([big, beam, ...rails, smallG, ...bosses].map((g) => g.toNonIndexed()));
  })();
  const capGeo = (() => {
    const arch = new THREE.Shape();
    arch.moveTo(bigR + 14, 0); arch.absarc(0, 0, bigR + 14, 0, -Math.PI, true);
    arch.lineTo(-bigR, 0); arch.absarc(0, 0, bigR, -Math.PI, 0, false); arch.lineTo(bigR + 14, 0);
    const g = extrude(arch, 21, 1.5, -10.5, 24);
    const bosses = [rboxAt(bigR + 2, bigR + 15, -16, 0, -10.5, 10.5, 2), rboxAt(-bigR - 15, -bigR - 2, -16, 0, -10.5, 10.5, 2)];
    return mergeGeometries([g, ...bosses].map((x) => x.toNonIndexed()));
  })();
  const rodBolt = boltGeo(9);
  for (const c of cyls) {
    // Carrier moves the piston+rod pair during teardown; kinematics drives the children.
    const carrier = group('cyl_' + c.n + '_carrier');
    root.add(carrier);
    const piston = group('piston_' + c.n);
    piston.rotation.z = -c.beta * DEG;
    piston.add(mesh(pistonGeo, M.pistonAlu, 'piston_' + c.n + '_body'));
    piston.add(mesh(ringGeo, M.ringSteel, 'piston_' + c.n + '_rings'));
    piston.add(mesh(pinGeo, M.steelPolished, 'wristpin_' + c.n));
    piston.add(mesh(clipGeo, M.steelDark, 'piston_' + c.n + '_pin_clips'));
    piston.position.z = c.z;
    carrier.add(piston);
    const rod = group('rod_' + c.n);
    rod.add(mesh(rodGeo, M.rodSteel, 'rod_' + c.n + '_beam'));
    rod.add(mesh(lathe([[bigR - 0.2, -9.5], [bigR + 1.4, -9.5], [bigR + 1.4, 9.5], [bigR - 0.2, 9.5]], 36).rotateX(Math.PI / 2), M.bearing, 'rod_' + c.n + '_bearing'));
    rod.add(mesh(lathe([[pinR + 0.1, -10.7], [pinR + 1.8, -10.7], [pinR + 1.8, 10.7], [pinR + 0.1, 10.7]], 32).rotateX(Math.PI / 2).translate(0, L, 0), M.bearing, 'rod_' + c.n + '_bushing'));
    // The cap is its own object: it follows the rod while running, and comes off
    // the pin first during teardown so the rod can be pushed up the bore.
    const cap = group('rod_' + c.n + '_capset');
    cap.add(mesh(capGeo, M.rodSteel, 'rod_' + c.n + '_cap'));
    cap.add(instanced(rodBolt, M.boltBlack, 'rod_' + c.n + '_bolts', [{ p: [bigR + 8.5, -16, 0], dir: [0, -1, 0] }, { p: [-bigR - 8.5, -16, 0], dir: [0, -1, 0] }]));
    root.add(cap);
    R.rodCaps = R.rodCaps || [];
    R.rodCaps[c.n] = cap;
    rod.position.z = c.z;
    carrier.add(rod);
    R.pistons[c.n] = piston; R.rods[c.n] = rod; R.cylCarriers[c.n] = carrier;
  }

  // ---------------- Camshaft ----------------
  const cam = group('camshaft');
  cam.position.set(0, D.camToCrank, 0);
  root.add(cam);
  R.cam = cam;
  {
    const parts = [cyl(14, 4 * S + 60, 'z', [0, 0, 0], 24)];
    for (let j = 0; j < 5; j++) parts.push(cyl(D.camBore / 2 - 0.4, 22, 'z', [0, 0, (2 - j) * S], 40));
    parts.push(cyl(20, 30, 'z', [0, 0, 2 * S + 28], 24));
    cam.add(mesh(mergeGeometries(parts.map((g) => g.toNonIndexed())), M.steelPolished, 'cam_core'));
    const lobes = [];
    R.lobes = [];
    for (const c of cyls) {
      const bankCyl = cyls.filter((x) => x.s === c.s);
      const order = bankCyl.indexOf(c);
      const delta = lifterWorldAngle(c.s, VT);
      for (const kind of ['in', 'ex']) {
        const z = valveZ(c.z, order, kind);
        // Lobe radius at local angle w is the base circle plus the tappet lift the
        // lifter must have when that point faces it: psi = 2(delta - w) - fire.
        const pts = [];
        for (let w = 0; w < 360; w += 3) {
          const psi = 2 * (delta - w) - c.fire;
          const r = VT.baseR + tappetLift(P, kind, psi);
          pts.push(new THREE.Vector2(r * Math.sin(w * DEG), r * Math.cos(w * DEG)));
        }
        lobes.push(extrude(new THREE.Shape(pts), 16, 0.8, z - 8, 4));
        R.lobes.push({ n: c.n, kind, z, delta });
      }
    }
    cam.add(mesh(mergeGeometries(lobes.map((g) => g.toNonIndexed())), M.steel, 'cam_lobes_16'));
  }

  // ---------------- Heads and valvetrain ----------------
  R.valves = []; R.lifters = []; R.pushrods = []; R.rockers = []; R.springs = [];
  R.heads = {}; R.bank = {};
  R.springNom = VT.stemLen - 13 - (VT.springSeatA - VT.face.a) / VT.w.a; // installed spring length
  const springGeo = (() => {
    // Beehive spring: radius tapers toward the top. Built at its installed length and
    // scaled per frame by the compression ratio only, so the wire keeps a round section
    // (built 1 unit tall, the scale stretched the wire into a tall band that poked
    // through the valve cover).
    const pts = [];
    const turns = 6.5, N = 260;
    for (let i = 0; i <= N; i++) {
      const t = i / N, ang = t * turns * Math.PI * 2;
      const r = 15.5 - 4.5 * Math.pow(t, 1.6);
      pts.push(new THREE.Vector3(r * Math.cos(ang), t * R.springNom, r * Math.sin(ang)));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    const g = new THREE.TubeGeometry(curve, 260, 2.1, 8, false);
    // The retainer is part of the spring's mesh: it sits on the top coil and has to come
    // off with the spring, not stay on the valve, when the head is taken apart.
    const ret = lathe([[3.6, -4], [11, -4], [12.5, 0], [12.5, 2], [3.6, 2]], 28).translate(0, R.springNom + 4, 0);
    return mergeGeometries([g.toNonIndexed(), ret.toNonIndexed()]);
  })();
  const valveGeo = (dia, len) => lathe([[0, -0.5], [dia / 2 - 1, -0.5], [dia / 2, 0.6], [dia / 2, 1.8], [dia / 2 - 3, 4.2], [dia * 0.2, 11], [5, 17], [4, 26], [4, len - 9], [3.3, len - 8.4], [3.3, len - 7], [4, len - 6.4], [4, len - 0.8], [3.4, len], [0, len]], 40);
  const rockerGeo = (() => {
    const { armP, armV } = VT;
    const body = rboxAt(-armV - 4, armP + 7, -7, 9, -6, 6, 3);
    const trunnion = cyl(9, 22, 'z', [0, 0, 0], 20);
    const roller = cyl(5, 9, 'z', [-armV, -4, 0], 16);
    const cup = cyl(5.5, 7, 'y', [armP, -6, 0], 16);
    return mergeGeometries([body, trunnion, roller, cup].map((g) => g.toNonIndexed()));
  })();
  const lifterGeo = mergeGeometries([
    // origin = roller contact point on the lobe; roller centre 9 mm up
    cyl(D.lifterDia / 2, VT.lifterLen - 12, 'y', [0, (VT.lifterLen + 12) / 2, 0], 24),
    cyl(9, 12, 'z', [0, 9, 0], 20),
  ].map((g) => g.toNonIndexed()));
  const pushrodGeo = mergeGeometries([
    cyl(4, D.pushrodLength - 8, 'y', [0, D.pushrodLength / 2, 0], 10),
    new THREE.SphereGeometry(4.6, 12, 8).translate(0, 3, 0),
    new THREE.SphereGeometry(4.6, 12, 8).translate(0, D.pushrodLength - 3, 0),
  ].map((g) => g.toNonIndexed()));
  // Spark plug along +Y, gasket seat at y = 0 (the boss face): threads and electrode below,
  // hex and insulator above. Three meshes because it is three materials.
  const plugShell = mergeGeometries([
    // thread drawn as a zigzag in the turned profile: rings, not a helix, at a fraction of the triangles
    lathe([[0, -21], [5.2, -21], ...[...Array(12)].flatMap((_, i) => [[5.3, -20.2 + i * 1.5], [6.4, -19.45 + i * 1.5]]), [5.3, -2.2], [5.8, -1], [9, -1], [9.6, 0], [9.6, 2], [7, 2.6]], 20),
    cyl(8, 9, 'y', [0, 7, 0], 6), cyl(6.6, 2.4, 'y', [0, 12.6, 0], 20),
    rboxAt(-1.1, 1.1, -24.6, -20.5, 3.4, 5.4, 0.4), rboxAt(-1.1, 1.1, -24.6, -23.2, -1, 5.4, 0.4),
  ].map((g) => g.toNonIndexed()));
  const plugGeo = lathe([[0, -22.6], [1.2, -22.6], [2.6, -20], [2.6, 13], [5.4, 14], [5.6, 20], [5.1, 22], [5.5, 24], [5.0, 26], [5.4, 28], [4.9, 30], [5.3, 32], [4.6, 37], [3, 39], [0, 39]], 24);
  const plugTerminal = lathe([[0, 38.6], [2.6, 38.6], [2.6, 41], [3.4, 41.6], [3.4, 45], [2.4, 46], [0, 46]], 16);
  // Lifter guide tray: one moulded piece holds four lifters square to the cam.
  const trayGeo = (zs) => {
    const z0 = Math.max(...zs) + 15, z1 = Math.min(...zs) - 15, b0 = VT.cam.b;
    const sh = roundRectShape(b0 - 15, -z0, b0 + 15, -z1, 6);
    for (const z of zs) sh.holes.push(circlePath(b0, -z, D.lifterDia / 2 + 0.5));
    return plateXZ(sh, VT.cam.a + VT.baseR + 34, 24, 1, 20);
  };
  R.headGaskets = {}; R.plugs = {}; R.valveSets = {};

  for (const s of [1, -1]) {
    const tag = s > 0 ? 'L' : 'R';
    const bankCyl = cyls.filter((c) => c.s === s);
    const zMax = bankCyl[0].z + S / 2 + 12, zMin = bankCyl[3].z - S / 2 - 12;
    const { outer, inner } = bankFrame('bank_' + tag, s);
    root.add(outer);
    R.bank[tag] = inner;

    const head = group('head_' + tag);
    inner.add(head);
    R.heads[tag] = head;
    // Sculpted casting (cast.js). Both banks share one layout, shifted by the stagger.
    if (!R.headGeo) R.headGeo = castHead(D, VT, bankCyl.map((c) => c.z), zMin, zMax);
    const hGeo = s > 0 ? R.headGeo : R.headGeo.clone().translate(0, 0, -D.bankStagger);
    head.add(mesh(hGeo, M.aluCast, 'head_' + tag + '_casting'));
    // Head gasket: its own part, a thin multi-layer steel sheet with the four bores, the
    // head bolt holes, coolant passages and pushrod openings, and a raised bead round each bore.
    {
      const gs = roundRectShape(-76, -(zMax - 2), 72, -(zMin + 2), 7);
      const beads = [];
      for (const c of bankCyl) {
        gs.holes.push(circlePath(0, -c.z, D.bore / 2 + 1.2));
        beads.push(lathe([[D.bore / 2 + 1.6, 0], [D.bore / 2 + 2.6, 0.5], [D.bore / 2 + 4.4, 0.5], [D.bore / 2 + 5.4, 0]], 48).translate(0, D.deck + 1.45, c.z));
        for (const dz of [-25, 25]) gs.holes.push(circlePath(66.5, -(c.z + dz), 6.5));
        for (const [b, dz] of [[-66, 0], [-63, 22], [-63, -22], [56, 0]]) gs.holes.push(circlePath(b, -(c.z + dz), 3.6));
      }
      for (const z of [bankCyl[0].z + S / 2, ...bankCyl.map((c) => c.z - S / 2)]) for (const b of [-60, 60]) gs.holes.push(circlePath(b, -z, 6.2));
      const gasket = group('head_gasket_' + tag);
      gasket.add(mesh(mergeGeometries([plateXZ(gs, D.deck + 0.05, 1.4, 0, 12), ...beads].map((g) => g.toNonIndexed())), M.steelZinc, 'head_gasket_' + tag + '_sheet'));
      inner.add(gasket);
      R.headGaskets[tag] = gasket;
    }
    // End faces: bolts in the cast bosses and a pressed cup plug in its recess.
    const ebBolts = [], plugs = [];
    for (const [zf, dz] of [[zMax, 1], [zMin, -1]]) {
      for (const [b, a2] of [[-92, 258], [-92, 322], [44, 262], [-20, 334], [62, 322]]) ebBolts.push({ p: [b, a2, zf + dz * 10.6], dir: [0, 0, dz] });
      plugs.push(lathe([[0, 1.4], [16, 1.4], [18.6, 3], [21, 3], [21, 0.4]], 40).rotateX(dz * Math.PI / 2).translate(-34, 290, zf));
    }
    head.add(mesh(mergeGeometries(plugs.map((g) => g.toNonIndexed())), M.steelZinc, 'head_' + tag + '_core_plugs'));
    head.add(instanced(boltGeo(10), M.bolt, 'head_' + tag + '_end_bolts', ebBolts));
    // What stays in a bare head once valves and springs are out: a guide and a spring seat
    // per valve in the rocker box, and a hardened seat ring round each throat in the chamber.
    {
      const tS = (VT.springSeatA - VT.face.a) / VT.w.a, wd = [VT.w.b, VT.w.a, 0], at = { in: [], ex: [] }, top = [];
      bankCyl.forEach((c, order) => { for (const kind of ['in', 'ex']) {
        const z = valveZ(c.z, order, kind);
        at[kind].push({ p: [VT.face.b, VT.face.a, z], dir: wd, spin: 0 });
        top.push({ p: [VT.face.b + VT.w.b * tS, VT.face.a + VT.w.a * tS, z], dir: wd, spin: 0 });
      } });
      head.add(instanced(lathe([[4.1, -2], [7, -2], [7, 12], [5.6, 14], [4.1, 14]], 20), M.steelDark, 'head_' + tag + '_valve_guides', top));
      head.add(instanced(lathe([[8.5, 0], [17, 0], [17, 1.4], [8.5, 1.4]], 28), M.steel, 'head_' + tag + '_spring_seats', top));
      for (const [kind, r0, dia] of [['in', 24, D.intakeValveDia], ['ex', 17, D.exhaustValveDia]]) {
        head.add(instanced(lathe([[r0, 0.3], [dia / 2 + 2.2, 0.3], [dia / 2 + 2.2, 0.62], [r0, 0.62]], 40), M.steelDark, 'head_' + tag + '_valve_seats_' + kind, at[kind]));
      }
    }
    // the bank frame of the driver side is mirrored, so its mark is flipped back to read true
    head.add(mesh(new THREE.PlaneGeometry(50, 12).scale(s > 0 ? -1 : 1, 1, 1), castMark('AL Si  6.2'), 'head_' + tag + '_cast_mark', { pos: [10, 300, zMax + 0.5], cast: false }));
    // spark plugs, pointing out of the exhaust side
    const plugDir = [-0.94, -0.34, 0];
    const plugAt = bankCyl.map((c) => ({ p: [-119.6, 248.2, c.z], dir: plugDir }));
    const sparkPlugs = group('plugs_' + tag, [instanced(plugGeo, M.ceramic, 'spark_plugs_' + tag, plugAt), instanced(plugShell, M.steelZinc, 'spark_plug_shells_' + tag, plugAt), instanced(plugTerminal, M.steel, 'spark_plug_terminals_' + tag, plugAt)]);
    inner.add(sparkPlugs);
    R.plugs[tag] = sparkPlugs;

    // Head bolts (10 per head, M11) sit inside the rail; they back out before the head lifts.
    const hbz = [bankCyl[0].z + S / 2, ...bankCyl.map((c) => c.z - S / 2)];
    const hb = [];
    for (const z of hbz) for (const b of [-60, 60]) hb.push({ p: [b, VT.springSeatA, z], dir: [0, 1, 0] });
    const headBolts = instanced(boltGeo(14), M.bolt, 'head_bolts_' + tag, hb);
    inner.add(headBolts);
    R['headBolts' + tag] = headBolts;

    // Combustion glow discs (visible in x-ray), one per cylinder.
    R.flash = R.flash || [];
    for (const c of bankCyl) {
      const m = mesh(cyl(D.bore / 2 - 2, 3, 'y', [0, D.deck + 4, c.z], 32), M.combustion.clone(), 'combustion_' + c.n, { cast: false, receive: false });
      m.renderOrder = 10;
      head.add(m);
      R.flash[c.n] = m;
    }

    const lifters = group('lifters_' + tag); inner.add(lifters);
    for (const pair of [bankCyl.slice(0, 2), bankCyl.slice(2)]) lifters.add(mesh(trayGeo(pair.flatMap((c) => [c.z - 25, c.z + 25])), M.plastic, 'tray_lifters_' + tag + '_' + pair[0].n));
    // Valves and springs are their own groups (not children of the head) so they can
    // leave it during the teardown; kinematics still places each one in the bank frame.
    const valves = group('valves_' + tag), springs = group('valve_springs_' + tag);
    inner.add(valves, springs);
    R.valveSets[tag] = { valves, springs };
    const pushrods = group('pushrods_' + tag); inner.add(pushrods);
    const rockers = group('rockers_' + tag); inner.add(rockers);
    R['lifters' + tag] = lifters; R['pushrods' + tag] = pushrods; R['rockers' + tag] = rockers;
    const axisRot = Math.atan2(-VT.d.b, VT.d.a); // local +Y -> lifter axis
    const pushRot = Math.atan2(-VT.p.b, VT.p.a); // local +Y -> pushrod axis
    const stemRot = Math.atan2(-VT.w.b, VT.w.a);
    for (const c of bankCyl) {
      const order = bankCyl.indexOf(c);
      for (const kind of ['in', 'ex']) {
        const z = valveZ(c.z, order, kind);
        const label = kind === 'in' ? 'intake' : 'exhaust';
        const lifter = mesh(lifterGeo, M.steelDark, `lifter_${c.n}_${label}`);
        lifter.rotation.z = axisRot; lifter.position.z = z;
        lifters.add(lifter);
        const pr = mesh(pushrodGeo, M.steelPolished, `pushrod_${c.n}_${label}`);
        pr.rotation.z = pushRot; pr.position.z = z;
        pushrods.add(pr);
        const rk = group(`rocker_${c.n}_${label}`);
        rk.add(mesh(rockerGeo, M.steel, `rocker_${c.n}_${label}_arm`));
        rk.position.set(VT.pivot.b, VT.pivot.a, z);
        rockers.add(rk);
        const valve = group(`valve_${c.n}_${label}`);
        valve.add(mesh(valveGeo(kind === 'in' ? D.intakeValveDia : D.exhaustValveDia, VT.stemLen), kind === 'in' ? M.steelPolished : M.steelDark, `valve_${c.n}_${label}_body`));
        valve.rotation.z = stemRot;
        valves.add(valve);
        const spring = mesh(springGeo, M.spring, `valve_spring_${c.n}_${label}`);
        spring.rotation.z = stemRot;
        springs.add(spring);
        R.valves.push({ n: c.n, kind, z, valve, spring, lifter, pushrod: pr, rocker: rk });
      }
    }
    // rocker bolts ride with the rockers
    rockers.add(instanced(boltGeo(9), M.bolt, 'rocker_bolts_' + tag, R.valves.filter((v) => R.cyls[v.n - 1].s === s).map((v) => ({ p: [VT.pivot.b, VT.pivot.a + 9, v.z], dir: [0, 1, 0] }))));
  }
  return { block, crank, cam };
}
