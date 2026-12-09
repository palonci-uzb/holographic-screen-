// Materials. Surface character is what sells a render: sand-cast aluminium is grainy
// and dull with a fine cast normal, machined faces are bright and fine, composites are
// satin black, stainless headers are grey with heat tint near the flange.
// Textures are generated on a canvas so nothing is downloaded. In node (measure.mjs)
// textures are skipped.
import * as THREE from 'three';

const hasDom = typeof document !== 'undefined';

function canvasTex(size, draw, repeat = 1, srgb = false) {
  if (!hasDom) return null;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  draw(g, size);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat, repeat);
  t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// Tileable value noise, summed over octaves: the height field for cast surfaces.
function noiseField(n, seed = 1) {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const out = new Float32Array(n * n);
  for (const [cell, amp] of [[64, 0.5], [32, 0.3], [8, 0.2]]) {
    const gw = n / cell, grid = [];
    for (let i = 0; i < gw * gw; i++) grid.push(rnd());
    const at = (x, y) => grid[((y + gw) % gw) * gw + ((x + gw) % gw)];
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const fx = x / cell, fy = y / cell, x0 = Math.floor(fx), y0 = Math.floor(fy);
      const tx = fx - x0, ty = fy - y0, sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
      const a = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * sx;
      const b = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * sx;
      out[y * n + x] += amp * (a + (b - a) * sy);
    }
  }
  // fine sand grain on top
  for (let i = 0; i < n * n; i++) out[i] += (rnd() - 0.5) * 0.12;
  return out;
}

function castNormal(g, n) {
  const h = noiseField(n, 7);
  const img = g.createImageData(n, n);
  const k = 2.2;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const hx = h[y * n + ((x + 1) % n)] - h[y * n + ((x - 1 + n) % n)];
    const hy = h[((y + 1) % n) * n + x] - h[((y - 1 + n) % n) * n + x];
    let nx = -hx * k, ny = -hy * k, nz = 1;
    const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
    const i = (y * n + x) * 4;
    img.data[i] = (nx * 0.5 + 0.5) * 255; img.data[i + 1] = (ny * 0.5 + 0.5) * 255; img.data[i + 2] = (nz * 0.5 + 0.5) * 255; img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
}

function castRough(g, n) {
  const h = noiseField(n, 3);
  const img = g.createImageData(n, n);
  for (let i = 0; i < n * n; i++) {
    const v = 150 + (h[i] - 0.5) * 120;
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
}

function brushed(g, n) {
  g.fillStyle = '#8a8a8a';
  g.fillRect(0, 0, n, n);
  for (let y = 0; y < n; y++) {
    const v = 110 + Math.random() * 60;
    g.fillStyle = `rgba(${v},${v},${v},0.6)`;
    g.fillRect(0, y, n, 1);
  }
}

function beltRibs(g, n) {
  // Ribs run along the belt (v across the width); one faint maker's mark per tile.
  g.fillStyle = '#1c1c1d';
  g.fillRect(0, 0, n, n);
  g.fillStyle = '#0e0e0f';
  for (let i = 0; i < 6; i++) g.fillRect(0, (i + 0.2) * n / 6, n, n / 22);
  g.fillStyle = '#3a3a3c';
  g.fillRect(n * 0.1, n * 0.42, n * 0.12, n * 0.16);
}

export function labelTexture(text, w = 512, h = 72, fg = '#d9d9d9', bg = '#161718', frame = true) {
  if (!hasDom) return null;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.fillStyle = bg; g.fillRect(0, 0, w, h);
  if (frame) { g.strokeStyle = '#555'; g.lineWidth = 3; g.strokeRect(3, 3, w - 6, h - 6); }
  g.fillStyle = fg;
  g.font = `700 ${Math.floor(h * 0.6)}px Helvetica, Arial, sans-serif`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, w / 2, h / 2 + 2);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 16;
  return t;
}

// Raised cast lettering, faked on a thin transparent plane: glyphs a touch lighter than
// the casting with a dark lower edge, which reads as embossed under the top light.
// Neutral alloy and size marks only, no maker names.
export function castMark(text, w = 256, h = 64) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.5, roughness: 0.62, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  m.userData.decal = true;
  if (!hasDom) return m;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.font = `700 ${Math.floor(h * 0.62)}px Helvetica, Arial, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.filter = 'blur(1px)';
  g.fillStyle = 'rgba(70,72,76,0.9)'; g.fillText(text, w / 2 + 1.5, h / 2 + 3);
  g.filter = 'blur(0.6px)';
  g.fillStyle = 'rgba(206,208,211,1)'; g.fillText(text, w / 2, h / 2);
  m.map = new THREE.CanvasTexture(c); m.map.colorSpace = THREE.SRGBColorSpace; m.map.anisotropy = 8;
  return m;
}

// Blackbody-like ramp: dark metal, dull red, cherry, orange, yellow-white at the very top.
export const HEAT_RAMP_GLSL = /* glsl */`
vec3 heatRamp(float g) {
  vec3 c = mix(vec3(0.0), vec3(0.26, 0.011, 0.0), smoothstep(0.34, 0.5, g));
  c = mix(c, vec3(0.72, 0.04, 0.005), smoothstep(0.5, 0.66, g));
  c = mix(c, vec3(1.0, 0.2, 0.016), smoothstep(0.64, 0.82, g));
  c = mix(c, vec3(1.0, 0.4, 0.05), smoothstep(0.82, 0.94, g));
  c = mix(c, vec3(1.0, 0.6, 0.17), smoothstep(0.94, 1.0, g));
  // Brightness climbs gently, so the top of the range stays a colour and never clips to
  // a flat yellow: the ramp along each tube must survive at full heat.
  return c * (0.35 + 0.95 * g * g);
}`;

// Surface detail in object space (mm), independent of UVs, so every part gets the same
// scale of grain: sand-cast pebble for castings, fine texture for plastics, faint
// concentric tool marks for machined faces. The noise lives in a small tiling 3D
// texture (value in alpha, gradient in rgb): one fetch replaces the eight hashed
// lattice lookups a procedural noise needs, which is what keeps full-screen castings
// at frame rate. Mipmaps also stop the grain from shimmering at a distance.
const NOISE_N = 32, NOISE_CELLS = 8;
function grainTexture() {
  if (!hasDom) return null;
  const n = NOISE_N, val = new Float32Array(n * n * n);
  let seed = 11; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (const [cells, amp] of [[NOISE_CELLS, 0.65], [NOISE_CELLS * 2, 0.35]]) {
    const lat = new Float32Array(cells * cells * cells).map(() => rnd()), step = n / cells;
    const L = (x, y, z) => lat[((z % cells) * cells + (y % cells)) * cells + (x % cells)];
    for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const fx = x / step, fy = y / step, fz = z / step, x0 = Math.floor(fx), y0 = Math.floor(fy), z0 = Math.floor(fz);
      const q = (t) => t * t * t * (t * (t * 6 - 15) + 10), tx = q(fx - x0), ty = q(fy - y0), tz = q(fz - z0);
      const mix = (a, b, t) => a + (b - a) * t;
      val[(z * n + y) * n + x] += amp * mix(mix(mix(L(x0, y0, z0), L(x0 + 1, y0, z0), tx), mix(L(x0, y0 + 1, z0), L(x0 + 1, y0 + 1, z0), tx), ty),
        mix(mix(L(x0, y0, z0 + 1), L(x0 + 1, y0, z0 + 1), tx), mix(L(x0, y0 + 1, z0 + 1), L(x0 + 1, y0 + 1, z0 + 1), tx), ty), tz);
    }
  }
  const data = new Uint8Array(n * n * n * 4), w = (i) => (i + n) % n, V = (x, y, z) => val[(w(z) * n + w(y)) * n + w(x)];
  const gs = n / NOISE_CELLS / 2; // central difference in texels to gradient per noise cell
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = ((z * n + y) * n + x) * 4;
    data[i] = 127.5 + 127.5 * Math.max(-1, Math.min(1, (V(x + 1, y, z) - V(x - 1, y, z)) * gs));
    data[i + 1] = 127.5 + 127.5 * Math.max(-1, Math.min(1, (V(x, y + 1, z) - V(x, y - 1, z)) * gs));
    data[i + 2] = 127.5 + 127.5 * Math.max(-1, Math.min(1, (V(x, y, z + 1) - V(x, y, z - 1)) * gs));
    data[i + 3] = 255 * val[(z * n + y) * n + x];
  }
  const t = new THREE.Data3DTexture(data, n, n, n);
  t.format = THREE.RGBAFormat; t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}
const GRAIN = { value: null };

// o.scale: grain frequency per mm, o.bump: grain depth, o.rough: roughness spread,
// o.tone: slow albedo drift (castings are never one flat grey), o.ao: how strongly the
// baked crevice occlusion darkens, o.machR: roughness of the machined spots on a casting,
// o.machK: how much brighter the cut metal is than the cast skin around it (a
// deck, a gasket rail or a bore is bare bright metal, and that step is what tells a casting
// from a moulding).
// What use and time leave on a surface, all driven by the baked attribute 'occ'
// (occlusion.js: x shut in by the engine, y by its own unit, z open to the sky above):
// o.shade: how much light a shut-in surface loses (the neighbours' shadow no light model here
// would give it), o.grime: brown-black film that collects in the same places, o.dust: grey
// haze on what faces up, o.smudge: roughness that drifts in patches a few centimetres across
// (handling, oil mist), because no real surface has one even gloss.
function addSurface(m, U, o = {}) {
  const { scale = 0.4, bump = 0.5, rough = 0.25, marks = 0, xray = false, tone = 0.0, ao = 0.6, machR = 0.3, machK = 0.16,
    shade = 0.8, grime = 0.16, dust = 0.25, smudge = 0.12, plain = false } = o;
  const F = (v) => v.toFixed(3);
  const before = m.onBeforeCompile, beforeKey = m.customProgramCacheKey; // a hook the material already has (the header) runs first
  m.onBeforeCompile = (sh, renderer) => {
    before.call(m, sh, renderer);
    sh.uniforms.uXray = U.xray; sh.uniforms.uGrain = GRAIN; sh.uniforms.uApart = U.apart;
    // object-space axes in view space, so the grain gradient can bend the view normal
    sh.vertexShader = 'attribute vec3 occ;\nvarying vec3 vOcc;\nattribute vec2 surf;\nvarying vec2 vSurf;\nvarying vec3 vObjPos;\nvarying vec3 vAx;\nvarying vec3 vAy;\nvarying vec3 vAz;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvSurf = surf;\nvOcc = occ;\nvObjPos = position;\n#ifdef USE_INSTANCING\nvObjPos = (instanceMatrix * vec4(position, 1.0)).xyz;\n#endif\nvAx = normalize(normalMatrix * vec3(1.0, 0.0, 0.0)); vAy = normalize(normalMatrix * vec3(0.0, 1.0, 0.0)); vAz = normalize(normalMatrix * vec3(0.0, 0.0, 1.0));');
    let f = 'uniform float uXray;\nuniform float uApart;\nuniform highp sampler3D uGrain;\nvarying vec3 vOcc;\nvarying vec2 vSurf;\nvarying vec3 vObjPos;\nvarying vec3 vAx;\nvarying vec3 vAy;\nvarying vec3 vAz;\n' + sh.fragmentShader;
    f = f.replace('#include <color_fragment>', `#include <color_fragment>
      float mach = smoothstep(0.35, 0.65, vSurf.x);
      // One slow fetch gives two unrelated patterns: its value, and one slope of it (patches
      // a few centimetres across). Plain surfaces take no noise at all: with some forty
      // materials on screen every fetch counts (measured).
      ${plain ? 'float slow = 0.5; float patchy = 0.5; vec4 gT = vec4(0.5);' : `vec4 sT = texture(uGrain, vObjPos * 0.0042 + 0.37);
      float slow = sT.a; float patchy = sT.g;
      vec4 gT = texture(uGrain, vObjPos * ${F(scale / NOISE_CELLS)});`}
      diffuseColor.rgb *= 1.0 + ${F(tone)} * (slow - 0.5) * 2.0 * (1.0 - mach);
      diffuseColor.rgb *= 1.0 + ${F(machK)} * mach;
      // Shut in by the neighbours while assembled, by its own recesses once it is out.
      float shut = mix(vOcc.x, vOcc.y, uApart) * (1.0 - uXray);
      float grimeK = ${F(grime)} * smoothstep(0.5, 0.95, shut + (patchy - 0.5) * 0.3);
      float dustK = ${F(dust)} * vOcc.z * smoothstep(0.2, 0.8, slow + patchy - 0.5) * (1.0 - uXray);
      diffuseColor.rgb *= mix(vec3(1.0), vec3(0.50, 0.47, 0.43), grimeK);
      // dust is a pale matte film: it lifts dark plastic and paint, and only dulls bright metal
      diffuseColor.rgb = mix(diffuseColor.rgb, max(diffuseColor.rgb * 0.82, vec3(0.30, 0.29, 0.27)), dustK * 0.5);`);
    f = f.replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
      float gN = uXray < 0.5 ? gT.a : 0.5; // glass skips the grain
      roughnessFactor = clamp(roughnessFactor * (1.0 - ${F(rough)} + 2.0 * ${F(rough)} * gN) + ${F(tone)} * 0.5 * (slow - 0.5), 0.04, 1.0);
      roughnessFactor = mix(roughnessFactor, ${F(machR)}, mach);
      roughnessFactor = clamp(roughnessFactor * (1.0 + ${F(smudge)} * (patchy - 0.5) * 4.0 * (1.0 - uXray)) + 0.35 * grimeK + 0.4 * dustK, 0.04, 1.0);
      ${marks ? `roughnessFactor *= 0.85 + 0.3 * (0.5 + 0.5 * sin(length(vObjPos.xy) * ${marks.toFixed(2)}));` : ''}`);
    f = f.replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = mix(metalnessFactor, 1.0, mach);');
    f = f.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
      if (uXray < 0.5 && ${F(bump)} > 0.0) {
        vec3 gr = gT.rgb * 2.0 - 1.0;
        normal = normalize(normal - (vAx * gr.x + vAy * gr.y + vAz * gr.z) * ${F(bump)} * (1.0 - 0.85 * mach));
      }`);
    // crevice occlusion baked from the part's own distance field: it kills the reflections
    // that would otherwise make deep corners glow, the main "CG metal" giveaway
    f = f.replace('#include <opaque_fragment>', `outgoingLight *= 1.0 - ${F(ao)} * smoothstep(0.02, 0.75, vSurf.y) * (1.0 - uXray);
      outgoingLight *= 1.0 - ${F(shade)} * shut;
      #include <opaque_fragment>` + (xray ? /* glsl */`
      float frx = pow(1.0 - clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0), 2.4);
      vec3 glass = vec3(0.50, 0.70, 1.0) * (0.035 + 0.9 * frx) + outgoingLight * 0.06;
      gl_FragColor = vec4(mix(gl_FragColor.rgb, glass, uXray), mix(gl_FragColor.a, 0.025 + 0.5 * frx, uXray));
    ` : ''));
    sh.fragmentShader = f;
  };
  m.onBeforeCompile.surface = true;
  m.customProgramCacheKey = () => `${beforeKey.call(m)}surf-${scale}-${bump}-${rough}-${marks}-${xray}-${tone}-${ao}-${machR}-${machK}-${shade}-${grime}-${dust}-${smudge}-${plain}`;
  // three's clone() drops both hooks. Copies are made in several places (the x-ray fade, the
  // lifted dark metals of the part view); they must keep the surface, so clone carries them.
  m.clone = function () {
    const c = Object.getPrototypeOf(this).clone.call(this);
    c.onBeforeCompile = this.onBeforeCompile; c.customProgramCacheKey = this.customProgramCacheKey; c.clone = this.clone;
    return c;
  };
}

export function makeMaterials() {
  GRAIN.value = grainTexture();
  const brush = canvasTex(256, brushed, 2);
  const ribs = canvasTex(128, beltRibs, 1);

  const std = (o) => new THREE.MeshStandardMaterial(o);
  const phys = (o) => new THREE.MeshPhysicalMaterial(o);
  const U = { xray: { value: 0 }, heat: { value: 0 }, fade: { value: 0 }, apart: { value: 0 } };

  // The palette. The engine is lit by the room now (room.js), so every metal is a full
  // metal: what tells cast aluminium from steel from zinc is how rough it is and its tint,
  // not a share of grey paint mixed in (that share is what read as plastic). Blacks are
  // charcoal, never near zero, so a dim room still shows their shape.
  const M = {
    U,
    // Sand-cast aluminium: block, heads, front cover, pan. Dull, grainy, a broad soft sheen.
    alu: std({ color: 0xbdbdb9, metalness: 1, roughness: 0.64 }),
    aluFace: std({ color: 0xd6d7d8, metalness: 1, roughness: 0.24 }),
    aluMachined: std({ color: 0xd2d4d6, metalness: 1, roughness: 0.26 }),
    aluPlate: std({ color: 0xc3c4c4, metalness: 1, roughness: 0.4 }),
    steel: std({ color: 0x8c8f93, metalness: 1, roughness: 0.34, roughnessMap: brush }),
    steelPolished: std({ color: 0xb6b9bc, metalness: 1, roughness: 0.2 }),
    // Extruded rail: bright, with the faint long grain of the die.
    railAlu: std({ color: 0xcfd1d3, metalness: 1, roughness: 0.3 }),
    // Yellow zinc on brackets, plugs and washers: a faint straw cast, nothing louder.
    steelZinc: std({ color: 0xb5b2a6, metalness: 1, roughness: 0.38 }),
    // Black oxide and phosphate: dark grey, matte.
    steelDark: std({ color: 0x3f4144, metalness: 1, roughness: 0.52 }),
    // Internals get their own contrasting finishes so they read through the glass.
    crankSteel: std({ color: 0x5c5d5f, metalness: 1, roughness: 0.46, roughnessMap: brush }),
    crankJournal: std({ color: 0xb0b3b6, metalness: 1, roughness: 0.14 }),
    rodSteel: std({ color: 0x77797c, metalness: 1, roughness: 0.4 }),
    bearing: std({ color: 0xb98a52, metalness: 1, roughness: 0.32 }),
    iron: std({ color: 0x4f4f50, metalness: 1, roughness: 0.66 }),
    // Clear zinc on the fasteners: cooler and brighter than the castings they sit in.
    bolt: std({ color: 0xb4bbc0, metalness: 1, roughness: 0.3 }),
    boltBlack: std({ color: 0x232425, metalness: 1, roughness: 0.5 }),
    // Moulded glass-filled nylon manifold: charcoal, fine texture, enough sheen for its form.
    composite: std({ color: 0x2f3032, metalness: 0, roughness: 0.5, envMapIntensity: 1.5 }),
    coverPaint: phys({ color: 0x1e1f22, metalness: 0.25, roughness: 0.5, clearcoat: 0.4, clearcoatRoughness: 0.35 }),
    plastic: std({ color: 0x2a2b2c, metalness: 0, roughness: 0.58 }),
    plasticBlack: std({ color: 0x1b1c1d, metalness: 0, roughness: 0.5 }),
    coilPlastic: std({ color: 0x242526, metalness: 0, roughness: 0.42 }),
    // Die-cast covers: finer and a touch brighter than the sand castings.
    coverCast: std({ color: 0xc9cac8, metalness: 1, roughness: 0.46 }),
    // Plug boots and wires as the factory fits them: dark silicone, no colour. (The name is
    // kept because the part files look it up.)
    bootRed: std({ color: 0x33302e, metalness: 0, roughness: 0.62 }),
    dipYellow: std({ color: 0xb08a1f, metalness: 0, roughness: 0.55 }),
    filterLabel: std({ color: 0xffffff, map: labelTexture('OF-4862    OIL FILTER', 512, 64, '#c9ccd0', '#1b1d21'), metalness: 0.2, roughness: 0.5 }),
    loom: std({ color: 0x1f1f20, metalness: 0, roughness: 0.74 }),
    connector: std({ color: 0x55585b, metalness: 0, roughness: 0.55 }),
    // Connector locks: plain grey. Their real colour is not known here, so none is claimed.
    lockTab: std({ color: 0x86898c, metalness: 0, roughness: 0.5 }),
    rubber: std({ color: 0x191919, metalness: 0, roughness: 0.86 }),
    hose: std({ color: 0x212122, metalness: 0, roughness: 0.6 }),
    belt: std({ color: 0xffffff, map: ribs, metalness: 0, roughness: 0.8, side: THREE.DoubleSide }),
    gasket: std({ color: 0x1a1b1b, metalness: 0.2, roughness: 0.75 }),
    gold: std({ color: 0xbf9c5c, metalness: 1, roughness: 0.34 }),
    brass: std({ color: 0xa98a58, metalness: 1, roughness: 0.36 }),
    ceramic: std({ color: 0xe2e0d9, metalness: 0, roughness: 0.35 }),
    pistonAlu: std({ color: 0xcdcfd1, metalness: 1, roughness: 0.34, roughnessMap: brush }),
    ringSteel: std({ color: 0x3a3c3f, metalness: 1, roughness: 0.3 }),
    spring: std({ color: 0x8a8d91, metalness: 1, roughness: 0.28 }),
    chain: std({ color: 0x74777c, metalness: 1, roughness: 0.36 }),
    // E-coated pulleys: satin black with a soft coat; bare ones are turned steel.
    pulleyBlack: phys({ color: 0x1c1d1f, metalness: 0.4, roughness: 0.42, clearcoat: 0.45, clearcoatRoughness: 0.35 }),
    pulleySilver: std({ color: 0xa9adb2, metalness: 1, roughness: 0.36 }),
    filterPaint: phys({ color: 0x1b1d21, metalness: 0.3, roughness: 0.45, clearcoat: 0.6 }),
    // Stainless long tubes: grey steel; the straw and blue of heat sit near the flange only
    // (shader below), as on a pipe that has run. Glow comes from the same shader.
    header: phys({ color: 0xa9a6a1, metalness: 1, roughness: 0.27, clearcoat: 0.0 }),
    // Powder coat: satin black, slight orange peel from the surface shader.
    standPaint: phys({ color: 0x1b1c1e, metalness: 0.15, roughness: 0.5, clearcoat: 0.35, clearcoatRoughness: 0.4 }),
    padRubber: std({ color: 0x0b0b0b, metalness: 0, roughness: 0.9 }),
    label: std({ color: 0xffffff, map: labelTexture('1-8-7-2-6-5-4-3', 1024, 176, '#f2f3f4', '#0c0d0e'), metalness: 0.1, roughness: 0.5 }),
    combustion: new THREE.MeshBasicMaterial({ color: 0xff7a1a, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }),
  };
  M.beltTexture = ribs;
  // The filter hangs upside down: turn the print half a turn so it reads upright, and
  // repeat it so one copy always faces the camera.
  if (M.filterLabel.map) { const t = M.filterLabel.map; t.wrapS = THREE.RepeatWrapping; t.center.set(0.5, 0.5); t.rotation = Math.PI; t.repeat.set(2, 1); }

  // Header: heat tint bands near the flange and an emissive temperature gradient along
  // each tube ('u' = position along the run, 'hot' = relative temperature).
  M.header.onBeforeCompile = (sh) => {
    sh.uniforms.uHeat = U.heat; sh.uniforms.uFade = U.fade;
    sh.vertexShader = 'attribute float u;\nattribute float hot;\nvarying float vU;\nvarying float vHot;\n' +
      sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvU = u; vHot = hot;');
    sh.fragmentShader = 'uniform float uHeat;\nuniform float uFade;\nvarying float vU;\nvarying float vHot;\n' + HEAT_RAMP_GLSL + '\n' +
      sh.fragmentShader
        .replace('#include <color_fragment>', /* glsl */`#include <color_fragment>
          // heat colours of stainless, hottest at the flange: blue, then bronze, fading to straw
          float straw = 1.0 - smoothstep(0.08, 0.42, vU);
          diffuseColor.rgb *= mix(vec3(1.0), vec3(1.0, 0.90, 0.74), straw * 0.45);
          float band = (1.0 - smoothstep(0.02, 0.14, vU)) * 0.5;
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.62, 0.64, 1.0), band);
          diffuseColor.rgb *= 1.0 - 0.35 * smoothstep(0.3, 0.9, uHeat * vHot);`)
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n// limb darkening keeps the round section readable while it glows\ntotalEmissiveRadiance += heatRamp(uHeat * vHot) * 0.36 * (0.62 + 0.38 * abs(dot(normalize(normal), normalize(vViewPosition))));')
        .replace('#include <opaque_fragment>', '#include <opaque_fragment>\ngl_FragColor.a = mix(gl_FragColor.a, 0.16, uFade);');
  };
  M.header.customProgramCacheKey = () => 'header-heat';
  // Glow-only version for the bloom pass: emits the ramp, black when cold.
  M.headerGlow = new THREE.ShaderMaterial({
    uniforms: { uHeat: U.heat, uFade: U.fade },
    vertexShader: /* glsl */`attribute float hot; varying float vHot;
      void main() { vHot = hot; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`uniform float uHeat; uniform float uFade; varying float vHot;
      ${HEAT_RAMP_GLSL}
      void main() { gl_FragColor = vec4(heatRamp(uHeat * vHot) * 0.2 * (1.0 - 0.6 * uFade), 1.0); }`,
    // drawn over its own black depth from the occluder pass: pull it forward to avoid z-fighting
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
  });

  // Materials that turn to glass in x-ray mode.
  M.xrayList = [M.alu, M.aluFace, M.coverPaint, M.composite, M.coverCast, M.gasket];
  addSurface(M.gasket, U, { scale: 0.5, bump: 0.0, rough: 0.05, xray: true });
  addSurface(M.alu, U, { scale: 0.85, bump: 0.2, rough: 0.2, tone: 0.07, ao: 0.66, machR: 0.2, machK: 0.3, xray: true });
  addSurface(M.aluFace, U, { scale: 0.5, bump: 0.0, rough: 0.1, marks: 3.0, xray: true });
  addSurface(M.coverCast, U, { scale: 0.9, bump: 0.06, rough: 0.12, tone: 0.06, ao: 0.6, machR: 0.22, machK: 0.22, xray: true });
  addSurface(M.coverPaint, U, { scale: 0.4, bump: 0.05, rough: 0.12, xray: true });
  addSurface(M.composite, U, { scale: 1.1, bump: 0.07, rough: 0.16, tone: 0.06, ao: 0.6, machR: 0.5, machK: 0.0, xray: true });
  addSurface(M.coilPlastic, U, { scale: 1.1, bump: 0.04, rough: 0.1, ao: 0.6 });
  addSurface(M.iron, U, { scale: 0.5, bump: 0.14, rough: 0.16, tone: 0.1 });
  addSurface(M.aluMachined, U, { scale: 0.5, bump: 0.0, rough: 0.1, marks: 2.4 });
  addSurface(M.railAlu, U, { scale: 0.6, bump: 0.0, rough: 0.08, ao: 0.6 });
  addSurface(M.connector, U, { scale: 1.2, bump: 0.03, rough: 0.1, ao: 0.55 });
  addSurface(M.standPaint, U, { scale: 0.9, bump: 0.02, rough: 0.08, ao: 0.6 });
  addSurface(M.header, U, { scale: 0.5, bump: 0.0, rough: 0.06, grime: 0.25, dust: 0.15 });
  // Rubber and the belt: matte, a little grey with dust, never one even black.
  addSurface(M.rubber, U, { scale: 1.4, bump: 0.05, rough: 0.1, tone: 0.08, dust: 0.5, smudge: 0.2 });
  addSurface(M.hose, U, { scale: 1.4, bump: 0.04, rough: 0.1, tone: 0.08, dust: 0.5, smudge: 0.2 });
  addSurface(M.belt, U, { scale: 1.6, bump: 0.06, rough: 0.08, tone: 0.1, dust: 0.45, smudge: 0.2 });
  // Everything else (steel, fasteners, plastics, paint): no grain of its own, but the same
  // shade, grime, dust and uneven gloss as the castings it sits on.
  for (const m of Object.values(M)) if (m && m.isMeshStandardMaterial && !m.onBeforeCompile.surface) addSurface(m, U, { bump: 0.0, rough: 0.0, plain: true });
  // Lathe profiles wind both ways; double sided keeps lighting right on every part.
  // The sculpted castings are closed, correctly wound meshes: single sided, so the
  // inside walls of the crankcase and pan are culled instead of shaded.
  M.aluCast = M.alu.clone(); M.aluCast.onBeforeCompile = M.alu.onBeforeCompile; M.aluCast.customProgramCacheKey = M.alu.customProgramCacheKey;
  M.xrayList.push(M.aluCast);
  M.singleSided = [M.aluCast, M.coverCast, M.composite, M.standPaint];
  for (const m of Object.values(M)) if (m && m.isMaterial && !m.transparent && !m.isShaderMaterial && !M.singleSided.includes(m)) m.side = THREE.DoubleSide;
  for (const m of M.singleSided) m.userData.single = true;
  return M;
}
