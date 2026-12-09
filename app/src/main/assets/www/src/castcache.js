// Loads the baked casting meshes written by check/bake.mjs. The cache is only used when
// its hash matches the current modelling sources and spec, so an edit to cast.js or
// sdf.js can never show stale geometry: the page falls back to meshing at load.
import * as THREE from 'three';

export const CACHE_SOURCES = ['src/cast.js', 'src/sdf.js', 'spec/ls3-spec.json'];

// FNV-1a over the text, as hex. Shared by the bake script and the loader.
export function textHash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16);
}

export async function loadCastCache() {
  try {
    const base = new URL('../', import.meta.url);
    const idx = await fetch(new URL('cache/cast.json', base)).then((r) => (r.ok ? r.json() : null));
    if (!idx) return null;
    const texts = await Promise.all(CACHE_SOURCES.map((f) => fetch(new URL(f, base)).then((r) => r.text())));
    if (idx.hash !== textHash(texts.join('\n'))) return null;
    const buf = await fetch(new URL('cache/cast.bin', base)).then((r) => r.arrayBuffer());
    const geo = (e) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(buf, e.p, e.n * 3), 3));
      g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(buf, e.q, e.n * 3), 3));
      g.setAttribute('surf', new THREE.BufferAttribute(new Float32Array(buf, e.s, e.n * 2), 2));
      g.setIndex(new THREE.BufferAttribute(new Uint32Array(buf, e.i, e.m), 1));
      g.computeBoundingBox(); g.computeBoundingSphere();
      return g;
    };
    const map = {};
    for (const [key, v] of Object.entries(idx.items)) map[key] = Array.isArray(v) ? v.map(geo) : geo(v);
    return map;
  } catch (e) { return null; }
}
