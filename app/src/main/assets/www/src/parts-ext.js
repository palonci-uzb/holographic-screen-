// Dress parts: intake, fuel, covers, ignition, headers, front drive, pan, rear, stand.
// Shapes and placements of these are styled after LS3 photos and the reference
// clips; only the engine-internal dimensions are from the spec.
import {
  THREE, DEG, mesh, group, rbox, rboxAt, cyl, lathe, circlePath, roundRectShape,
  extrude, boltGeo, instanced, mergeGeometries, tube, beltPath, ribbonGeo, bankToXY,
  sweep, roundRectProfile, tubeU, plateXZ,
} from './geom.js';
import { bankFrame } from './parts-core.js';
import { castIntake, runnerPath, runnerSection, castThrottle, castCover, castFrontCover, castWaterPump, castPan, castRearCover, castStand, castCoil, castPlug, castRail, castAlternator, castTensioner, castOilPump, FRONT_COVER_BOLTS, PUMP_BOLTS, PUMP_FOOT_BOLTS, REAR_COVER_BOLTS, PAN_BAFFLE_BOLTS, OIL_PUMP_BOLTS } from './cast.js';
import { labelTexture, castMark } from './materials.js';
import { fillet as filletPoly } from './sdf.js';

const merge = (list) => mergeGeometries(list.map((g) => (g.index ? g.toNonIndexed() : g)));
const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// Spur / sprocket outline with N teeth.
function sprocketShape(N, rRoot, rTip, holes = []) {
  const s = new THREE.Shape();
  const steps = N * 4;
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const ph = i % 4;
    const r = ph === 1 || ph === 2 ? rTip : rRoot;
    const p = [r * Math.cos(a), r * Math.sin(a)];
    if (i === 0) s.moveTo(...p); else s.lineTo(...p);
  }
  holes.forEach((h) => s.holes.push(h));
  return s;
}

// Multi-rib pulley rim (poly-V grooves) with rolled guide flanges and a formed inner
// wall, revolved about Z, spanning z0..z0+width.
function pulleyRim(r, width, ribs = 6, z0 = 0) {
  const ri = r - 8.5;
  const pts = [[ri, z0 + 1], [ri + 1, z0], [r + 2.2, z0], [r + 3, z0 + 0.8], [r + 3, z0 + 1.6], [r + 0.4, z0 + 2.4]];
  const pitch = (width - 4.8) / ribs;
  for (let i = 0; i < ribs; i++) {
    const y = z0 + 2.4 + i * pitch;
    pts.push([r, y + pitch * 0.12], [r - 2.2, y + pitch * 0.5], [r, y + pitch * 0.88]);
  }
  pts.push([r + 0.4, z0 + width - 2.4], [r + 3, z0 + width - 1.6], [r + 3, z0 + width - 0.8], [r + 2.2, z0 + width], [ri + 1, z0 + width], [ri, z0 + width - 1]);
  const g = lathe(pts, 72);
  g.rotateX(Math.PI / 2);
  g.scale(1, 1, -1); g.translate(0, 0, 2 * z0 + width);
  return g;
}

// Window between two radii and two angles, corners rounded by cr: the opening between
// two spokes of a pulley, or a lightening window in the flexplate.
function windowPath(r0, r1, a0, a1, cr) {
  const w = new THREE.Path(), d0 = cr / r0, d1 = cr / r1;
  w.absarc(0, 0, r0, a0 + d0, a1 - d0, false);
  w.quadraticCurveTo(r0 * Math.cos(a1), r0 * Math.sin(a1), (r0 + cr) * Math.cos(a1), (r0 + cr) * Math.sin(a1));
  w.lineTo((r1 - cr) * Math.cos(a1), (r1 - cr) * Math.sin(a1));
  w.quadraticCurveTo(r1 * Math.cos(a1), r1 * Math.sin(a1), r1 * Math.cos(a1 - d1), r1 * Math.sin(a1 - d1));
  w.absarc(0, 0, r1, a1 - d1, a0 + d1, true);
  w.quadraticCurveTo(r1 * Math.cos(a0), r1 * Math.sin(a0), (r1 - cr) * Math.cos(a0), (r1 - cr) * Math.sin(a0));
  w.lineTo((r0 + cr) * Math.cos(a0), (r0 + cr) * Math.sin(a0));
  w.quadraticCurveTo(r0 * Math.cos(a0), r0 * Math.sin(a0), r0 * Math.cos(a0 + d0), r0 * Math.sin(a0 + d0));
  return w;
}

// Pulley centre. Large pulleys get cast spokes (windows between hub and rim with
// rounded corners), small ones a dished web with lightening holes. The hub is a turned
// profile with a seat for the bolt, so nothing is a plain disc.
function pulleyWeb(r, z, spokes = 5, thick = 5) {
  const ro = r - 7.5, hubR = Math.max(13, r * 0.27);
  const sh = new THREE.Shape(); sh.absarc(0, 0, ro, 0, Math.PI * 2, false);
  if (r > 50) {
    const r0 = hubR + 5, r1 = ro - 7, gap = 0.2 + 9 / r; // half angle of a spoke at mid radius
    for (let i = 0; i < spokes; i++) {
      sh.holes.push(windowPath(r0, r1, (i / spokes) * Math.PI * 2 + gap, ((i + 1) / spokes) * Math.PI * 2 - gap, 4.5));
    }
  } else if (r > 32) {
    const hc = (ro + hubR) / 2, hr = (ro - hubR) * 0.27;
    for (let i = 0; i < spokes; i++) sh.holes.push(circlePath(hc * Math.cos(i * 2 * Math.PI / spokes), hc * Math.sin(i * 2 * Math.PI / spokes), hr));
  }
  const g = extrude(sh, thick, 1.6, z - thick / 2, 40);
  const hub = lathe([[7, -4], [hubR - 1.5, -4], [hubR, -2.5], [hubR, 6], [hubR - 2, 9], [hubR * 0.72, 10.5], [hubR * 0.66, 12], [7, 12]], 48).rotateX(Math.PI / 2).translate(0, 0, z);
  return merge([g, hub]);
}

// Header geometry carries 'u' (0..1 along the run, for the heat tint near the flange)
// and 'hot' (relative temperature) attributes that the header shader reads.
function withHeat(g, uFn, hotFn) {
  const cnt = g.attributes.position.count;
  const u = g.attributes.u ? g.attributes.u.array : new Float32Array(cnt).map((_, k) => uFn(k));
  const hot = new Float32Array(cnt);
  for (let k = 0; k < cnt; k++) hot[k] = hotFn(u[k]);
  g.setAttribute('u', new THREE.BufferAttribute(Float32Array.from(u), 1));
  g.setAttribute('hot', new THREE.BufferAttribute(hot, 1));
  return g;
}

export function buildExt(D, M, R) {
  const S = D.boreSpacing, root = R.root, VT = R.VT, cyls = R.cyls;
  const zF = R.zF, zR = R.zR;
  const beltZ = 350;

  // ---------------- Intake manifold ----------------
  // LS3 style composite manifold: a low, wide plenum in the valley and eight tall
  // rounded-rectangle runners that sweep up and over from the plenum to the ports.
  const intake = group('intake_manifold');
  root.add(intake);
  {
    // One sculpted shell: plenum, eight interleaved runners, flange rails, snout (cast.js).
    intake.add(mesh(castIntake(D, cyls), M.composite, 'intake_body'));
    // Mould parting line: a fine raised bead along the crest of every runner, where the
    // two halves of the tool met. Too small for the casting mesh, so it is its own tube.
    const beads = [];
    for (const c of cyls) {
      const path = runnerPath(c), crest = [];
      for (let i = 4; i < 52; i++) {
        const a = path[i - 1], b = path[i + 1], t = i / 64;
        let nx = -(b[1] - a[1]), ny = b[0] - a[0];
        const l = Math.hypot(nx, ny); nx /= l; ny /= l;
        if (nx * path[i][0] + ny * (path[i][1] - 320) < 0) { nx = -nx; ny = -ny; } // away from the plenum core
        const h = runnerSection(t)[1] + 0.5;
        crest.push([path[i][0] + nx * h, path[i][1] + ny * h, c.z]);
      }
      beads.push(tube(crest, 1.1, 60, 6));
    }
    intake.add(mesh(merge(beads), M.composite, 'intake_parting_lines'));
    // port gaskets: a frame round each open port, standing just proud of the sealing face
    for (const s of [1, -1]) {
      const gk = [];
      for (const c of cyls.filter((x) => x.s === s)) {
        const sh = roundRectShape(-(c.z + 30), 278.6, -(c.z - 30), 326.6, 9);
        sh.holes.push(roundRectShape(-(c.z + 25.5), 288, -(c.z - 25.5), 317.2, 11));
        gk.push(extrude(sh, 1.1, 0, 0, 8).rotateY(Math.PI / 2).translate(85.9, 0, 0));
      }
      const { outer, inner } = bankFrame('intake_gasket_frame_' + (s > 0 ? 'L' : 'R'), s);
      inner.add(mesh(merge(gk), M.gasket, 'intake_gaskets_' + (s > 0 ? 'L' : 'R')));
      intake.add(outer);
    }
    // throttle body (90 mm bore per spec) with gold blade
    const tb = group('throttle_body');
    const r0 = D.throttleDia / 2;
    tb.add(mesh(castThrottle(r0), M.aluCast, 'throttle_body_housing'));
    tb.add(mesh(merge([rboxAt(r0 + 40, r0 + 46, -40, 20, 10, 42, 3), rboxAt(r0 + 44, r0 + 48, -32, 12, 16, 36, 2)]), M.plastic, 'throttle_body_motor'));
    tb.add(mesh(rboxAt(r0 + 40, r0 + 58, 6, 24, 14, 36, 3), M.connector, 'throttle_body_connector'));
    const blade = mesh(cyl(r0 - 0.6, 1.4, 'z', [0, 0, 0], 48), M.gold, 'throttle_blade');
    const bladeHolder = group('throttle_blade_pivot', [blade]);
    bladeHolder.position.z = 26;
    tb.add(bladeHolder);
    tb.add(mesh(cyl(3, D.throttleDia + 8, 'x', [0, 0, 26], 12), M.steel, 'throttle_shaft'));
    tb.position.set(0, 340, 232);
    intake.add(tb);
    R.throttleBlade = bladeHolder;
    tb.add(instanced(boltGeo(8), M.bolt, 'throttle_body_bolts', [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([x, y]) => ({ p: [x * 44, y * 44, 13.6], dir: [0, 0, 1] }))));
    // MAP sensor, vacuum fittings, PCV and EVAP lines
    intake.add(mesh(merge([rboxAt(-19, 19, 342, 362, -252, -236, 4), cyl(7, 8, 'y', [0, 366, -244], 16)]), M.plastic, 'map_sensor'));
    intake.add(mesh(rboxAt(-9, 9, 368, 380, -250, -238, 2), M.connector, 'map_sensor_plug'));
    const fit = [];
    for (const x of [-46, -26, 46]) fit.push(cyl(4, 22, 'z', [x, 296, 222], 12), cyl(6, 6, 'z', [x, 296, 212], 12), cyl(5, 3, 'z', [x, 296, 228], 12));
    intake.add(mesh(merge(fit), M.brass, 'vacuum_fittings'));
    intake.add(mesh(tube([[46, 290, 232], [70, 300, 252], [110, 330, 250], [150, 360, 230]], 4.5, 30, 10), M.hose, 'pcv_hose'));
    intake.add(mesh(tube([[-46, 290, 232], [-64, 296, 252], [-96, 330, 256], [-128, 340, 236]], 4, 30, 10), M.hose, 'evap_line'));
  }
  // Intake bolts into the heads, 5 per side along the flanges.
  R.intakeBolts = [];
  for (const s of [1, -1]) {
    const tag = s > 0 ? 'L' : 'R';
    const pts = cyls.filter((c) => c.s === s).map((c) => c.z + S / 2);
    pts.push(cyls.filter((c) => c.s === s)[3].z - S / 2);
    const list = pts.map((z) => { const [x, y] = bankToXY(s, 97, 336); return { p: [x, y, z], dir: [-s * Math.SQRT1_2, Math.SQRT1_2, 0] }; });
    const ib = instanced(boltGeo(10), M.bolt, 'intake_bolts_' + tag, list);
    root.add(ib);
    R.intakeBolts.push(ib);
  }

  // ---------------- Fuel rails and injectors ----------------
  const fuel = group('fuel_rails');
  root.add(fuel);
  // Rails ride between the runner loops and the valve covers; each injector drops from
  // the rail into its runner just above the port.
  const railAt = (s) => bankToXY(s, 134, 376);
  for (const s of [1, -1]) {
    const tag = s > 0 ? 'L' : 'R';
    const [rx, ry] = railAt(s);
    const z0 = 250, z1 = -238;
    const [ix, iy] = bankToXY(s, 116, 328);
    const il = Math.hypot(rx - ix, ry - 8 - iy), idx = (rx - ix) / il, idy = (ry - 8 - iy) / il;
    // extruded rail with cast-in injector cups and mounting ears (cast.js)
    fuel.add(mesh(castRail(rx, ry, z0, z1, cyls.filter((x) => x.s === s).map((c) => [rx, ry - 8, c.z, idx, idy]), [180, -10, -190]), M.railAlu, 'fuel_rail_' + tag));
    if (!R.plugGeo) R.plugGeo = castPlug();
    const up = new THREE.Vector3(0, 1, 0);
    for (const c of cyls.filter((x) => x.s === s)) {
      const a = new THREE.Vector3(rx, ry - 8, c.z), b = new THREE.Vector3(ix, iy, c.z);
      const dir = a.clone().sub(b).normalize(), mid = a.clone().add(b).multiplyScalar(0.5), L = a.distanceTo(b) / 2;
      const q = new THREE.Quaternion().setFromUnitVectors(up, dir);
      const inj = group(`injector_${c.n}`);
      // turned body: nozzle, lower seal land, overmoulded coil section, upper seal land
      inj.add(mesh(lathe([[2.6, -L], [4, -L + 1.5], [5, -L + 5], [6.6, -L + 6], [6.6, -L + 10], [5.6, -L + 11], [7.4, -L + 14], [7.4, L - 16], [8.6, L - 14], [8.6, L - 9], [7, L - 8], [7, L - 4], [8.2, L - 3.5], [8.2, L - 1], [6, L]], 24), M.plastic, `injector_${c.n}_body`));
      inj.add(mesh(lathe([[6.7, -L + 6.6], [8.4, -L + 6.6], [8.4, -L + 9.4], [6.7, -L + 9.4]], 18), M.rubber, `injector_${c.n}_oring`));
      inj.add(mesh(lathe([[7.5, -L + 15], [7.9, -L + 15], [7.9, L - 17], [7.5, L - 17]], 20), M.steelPolished, `injector_${c.n}_shell`));
      inj.add(mesh(R.plugGeo, M.connector, `injector_${c.n}_connector`, { pos: [0, L - 12, 13] }));
      inj.add(mesh(rboxAt(-3, 3, L - 6, L - 2.5, 9, 20, 1), M.lockTab, `injector_${c.n}_lock`));
      inj.position.copy(mid); inj.quaternion.copy(q);
      fuel.add(inj);
    }
    fuel.add(mesh(tube([[rx, ry, z1 + 4], [rx * 0.7, ry + 18, z1 - 20], [0, ry + 30, z1 - 28], [-rx * 0.7, ry + 18, z1 - 20], [-rx, ry, z1 + 4]], 5, 40, 10), M.steelPolished, 'fuel_crossover_' + tag));
    // flare nuts where the crossover meets the rail
    fuel.add(mesh(merge([cyl(8.5, 9, 'z', [rx, ry, z1 - 3], 6), cyl(6.5, 5, 'z', [rx, ry, z1 - 9], 16)]), M.brass, 'fuel_crossover_nut_' + tag));
    fuel.add(mesh(merge([cyl(7, 14, 'z', [rx, ry, z0 + 7], 16), cyl(4, 10, 'z', [rx, ry, z0 + 18], 12)]), M.brass, 'fuel_schrader_valve_' + tag));
    fuel.add(mesh(cyl(5, 8, 'z', [rx, ry, z0 + 26], 12), M.plasticBlack, 'fuel_schrader_cap_' + tag));
  }
  fuel.add(instanced(boltGeo(8), M.bolt, 'fuel_rail_bolts', [1, -1].flatMap((s) => [180, -10, -190].map((z) => { const [x, y] = railAt(s); return { p: [x, y + 9, z], dir: [0, 1, 0] }; }))));

  // ---------------- Valve covers, coils, plug wires ----------------
  R.covers = {}; R.coils = {}; R.coverBolts = {};
  for (const s of [1, -1]) {
    const tag = s > 0 ? 'L' : 'R';
    const bankCyl = cyls.filter((c) => c.s === s);
    const zMax = bankCyl[0].z + S / 2 + 12, zMin = bankCyl[3].z - S / 2 - 12;
    const inner = R.bank[tag];
    const cover = group('valve_cover_' + tag);
    const top = VT.railTop;
    // Cast cover: rounded profile (sloped sides, crowned top) extruded along the bank,
    // a flanged foot, cross ribs between cylinders and a raised centre rib for the bolts.
    const cbz = [0, 1, 2, 3].map((k) => zMax - 55 - k * (zMax - zMin - 110) / 3);
    cover.add(mesh(castCover(VT, s, zMin, zMax, cbz), M.coverCast, 'valve_cover_' + tag + '_body'));
    // rubber gasket in the rail: a frame round the open underside
    const cg = roundRectShape(-111, -(zMax + 1), 85, -(zMin - 1), 4);
    cg.holes.push(roundRectShape(-102, -(zMax - 7), 76, -(zMin + 7), 10));
    cover.add(mesh(plateXZ(cg, top - 0.9, 1.1, 0, 10), M.rubber, 'valve_cover_' + tag + '_gasket'));
    // engraved styling grooves along the top and sloped side (dark inlay lines)
    const grooves = [];
    for (const b of [-52, -45]) grooves.push(rboxAt(b - 1.3, b + 1.3, top + 45.4, top + 46.5, zMin + 40, zMax - 40, 0.5));
    cover.add(mesh(merge(grooves), M.gasket, 'valve_cover_' + tag + '_grooves'));
    if (s > 0) {
      const plate = new THREE.PlaneGeometry(236, 40); // large enough to read from the hero camera at 1080p
      plate.rotateX(-Math.PI / 2); plate.rotateY(Math.PI / 2); plate.scale(-1, 1, 1); // reads upright from the exhaust side
      cover.add(mesh(merge([rboxAt(-2, 42, top + 45, top + 48, -121, 121, 1.2)]), M.plasticBlack, 'firing_order_plate_base'));
      cover.add(mesh(plate, M.label, 'firing_order_plate', { pos: [20, top + 48.2, 0] }));
    }
    // cover bolts sit on black rubber grommet washers
    const grom = [0, 1, 2, 3].map((k) => cyl(11, 2.5, 'y', [-12, top + 51.5, zMax - 55 - k * (zMax - zMin - 110) / 3], 24));
    cover.add(mesh(merge(grom), M.rubber, 'valve_cover_grommets_' + tag));
    if (s < 0) {
      // knurled filler cap with a moulded grip bar and its marking
      const capP = [[0, 12], [20, 12], [24, 10.5], [30, 10], [31.5, 8], [31.5, 1], [29.5, 0], [0, 0]];
      const knurl = [];
      for (let k = 0; k < 36; k++) knurl.push(rboxAt(31, 32.6, 1.5, 8, -1.3, 1.3, 0.6).rotateY(k * Math.PI / 18));
      cover.add(mesh(merge([lathe(capP, 56), rboxAt(-22, 22, 11, 15, -4, 4, 2), ...knurl]).translate(30, top + 65, zMax - 60), M.plastic, 'oil_fill_cap'));
      const oil = new THREE.PlaneGeometry(20, 8).rotateX(-Math.PI / 2).rotateY(-Math.PI / 2);
      cover.add(mesh(oil, new THREE.MeshStandardMaterial({ map: labelTexture('OIL', 128, 52, '#c8cace', '#202224', false), roughness: 0.6 }), 'oil_fill_cap_mark', { pos: [16, top + 77.3, zMax - 60] }));
    }
    const cb = instanced(boltGeo(10), M.bolt, 'valve_cover_bolts_' + tag, [0, 1, 2, 3].map((k) => ({ p: [-12, top + 53, zMax - 55 - k * (zMax - zMin - 110) / 3], dir: [0, 1, 0] })));
    inner.add(cover); inner.add(cb);
    R.covers[tag] = cover; R.coverBolts[tag] = cb;

    // Coil packs on a formed steel bracket along the outer shoulder of the cover.
    const coils = group('coils_' + tag);
    const bt = top + 46; // bracket sits on the cover's outer shoulder
    // Formed steel bracket: a pressed tray with lightening slots between the coils, a
    // turned-down outer flange and a stiffening bead.
    const tray = roundRectShape(-114, -(zMax - 34), -70, -(zMin + 34), 6);
    for (let i = 0; i < 3; i++) { const zm = (bankCyl[i].z + bankCyl[i + 1].z) / 2; tray.holes.push(roundRectShape(-103, -(zm + 13), -83, -(zm - 13), 5)); }
    coils.add(mesh(merge([extrude(tray, 3.4, 0.9, 0, 6).rotateX(-Math.PI / 2).translate(0, bt - 3, 0), rboxAt(-116.5, -113, bt - 22, bt - 0.5, zMin + 37, zMax - 37, 1.6),
      cyl(2.2, zMax - zMin - 90, 'z', [-73.5, bt + 0.4, (zMin + zMax) / 2], 10)]), M.steelZinc, 'coil_bracket_' + tag));
    if (!R.coilGeo) { R.coilGeo = castCoil(); R.finGeo = rbox(33, 15, 2.1, 0.8); }
    coils.add(instanced(boltGeo(8), M.bolt, 'coil_bracket_bolts_' + tag, [zMin + 50, (zMin + zMax) / 2, zMax - 50].map((z) => ({ p: [-78, bt + 1, z], dir: [0, 1, 0] }))));
    for (const c of bankCyl) {
      const z = c.z;
      // moulded body (cast.js) with separate thin cooling fins across the top
      coils.add(mesh(R.coilGeo, M.coilPlastic, `coil_${c.n}`, { pos: [-91, bt, z] }));
      coils.add(instanced(R.finGeo, M.coilPlastic, `coil_${c.n}_fins`, [-15, -10, -5, 0, 5, 10, 15].map((dz) => ({ p: [-91, bt + 42, z + dz], spin: 0 }))));
      coils.add(instanced(boltGeo(7), M.bolt, `coil_${c.n}_bolts`, [{ p: [-91, bt + 10, z - 26], dir: [0, 1, 0] }, { p: [-91, bt + 10, z + 26], dir: [0, 1, 0] }]));
      coils.add(mesh(R.plugGeo, M.connector, `coil_${c.n}_connector`, { pos: [-91, bt + 27, z + 30] }));
      coils.add(mesh(rboxAt(-94, -88, bt + 33.5, bt + 37, z + 27, z + 38, 1), M.lockTab, `coil_${c.n}_lock`));
      // harness branch from the loom into the back of the plug
      coils.add(mesh(tube([[-60, bt + 54, z + 34], [-68, bt + 50, z + 52], [-84, bt + 36, z + 58], [-91, bt + 27, z + 47]], 3.2, 20, 8), M.hose, `coil_${c.n}_lead`));
      // plug wire: coil tower down beside the primary, tucked under to the plug
      const pts = [[-124, bt + 14, z], [-138, bt + 2, z + 14], [-152, 330, z + 34], [-160, 270, z + 36], [-170, 242, z + 16], [-168, 232, z + 2]];
      coils.add(mesh(tube(pts, 4.3, 48, 10), M.hose, `plug_wire_${c.n}`));
      coils.add(mesh(lathe([[0, 0], [9, 0], [10, 4], [10, 18], [7.5, 24], [5, 26]], 18).rotateZ(Math.PI / 2).translate(-118, bt + 14, z), M.bootRed, `coil_boot_${c.n}`));
      const boot = group(`plug_boot_${c.n}`);
      boot.add(mesh(lathe([[5, -4], [8.5, 0], [10, 6], [10, 28], [9, 30], [10, 32], [10, 40], [7, 46]], 20), M.bootRed, `plug_boot_${c.n}_sleeve`));
      boot.add(mesh(lathe([[3.5, -9], [5.6, -9], [5.6, -3], [3.5, -3]], 16), M.steelPolished, `plug_boot_${c.n}_terminal`));
      boot.position.set(-120 - 0.94 * 6, 248 - 0.34 * 6, z);
      boot.rotation.z = Math.atan2(0.94, -0.34);
      coils.add(boot);
    }
    // corrugated harness loom along the cover, inboard of the coils
    {
      const path = [[-60, bt + 54, zMax - 20], [-60, bt + 56, (zMax + zMin) / 2], [-60, bt + 54, zMin + 20], [-50, bt + 50, zMin - 6]];
      coils.add(mesh(tube(path, 5.5, 60, 12), M.loom, 'coil_harness_' + tag));
      const curve = new THREE.CatmullRomCurve3(path.map((p) => new THREE.Vector3(...p)));
      const rings = [];
      for (let k = 0; k <= 66; k++) { const P = curve.getPointAt(k / 66), T = curve.getTangentAt(k / 66); rings.push({ p: [P.x, P.y, P.z], dir: [T.x, T.y, T.z] }); }
      coils.add(instanced(new THREE.TorusGeometry(5.6, 1.1, 4, 10).rotateX(Math.PI / 2), M.loom, 'coil_harness_' + tag + '_ribs', rings));
      coils.add(instanced(new THREE.BoxGeometry(14, 4, 8), M.plasticBlack, 'coil_harness_' + tag + '_clips', [zMax - 70, (zMax + zMin) / 2, zMin + 70].map((z) => ({ p: [-60, bt + 50, z] }))));
    }
    inner.add(coils);
    R.coils[tag] = coils;
  }

  // ---------------- Headers ----------------
  // Long-tube 4-into-1: primaries of constant diameter drop down the block side, bundle
  // 2x2 behind the rear cylinder and merge into a cone collector. Routing slots are
  // assigned so no primary crosses another: front pipes take the inner slots, rear
  // pipes the outer, each pipe enters its slot before the pipes behind it descend.
  R.headers = {}; R.headerBolts = {};
  const PR = 19; // 1-1/2 in OD primary (styling, not spec): slimmer tubes, as on the reference
  for (const s of [1, -1]) {
    const tag = s > 0 ? 'L' : 'R';
    const hdr = group('header_' + tag);
    root.add(hdr);
    const bankCyl = cyls.filter((c) => c.s === s);
    const zEnd = bankCyl[3].z - 92; // bundle starts behind the last cylinder
    const zCone = zEnd - 46;
    const cx = 286, cy = -176, G = PR + 0.6; // bundle centre and half pitch (tubes just touch)
    const slots = [[cx - G, cy - G], [cx - G, cy + G], [cx + G, cy - G], [cx + G, cy + G]]; // in-bottom, in-top, out-bottom, out-top
    const parts = [], beads = [];
    const hotOf = (u) => 1 - 0.66 * Math.pow(u, 0.8) + 0.42 * smoothstep(0.78, 1, u);
    bankCyl.forEach((c, i) => {
      const z0 = c.z;
      // Leaves the port square to the flange, rolls over into the drop, then a second,
      // compound bend sweeps it back and inward to its slot in the bundle.
      const p0 = bankToXY(s, -113, 290), p1 = bankToXY(s, -142, 290), p2 = bankToXY(s, -176, 276);
      const [sx, sy] = slots[i];
      const drop = 20 - i * 26; // front tube drops lowest, rear tube turns back first
      const pts = [
        [p0[0], p0[1], z0], [p1[0], p1[1], z0], [p2[0], p2[1], z0 - 3], [s * 331, 60 + drop * 0.4, z0 - 10], [s * 333, -34 + drop, z0 - 24],
        [s * (sx + (333 - sx) * 0.42), sy + 44 + drop * 0.5, z0 - 58], [s * (sx + (333 - sx) * 0.06), sy + 6, z0 - 98], [s * sx, sy, z0 - 124], [s * sx, sy, zEnd],
        [s * (cx + (sx - cx) * 0.86), cy + (sy - cy) * 0.86, zCone + 4],
      ];
      const tg = withHeat(tubeU(pts, PR, 180, 24, 0.5), null, hotOf);
      // The outside of a bend runs cooler than the inside (thinner wall after bending,
      // more surface facing out): shade 'hot' by where the vertex sits around the bend.
      {
        const cv = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)), false, 'catmullrom', 0.5);
        const pos = tg.attributes.position, hot = tg.attributes.hot.array, P0 = new THREE.Vector3(), K = new THREE.Vector3(), V = new THREE.Vector3();
        for (let ring = 0; ring <= 180; ring++) {
          const t = ring / 180, e = 0.012;
          K.copy(cv.getTangent(Math.min(1, t + e))).sub(cv.getTangent(Math.max(0, t - e))); // points to the inside of the bend
          const bend = Math.min(1, K.length() * 9);
          K.normalize(); cv.getPoint(t, P0);
          for (let j = 0; j <= 24; j++) { const k = ring * 25 + j; V.fromBufferAttribute(pos, k).sub(P0).normalize(); hot[k] *= 1 - 0.13 * bend * (0.5 - 0.5 * V.dot(K)) * 2; }
        }
      }
      parts.push(tg);
      // one fine double weld seam where the bent sections are joined, and one at the flange
      const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));
      for (const t of [0.022, 0.4, 0.408]) {
        const P = curve.getPointAt(t), T = curve.getTangentAt(t);
        const bead = new THREE.TorusGeometry(PR + 0.15, t < 0.1 ? 1.3 : 0.55, 6, 40);
        bead.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), T));
        bead.translate(P.x, P.y, P.z);
        beads.push(withHeat(bead.toNonIndexed(), () => t, () => hotOf(t)));
      }
    });
    // Formed 4-into-1 collector: a sleeve over the bundle necking down to the outlet, with a rolled lip.
    const rb = G * Math.SQRT2 + PR + 1.2;
    const cone = lathe([[rb - 1.5, -2], [rb, 0], [rb, 20], [rb - 3, 44], [37, 104], [34, 122], [34, 196], [36, 199], [36, 204], [33, 204]], 56)
      .rotateX(-Math.PI / 2).translate(s * cx, cy, zCone + 12);
    const cn = cone.toNonIndexed(), cuv = cn.attributes.uv.array;
    parts.push(withHeat(cn, (k) => 1 + cuv[k * 2 + 1], (u) => 0.84 - 0.36 * (u - 1))); // hot at the merge, cooling to the outlet
    beads.push(withHeat(new THREE.TorusGeometry(34.3, 0.7, 6, 48).translate(s * cx, cy, zCone - 112).toNonIndexed(), () => 0.5, () => 0.8));
    const fixUV = (g) => { for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv', 'u', 'hot'].includes(k)) g.deleteAttribute(k); if (!g.attributes.normal) g.computeVertexNormals(); return g; };
    const hGeo = merge([...parts, ...beads].map(fixUV));
    const hMesh = mesh(hGeo, M.header, 'header_' + tag + '_primaries');
    hMesh.layers.enable(1); // glow pass
    hdr.add(hMesh);
    const zFl = zCone + 12 - 207;
    hdr.add(mesh(lathe([[33, 0], [47, 0], [48, 1], [48, 6], [47, 7], [33, 7]], 48).rotateX(-Math.PI / 2).translate(s * cx, cy, zFl + 7), M.steel, 'header_' + tag + '_collector_flange'));
    hdr.add(instanced(boltGeo(8), M.bolt, 'header_' + tag + '_collector_bolts', [0, 1, 2].map((k) => ({ p: [s * cx + 41 * Math.cos(k * 2.09 + 0.5), cy + 41 * Math.sin(k * 2.09 + 0.5), zFl], dir: [0, 0, -1] }))));
    hdr.add(mesh(merge([cyl(9, 22, 'y', [s * cx, cy + 46, zCone - 130], 16), cyl(12, 6, 'y', [s * cx, cy + 38, zCone - 130], 6)]), M.steel, 'o2_sensor_' + tag));
    // Flange on the head face: one thin laser-cut plate whose outline follows the ports
    // and bolt ears and necks down between cylinders.
    const { outer, inner } = bankFrame('header_' + tag + '_flange_frame', s);
    const up = [], dn = [];
    for (const c of bankCyl) {
      up.push([c.z + 41, 301], [c.z + 39, 317], [c.z - 39, 317], [c.z - 41, 301]);
      dn.push([c.z + 41, 279], [c.z + 39, 263], [c.z - 39, 263], [c.z - 41, 279]);
    }
    // shape x = -z so the extrusion, turned onto the bank's b axis, keeps its handedness
    const outline = filletPoly([...up, ...dn.reverse()].map(([z, a]) => [-z, a]), 9, 4);
    const fsh = new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y)));
    for (const c of bankCyl) fsh.holes.push(circlePath(-c.z, 290, PR - 1));
    inner.add(mesh(extrude(fsh, 8, 1, 0, 12).rotateY(Math.PI / 2).translate(-121, 0, 0), M.steelZinc, 'header_' + tag + '_flange'));
    inner.add(mesh(extrude(fsh, 1.4, 0, 0, 12).rotateY(Math.PI / 2).translate(-113.2, 0, 0), M.gasket, 'header_' + tag + '_gasket'));
    hdr.add(outer);
    const hb = [];
    for (const c of bankCyl) for (const dz of [-30, 30]) for (const a of [275, 305]) {
      const [x, y] = bankToXY(s, -121, a);
      hb.push({ p: [x, y, c.z + dz], dir: [s * Math.SQRT1_2, -Math.SQRT1_2, 0] });
    }
    const hbm = instanced(boltGeo(9), M.bolt, 'header_bolts_' + tag, hb);
    root.add(hbm);
    R.headers[tag] = hdr; R.headerBolts[tag] = hbm;
  }

  // ---------------- Timing set (chain + sprockets) ----------------
  const timing = group('timing_set');
  root.add(timing);
  const pitch = 9.525; // 3/8 in chain (estimate, common for LS)
  const rC = pitch / (2 * Math.sin(Math.PI / 24)), rK = pitch / (2 * Math.sin(Math.PI / 48));
  const zT = zF + 12;
  {
    const crankSp = group('crank_sprocket');
    crankSp.add(mesh(extrude(sprocketShape(24, rC - 3.5, rC + 3.2, [circlePath(0, 0, 23)]), 10, 0.6, zT - 5, 4), M.steelPolished, 'crank_sprocket_teeth'));
    crankSp.add(mesh(lathe([[22.5, -7], [30, -7], [30, 7], [22.5, 7]], 40).rotateX(Math.PI / 2).translate(0, 0, zT), M.steel, 'crank_sprocket_hub'));
    timing.add(crankSp);
    const holes = [];
    for (let i = 0; i < 6; i++) holes.push(circlePath(48 * Math.cos(i * Math.PI / 3), 48 * Math.sin(i * Math.PI / 3), 13));
    holes.push(circlePath(0, 0, 10));
    const camSp = group('cam_sprocket');
    camSp.add(mesh(extrude(sprocketShape(48, rK - 3.5, rK + 3.2, holes), 9, 0.6, zT - 4.5, 4), M.steelPolished, 'cam_sprocket_teeth'));
    camSp.add(mesh(cyl(24, 14, 'z', [0, 0, zT + 2], 32), M.steel, 'cam_sprocket_hub'));
    camSp.add(instanced(boltGeo(12), M.bolt, 'cam_sprocket_bolt', [{ p: [0, 0, zT + 9], dir: [0, 0, 1] }]));
    camSp.position.y = D.camToCrank;
    timing.add(camSp);
    camSp.add(mesh(lathe([[30, 0], [40, 0], [40, 3], [30, 3]], 4 * 6).rotateX(Math.PI / 2).translate(0, 0, zT + 8), M.steelDark, 'cam_4x_target'));
    R.crankSprocket = crankSp; R.camSprocket = camSp;
    const path = beltPath([{ c: [0, 0], r: rC, side: 1 }, { c: [0, D.camToCrank], r: rK, side: 1 }], 1);
    const nLinks = Math.round(path.length / pitch);
    const plateGeo = rbox(pitch + 4.5, 8.6, 1.6, 0.7);
    const pinGeo = cyl(2.2, 13, 'z', [0, 0, 0], 8);
    const outerPl = new THREE.InstancedMesh(plateGeo, M.chain, nLinks * 2); outerPl.name = 'timing_chain_plates';
    const pinsM = new THREE.InstancedMesh(pinGeo, M.steelPolished, nLinks); pinsM.name = 'timing_chain_pins';
    outerPl.castShadow = pinsM.castShadow = true;
    timing.add(outerPl, pinsM);
    R.chain = { path, n: nLinks, pitch: path.length / nLinks, plates: outerPl, pins: pinsM, z: zT, rCrank: rC, rCam: rK };
    timing.add(mesh(rboxAt(-rC - 18, -rC - 8, 20, 95, zT - 8, zT + 8, 4), M.plastic, 'chain_tensioner_shoe'));
  }

  // ---------------- Oil pump and pickup ----------------
  // On the crank nose in front of the sprocket; the pickup tube runs back under the
  // front main cap and down into the sump.
  {
    const pump = group('oil_pump');
    pump.add(mesh(castOilPump(zF), M.aluCast, 'oil_pump_body'));
    pump.add(mesh(lathe([[23.6, 0], [35.4, 0], [35.4, 1.2], [23.6, 1.2]], 40).rotateX(Math.PI / 2).translate(0, 0, zF + 27.5), M.steelZinc, 'oil_pump_cover_plate'));
    pump.add(instanced(boltGeo(7), M.bolt, 'oil_pump_bolts', OIL_PUMP_BOLTS.map(([x, y]) => ({ p: [x, y, zF + 26], dir: [0, 0, 1] }))));
    pump.add(mesh(tube([[0, -64, zF + 25], [0, -76, zF + 20], [0, -79, zF + 8], [0, -80, zF - 12], [0, -82, 232], [0, -108, 206], [0, -120, 120], [0, -124, -30], [0, -150, -58], [0, -196, -60]], 7, 110, 14), M.steelZinc, 'oil_pickup_tube'));
    pump.add(mesh(lathe([[7, 0], [9, -1], [23, -8], [24.5, -11], [24.5, -14], [23, -14], [23, -11.5], [0, -11.5]], 32).translate(0, -196, -60), M.steelZinc, 'oil_pickup_bell'));
    pump.add(mesh(lathe([[0, -13.2], [23, -13.2]], 24).translate(0, -196, -60), M.steelDark, 'oil_pickup_screen'));
    root.add(pump);
    R.oilPump = pump;
  }

  // ---------------- Front cover ----------------
  // Cast cover with a raised inner panel, stiffening ribs, bolt bosses and the cam sensor.
  const fcover = group('front_cover');
  root.add(fcover);
  {
    const half = [[0, -96], [100, -96], [114, -60], [112, 10], [100, 80], [96, 150], [78, 205], [40, 232], [0, 236]];
    const mk = (k) => { const all = [...half, ...half.slice(1, -1).reverse().map(([x, y]) => [-x, y])]; return new THREE.Shape(all.map(([x, y]) => new THREE.Vector2(x * k, y * k + (1 - k) * 60))); };
    const fb = FRONT_COVER_BOLTS;
    castFrontCover(zF).forEach((g, i) => fcover.add(mesh(g, M.aluCast, 'front_cover_body_' + 'LTRB'[i])));
    // gasket: a frame on the sealing rail only, the cover is open behind it
    const gsh = mk(1.0);
    gsh.holes.push(new THREE.Path(mk(1.0).getPoints().map((v) => new THREE.Vector2(v.x * 0.937, (v.y - 70) * 0.956 + 70))));
    fcover.add(mesh(extrude(gsh, 1.5, 0, zF, 24), M.gasket, 'front_cover_gasket'));
    fcover.add(mesh(new THREE.PlaneGeometry(52, 13), castMark('6.2 L'), 'front_cover_cast_mark', { pos: [0, 92, zF + 37.4], cast: false }));
    fcover.add(mesh(lathe([[24, 0], [30.6, 0], [30.6, 5], [29, 6.5], [24, 6.5]], 48).rotateX(Math.PI / 2).translate(0, 0, zF + 30), M.rubber, 'front_seal_boss')); // lip seal, recessed in its housing
    fcover.add(mesh(merge([cyl(13, 12, 'z', [56, 168, zF + 48], 24), rboxAt(44, 86, 160, 176, zF + 48, zF + 60, 4)]), M.plastic, 'cam_sensor'));
    R.frontCoverBolts = instanced(boltGeo(9), M.bolt, 'front_cover_bolts', fb.map(([x, y]) => ({ p: [x, y, zF + 38], dir: [0, 0, 1] })));
    root.add(R.frontCoverBolts);
  }

  // ---------------- Balancer, accessories, belt ----------------
  // Accessory layout follows the C6 Corvette LS3 arrangement as far as I could confirm:
  // water pump centre top, alternator low on the driver side, power steering pump high on
  // the passenger side, one idler and a spring tensioner. Exact positions are approximate,
  // and the A/C compressor is left off.
  const balancer = group('balancer');
  root.add(balancer);
  {
    // Damper: steel hub, bonded elastomer ring, cast inertia ring with a timing scale.
    const zb = 303;
    balancer.add(mesh(lathe([[76, 0], [99, 0], [101, 2], [101, 12], [99.6, 13], [99.6, 15], [101, 16], [101, 28], [99, 30], [76, 30]], 96).rotateX(Math.PI / 2).translate(0, 0, zb), M.iron, 'balancer_inertia_ring'));
    balancer.add(mesh(lathe([[70, 1.5], [76, 1.5], [76, 28.5], [70, 28.5]], 72).rotateX(Math.PI / 2).translate(0, 0, zb), M.rubber, 'balancer_rubber'));
    balancer.add(mesh(lathe([[30, 0], [70, 0], [70, 30], [52, 30], [48, 26], [30, 26]], 72).rotateX(Math.PI / 2).translate(0, 0, zb), M.steelDark, 'balancer_damper_hub'));
    balancer.add(mesh(merge([pulleyRim(95, 26, 6, beltZ - 13), pulleyWeb(95, beltZ, 5, 7)]), M.pulleyBlack, 'balancer_pulley'));
    balancer.add(mesh(lathe([[12, 0], [33, 0], [34, 1.5], [34, 9], [30, 12], [12, 12]], 48).rotateX(Math.PI / 2).translate(0, 0, beltZ + 12), M.steel, 'balancer_hub'));
    balancer.add(mesh(lathe([[11, 0], [26, 0], [27, 1], [27, 3.2], [11, 3.2]], 40).rotateX(Math.PI / 2).translate(0, 0, beltZ + 24), M.steelZinc, 'balancer_washer'));
    balancer.add(instanced(boltGeo(22), M.boltBlack, 'balancer_bolt', [{ p: [0, 0, beltZ + 27], dir: [0, 0, 1] }]));
    // timing scale cut into the inertia ring: a long TDC mark and short marks every 2 degrees
    const marks = [rboxAt(-1.2, 1.2, 96, 101.4, zb + 1, zb + 29, 0.4)];
    for (let k = 1; k <= 8; k++) marks.push(rboxAt(-0.6, 0.6, 99.5, 101.3, zb + 17, zb + (k % 4 ? 23 : 27), 0.3).rotateZ(k * 2 * DEG));
    balancer.add(mesh(merge(marks), M.ceramic, 'balancer_mark'));
  }
  R.balancer = balancer;
  const acc = group('accessories');
  root.add(acc);
  const pul = {};
  const addPulley = (name, x, y, r, side, mat, extra) => {
    const g = group(name);
    g.position.set(x, y, 0);
    if (side > 0) g.add(mesh(merge([pulleyRim(r, 26, 6, beltZ - 13), pulleyWeb(r, beltZ, 5, 4)]), mat, name + '_ribbed'));
    else g.add(mesh(merge([
      lathe([[r - 6, 0], [r + 3, 0], [r + 3, 2], [r, 3], [r, 23], [r + 3, 24], [r + 3, 26], [r - 6, 26]], 48).rotateX(Math.PI / 2).scale(1, 1, -1).translate(0, 0, beltZ + 13),
      pulleyWeb(r, beltZ, 5, 4),
    ]), mat, name + '_smooth'));
    g.add(instanced(boltGeo(10), M.bolt, name + '_bolt', [{ p: [0, 0, beltZ + 12], dir: [0, 0, 1] }]));
    if (extra) extra(g);
    acc.add(g);
    pul[name] = { obj: g, r, side, c: [x, y] };
    return g;
  };
  // water pump: housing, outlets to each head, inlet neck (separate meshes keep bounds tight)
  // one casting: body with volute, bearing nose, both outlets, inlet neck (cast.js)
  acc.add(mesh(castWaterPump(), M.aluCast, 'water_pump_body'));
  acc.add(mesh(merge([lathe([[0, 0], [34, 0], [34, 6], [30, 10], [30, 24], [24, 30], [0, 30]], 40).rotateZ(Math.PI).translate(-74, 152, 300), cyl(6, 10, 'y', [-50, 130, 300], 12)]), M.alu, 'thermostat_housing'));
  acc.add(instanced(boltGeo(8), M.bolt, 'thermostat_bolts', [[-104, 150], [-44, 150]].map(([x, y]) => ({ p: [x, y - 6, 300], dir: [0, -1, 0] }))));
  acc.add(mesh(lathe([[0, 0], [17, 0], [17, 34], [15, 36], [0, 36]], 28).rotateZ(Math.PI).translate(-74, 122, 300), M.hose, 'radiator_hose_stub'));
  acc.add(mesh(merge([lathe([[18, 0], [19.5, 0], [19.5, 9], [18, 9]], 32).rotateZ(Math.PI).translate(-74, 108, 300), rboxAt(-6, 6, -4, 4, 0, 14, 1.5).translate(-74 + 19, 104, 300)]), M.steelPolished, 'hose_clamp'));
  acc.add(instanced(boltGeo(9), M.bolt, 'water_pump_bolts', PUMP_BOLTS.map(([x, y]) => ({ p: [x, y, 338], dir: [0, 0, 1] }))));
  acc.add(instanced(boltGeo(8), M.bolt, 'water_pump_foot_bolts', PUMP_FOOT_BOLTS.map(([x, y]) => ({ p: [x, y, 262.6], dir: [0, 0, 1] }))));
  {
    // impeller in the open back of the housing: a disc with swept-back vanes on its shaft
    const imp = [lathe([[7, 0], [36, 0], [36, 1.8], [14, 4.5], [7, 4.5]], 40).rotateX(Math.PI / 2).translate(0, 0, 297.5), cyl(7, 46, 'z', [0, 0, 320], 16)];
    for (let i = 0; i < 7; i++) imp.push(rboxAt(0, 25, -1.2, 1.2, 290.5, 298, 0.5).rotateZ(-0.75).translate(12, 0, 0).rotateZ(i * 2 * Math.PI / 7));
    acc.add(mesh(merge(imp).translate(0, 222, 0), M.steelZinc, 'water_pump_impeller'));
  }
  // the pulley bolts to a flange on the pump shaft
  addPulley('water_pump_pulley', 0, 222, 72, 1, M.pulleySilver, (g) => g.add(mesh(lathe([[7, 0], [26, 0], [26, 3.5], [14, 6], [7, 6]], 32).rotateX(Math.PI / 2).translate(0, 0, 340), M.steel, 'water_pump_pulley_flange')));
  // alternator: driver side, below the head front
  const ax = 196, ay = 118;
  // die-cast shells with vent windows (cast.js); stator laminations and copper show through
  acc.add(mesh(castAlternator(ax, ay), M.aluCast, 'alternator_case'));
  acc.add(mesh(lathe([[40, 0], [60.5, 0], [60.5, 6], [40, 6]], 48).rotateX(Math.PI / 2).translate(0, 0, 296).translate(ax, ay, 0), M.steelDark, 'alternator_stator'));
  acc.add(mesh(lathe([[30, 0], [57, 0], [57, 58], [30, 58]], 40).rotateX(Math.PI / 2).translate(ax, ay, 266), M.bearing, 'alternator_windings'));
  acc.add(mesh(lathe([[0, 0], [33, 0], [35, 2], [35, 7], [0, 7]], 40).rotateX(-Math.PI / 2).translate(ax, ay, 247), M.plastic, 'alternator_rear_cover'));
  acc.add(instanced(boltGeo(7), M.bolt, 'alternator_through_bolts', [0.9, 3.0, 5.1].map((a) => ({ p: [ax + 52 * Math.cos(a), ay + 52 * Math.sin(a), 332.6], dir: [0, 0, 1] }))));
  const fan = [];
  for (let i = 0; i < 12; i++) fan.push(rboxAt(14, 34, -1.2, 1.2, 341, 346, 0.6).rotateZ(i * Math.PI / 6 + 0.2).translate(ax, ay, 0));
  acc.add(mesh(merge(fan), M.steelDark, 'alternator_fan'));
  acc.add(mesh(merge([cyl(5, 14, 'z', [ax + 30, ay - 36, 260], 12), cyl(8, 4, 'z', [ax + 30, ay - 36, 266], 6)]), M.brass, 'alternator_b_plus_stud'));
  acc.add(mesh(rboxAt(ax + 40, ax + 70, ay - 70, ay - 46, 270, 300, 4), M.connector, 'alternator_plug'));
  acc.add(mesh(merge([rboxAt(120, 150, 40, 200, 254, 266, 6), rboxAt(150, 250, 40, 64, 254, 266, 6)]), M.alu, 'alternator_bracket'));
  addPulley('alternator_pulley', ax, ay, 30, 1, M.steelDark, (g) => g.add(mesh(cyl(18, 30, 'z', [0, 0, 336], 20), M.steelDark, 'alternator_shaft_nut')));
  addPulley('idler_pulley', 152, 256, 38, -1, M.pulleyBlack);
  addPulley('tensioner_pulley', -176, 108, 36, -1, M.pulleyBlack);
  acc.add(mesh(castTensioner(), M.aluCast, 'tensioner_body'));
  acc.add(instanced(boltGeo(9), M.bolt, 'tensioner_bolts', [[-118, 30, 309.6], [-170, 14, 309.6]].map((p) => ({ p, dir: [0, 0, 1] }))));
  acc.add(instanced(boltGeo(13), M.boltBlack, 'tensioner_pivot_bolt', [{ p: [-150, 50, 337], dir: [0, 0, 1] }]));
  addPulley('ps_pump_pulley', -186, 256, 55, 1, M.pulleyBlack);
  acc.add(mesh(lathe([[10, 0], [48, 0], [52, 8], [52, 70], [44, 78], [10, 78]], 40).rotateX(-Math.PI / 2).translate(-186, 256, 326), M.alu, 'ps_pump_body'));
  acc.add(mesh(cyl(44, 30, 'z', [-186, 270, 244], 32), M.plastic, 'ps_reservoir'));
  acc.add(mesh(cyl(20, 10, 'z', [-186, 300, 264], 24), M.plastic, 'ps_reservoir_cap'));
  acc.add(mesh(merge([rboxAt(-250, -140, 200, 300, 254, 264, 6)]), M.alu, 'ps_bracket'));
  const beltCircles = [
    { name: 'balancer', c: [0, 0], r: 95, side: 1 },
    { name: 'alternator_pulley', ...pul.alternator_pulley },
    { name: 'idler_pulley', ...pul.idler_pulley },
    { name: 'water_pump_pulley', ...pul.water_pump_pulley },
    { name: 'ps_pump_pulley', ...pul.ps_pump_pulley },
    { name: 'tensioner_pulley', ...pul.tensioner_pulley },
  ];
  const bp = beltPath(beltCircles.map(({ c, r, side }) => ({ c, r: r + 0.5, side })), 2);
  const belt = mesh(ribbonGeo(bp, 22, 5, beltZ), M.belt, 'serpentine_belt');
  root.add(belt);
  R.belt = { mesh: belt, path: bp, pulleys: beltCircles.slice(1).map((p) => ({ obj: pul[p.name].obj, r: p.r, side: p.side })), crankR: 95 };
  R.accessories = acc;

  // ---------------- Dipstick, sensors on the block ----------------
  {
    const dip = group('dipstick');
    dip.add(mesh(tube([[140, -60, 180], [150, 20, 200], [176, 140, 230], [190, 210, 246]], 5, 40, 10), M.steelPolished, 'dipstick_tube'));
    dip.add(mesh(merge([lathe([[0, 0], [8, 0], [8, 10], [0, 10]], 16).translate(190, 212, 246), rboxAt(182, 198, 222, 246, 240, 252, 6)]), M.dipYellow, 'dipstick_handle'));
    dip.add(mesh(rboxAt(132, 146, -64, -50, 168, 192, 3), M.alu, 'dipstick_boss'));
    dip.add(instanced(boltGeo(7), M.bolt, 'dipstick_bracket_bolt', [{ p: [170, 116, 222], dir: [0.7, 0, 0.7] }]));
    root.add(dip);
    R.dipstick = dip;
    const sens = group('block_sensors');
    // crank position sensor on the passenger side, rear; oil pressure sender at the rear
    sens.add(mesh(merge([cyl(11, 26, 'x', [-148, -20, -170], 16), rboxAt(-178, -160, -30, -10, -182, -158, 3)]), M.plastic, 'crank_position_sensor'));
    sens.add(mesh(rboxAt(-184, -176, -28, -12, -178, -162, 1.5), M.lockTab, 'crank_position_sensor_lock'));
    sens.add(mesh(tube([[-180, -20, -170], [-200, -10, -120], [-196, 20, -40]], 3, 20, 8), M.loom, 'crank_sensor_lead'));
    sens.add(mesh(merge([cyl(13, 14, 'y', [0, 180, zR + 36], 6), cyl(10, 22, 'y', [0, 198, zR + 36], 20)]), M.steelDark, 'oil_pressure_sender'));
    root.add(sens);
  }

  // ---------------- Oil pan, filter ----------------
  const pan = group('oil_pan');
  root.add(pan);
  {
    const pbz = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => zF - 20 - i * (2 * zF - 40) / 7);
    pan.add(mesh(castPan(zF, zR, pbz), M.aluCast, 'oil_pan_body'));
    // gasket: a frame on the rail with the bolt holes, so the open pan shows its inside
    const gsh = roundRectShape(-138, -(zF - 3), 138, -(zR + 3), 6);
    gsh.holes.push(roundRectShape(-121.5, -(zF - 16.5), 121.5, -(zR + 16.5), 20));
    for (const z of pbz) for (const sx of [1, -1]) gsh.holes.push(circlePath(sx * 134, -z, 4.6));
    pan.add(mesh(plateXZ(gsh, -96.5, 1.5, 0, 12), M.gasket, 'oil_pan_gasket'));
    // Sheet steel baffle bolted over the sump: keeps the oil round the pickup under
    // braking and cornering. A large opening for the pickup, slots for the oil to drain back.
    const bsh = roundRectShape(-97, -41, 97, 217, 22);
    bsh.holes.push(circlePath(0, 60, 36));
    for (const z of [-118, -146, -174]) for (const x of [-52, 52]) bsh.holes.push(roundRectShape(x - 30, -z - 5, x + 30, -z + 5, 4.5));
    for (const x of [-52, 52]) bsh.holes.push(roundRectShape(x - 30, -5 - 5, x + 30, -5 + 5, 4.5));
    for (const [x, z] of PAN_BAFFLE_BOLTS) bsh.holes.push(circlePath(x, -z, 3.4));
    pan.add(mesh(plateXZ(bsh, -150, 1.6, 0.3, 8), M.steelZinc, 'oil_pan_baffle'));
    pan.add(instanced(boltGeo(7), M.bolt, 'oil_pan_baffle_bolts', PAN_BAFFLE_BOLTS.map(([x, z]) => ({ p: [x, -148.4, z], dir: [0, 1, 0] }))));
    pan.add(instanced(boltGeo(12), M.bolt, 'oil_drain_plug', [{ p: [0, -237.6, -80], dir: [0, -1, 0] }]));
    pan.add(mesh(rboxAt(140, 150, -148, -132, -132, -108, 3), M.connector, 'oil_level_sensor'));
    const filter = group('oil_filter');
    const fg = lathe([[0, 0], [36, 0], [38, 4], [38, 88], [35, 96], [0, 96]], 48);
    filter.add(mesh(fg, M.filterPaint, 'oil_filter_can'));
    filter.add(mesh(new THREE.CylinderGeometry(38.5, 38.5, 24, 64, 1, true).translate(0, 36, 0), M.filterLabel, 'oil_filter_label'));
    const flutes = [];
    for (let k = 0; k < 24; k++) flutes.push(rboxAt(-1.5, 1.5, 84, 95, 36, 39, 0.5).rotateY(k * Math.PI / 12));
    filter.add(mesh(merge(flutes), M.filterPaint, 'oil_filter_wrench_flats'));
    filter.add(mesh(lathe([[30, 100], [40, 100], [40, 104], [30, 104]], 40), M.steelDark, 'oil_filter_gasket'));
    filter.position.set(-96, -184, 180); filter.rotation.x = Math.PI; // hangs straight down
    pan.add(filter);
  }
  const pb = [];
  for (let i = 0; i < 8; i++) { const z = zF - 20 - i * (2 * zF - 40) / 7; pb.push({ p: [134, -109.3, z], dir: [0, -1, 0] }, { p: [-134, -109.3, z], dir: [0, -1, 0] }); }
  R.panBolts = instanced(boltGeo(9), M.bolt, 'oil_pan_bolts', pb);
  root.add(R.panBolts);
  R.pan = pan;

  // ---------------- Rear: rear cover + flexplate ----------------
  const rear = group('rear_cover');
  rear.add(mesh(castRearCover(zR), M.aluCast, 'rear_cover_body'));
  rear.add(instanced(boltGeo(8), M.bolt, 'rear_cover_bolts', REAR_COVER_BOLTS.map(([x, y]) => ({ p: [x, y, zR - 29.6], dir: [0, 0, -1] }))));
  rear.add(mesh(lathe([[50, 0], [61, 0], [61, 4], [50, 4]], 48).rotateX(-Math.PI / 2).translate(0, 0, zR - 31), M.rubber, 'rear_main_seal'));
  root.add(rear);
  R.rearCover = rear;
  const flex = group('flexplate');
  {
    // Thin stamped plate: a flat centre on the crank flange, a dished step, then the web
    // out to the rim with kidney windows and the three converter bolt holes. The starter
    // ring gear is its own toothed ring welded round the rim.
    const zc = zR - 41;
    const centre = new THREE.Shape(); centre.absarc(0, 0, 52, 0, Math.PI * 2, false);
    centre.holes.push(circlePath(0, 0, 17.5));
    for (let i = 0; i < 6; i++) centre.holes.push(circlePath(36 * Math.cos(i * Math.PI / 3), 36 * Math.sin(i * Math.PI / 3), 5.2));
    const web = new THREE.Shape(); web.absarc(0, 0, 146.5, 0, Math.PI * 2, false);
    web.holes.push(circlePath(0, 0, 62));
    for (let i = 0; i < 6; i++) web.holes.push(windowPath(78, 114, (i * 60 + 12) * DEG, (i * 60 + 48) * DEG, 9));
    for (let i = 0; i < 3; i++) web.holes.push(circlePath(130 * Math.cos(i * 2.0944), 130 * Math.sin(i * 2.0944), 6.5));
    flex.add(mesh(merge([
      extrude(centre, 4, 0.5, zc, 12),
      lathe([[51, zc + 1], [51, zc + 4], [63, zc - 1], [63, zc - 4]], 56).rotateX(Math.PI / 2),
      extrude(web, 3, 0.5, zc - 4, 10),
      lathe([[70, zc - 4], [72, zc - 5.2], [75, zc - 5.2], [77, zc - 4]], 56).rotateX(Math.PI / 2), // stamped stiffening bead
    ]), M.steel, 'flexplate_plate'));
    flex.add(mesh(extrude(sprocketShape(168, 149.2, 154, [circlePath(0, 0, 145.4)]), 10, 0.5, zc - 8, 48), M.steelDark, 'flexplate_ring_gear'));
    flex.add(instanced(boltGeo(10), M.bolt, 'flexplate_bolts', [0, 1, 2, 3, 4, 5].map((i) => ({ p: [36 * Math.cos(i * Math.PI / 3), 36 * Math.sin(i * Math.PI / 3), zR - 41], dir: [0, 0, -1] }))));
  }
  root.add(flex);
  R.flexplate = flex;

  // ---------------- Stand ----------------
  // Low cradle stand like the reference: two floor rails with feet, cross tubes at the
  // ends, and on each side a vertical post plus a raked brace up to a saddle bolted to
  // the block's mount pads. Crank centre sits 0.52 m above the floor.
  const stand = group('engine_stand');
  const floorY = -520;
  R.floorY = floorY;
  {
    const RX = 178;
    castStand(floorY, RX).forEach((g, i) => stand.add(mesh(g, M.standPaint, 'stand_' + ['side_L', 'arm_LF', 'arm_LR', 'side_R', 'arm_RF', 'arm_RR', 'cross_front', 'cross_rear'][i])));
    // moulded end caps on the rails, levelling feet under them, anchor bolts on top
    const caps = [], pads = [], anchors = [];
    for (const sx of [1, -1]) for (const z of [-470, 470]) {
      caps.push(rboxAt(sx * RX - 21.5, sx * RX + 21.5, floorY + 6.5, floorY + 49.5, z - 12 + Math.sign(z) * 16, z + 12 + Math.sign(z) * 16, 7));
      pads.push(rboxAt(sx * RX - 30, sx * RX + 30, floorY, floorY + 9, z - 46 - Math.sign(z) * 20, z + 46 - Math.sign(z) * 20, 4));
      anchors.push({ p: [sx * RX, floorY + 48, z - Math.sign(z) * 30], dir: [0, 1, 0] });
    }
    stand.add(mesh(merge(caps), M.plasticBlack, 'stand_end_caps'));
    stand.add(mesh(merge(pads), M.padRubber, 'stand_feet'));
    stand.add(instanced(boltGeo(14), M.bolt, 'stand_anchor_bolts', anchors));
    const sb = [];
    for (const sx of [1, -1]) for (const z of [-135, -105, 105, 135]) sb.push({ p: [sx * (RX + 20), -59, z], dir: [sx, 0, 0] });
    stand.add(instanced(boltGeo(12), M.boltBlack, 'stand_bolts', sb));
  }
  root.add(stand);
  R.stand = stand;
}
