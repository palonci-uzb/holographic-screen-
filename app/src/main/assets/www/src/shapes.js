// The gyroid: the shape that stands between cloud and engine in the points look (flow.js).
// It is a rigid 3D object stored once in its own fixed frame (right, up, toward the eye of the
// entry view) and only turned as a whole by the camera. One unit of that frame is its width in
// the entry view, so it is as wide on screen as the engine.
//
// The points are drawn as the engine's own settled points (particles.js, formedLook): code 0 is
// the faint kind, 1 the bright kind (lines and edges, and a share of surface points), plus 4 for
// a point that waits on the shape unlit. Lit shares are set from the shape's real area and line
// length, so the surface carries the same grain density as the engine: with every point lit a
// small shape fills in solid white.
import { rng } from './psample.js';

export const SHAPE_NAMES = ['GYROID'];   // state label of each shape number
const PX = 353;             // screen px per unit at the default size (0.36 of a 980 px frame)
const FACE_DENSITY = 2.4;   // lit points per px2 of surface
const BRIGHT = 0.62;        // share of surface points of the bright kind, the engine's crease share
const LINE_SIGMA = 1.2;     // px: a line is a soft tube this thin, like the engine's outlines
const DARK = 4;
const TAU = Math.PI * 2;

// ---- the constants worth changing ----
const GYROID_PERIODS = 3;        // periods of the lattice per cube side
const GYROID_VIEW = [35, 24];    // entry view: turned about the vertical, tipped toward the eye (degrees)
const GYROID_CUT_DENSITY = 12;   // lit points per px along the cut curves on the cube faces

/** Entry view as a matrix: turn about the vertical by yaw, then tip the top toward the eye by pitch. */
function view([yaw, pitch]) {
  const a = yaw * Math.PI / 180, b = pitch * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b);
  return [ca, 0, sa, sa * sb, cb, -ca * sb, -sa * cb, sb, ca * cb];
}
const turn = (M, x, y, z, out, at, k = 1) => {
  out[at] = (M[0] * x + M[1] * y + M[2] * z) * k;
  out[at + 1] = (M[3] * x + M[4] * y + M[5] * z) * k;
  out[at + 2] = (M[6] * x + M[7] * y + M[8] * z) * k;
};
const cumulative = (list) => { const c = new Float64Array(list.length); let t = 0; for (let i = 0; i < list.length; i++) c[i] = (t += list[i]); return c; };
const pick = (c, r) => { let lo = 0, hi = c.length - 1; const v = r * c[hi]; while (lo < hi) { const m = (lo + hi) >> 1; if (c[m] < v) lo = m + 1; else hi = m; } return lo; };
const gaussOf = (rand) => () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(TAU * rand());

/** Own points and directions to the stored form: turned into the entry frame, scaled to unit width. */
function pack(count, M, k, pos, nor, code, mesh) {
  const at = new Float32Array(count * 4), normal = new Int8Array(count * 3), t = [0, 0, 0];
  for (let i = 0; i < count; i++) {
    turn(M, pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2], at, i * 4, k);
    at[i * 4 + 3] = code[i];
    turn(M, nor[i * 3], nor[i * 3 + 1], nor[i * 3 + 2], t, 0);
    const len = Math.hypot(t[0], t[1], t[2]) || 1;
    for (let j = 0; j < 3; j++) normal[i * 3 + j] = Math.round(127 * t[j] / len);
  }
  let solid = null;
  if (mesh) { solid = new Float32Array(mesh.length); for (let i = 0; i < mesh.length; i += 3) turn(M, mesh[i], mesh[i + 1], mesh[i + 2], solid, i, k); }
  return { at, normal, mesh: solid };
}

// ---- the gyroid cube ----
// The sheet sin x cos y + sin y cos z + sin z cos x = 0 inside a cube of side 1. It is first made
// a triangle mesh (marching tetrahedra, no tables needed); points are spread over the triangles
// by area, which is an even spread over the sheet, then pulled onto the exact surface. The same
// mesh is the depth picture that hides the sheets behind the nearest one: without it the layers
// add up to fuzz.
function gyroid(count) {
  const rand = rng(101), lit = rng(102), gauss = gaussOf(rand);
  const M = view(GYROID_VIEW), n = 16 * GYROID_PERIODS, m = n + 1, K = TAU * GYROID_PERIODS;
  const f = (x, y, z) => { const X = K * (x + 0.5), Y = K * (y + 0.5), Z = K * (z + 0.5); return Math.sin(X) * Math.cos(Y) + Math.sin(Y) * Math.cos(Z) + Math.sin(Z) * Math.cos(X); };
  const grad = (x, y, z, o) => {
    const X = K * (x + 0.5), Y = K * (y + 0.5), Z = K * (z + 0.5);
    o[0] = K * (Math.cos(X) * Math.cos(Y) - Math.sin(Z) * Math.sin(X));
    o[1] = K * (Math.cos(Y) * Math.cos(Z) - Math.sin(X) * Math.sin(Y));
    o[2] = K * (Math.cos(Z) * Math.cos(X) - Math.sin(Y) * Math.sin(Z));
  };
  const val = new Float32Array(m * m * m), co = (i) => i / n - 0.5;
  for (let k = 0; k < m; k++) for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) val[(k * m + j) * m + i] = f(co(i), co(j), co(k));
  // Six tetrahedra round the cube's main diagonal: the same split in every cell, so they meet.
  const TETS = [[0, 1, 3, 7], [0, 3, 2, 7], [0, 2, 6, 7], [0, 6, 4, 7], [0, 4, 5, 7], [0, 5, 1, 7]];
  const tris = [], cp = new Float32Array(24), cv = new Float32Array(8);
  const cross = (a, b) => { const va = cv[a], vb = cv[b], t = va / (va - vb); for (let j = 0; j < 3; j++) tris.push(cp[a * 3 + j] + (cp[b * 3 + j] - cp[a * 3 + j]) * t); };
  for (let k = 0; k < n; k++) for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    let neg = 0;
    for (let c = 0; c < 8; c++) {
      const x = i + (c & 1), y = j + ((c >> 1) & 1), z = k + (c >> 2);
      cp[c * 3] = co(x); cp[c * 3 + 1] = co(y); cp[c * 3 + 2] = co(z);
      cv[c] = val[(z * m + y) * m + x]; if (cv[c] < 0) neg++;
    }
    if (neg === 0 || neg === 8) continue;
    for (const tet of TETS) {
      const lo = tet.filter((c) => cv[c] < 0), hi = tet.filter((c) => cv[c] >= 0);
      if (lo.length === 1) { cross(lo[0], hi[0]); cross(lo[0], hi[1]); cross(lo[0], hi[2]); }
      else if (lo.length === 3) { cross(hi[0], lo[0]); cross(hi[0], lo[1]); cross(hi[0], lo[2]); }
      else if (lo.length === 2) {
        cross(lo[0], hi[0]); cross(lo[0], hi[1]); cross(lo[1], hi[1]);
        cross(lo[0], hi[0]); cross(lo[1], hi[1]); cross(lo[1], hi[0]);
      }
    }
  }
  const mesh = new Float32Array(tris), nT = mesh.length / 9, area = new Float64Array(nT);
  let areaSum = 0;
  for (let t = 0; t < nT; t++) {
    const o = t * 9, ax = mesh[o + 3] - mesh[o], ay = mesh[o + 4] - mesh[o + 1], az = mesh[o + 5] - mesh[o + 2], bx = mesh[o + 6] - mesh[o], by = mesh[o + 7] - mesh[o + 1], bz = mesh[o + 8] - mesh[o + 2];
    area[t] = 0.5 * Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx); areaSum += area[t];
  }
  // The cut curves: where the sheet meets each of the six flat faces of the cube. Each face cell
  // as two triangles, one straight piece of curve per triangle the sheet crosses.
  const segs = [], segLen = [];
  for (let axis = 0; axis < 3; axis++) for (const side of [0, n]) {
    const at = (a, b) => (axis === 0 ? [side, a, b] : axis === 1 ? [b, side, a] : [a, b, side]);
    const v = (a, b) => { const [x, y, z] = at(a, b); return val[(z * m + y) * m + x]; };
    for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) {
      for (const tri of [[[a, b], [a + 1, b], [a + 1, b + 1]], [[a, b], [a + 1, b + 1], [a, b + 1]]]) {
        const pts = [];
        for (let e = 0; e < 3; e++) {
          const p = tri[e], q = tri[(e + 1) % 3], vp = v(p[0], p[1]), vq = v(q[0], q[1]);
          if ((vp < 0) !== (vq < 0)) { const t = vp / (vp - vq); pts.push(at(p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t).map((c) => c / n - 0.5)); }
        }
        if (pts.length === 2) { segs.push([axis, pts[0], pts[1]]); segLen.push(Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1], pts[1][2] - pts[0][2])); }
      }
    }
  }
  const segCum = cumulative(segLen), triCum = cumulative(area);
  const k = 1 / (Math.abs(M[0]) + Math.abs(M[2])), px = PX * k;   // unit width: a cube of side 1 seen at this yaw; screen px per own unit
  const cutLen = segCum[segCum.length - 1] * px;
  const nEdge = Math.min(Math.round(count * 0.14), Math.round(cutLen * GYROID_CUT_DENSITY)), nFace = count - nEdge;
  const faceLit = Math.min(1, FACE_DENSITY * areaSum * px * px / nFace), sigma = LINE_SIGMA / px;
  const pos = new Float32Array(count * 3), nor = new Float32Array(count * 3), code = new Uint8Array(count), g = [0, 0, 0];
  const clamp = (c) => Math.min(0.5, Math.max(-0.5, c));
  for (let i = 0; i < count; i++) {
    let x, y, z;
    if (i < nEdge) {
      const [axis, p, q] = segs[pick(segCum, rand())], t = rand();
      const c = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t];
      // (The tube is flat in the face: the cut faces stay clean planes.)
      for (let j = 0; j < 3; j++) if (j !== axis) c[j] = clamp(c[j] + gauss() * sigma);
      [x, y, z] = c;
      code[i] = 1;
      nor[i * 3 + axis] = Math.sign(c[axis]);
    } else {
      const o = pick(triCum, rand()) * 9;
      let s = rand(), t = rand();
      if (s + t > 1) { s = 1 - s; t = 1 - t; }
      x = mesh[o] + (mesh[o + 3] - mesh[o]) * s + (mesh[o + 6] - mesh[o]) * t;
      y = mesh[o + 1] + (mesh[o + 4] - mesh[o + 1]) * s + (mesh[o + 7] - mesh[o + 1]) * t;
      z = mesh[o + 2] + (mesh[o + 5] - mesh[o + 2]) * s + (mesh[o + 8] - mesh[o + 2]) * t;
      // Off the flat triangle onto the true sheet (two Newton steps along the gradient).
      for (let step = 0; step < 2; step++) { grad(x, y, z, g); const d = f(x, y, z) / (g[0] * g[0] + g[1] * g[1] + g[2] * g[2]); x = clamp(x - g[0] * d); y = clamp(y - g[1] * d); z = clamp(z - g[2] * d); }
      grad(x, y, z, g);
      nor[i * 3] = g[0]; nor[i * 3 + 1] = g[1]; nor[i * 3 + 2] = g[2];
      code[i] = (lit() < faceLit ? 0 : DARK) + (lit() < BRIGHT ? 1 : 0);
    }
    pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z;
  }
  return { ...pack(count, M, k, pos, nor, code, mesh), hidden: 0.05 };
}

/**
 * count points on shape i (0, the gyroid, is the only one).
 * at: Float32Array of (right, up, toward the eye, code) per point.
 * normal: Int8Array, the outward direction of the point's surface in the same frame.
 * mesh: the shape as triangles in the same frame for the depth picture (it hides the sheets
 *   behind the nearest one). hidden: brightness left to a covered point.
 */
export const shapePoints = (i, count) => [gyroid][i](count);
