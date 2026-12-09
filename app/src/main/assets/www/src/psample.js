// Point sampling for the particle look: turns a mesh geometry into points on its
// surface and, more densely, along its edges and creases. An engine drawn as evenly spread dots
// reads as a blob; the edges are what make it legible, so they get their own budget.
// Pure typed-array code with no WebGL, so check scripts can run it in node.

const DEG = Math.PI / 180;
// An edge counts as a crease from CREASE_LO (weight 0) to CREASE_HI (weight 1) of angle between
// its two faces. Low enough to catch the rounded fillets of the cast parts (several small
// steps of 10 to 20 degrees), high enough that a 48 sided cylinder gets no lines along it.
const CREASE_LO = 9 * DEG, CREASE_HI = 32 * DEG;

const cache = new WeakMap();

/** Small deterministic generator, so the same engine gives the same points on every load. */
export function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Per geometry, once: triangle areas (cumulative), face normals, and the list of crease and
 * open-boundary edges with their weights. Vertices are welded by position first, because the
 * primitives split vertices at every hard edge, which would make each face its own island.
 */
export function analyse(geo) {
  const hit = cache.get(geo);
  if (hit) return hit;
  const pa = geo.attributes.position;
  const nV = pa.count;
  let pos = pa.array;
  if (pa.isInterleavedBufferAttribute || pa.itemSize !== 3) {
    pos = new Float32Array(nV * 3);
    for (let i = 0; i < nV; i++) { pos[i * 3] = pa.getX(i); pos[i * 3 + 1] = pa.getY(i); pos[i * 3 + 2] = pa.getZ(i); }
  }
  const index = geo.index ? geo.index.array : null;
  const nT = Math.floor((index ? index.length : nV) / 3);

  // Weld: quantise to a grid of 1e-5 of the largest extent, then an open addressing table.
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < nV * 3; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
  }
  const q = 1e5 / Math.max(x1 - x0, y1 - y0, z1 - z0, 1e-9);
  let size = 16; while (size < nV * 2) size <<= 1;
  let mask = size - 1;
  const vt = new Int32Array(size).fill(-1);
  const qx = new Int32Array(nV), qy = new Int32Array(nV), qz = new Int32Array(nV), id = new Int32Array(nV);
  for (let i = 0; i < nV; i++) {
    const a = Math.round((pos[i * 3] - x0) * q), b = Math.round((pos[i * 3 + 1] - y0) * q), c = Math.round((pos[i * 3 + 2] - z0) * q);
    qx[i] = a; qy[i] = b; qz[i] = c;
    let h = (Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(c, 83492791)) & mask, j = vt[h];
    while (j !== -1 && !(qx[j] === a && qy[j] === b && qz[j] === c)) { h = (h + 1) & mask; j = vt[h]; }
    if (j === -1) { vt[h] = i; id[i] = i; } else id[i] = j;
  }

  // Faces: unit normal and cumulative area.
  const fn = new Float32Array(nT * 3), cum = new Float64Array(nT);
  let area = 0;
  for (let t = 0; t < nT; t++) {
    const a = (index ? index[t * 3] : t * 3) * 3, b = (index ? index[t * 3 + 1] : t * 3 + 1) * 3, c = (index ? index[t * 3 + 2] : t * 3 + 2) * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l > 0) { fn[t * 3] = nx / l; fn[t * 3 + 1] = ny / l; fn[t * 3 + 2] = nz / l; }
    area += l / 2;
    cum[t] = area;
  }

  // Edges: each welded pair is met once per face that uses it. The second meeting gives the
  // angle between the two faces; pairs met once are open boundaries.
  size = 16; while (size < nT * 6) size <<= 1;
  mask = size - 1;
  const eLo = new Int32Array(size).fill(-1), eHi = new Int32Array(size), eFace = new Int32Array(size), eN = new Uint8Array(size);
  const eRaw = new Int32Array(size * 2);   // one unwelded vertex pair per slot, for the positions
  const edges = [], enrm = [], ecum = [];
  let edgeLen = 0;
  const cosLo = Math.cos(CREASE_LO), cosHi = Math.cos(CREASE_HI);
  const emit = (va, vb, nx, ny, nz, w) => {
    const ax = pos[va * 3], ay = pos[va * 3 + 1], az = pos[va * 3 + 2], bx = pos[vb * 3], by = pos[vb * 3 + 1], bz = pos[vb * 3 + 2];
    const l = Math.hypot(bx - ax, by - ay, bz - az) * w;
    if (!(l > 0)) return;
    const nl = Math.hypot(nx, ny, nz) || 1;
    edges.push(ax, ay, az, bx, by, bz); enrm.push(nx / nl, ny / nl, nz / nl);
    edgeLen += l; ecum.push(edgeLen);
  };
  for (let t = 0; t < nT; t++) {
    for (let k = 0; k < 3; k++) {
      const ra = index ? index[t * 3 + k] : t * 3 + k, rb = index ? index[t * 3 + (k + 1) % 3] : t * 3 + (k + 1) % 3;
      const a = id[ra], b = id[rb];
      if (a === b) continue;
      const lo = a < b ? a : b, hi = a < b ? b : a;
      let h = (Math.imul(lo, 0x9E3779B1) ^ Math.imul(hi, 0x85EBCA6B)) & mask;
      while (eLo[h] !== -1 && !(eLo[h] === lo && eHi[h] === hi)) h = (h + 1) & mask;
      if (eLo[h] === -1) { eLo[h] = lo; eHi[h] = hi; eFace[h] = t; eN[h] = 1; eRaw[h * 2] = ra; eRaw[h * 2 + 1] = rb; continue;
      }
      if (eN[h] !== 1) continue;   // a third face on one edge: counted already
      eN[h] = 2;
      const f = eFace[h] * 3, g = t * 3;
      const cos = fn[f] * fn[g] + fn[f + 1] * fn[g + 1] + fn[f + 2] * fn[g + 2];
      if (cos >= cosLo) continue;
      let w = (cosLo - cos) / (cosLo - cosHi); w = w > 1 ? 1 : w; w = w * w * (3 - 2 * w);
      emit(ra, rb, fn[f] + fn[g], fn[f + 1] + fn[g + 1], fn[f + 2] + fn[g + 2], w);
    }
  }
  for (let h = 0; h < size; h++) if (eN[h] === 1) { const f = eFace[h] * 3; emit(eRaw[h * 2], eRaw[h * 2 + 1], fn[f], fn[f + 1], fn[f + 2], 1); }

  const out = { pos, index, nT, fn, cum, area, edges: new Float32Array(edges), enrm: new Float32Array(enrm), ecum: new Float64Array(ecum), edgeLen };
  cache.set(geo, out);
  return out;
}

function pickIn(cum, n, r) {
  let lo = 0, hi = n - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] < r) lo = m + 1; else hi = m; }
  return lo;
}

/**
 * Writes nSurf surface points and nEdge edge points of an analysed geometry into P (xyz) and
 * Nn (unit normal), starting at point number at. Returns the new point count. kind[i] is 1 for
 * an edge point. An edge point's normal is the bisector of its two faces, so it faces outward
 * on a convex corner whichever side it is seen from.
 */
export function sampleInto(a, nSurf, nEdge, rand, P, Nn, kind, at) {
  const { pos, index, nT, fn, cum, area, edges, enrm, ecum, edgeLen } = a;
  if (!(area > 0)) nSurf = 0;
  if (!(edgeLen > 0)) nEdge = 0;
  for (let i = 0; i < nSurf; i++, at++) {
    const t = pickIn(cum, nT, rand() * area);
    const ia = (index ? index[t * 3] : t * 3) * 3, ib = (index ? index[t * 3 + 1] : t * 3 + 1) * 3, ic = (index ? index[t * 3 + 2] : t * 3 + 2) * 3;
    let u = rand(), v = rand();
    if (u + v > 1) { u = 1 - u; v = 1 - v; }
    const w = 1 - u - v, o = at * 3;
    P[o] = pos[ia] * w + pos[ib] * u + pos[ic] * v;
    P[o + 1] = pos[ia + 1] * w + pos[ib + 1] * u + pos[ic + 1] * v;
    P[o + 2] = pos[ia + 2] * w + pos[ib + 2] * u + pos[ic + 2] * v;
    Nn[o] = fn[t * 3]; Nn[o + 1] = fn[t * 3 + 1]; Nn[o + 2] = fn[t * 3 + 2];
    kind[at] = 0;
  }
  const nE = ecum.length;
  for (let i = 0; i < nEdge; i++, at++) {
    const e = pickIn(ecum, nE, rand() * edgeLen), k = rand(), o = at * 3, s = e * 6;
    P[o] = edges[s] + (edges[s + 3] - edges[s]) * k;
    P[o + 1] = edges[s + 1] + (edges[s + 4] - edges[s + 1]) * k;
    P[o + 2] = edges[s + 2] + (edges[s + 5] - edges[s + 2]) * k;
    Nn[o] = enrm[e * 3]; Nn[o + 1] = enrm[e * 3 + 1]; Nn[o + 2] = enrm[e * 3 + 2];
    kind[at] = 1;
  }
  return at;
}
