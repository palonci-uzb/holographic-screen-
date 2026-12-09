// Signed-distance modelling for the cast parts.
// Why: castings have no hard box edges. Bosses blend into walls, ribs flow into skin,
// every corner carries a fillet. Building those from boxes and cylinders always reads
// as primitives. Here a part is a list of distance fields joined with smooth unions
// (the blend is the fillet), machined faces are hard cuts, and the result is meshed
// once at load with a dual-contouring style mesher that keeps the hard cuts crisp.
// Each vertex also carries 'surf' = (machined 0..1, occlusion 0..1) for the shader.
// Pure JS, no DOM, so check/measure.mjs builds the same meshes in node.
import * as THREE from 'three';

const smin = (a, b, k) => {
  if (k <= 0) return a < b ? a : b;
  const h = k - Math.abs(a - b);
  return h <= 0 ? (a < b ? a : b) : (a < b ? a : b) - h * h * 0.25 / k;
};
const smax = (a, b, k) => -smin(-a, -b, k);

// ---------- primitives: each returns { f(x,y,z) -> distance, bb:[x0,y0,z0,x1,y1,z1] } ----------

export function box(x0, x1, y0, y1, z0, z1, r = 0) {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, cz = (z0 + z1) / 2;
  r = Math.min(r, (x1 - x0) / 2, (y1 - y0) / 2, (z1 - z0) / 2);
  const hx = (x1 - x0) / 2 - r, hy = (y1 - y0) / 2 - r, hz = (z1 - z0) / 2 - r;
  return { bb: [x0, y0, z0, x1, y1, z1], f: (x, y, z) => {
    const qx = Math.abs(x - cx) - hx, qy = Math.abs(y - cy) - hy, qz = Math.abs(z - cz) - hz;
    const ax = qx > 0 ? qx : 0, ay = qy > 0 ? qy : 0, az = qz > 0 ? qz : 0;
    const m = qx > qy ? (qx > qz ? qx : qz) : (qy > qz ? qy : qz);
    return Math.sqrt(ax * ax + ay * ay + az * az) + (m < 0 ? m : 0) - r;
  } };
}

// Capped cylinder from a to b, optional edge rounding.
export function cyl(a, b, r, rnd = 0) {
  const bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2];
  const L = Math.hypot(bx, by, bz), ux = bx / L, uy = by / L, uz = bz / L;
  const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, mz = (a[2] + b[2]) / 2;
  const hl = L / 2 - rnd, rr = r - rnd;
  return { bb: [Math.min(a[0], b[0]) - r, Math.min(a[1], b[1]) - r, Math.min(a[2], b[2]) - r, Math.max(a[0], b[0]) + r, Math.max(a[1], b[1]) + r, Math.max(a[2], b[2]) + r],
    f: (x, y, z) => {
      const px = x - mx, py = y - my, pz = z - mz;
      const t = px * ux + py * uy + pz * uz;
      const r2 = px * px + py * py + pz * pz - t * t;
      const dr = Math.sqrt(r2 > 0 ? r2 : 0) - rr, da = Math.abs(t) - hl;
      const ar = dr > 0 ? dr : 0, aa = da > 0 ? da : 0, m = dr > da ? dr : da;
      return Math.sqrt(ar * ar + aa * aa) + (m < 0 ? m : 0) - rnd;
    } };
}

// Round cone (capsule whose radius runs from r1 at a to r2 at b).
export function cone(a, b, r1, r2 = r1) {
  const bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2];
  const l2 = bx * bx + by * by + bz * bz, R = Math.max(r1, r2);
  return { bb: [Math.min(a[0], b[0]) - R, Math.min(a[1], b[1]) - R, Math.min(a[2], b[2]) - R, Math.max(a[0], b[0]) + R, Math.max(a[1], b[1]) + R, Math.max(a[2], b[2]) + R],
    f: (x, y, z) => {
      const px = x - a[0], py = y - a[1], pz = z - a[2];
      let t = (px * bx + py * by + pz * bz) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const dx = px - bx * t, dy = py - by * t, dz = pz - bz * t;
      return Math.sqrt(dx * dx + dy * dy + dz * dz) - (r1 + (r2 - r1) * t);
    } };
}

// Flat-ended taper from radius r1 at a to r2 at b (close to exact for gentle tapers).
export function taper(a, b, r1, r2, rnd = 0) {
  const bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2];
  const L = Math.hypot(bx, by, bz), ux = bx / L, uy = by / L, uz = bz / L, R = Math.max(r1, r2);
  return { bb: [Math.min(a[0], b[0]) - R, Math.min(a[1], b[1]) - R, Math.min(a[2], b[2]) - R, Math.max(a[0], b[0]) + R, Math.max(a[1], b[1]) + R, Math.max(a[2], b[2]) + R],
    f: (x, y, z) => {
      const px = x - a[0], py = y - a[1], pz = z - a[2], t = px * ux + py * uy + pz * uz;
      const q2 = px * px + py * py + pz * pz - t * t, k = t < 0 ? 0 : t > L ? 1 : t / L;
      const dr = Math.sqrt(q2 > 0 ? q2 : 0) - (r1 + (r2 - r1) * k) + rnd, da = Math.abs(t - L / 2) - L / 2 + rnd;
      const ar = dr > 0 ? dr : 0, aa = da > 0 ? da : 0, m = dr > da ? dr : da;
      return Math.sqrt(ar * ar + aa * aa) + (m < 0 ? m : 0) - rnd;
    } };
}

export function sphere(c, r) {
  return { bb: [c[0] - r, c[1] - r, c[2] - r, c[0] + r, c[1] + r, c[2] + r], f: (x, y, z) => Math.hypot(x - c[0], y - c[1], z - c[2]) - r };
}

export function torus(c, axis, R, r) {
  const l = Math.hypot(...axis), ux = axis[0] / l, uy = axis[1] / l, uz = axis[2] / l, e = R + r;
  return { bb: [c[0] - e, c[1] - e, c[2] - e, c[0] + e, c[1] + e, c[2] + e], f: (x, y, z) => {
    const px = x - c[0], py = y - c[1], pz = z - c[2], t = px * ux + py * uy + pz * uz;
    const rad = Math.sqrt(Math.max(px * px + py * py + pz * pz - t * t, 0));
    return Math.hypot(rad - R, t) - r;
  } };
}

// Exact signed distance to a closed 2D polygon (negative inside).
export function poly2(pts) {
  const n = pts.length, X = new Float64Array(n), Y = new Float64Array(n);
  pts.forEach((p, i) => { X[i] = p[0]; Y[i] = p[1]; });
  return (px, py) => {
    let d = (px - X[0]) * (px - X[0]) + (py - Y[0]) * (py - Y[0]), s = 1;
    for (let i = 0, j = n - 1; i < n; j = i, i++) {
      const ex = X[j] - X[i], ey = Y[j] - Y[i], wx = px - X[i], wy = py - Y[i];
      let t = (wx * ex + wy * ey) / (ex * ex + ey * ey); t = t < 0 ? 0 : t > 1 ? 1 : t;
      const bx = wx - ex * t, by = wy - ey * t, dd = bx * bx + by * by;
      if (dd < d) d = dd;
      const c1 = py >= Y[i], c2 = py < Y[j], c3 = ex * wy > ey * wx;
      if ((c1 && c2 && c3) || (!c1 && !c2 && !c3)) s = -s;
    }
    return s * Math.sqrt(d);
  };
}

// Rounds every corner of a polygon with radius r (arc as a short quadratic fan).
export function fillet(pts, r, seg = 4) {
  const n = pts.length, out = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i], a = pts[(i - 1 + n) % n], b = pts[(i + 1) % n];
    const la = Math.hypot(a[0] - p[0], a[1] - p[1]), lb = Math.hypot(b[0] - p[0], b[1] - p[1]);
    const rr = Math.min(r, la * 0.45, lb * 0.45);
    const A = [p[0] + (a[0] - p[0]) / la * rr, p[1] + (a[1] - p[1]) / la * rr];
    const B = [p[0] + (b[0] - p[0]) / lb * rr, p[1] + (b[1] - p[1]) / lb * rr];
    for (let k = 0; k <= seg; k++) {
      const t = k / seg, u = 1 - t;
      out.push([u * u * A[0] + 2 * u * t * p[0] + t * t * B[0], u * u * A[1] + 2 * u * t * p[1] + t * t * B[1]]);
    }
  }
  return out;
}

// Mirror a half outline given for x >= 0 (first and last point on the axis).
export const mirrorX = (half) => [...half, ...half.slice(1, -1).reverse().map(([x, y]) => [-x, y])];

const AX = { z: [0, 1, 2], x: [2, 1, 0], y: [0, 2, 1] }; // which world axes are (u, v, w)

// Polygon in the (u,v) plane extruded along w from a0 to a1, edges rounded by r.
export function extrude(pts, axis, a0, a1, r = 0) {
  const P = poly2(pts), [iu, iv, iw] = AX[axis], wc = (a0 + a1) / 2, hw = (a1 - a0) / 2;
  const bb = [0, 0, 0, 0, 0, 0];
  bb[iu] = Math.min(...pts.map((p) => p[0])); bb[iu + 3] = Math.max(...pts.map((p) => p[0]));
  bb[iv] = Math.min(...pts.map((p) => p[1])); bb[iv + 3] = Math.max(...pts.map((p) => p[1]));
  bb[iw] = a0; bb[iw + 3] = a1;
  const c = [0, 0, 0];
  return { bb, f: (x, y, z) => {
    c[0] = x; c[1] = y; c[2] = z;
    const a = P(c[iu], c[iv]) + r, b = Math.abs(c[iw] - wc) - hw + r;
    const pa = a > 0 ? a : 0, pb = b > 0 ? b : 0, m = a > b ? a : b;
    return Math.sqrt(pa * pa + pb * pb) + (m < 0 ? m : 0) - r;
  } };
}

// Profile of (radius, w) points revolved about the w axis through centre c (u, v).
export function revolve(pts, axis, c = [0, 0]) {
  const P = poly2(pts), [iu, iv, iw] = AX[axis];
  const R = Math.max(...pts.map((p) => p[0])), bb = [0, 0, 0, 0, 0, 0];
  bb[iu] = c[0] - R; bb[iu + 3] = c[0] + R; bb[iv] = c[1] - R; bb[iv + 3] = c[1] + R;
  bb[iw] = Math.min(...pts.map((p) => p[1])); bb[iw + 3] = Math.max(...pts.map((p) => p[1]));
  const q = [0, 0, 0];
  return { bb, f: (x, y, z) => { q[0] = x; q[1] = y; q[2] = z; return P(Math.hypot(q[iu] - c[0], q[iv] - c[1]), q[iw]); } };
}

function bbOf(fn8) {
  const bb = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9];
  for (const p of fn8) for (let i = 0; i < 3; i++) { bb[i] = Math.min(bb[i], p[i]); bb[i + 3] = Math.max(bb[i + 3], p[i]); }
  return bb;
}
const corners = (b) => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [b[i & 1 ? 3 : 0], b[i & 2 ? 4 : 1], b[i & 4 ? 5 : 2]]);

// Rigid transform (THREE.Matrix4, rotation and translation only) of a primitive.
export function xf(p, m) {
  const inv = m.clone().invert().elements, v = new THREE.Vector3();
  return { bb: bbOf(corners(p.bb).map((c) => v.set(...c).applyMatrix4(m).toArray())),
    f: (x, y, z) => p.f(inv[0] * x + inv[4] * y + inv[8] * z + inv[12], inv[1] * x + inv[5] * y + inv[9] * z + inv[13], inv[2] * x + inv[6] * y + inv[10] * z + inv[14]) };
}

// A primitive written in a bank frame (b across the bank, a along the bore, z) placed in
// the engine frame for bank s (+1 driver, -1 passenger); mirrors parts-core's bankFrame.
export function inBank(s, p) {
  const r = Math.SQRT1_2;
  return { bb: bbOf(corners(p.bb).map(([b, a, z]) => [s * r * (a - b), r * (a + b), z])),
    f: (x, y, z) => p.f((y - s * x) * r, (y + s * x) * r, z) };
}

// Soft-rectangle section swept along a polyline: sec(t) -> [halfWidth, halfHeight, radius],
// width measured along 'side'. This is the loft used for runners, necks and arms.
export function sweep(pts, sec, side = [0, 0, 1]) {
  const n = pts.length - 1, segs = [];
  let len = 0; const cum = [0];
  for (let i = 0; i < n; i++) { len += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1], pts[i + 1][2] - pts[i][2]); cum.push(len); }
  let R = 0;
  for (let i = 0; i < n; i++) {
    const A = pts[i], B = pts[i + 1], s0 = sec(cum[i] / len), s1 = sec(cum[i + 1] / len);
    R = Math.max(R, Math.hypot(s0[0], s0[1]), Math.hypot(s1[0], s1[1]));
    segs.push([A[0], A[1], A[2], B[0] - A[0], B[1] - A[1], B[2] - A[2], (B[0] - A[0]) ** 2 + (B[1] - A[1]) ** 2 + (B[2] - A[2]) ** 2, ...s0, ...s1]);
  }
  const bb = bbOf(pts); for (let i = 0; i < 3; i++) { bb[i] -= R; bb[i + 3] += R; }
  const [sx, sy, sz] = side;
  return { bb, f: (x, y, z) => {
    let best = 1e9;
    for (let i = 0; i < n; i++) {
      const g = segs[i], px = x - g[0], py = y - g[1], pz = z - g[2];
      let t = (px * g[3] + py * g[4] + pz * g[5]) / g[6]; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const dx = px - g[3] * t, dy = py - g[4] * t, dz = pz - g[5] * t;
      const u = Math.abs(dx * sx + dy * sy + dz * sz), v = Math.sqrt(Math.max(dx * dx + dy * dy + dz * dz - u * u, 0));
      const r = g[9] + (g[12] - g[9]) * t;
      const qx = u - (g[7] + (g[10] - g[7]) * t) + r, qy = v - (g[8] + (g[11] - g[8]) * t) + r;
      const ax = qx > 0 ? qx : 0, ay = qy > 0 ? qy : 0, m = qx > qy ? qx : qy;
      const d = Math.sqrt(ax * ax + ay * ay) + (m < 0 ? m : 0) - r;
      if (d < best) best = d;
    }
    return best;
  } };
}

// The same primitive with its surface moved inward by d. Cutting this out of the part
// the primitive was added to leaves a shell of even wall thickness d, which is how the
// covers and the pan become hollow parts instead of blocks.
export const inset = (p, d) => ({ bb: p.bb, f: (x, y, z) => p.f(x, y, z) + d });

// Half space: points with n.p <= d are inside. Used to clip a machined face.
export function plane(n, d) {
  const l = Math.hypot(...n), nx = n[0] / l, ny = n[1] / l, nz = n[2] / l;
  return { bb: null, f: (x, y, z) => nx * x + ny * y + nz * z - d / l };
}

function evalOps(ops, n, x, y, z) {
  let d = 1e9;
  for (let i = 0; i < n; i++) {
    const o = ops[i], v = o.f(x, y, z);
    d = o.t === 0 ? smin(d, v, o.k) : o.t === 1 ? smax(d, -v, o.k) : smax(d, v, o.k);
  }
  return d;
}

// A part: ordered list of add (smooth union), cut (smooth subtract) and clip (intersect).
// k is the blend radius, which is what makes the fillet between a boss and its wall.
export class Solid {
  constructor() { this.ops = []; this.marks = []; }
  add(p, k = 0) { this.ops.push({ t: 0, f: p.f, bb: p.bb, k }); return this; }
  cut(p, k = 0) { this.ops.push({ t: 1, f: p.f, bb: p.bb, k }); return this; }
  clip(p, k = 0) { this.ops.push({ t: 2, f: p.f, bb: null, k }); return this; }
  // Surface within 0.6 mm of this primitive's surface is flagged as machined.
  mark(p) { this.marks.push(p); return this; }
  get prim() {
    const ops = this.ops, n = ops.length;
    let bb = null;
    for (const o of ops) if (o.t === 0 && o.bb) bb = bb ? [0, 1, 2, 3, 4, 5].map((i) => (i < 3 ? Math.min(bb[i], o.bb[i]) : Math.max(bb[i], o.bb[i]))) : o.bb.slice();
    return { bb, f: (x, y, z) => evalOps(ops, n, x, y, z) };
  }
}

// ---------- mesher ----------
// One vertex per surface cell, placed on the feature (edge or corner) the cell contains
// by fitting the tangent planes at the cell's edge crossings; quads across sign-changing
// grid edges. Normals come from the field gradient, split where a hard cut needs a crease.
export function meshSolid(solid, h, opt = {}) {
  // opt.normalEps: gradient sampling distance for the shared normals. Half a cell by
  // default: sampled tighter, the normals pick up the mesher's sub-cell wobble on small
  // fillets and the casting looks lumpy in close-ups. Creases are handled separately.
  const pr = solid.prim, B = 8, AO = 14, NE = opt.normalEps || 0.5 * h;
  const b0 = opt.bounds || pr.bb.map((v, i) => (i < 3 ? v - 2.5 * h : v + 2.5 * h));
  const nx = Math.ceil((b0[3] - b0[0]) / h), ny = Math.ceil((b0[4] - b0[1]) / h), nz = Math.ceil((b0[5] - b0[2]) / h);
  const NX = nx + 1, NY = ny + 1, NZ = nz + 1, ox = b0[0], oy = b0[1], oz = b0[2];
  const vals = new Float32Array(NX * NY * NZ);
  const bxn = Math.ceil(NX / B), byn = Math.ceil(NY / B), bzn = Math.ceil(NZ / B);
  const lists = new Array(bxn * byn * bzn);
  const half = h * B * 0.5, skipR = half * Math.sqrt(3) * 1.25 + h;
  for (let bz = 0; bz < bzn; bz++) for (let by = 0; by < byn; by++) for (let bx = 0; bx < bxn; bx++) {
    const x0 = ox + bx * B * h, y0 = oy + by * B * h, z0 = oz + bz * B * h, x1 = x0 + B * h, y1 = y0 + B * h, z1 = z0 + B * h;
    // only the operations that can reach this block (their bounds grown by blend radius)
    const list = solid.ops.filter((o) => {
      if (!o.bb) return true;
      const p = o.k + AO + 2 * h;
      return o.bb[0] - p < x1 && o.bb[3] + p > x0 && o.bb[1] - p < y1 && o.bb[4] + p > y0 && o.bb[2] - p < z1 && o.bb[5] + p > z0;
    });
    lists[(bz * byn + by) * bxn + bx] = list;
    const n = list.length, dc = evalOps(list, n, x0 + half, y0 + half, z0 + half);
    const far = Math.abs(dc) > skipR;
    const i1 = Math.min(NX, bx * B + B), j1 = Math.min(NY, by * B + B), k1 = Math.min(NZ, bz * B + B);
    for (let k = bz * B; k < k1; k++) for (let j = by * B; j < j1; j++) for (let i = bx * B; i < i1; i++) {
      vals[(k * NY + j) * NX + i] = far ? (dc > 0 ? 1e3 : -1e3) : evalOps(list, n, ox + i * h, oy + j * h, oz + k * h);
    }
  }
  const listAt = (x, y, z) => {
    const bx = Math.min(bxn - 1, Math.max(0, Math.floor((x - ox) / (B * h)))), by = Math.min(byn - 1, Math.max(0, Math.floor((y - oy) / (B * h)))), bz = Math.min(bzn - 1, Math.max(0, Math.floor((z - oz) / (B * h))));
    return lists[(bz * byn + by) * bxn + bx];
  };
  const g = [0, 0, 0];
  const grad = (L, x, y, z, e = 0.3) => {
    const n = L.length;
    const a = evalOps(L, n, x + e, y - e, z - e), b = evalOps(L, n, x - e, y - e, z + e), c = evalOps(L, n, x - e, y + e, z - e), d = evalOps(L, n, x + e, y + e, z + e);
    let gx = a - b - c + d, gy = -a - b + c + d, gz = -a + b - c + d;
    const l = Math.hypot(gx, gy, gz) || 1;
    g[0] = gx / l; g[1] = gy / l; g[2] = gz / l;
  };

  // cell vertices
  const cellV = new Int32Array(nx * ny * nz).fill(-1);
  const P = [], cv = new Float64Array(8), cp = new Float64Array(36), cn = new Float64Array(36);
  const EDGES = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    let mask = 0;
    for (let c = 0; c < 8; c++) {
      const v = vals[((k + (c >> 2)) * NY + j + ((c >> 1) & 1)) * NX + i + (c & 1)];
      cv[c] = v; if (v < 0) mask |= 1 << c;
    }
    if (mask === 0 || mask === 255) continue;
    const x0 = ox + i * h, y0 = oy + j * h, z0 = oz + k * h;
    let m = 0, sx = 0, sy = 0, sz = 0;
    for (const [a, b] of EDGES) {
      const va = cv[a], vb = cv[b];
      if ((va < 0) === (vb < 0)) continue;
      const t = va / (va - vb);
      const px = x0 + h * ((a & 1) + ((b & 1) - (a & 1)) * t), py = y0 + h * (((a >> 1) & 1) + (((b >> 1) & 1) - ((a >> 1) & 1)) * t), pz = z0 + h * ((a >> 2) + ((b >> 2) - (a >> 2)) * t);
      cp[m * 3] = px; cp[m * 3 + 1] = py; cp[m * 3 + 2] = pz; m++;
      sx += px; sy += py; sz += pz;
    }
    let vx = sx / m, vy = sy / m, vz = sz / m;
    // A field that is linear across the cell means a flat face: the mean point is exact.
    const res = Math.max(Math.abs(cv[0] + cv[3] - cv[1] - cv[2]), Math.abs(cv[4] + cv[7] - cv[5] - cv[6]), Math.abs(cv[0] + cv[5] - cv[1] - cv[4]),
      Math.abs(cv[2] + cv[7] - cv[3] - cv[6]), Math.abs(cv[0] + cv[6] - cv[2] - cv[4]), Math.abs(cv[1] + cv[7] - cv[3] - cv[5]));
    if (res > 0.03 * h) {
      const L = lists[(Math.floor(k / B) * byn + Math.floor(j / B)) * bxn + Math.floor(i / B)];
      for (let q = 0; q < m; q++) { grad(L, cp[q * 3], cp[q * 3 + 1], cp[q * 3 + 2]); cn[q * 3] = g[0]; cn[q * 3 + 1] = g[1]; cn[q * 3 + 2] = g[2]; }
      for (let it = 0; it < 10; it++) for (let q = 0; q < m; q++) {
        const d = ((cp[q * 3] - vx) * cn[q * 3] + (cp[q * 3 + 1] - vy) * cn[q * 3 + 1] + (cp[q * 3 + 2] - vz) * cn[q * 3 + 2]) * 0.7;
        vx += cn[q * 3] * d; vy += cn[q * 3 + 1] * d; vz += cn[q * 3 + 2] * d;
      }
      const e = 0.05 * h;
      vx = Math.min(x0 + h + e, Math.max(x0 - e, vx)); vy = Math.min(y0 + h + e, Math.max(y0 - e, vy)); vz = Math.min(z0 + h + e, Math.max(z0 - e, vz));
    }
    cellV[(k * ny + j) * nx + i] = P.length / 3;
    P.push(vx, vy, vz);
  }

  // per-vertex gradient normal, machined flag and self occlusion from the field
  const nv = P.length / 3, N = new Float32Array(nv * 3), S = new Float32Array(nv * 2);
  for (let v = 0; v < nv; v++) {
    const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2], L = listAt(x, y, z), n = L.length;
    grad(L, x, y, z, NE);
    N[v * 3] = g[0]; N[v * 3 + 1] = g[1]; N[v * 3 + 2] = g[2];
    let mach = 0;
    for (const mk of solid.marks) { const d = Math.abs(mk.f(x, y, z)); if (d < 0.9) mach = Math.max(mach, Math.min(1, (0.9 - d) / 0.4)); }
    let occ = 0;
    for (const [d, w] of [[2.5, 0.4], [6, 0.4], [AO, 0.45]]) occ += w * Math.max(0, (d - evalOps(L, n, x + g[0] * d, y + g[1] * d, z + g[2] * d)) / d);
    S[v * 2] = mach; S[v * 2 + 1] = Math.min(1, occ);
  }

  // quads, with a crease split wherever the shared gradient normal does not fit the face
  const pos = P, nor = Array.from(N), srf = Array.from(S), idx = [];
  const extra = new Map();
  const corner = (v, fx, fy, fz, cx, cy, cz) => {
    if (N[v * 3] * fx + N[v * 3 + 1] * fy + N[v * 3 + 2] * fz > 0.9) return v;
    const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2];
    const qx = x + (cx - x) * 0.3, qy = y + (cy - y) * 0.3, qz = z + (cz - z) * 0.3;
    grad(listAt(qx, qy, qz), qx, qy, qz, 0.15);
    // a normal that still disagrees badly means a feature thinner than the cell: go flat
    if (g[0] * fx + g[1] * fy + g[2] * fz < 0.5) { g[0] = fx; g[1] = fy; g[2] = fz; }
    let list = extra.get(v);
    if (!list) extra.set(v, (list = []));
    for (const e of list) if (e[0] * g[0] + e[1] * g[1] + e[2] * g[2] > 0.985) return e[3];
    const id = pos.length / 3;
    pos.push(x, y, z); nor.push(g[0], g[1], g[2]); srf.push(S[v * 2], S[v * 2 + 1]);
    list.push([g[0], g[1], g[2], id]);
    return id;
  };
  const tri = (a, b, c, flip) => {
    if (flip) { const t = b; b = c; c = t; }
    const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2];
    const e1x = P[b * 3] - ax, e1y = P[b * 3 + 1] - ay, e1z = P[b * 3 + 2] - az, e2x = P[c * 3] - ax, e2y = P[c * 3 + 1] - ay, e2z = P[c * 3 + 2] - az;
    let fx = e1y * e2z - e1z * e2y, fy = e1z * e2x - e1x * e2z, fz = e1x * e2y - e1y * e2x;
    const l = Math.hypot(fx, fy, fz);
    if (l < 1e-9) return;
    fx /= l; fy /= l; fz /= l;
    const cx = ax + (e1x + e2x) / 3, cy = ay + (e1y + e2y) / 3, cz = az + (e1z + e2z) / 3;
    idx.push(corner(a, fx, fy, fz, cx, cy, cz), corner(b, fx, fy, fz, cx, cy, cz), corner(c, fx, fy, fz, cx, cy, cz));
  };
  const quad = (a, b, c, d, flip) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    // split along the shorter diagonal, which keeps slivers off curved fillets
    const d1 = (P[a * 3] - P[c * 3]) ** 2 + (P[a * 3 + 1] - P[c * 3 + 1]) ** 2 + (P[a * 3 + 2] - P[c * 3 + 2]) ** 2;
    const d2 = (P[b * 3] - P[d * 3]) ** 2 + (P[b * 3 + 1] - P[d * 3 + 1]) ** 2 + (P[b * 3 + 2] - P[d * 3 + 2]) ** 2;
    if (d1 <= d2) { tri(a, b, c, flip); tri(a, c, d, flip); } else { tri(a, b, d, flip); tri(b, c, d, flip); }
  };
  const C = (i, j, k) => cellV[(k * ny + j) * nx + i];
  for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
    const v0 = vals[(k * NY + j) * NX + i], in0 = v0 < 0;
    // the winding puts the outside of the part on the front face
    if (i < nx && j > 0 && k > 0 && j < ny && k < nz && in0 !== (vals[(k * NY + j) * NX + i + 1] < 0)) quad(C(i, j - 1, k - 1), C(i, j, k - 1), C(i, j, k), C(i, j - 1, k), !in0);
    if (j < ny && i > 0 && k > 0 && i < nx && k < nz && in0 !== (vals[(k * NY + j + 1) * NX + i] < 0)) quad(C(i - 1, j, k - 1), C(i - 1, j, k), C(i, j, k), C(i, j, k - 1), !in0);
    if (k < nz && i > 0 && j > 0 && i < nx && j < ny && in0 !== (vals[((k + 1) * NY + j) * NX + i] < 0)) quad(C(i - 1, j - 1, k), C(i, j - 1, k), C(i, j, k), C(i - 1, j, k), !in0);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('surf', new THREE.Float32BufferAttribute(srf, 2));
  geo.setIndex(idx);
  geo.computeBoundingBox(); geo.computeBoundingSphere();
  return geo;
}

// Splits a meshed solid into several geometries by triangle centroid. The solid is
// still modelled as one field (so the blends across the split stay), but each piece
// gets its own tight bounds, which the teardown clearance check and culling rely on.
export function splitGeo(geo, classify, n) {
  const pos = geo.attributes.position.array, nor = geo.attributes.normal.array, srf = geo.attributes.surf.array, ix = geo.index.array;
  const out = Array.from({ length: n }, () => ({ p: [], n: [], s: [], i: [], map: new Map() }));
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const o = out[classify((pos[a] + pos[b] + pos[c]) / 3, (pos[a + 1] + pos[b + 1] + pos[c + 1]) / 3, (pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3)];
    for (const v of [ix[t], ix[t + 1], ix[t + 2]]) {
      let id = o.map.get(v);
      if (id === undefined) { id = o.p.length / 3; o.map.set(v, id); o.p.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]); o.n.push(nor[v * 3], nor[v * 3 + 1], nor[v * 3 + 2]); o.s.push(srf[v * 2], srf[v * 2 + 1]); }
      o.i.push(id);
    }
  }
  return out.map((o) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(o.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(o.n, 3));
    g.setAttribute('surf', new THREE.Float32BufferAttribute(o.s, 2));
    g.setIndex(o.i); g.computeBoundingBox(); g.computeBoundingSphere();
    return g;
  });
}
