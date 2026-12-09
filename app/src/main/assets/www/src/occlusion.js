// Baked ambient occlusion per vertex. What makes a render read as a game is light
// that ignores the neighbours: a bolt as bright in its counterbore as on a bench, the valley
// under the intake as bright as the top of it. Here every vertex learns once, offline, how
// much of the sky around it the rest of the engine shuts out, and the materials darken, dull
// and dirty the surface by that (materials.js). At run time it is one vertex attribute: free.
//
// Three numbers per vertex, in the attribute 'occ' (0..1 each):
//   x  how shut in it is in the assembled engine (0 open, 1 sees nothing)
//   y  the same with only its own unit there (the parts that move together in the teardown),
//      so a part held up alone keeps the shade of its own recesses and loses its neighbours'
//   z  how much it faces open sky above: where dust settles
//
// The bake runs in the page on the GPU's depth pictures (check/bake-occ.mjs drives it and
// writes cache/occ.bin + cache/occ.json). Like the casting cache it is only used while its
// hash matches the modelling sources, so stale shading can never show: no file, no shade.
import * as THREE from 'three';
import { textHash } from './castcache.js';

export const OCC_SOURCES = ['src/cast.js', 'src/sdf.js', 'src/geom.js', 'src/parts-core.js', 'src/parts-ext.js', 'src/engine.js', 'spec/ls3-spec.json'];

/** Unique geometries of the engine in a fixed order (the order of the cache file). */
function geometries(root) {
  const list = [], seen = new Set();
  root.traverse((o) => { if (o.isMesh && !seen.has(o.geometry)) { seen.add(o.geometry); list.push(o.geometry); } });
  return list;
}

/** Puts the baked attribute on the engine's geometries. Without a current cache nothing is set. */
export async function loadOcclusion(root) {
  try {
    const base = new URL('../', import.meta.url);
    const idx = await fetch(new URL('cache/occ.json', base)).then((r) => (r.ok ? r.json() : null));
    if (!idx) return false;
    const texts = await Promise.all(OCC_SOURCES.map((f) => fetch(new URL(f, base)).then((r) => r.text())));
    const geos = geometries(root);
    if (idx.hash !== textHash(texts.join('\n')) || idx.counts.length !== geos.length || geos.some((g, i) => g.attributes.position.count !== idx.counts[i])) return false;
    const buf = new Uint8Array(await fetch(new URL('cache/occ.bin', base)).then((r) => r.arrayBuffer()));
    let at = 0;
    for (const g of geos) {
      const n = g.attributes.position.count;
      g.setAttribute('occ', new THREE.BufferAttribute(buf.subarray(at, at + n * 3), 3, true));
      at += n * 3;
    }
    return true;
  } catch { return false; }
}

// Directions evenly over the whole sphere (golden angle spiral).
function sphereDirs(n) {
  const out = [];
  for (let i = 0; i < n; i++) { const y = 1 - 2 * (i + 0.5) / n, r = Math.sqrt(1 - y * y), a = i * 2.399963; out.push([r * Math.cos(a), y, r * Math.sin(a)]); }
  return out;
}

/**
 * The bake. unitRoots: the objects the teardown moves (each with what hangs under it is one
 * unit; what belongs to none of them is the unit that never moves). leaveOut: objects that
 * are not part of the assembled engine's surroundings (the stand: it is not there over the
 * camera, so it must not shade the engine; it still gets its own shade).
 * Returns { counts, data } in the order of geometries().
 */
export function bakeOcclusion(renderer, scene, root, unitRoots, leaveOut = []) {
  const LAYER = 7;
  const depthMat = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    vertexShader: 'varying float vZ;\nvoid main() {\n#include <begin_vertex>\n#include <project_vertex>\nvZ = -mvPosition.z;\n}',
    fragmentShader: 'varying float vZ;\nvoid main() { gl_FragColor = vec4(vZ, 0.0, 0.0, 1.0); }',
  });
  root.updateMatrixWorld(true);
  const meshes = [];
  root.traverse((o) => { if (o.isMesh) meshes.push(o); });
  const geos = geometries(root);
  // Sums per geometry: [open weight, all weight] for the front and the back of the surface, in
  // the engine and in the unit alone, and the sky share.
  const acc = new Map(geos.map((g) => [g, new Float32Array(g.attributes.position.count * 10)]));
  const outOf = new Set(); for (const o of leaveOut) o.traverse((m) => outOf.add(m));
  const unitOf = new Map();
  for (const u of unitRoots) u.traverse((m) => { if (m.isMesh && !unitOf.has(m)) unitOf.set(m, u); });
  for (const o of leaveOut) o.traverse((m) => { if (m.isMesh) unitOf.set(m, o); });
  const uses = new Map(); // how many meshes and instances draw each geometry
  for (const m of meshes) uses.set(m.geometry, (uses.get(m.geometry) || 0) + (m.isInstancedMesh ? m.count : 1));
  const units = new Map();
  for (const m of meshes) { const u = unitOf.get(m) || root; if (!units.has(u)) units.set(u, []); units.get(u).push(m); }

  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.001, 10);
  cam.layers.set(LAYER);
  const mW = new THREE.Matrix4(), inst = new THREE.Matrix4(), box = new THREE.Box3(), sph = new THREE.Sphere(), c = new THREE.Color();
  const state = { bg: scene.background, override: scene.overrideMaterial, nu: renderer.shadowMap.needsUpdate, au: renderer.shadowMap.autoUpdate, ca: renderer.getClearAlpha() };
  renderer.getClearColor(c);
  scene.background = null; scene.overrideMaterial = depthMat; renderer.shadowMap.needsUpdate = false; renderer.shadowMap.autoUpdate = false;
  renderer.setClearColor(0x000000, 0);

  /**
   * One round: the meshes in 'set' are the surroundings, 'into' the offset of the sums (0 the
   * engine, 4 the unit alone), from n directions, depth pictures size pixels across.
   */
  function round(set, into, n, size, sky) {
    box.makeEmpty();
    for (const m of set) { m.layers.enable(LAYER); box.expandByObject(m); }
    box.getBoundingSphere(sph);
    const R = sph.radius * 1.02, px = size / (2 * R);
    cam.left = -R; cam.right = R; cam.top = R; cam.bottom = -R; cam.near = R * 0.5; cam.far = R * 3.5; cam.updateProjectionMatrix();
    const rt = new THREE.WebGLRenderTarget(size, size, { type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
    const buf = new Float32Array(size * size * 4);
    // Shade is tested a little off the surface and with a margin of about two pixels of the
    // depth picture, or every surface would shade itself in speckles.
    const lift = 1.2 / px, margin = 2.5 / px;
    let skyAll = 0;
    const dirs = sphereDirs(n);
    for (const d of dirs) if (d[1] > 0) skyAll += d[1] * d[1];
    for (const d of dirs) {
      cam.position.set(sph.center.x + d[0] * R * 2, sph.center.y + d[1] * R * 2, sph.center.z + d[2] * R * 2);
      cam.up.set(0, Math.abs(d[1]) > 0.99 ? 0 : 1, Math.abs(d[1]) > 0.99 ? 1 : 0);
      cam.lookAt(sph.center); cam.updateMatrixWorld();
      renderer.setRenderTarget(rt); renderer.clear(); renderer.render(scene, cam);
      renderer.readRenderTargetPixels(rt, 0, 0, size, size, buf);
      const e = cam.matrixWorld.elements; // columns: right, up, back, position
      const rx = e[0], ry = e[1], rz = e[2], ux = e[4], uy = e[5], uz = e[6], ox = e[12], oy = e[13], oz = e[14];
      const dx = d[0], dy = d[1], dz = d[2], skyW = sky && dy > 0 ? dy : 0;
      for (const m of set) {
        const g = m.geometry, P = g.attributes.position.array, N = g.attributes.normal.array, A = acc.get(g), count = g.attributes.position.count;
        const both = m.material.side === THREE.DoubleSide;
        for (let k = 0, kn = m.isInstancedMesh ? m.count : 1; k < kn; k++) {
          mW.copy(m.matrixWorld);
          if (m.isInstancedMesh) { m.getMatrixAt(k, inst); mW.multiply(inst); }
          const w = mW.elements;
          for (let i = 0; i < count; i++) {
            const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2], a = N[i * 3], b = N[i * 3 + 1], q = N[i * 3 + 2];
            let nx = w[0] * a + w[4] * b + w[8] * q, ny = w[1] * a + w[5] * b + w[9] * q, nz = w[2] * a + w[6] * b + w[10] * q;
            const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
            let cos = nx * dx + ny * dy + nz * dz, side = 0;
            if (cos < 0) { if (!both) continue; cos = -cos; side = 2; nx = -nx; ny = -ny; nz = -nz; }
            const wx = w[0] * x + w[4] * y + w[8] * z + w[12] + nx * lift - ox, wy = w[1] * x + w[5] * y + w[9] * z + w[13] + ny * lift - oy, wz = w[2] * x + w[6] * y + w[10] * z + w[14] + nz * lift - oz;
            const sx = Math.floor((wx * rx + wy * ry + wz * rz + R) * px), sy = Math.floor((wx * ux + wy * uy + wz * uz + R) * px);
            let open = 1;
            if (sx >= 0 && sy >= 0 && sx < size && sy < size) {
              const first = buf[(sy * size + sx) * 4]; // distance from the camera to the first surface on this line
              open = first === 0 || -(wx * dx + wy * dy + wz * dz) <= first + margin ? 1 : 0;
            }
            const o = i * 10 + into + side;
            A[o] += cos * open; A[o + 1] += cos;
            if (skyW && side === 0) A[i * 10 + 8] += cos * open * skyW / skyAll;
            else if (skyW) A[i * 10 + 9] += cos * open * skyW / skyAll;
          }
        }
      }
    }
    rt.dispose();
    for (const m of set) m.layers.disable(LAYER);
  }

  round(meshes.filter((m) => !outOf.has(m)), 0, 160, 2048, true);
  for (const set of units.values()) round(set, 4, 48, 512, false);
  // The stand had no part in the engine's round: its own round is all the shade it has.
  for (const m of meshes) if (outOf.has(m)) { const A = acc.get(m.geometry); for (let i = 0; i < A.length; i += 10) { A[i] = A[i + 4]; A[i + 1] = A[i + 5]; A[i + 2] = A[i + 6]; A[i + 3] = A[i + 7]; } }

  renderer.setRenderTarget(null); renderer.setClearColor(c, state.ca);
  scene.background = state.bg; scene.overrideMaterial = state.override; renderer.shadowMap.needsUpdate = state.nu; renderer.shadowMap.autoUpdate = state.au;
  depthMat.dispose();

  // A geometry used by several meshes or instances gets the mean over all of them (the sums
  // above ran over every use). Of a two-sided surface the more open side counts: the other is
  // the inside of a solid.
  const counts = geos.map((g) => g.attributes.position.count);
  const data = new Uint8Array(counts.reduce((s, n) => s + n, 0) * 3);
  let at = 0;
  for (const g of geos) {
    const A = acc.get(g);
    for (let i = 0; i < A.length; i += 10) {
      const open = (o) => (A[o + 1] > 0 ? A[o] / A[o + 1] : -1);
      const back = open(i + 2) > open(i);
      const all = Math.max(open(i), open(i + 2)), own = Math.max(open(i + 4), open(i + 6));
      data[at++] = Math.round(255 * (all < 0 ? 0 : 1 - all));
      data[at++] = Math.round(255 * (own < 0 ? 0 : 1 - own));
      data[at++] = Math.round(255 * Math.min(1, (back ? A[i + 9] : A[i + 8]) / uses.get(g)));
    }
  }
  return { counts, data };
}
