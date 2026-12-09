// Small procedural geometry helpers shared by the part builders. All sizes in mm.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export { THREE, mergeGeometries };
export const DEG = Math.PI / 180;

export function mesh(geo, mat, name, opts = {}) {
  const m = new THREE.Mesh(geo, mat);
  m.name = name;
  m.castShadow = opts.cast !== false;
  m.receiveShadow = opts.receive !== false;
  if (opts.pos) m.position.set(...opts.pos);
  if (opts.rot) m.rotation.set(...opts.rot);
  return m;
}

export function group(name, children = []) {
  const g = new THREE.Group();
  g.name = name;
  children.forEach((c) => c && g.add(c));
  return g;
}

// Box with rounded edges, so nothing reads as a raw CG cube.
export function rbox(w, h, d, r = 3, seg = 2) {
  r = Math.min(r, w / 2 - 0.01, h / 2 - 0.01, d / 2 - 0.01);
  return new RoundedBoxGeometry(w, h, d, seg, r);
}

// Box placed by its min/max corners.
export function rboxAt(x0, x1, y0, y1, z0, z1, r = 3) {
  const g = rbox(x1 - x0, y1 - y0, z1 - z0, r);
  g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  return g;
}

// Cylinder along an axis ('x','y','z') centred at c.
export function cyl(r, len, axis = 'y', c = [0, 0, 0], seg = 32, r2 = r) {
  const g = new THREE.CylinderGeometry(r2, r, len, seg);
  if (axis === 'x') g.rotateZ(-Math.PI / 2);
  if (axis === 'z') g.rotateX(Math.PI / 2);
  g.translate(...c);
  return g;
}

// Lathe from (radius, y) pairs, revolved about Y.
export function lathe(pts, seg = 48) {
  return new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(Math.max(r, 0.001), y)), seg);
}

// Shape helper: rounded rectangle path.
export function roundRectShape(x0, y0, x1, y1, r) {
  const s = new THREE.Shape();
  s.moveTo(x0 + r, y0);
  s.lineTo(x1 - r, y0); s.quadraticCurveTo(x1, y0, x1, y0 + r);
  s.lineTo(x1, y1 - r); s.quadraticCurveTo(x1, y1, x1 - r, y1);
  s.lineTo(x0 + r, y1); s.quadraticCurveTo(x0, y1, x0, y1 - r);
  s.lineTo(x0, y0 + r); s.quadraticCurveTo(x0, y0, x0 + r, y0);
  return s;
}

export function circlePath(x, y, r, cw = true) {
  const p = new THREE.Path();
  p.absarc(x, y, r, 0, Math.PI * 2, cw);
  return p;
}

// Extrude a shape along +Z from z0 by depth, with a small bevel.
export function extrude(shape, depth, bevel = 1.5, z0 = 0, curveSegments = 24) {
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(depth - 2 * bevel, 0.1), bevelEnabled: bevel > 0,
    bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments,
  });
  g.translate(0, 0, z0 + bevel);
  return g;
}

// Hex bolt head with washer face, pointing along +Y, base at y=0.
export function boltGeo(size = 10) {
  // Flanged hex bolt: chamfered hex head on a flange washer face, with a short stub
  // of thread showing under the flange.
  const R = size * 0.75 / Math.cos(Math.PI / 6) * 0.866; // across-corners radius
  const body = new THREE.CylinderGeometry(R, R, size * 0.5, 6, 1, false).translate(0, size * 0.18 + size * 0.25, 0);
  const crown = new THREE.CylinderGeometry(R * 0.8, R, size * 0.1, 6, 1, false).translate(0, size * 0.18 + size * 0.55, 0);
  const cap = new THREE.CircleGeometry(R * 0.8, 6).rotateX(-Math.PI / 2).rotateY(Math.PI / 6 * 0).translate(0, size * 0.18 + size * 0.6, 0);
  const flange = new THREE.LatheGeometry([[R * 0.5, 0], [R * 1.28, 0], [R * 1.3, size * 0.08], [R * 1.12, size * 0.18], [R * 0.6, size * 0.18]].map(([a, b]) => new THREE.Vector2(a, b)), 24);
  [body, crown].forEach((g) => g.rotateY(Math.PI / 6));
  const g = mergeGeometries([body.toNonIndexed(), crown.toNonIndexed(), cap.toNonIndexed(), flange.toNonIndexed()]);
  g.computeVertexNormals();
  return g;
}

// Many identical small parts in one draw call. Each transform is
// {p:[x,y,z], dir:[x,y,z] (bolt axis, default +Y), s:scale}.
export function instanced(geo, mat, name, list) {
  const im = new THREE.InstancedMesh(geo, mat, list.length);
  im.name = name;
  im.castShadow = true; im.receiveShadow = true;
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
  list.forEach((t, i) => {
    const dir = new THREE.Vector3(...(t.dir || [0, 1, 0])).normalize();
    q.setFromUnitVectors(up, dir);
    // every fastener sits at its own turn, so repeated bolts never look cloned
    const spin = t.spin ?? ((i * 2.399 + name.length) % (Math.PI / 3));
    q.multiply(new THREE.Quaternion().setFromAxisAngle(up, spin));
    const s = t.s ?? 1;
    m4.compose(new THREE.Vector3(...t.p), q, new THREE.Vector3(s, s, s));
    im.setMatrixAt(i, m4);
  });
  // slight per-instance tone variation (zinc and oxide finishes are never uniform)
  const col = new THREE.Color();
  for (let i = 0; i < list.length; i++) { const k = 0.9 + 0.2 * (((i * 7919 + name.length * 31) % 97) / 97); im.setColorAt(i, col.setRGB(k, k, k)); }
  im.userData.count = list.length;
  return im;
}

// Tube along smooth points.
export function tube(points, r, segs = 64, radial = 16, tension = 0.5) {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), false, 'catmullrom', tension);
  return new THREE.TubeGeometry(curve, segs, r, radial, false);
}

// Belt / chain path: closed loop around circles. Each circle {c:[x,y], r, side}
// side +1 = circle on the inside of the loop (belt wraps its rim), -1 = back-side idler.
// The loop runs counter-clockwise in the X/Y plane. Returns a sampler.
export function beltPath(circles, step = 2) {
  const n = circles.length;
  const tang = [];
  for (let i = 0; i < n; i++) {
    const A = circles[i], B = circles[(i + 1) % n];
    const dx = B.c[0] - A.c[0], dy = B.c[1] - A.c[1];
    const L = Math.hypot(dx, dy), ux = dx / L, uy = dy / L;
    // Left normal nL of the travel direction must satisfy nL.(B-A) = sB rB - sA rA
    // (both centres at their signed radius to the left of the straight run).
    const k = (B.side * B.r - A.side * A.r) / L;
    const m = Math.sqrt(Math.max(0, 1 - k * k));
    const nx = k * ux - m * uy, ny = k * uy + m * ux;
    const T1 = [A.c[0] - A.side * A.r * nx, A.c[1] - A.side * A.r * ny];
    const T2 = [B.c[0] - B.side * B.r * nx, B.c[1] - B.side * B.r * ny];
    tang.push({ T1, T2 });
  }
  const pts = [];
  for (let i = 0; i < n; i++) {
    const C = circles[i];
    const inP = tang[(i - 1 + n) % n].T2, outP = tang[i].T1;
    let a0 = Math.atan2(inP[1] - C.c[1], inP[0] - C.c[0]);
    let a1 = Math.atan2(outP[1] - C.c[1], outP[0] - C.c[0]);
    // Inside circles are wrapped counter-clockwise, back-side idlers clockwise.
    if (C.side > 0) { while (a1 < a0) a1 += Math.PI * 2; } else { while (a1 > a0) a1 -= Math.PI * 2; }
    const arcLen = Math.abs(a1 - a0) * C.r;
    const k = Math.max(2, Math.ceil(arcLen / step));
    for (let j = 0; j <= k; j++) {
      const a = a0 + (a1 - a0) * (j / k);
      pts.push([C.c[0] + C.r * Math.cos(a), C.c[1] + C.r * Math.sin(a), C.side]);
    }
    const T1 = tang[i].T1, T2 = tang[i].T2;
    const segLen = Math.hypot(T2[0] - T1[0], T2[1] - T1[1]);
    const ks = Math.max(1, Math.ceil(segLen / step));
    for (let j = 1; j < ks; j++) {
      const t = j / ks;
      pts.push([T1[0] + (T2[0] - T1[0]) * t, T1[1] + (T2[1] - T1[1]) * t, 0]);
    }
  }
  const cum = [0];
  for (let i = 1; i <= pts.length; i++) {
    const a = pts[i - 1], b = pts[i % pts.length];
    cum.push(cum[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const length = cum[pts.length];
  // Position and unit tangent at arc length s (wraps).
  function at(s) {
    s = ((s % length) + length) % length;
    let lo = 0, hi = pts.length;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cum[mid] <= s) lo = mid; else hi = mid; }
    const a = pts[lo], b = pts[(lo + 1) % pts.length];
    const t = (s - cum[lo]) / (cum[lo + 1] - cum[lo] || 1);
    const tx = b[0] - a[0], ty = b[1] - a[1], tl = Math.hypot(tx, ty) || 1;
    return { x: a[0] + tx * t, y: a[1] + ty * t, tx: tx / tl, ty: ty / tl };
  }
  return { pts, length, at };
}

// Flat ribbon (belt) along a closed X/Y polyline at depth z, width w, thickness th.
// The loop is counter-clockwise, so the right-hand normal of travel points outward.
export function ribbonGeo(path, w, th, z) {
  const N = 400;
  const pos = [], uv = [], idx = [];
  const ring = [];
  for (let i = 0; i <= N; i++) {
    const s = (i / N) * path.length;
    const p = path.at(s);
    const nx = p.ty, ny = -p.tx; // outward
    ring.push({ p, nx, ny, u: s / 160 });
  }
  // 4 faces: outer (back of belt), inner (ribbed), two edges.
  const faces = [
    [[th, -w / 2], [th, w / 2]], [[0, w / 2], [0, -w / 2]],
    [[0, -w / 2], [th, -w / 2]], [[th, w / 2], [0, w / 2]],
  ];
  for (const [[o0, z0], [o1, z1]] of faces) {
    const base = pos.length / 3;
    for (let i = 0; i <= N; i++) {
      const r = ring[i];
      pos.push(r.p.x + r.nx * o0, r.p.y + r.ny * o0, z + z0);
      pos.push(r.p.x + r.nx * o1, r.p.y + r.ny * o1, z + z1);
      uv.push(r.u, 0, r.u, 1);
    }
    for (let i = 0; i < N; i++) {
      const a = base + i * 2;
      idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// Converts a point in a bank's (b, a) plane to engine X/Y.
// a = distance along the bore axis from the crank centre, b = across the bank,
// positive toward the valley. s = +1 driver bank, -1 passenger bank.
export function bankToXY(s, b, a, half = 45) {
  const c = Math.cos(half * DEG), sn = Math.sin(half * DEG);
  // u = (s sin h, cos h), v = (-s cos h, sin h)
  return [s * sn * a - s * c * b, c * a + sn * b];
}

// Sweep a 2D profile along a smooth path. The frame keeps the profile's x axis as
// close to `side` as possible (default engine Z), which avoids the twisting that
// Frenet frames give on near-planar curves. Adds a 'u' attribute (0..1 along the path).
export function sweep(points, profile, segs = 64, side = [0, 0, 1], tension = 0.5) {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), false, 'catmullrom', tension);
  const S = new THREE.Vector3(...side);
  const pos = [], uvs = [], us = [], idx = [];
  const n = profile.length;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const P = curve.getPointAt(t), T = curve.getTangentAt(t).normalize();
    const B = S.clone().sub(T.clone().multiplyScalar(S.dot(T))).normalize();
    const N = new THREE.Vector3().crossVectors(B, T).normalize();
    for (let j = 0; j <= n; j++) {
      const [px, py] = profile[j % n];
      pos.push(P.x + B.x * px + N.x * py, P.y + B.y * px + N.y * py, P.z + B.z * px + N.z * py);
      uvs.push(t, j / n); us.push(t);
    }
  }
  for (let i = 0; i < segs; i++) for (let j = 0; j < n; j++) {
    const a = i * (n + 1) + j, b = a + n + 1;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setAttribute('u', new THREE.Float32BufferAttribute(us, 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  return { geo: g, curve };
}

// Rounded rectangle profile (w x h, corner radius r) as a point loop.
export function roundRectProfile(w, h, r, seg = 4) {
  const pts = [];
  const cs = [[w / 2 - r, h / 2 - r, 0], [-w / 2 + r, h / 2 - r, 90], [-w / 2 + r, -h / 2 + r, 180], [w / 2 - r, -h / 2 + r, 270]];
  for (const [cx, cy, a0] of cs) for (let k = 0; k <= seg; k++) {
    const a = (a0 + 90 * k / seg) * DEG;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

// Tube with a per-vertex 'u' (0..1 along the path), for heat gradients.
export function tubeU(points, r, segs = 64, radial = 16, tension = 0.5) {
  const g = tube(points, r, segs, radial, tension);
  const cnt = g.attributes.position.count, us = new Float32Array(cnt);
  for (let k = 0; k < cnt; k++) us[k] = Math.floor(k / (radial + 1)) / segs;
  g.setAttribute('u', new THREE.BufferAttribute(us, 1));
  return g;
}

// Closed (radius, y) profile swept about Y from phi0 to phi1 (x = r sin phi, z = r cos phi,
// as LatheGeometry does), with flat end caps. A lathe that stops part way round leaves
// its ends open; this is for solid arcs such as a piston skirt.
export function arcSolid(profile, phi0, phi1, seg = 16) {
  const pos = [], nor = [], n = profile.length;
  const P = (r, y, ph) => [r * Math.sin(ph), y, r * Math.cos(ph)];
  const tri = (a, b, c, na, nb, nc) => {
    // wind every triangle to agree with its normal, whichever way the profile was drawn
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const flip = (uy * vz - uz * vy) * na[0] + (uz * vx - ux * vz) * na[1] + (ux * vy - uy * vx) * na[2] < 0;
    pos.push(...a, ...(flip ? c : b), ...(flip ? b : c)); nor.push(...na, ...(flip ? nc : nb), ...(flip ? nb : nc));
  };
  let area = 0;
  for (let i = 0; i < n; i++) { const a = profile[i], b = profile[(i + 1) % n]; area += a[0] * b[1] - b[0] * a[1]; }
  const sg = area > 0 ? 1 : -1;
  for (let i = 0; i < n; i++) {
    const a = profile[i], b = profile[(i + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const nr = sg * (b[1] - a[1]) / l, ny = -sg * (b[0] - a[0]) / l;
    for (let j = 0; j < seg; j++) {
      const p0 = phi0 + (phi1 - phi0) * j / seg, p1 = phi0 + (phi1 - phi0) * (j + 1) / seg;
      const n0 = [nr * Math.sin(p0), ny, nr * Math.cos(p0)], n1 = [nr * Math.sin(p1), ny, nr * Math.cos(p1)];
      tri(P(a[0], a[1], p0), P(b[0], b[1], p0), P(b[0], b[1], p1), n0, n0, n1);
      tri(P(a[0], a[1], p0), P(b[0], b[1], p1), P(a[0], a[1], p1), n0, n1, n1);
    }
  }
  const cap = THREE.ShapeUtils.triangulateShape(profile.map(([r, y]) => new THREE.Vector2(r, y)), []);
  for (const [ph, k] of [[phi0, -1], [phi1, 1]]) {
    const nn = [k * Math.cos(ph), 0, -k * Math.sin(ph)];
    for (const t of cap) tri(P(...profile[t[0]], ph), P(...profile[t[1]], ph), P(...profile[t[2]], ph), nn, nn, nn);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(pos.length / 3 * 2), 2));
  return g;
}

// Flat plate cut from a shape drawn in (x, -z), lying in the X/Z plane with its
// underside at y0. Gaskets, baffles and other sheet parts.
export function plateXZ(shape, y0, th, bevel = 0, curveSegments = 16) {
  return extrude(shape, th, bevel, 0, curveSegments).rotateX(-Math.PI / 2).translate(0, y0, 0);
}
