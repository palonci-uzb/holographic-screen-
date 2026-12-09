// Picking parts out of the taken-apart engine: which objects make up each part a
// mechanic would name, what is under a screen point, and the hover highlight.
//
// What is under a point comes from an ID buffer, not a CPU raycast: the engine is 2.1 million
// triangles, which three.js's Raycaster tests one by one (tens of ms per ray, per hand). The ID
// pass draws every mesh once in a flat colour per part into a small target, reads it back once,
// and every lookup after that (two hands plus the mouse, and the "nearest part within a few
// pixels" search for small parts) is a plain array read.
import * as THREE from 'three';
import { PARTS_INFO } from './parts-info.js';

const ID_SCALE = 1 / 3;     // ID buffer size per CSS pixel; a part a few pixels wide still shows
const NEAR_PX = 44;         // CSS px: with nothing exactly under the point, the nearest part this close counts
const REFRESH_MS = 90;      // the buffer is redrawn at most this often, and only when the view changed

/**
 * The pickable parts: the groups the teardown moves, split where one group holds several parts
 * a mechanic names separately (the accessory drive, the throttle body on the intake, the filter
 * on the pan). Bolts, sensors, the dipstick and the stand are not pickable; they still hide what
 * is behind them.
 */
function defineUnits(R) {
  const byName = (n) => R.root.getObjectByName(n);
  const units = [];
  const add = (key, info, objs) => { objs = objs.filter(Boolean); if (objs.length && PARTS_INFO[info]) units.push({ key, info, objs }); };
  add('block', 'block', [byName('block')]);
  add('fuel_rails', 'fuel_rails', [byName('fuel_rails')]);
  const intake = byName('intake_manifold');
  add('intake_manifold', 'intake_manifold', intake.children.filter((c) => c.name !== 'throttle_body'));
  add('throttle_body', 'throttle_body', [byName('throttle_body')]);
  for (const s of ['L', 'R']) {
    add('coils_' + s, 'coils', [R.coils[s]]);
    add('valve_cover_' + s, 'valve_cover', [R.covers[s]]);
    add('rockers_' + s, 'rockers', [R['rockers' + s]]);
    add('pushrods_' + s, 'pushrods', [R['pushrods' + s]]);
    add('header_' + s, 'header', [R.headers[s]]);
    add('head_' + s, 'head', [R.heads[s]]);
    add('lifters_' + s, 'lifters', [R['lifters' + s]]);
  }
  add('serpentine_belt', 'serpentine_belt', [R.belt.mesh]);
  const acc = R.accessories.children;
  add('water_pump', 'water_pump', acc.filter((c) => /^(water_pump|thermostat|radiator_hose|hose_clamp)/.test(c.name)));
  add('alternator', 'alternator', acc.filter((c) => /^alternator/.test(c.name)));
  add('tensioner', 'tensioner', acc.filter((c) => /^tensioner/.test(c.name)));
  add('idler_pulley', 'idler_pulley', acc.filter((c) => /^idler/.test(c.name)));
  add('ps_pump', 'ps_pump', acc.filter((c) => /^ps_/.test(c.name)));
  add('balancer', 'balancer', [R.balancer]);
  add('flexplate', 'flexplate', [R.flexplate]);
  add('rear_cover', 'rear_cover', [R.rearCover]);
  add('front_cover', 'front_cover', [byName('front_cover')]);
  add('timing_set', 'timing_set', [byName('timing_set')]);
  add('oil_pan', 'oil_pan', R.pan.children.filter((c) => c.name !== 'oil_filter'));
  add('oil_filter', 'oil_filter', [byName('oil_filter')]);
  for (const c of R.cyls) add(`cyl_${c.n}_carrier`, 'cyl_carrier', [R.cylCarriers[c.n]]);
  R.mainCaps.forEach(({ cap }) => add(cap.name, 'main_cap', [cap]));
  add('crankshaft', 'crankshaft', [R.crank]);
  add('camshaft', 'camshaft', [R.cam]);
  return units;
}

export function createPicker(R, stage) {
  const { renderer, scene, camera } = stage;
  const units = defineUnits(R);
  // Every mesh of the engine gets an ID material: its part's colour (index + 1), or 0 for
  // things that only hide what is behind them. Colours are set in linear space and the target
  // has no colour conversion, so the bytes read back are exactly the index.
  const idMat = (id) => new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB((id & 255) / 255, ((id >> 8) & 255) / 255, 0, THREE.LinearSRGBColorSpace), side: THREE.DoubleSide });
  const zeroMat = idMat(0);
  const unitOf = new Map();
  units.forEach((u, i) => { u.index = i; u.mat = idMat(i + 1); u.meshes = []; for (const o of u.objs) o.traverse((m) => { if (m.isMesh) { unitOf.set(m, u); u.meshes.push(m); } }); });
  const swaps = [];
  R.root.traverse((m) => { if (m.isMesh) swaps.push([m, (unitOf.get(m) || { mat: zeroMat }).mat]); });

  const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.UnsignedByteType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
  let buf = new Uint8Array(4), bw = 1, bh = 1, lastAt = -1e9, valid = false;
  const lastView = new Float32Array(33);
  const clearC = new THREE.Color();

  // Hover highlight, two cheap extra draws of the hovered part only, as children of its meshes so
  // they ride along with the teardown and kinematics:
  // - a lift: an additive white copy, equal depth passes, so only the visible surface brightens;
  // - an outline: back faces pushed outward a fixed number of screen pixels, white, so a light
  //   part over a bright room still reads as selected. Parts in front still hide both.
  const hlMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.28, blending: THREE.AdditiveBlending, depthWrite: false, depthFunc: THREE.LessEqualDepth, toneMapped: false });
  // Light blue: a white outline vanished on the white castings.
  const lineMat = new THREE.MeshBasicMaterial({ color: 0x58c4ff, transparent: true, opacity: 0.95, side: THREE.BackSide, depthWrite: false, toneMapped: false });
  const linePx = { value: 3 }, lineRes = { value: new THREE.Vector2(1, 1) };
  lineMat.onBeforeCompile = (sh) => {
    sh.uniforms.uPx = linePx; sh.uniforms.uRes = lineRes;
    sh.vertexShader = 'uniform float uPx;\nuniform vec2 uRes;\n' + sh.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
      vec3 hlN = normal;
      #ifdef USE_INSTANCING
        hlN = mat3(instanceMatrix) * hlN;
      #endif
      vec2 hlD = (projectionMatrix * vec4(normalize(normalMatrix * hlN), 0.0)).xy;
      gl_Position.xy += normalize(hlD + 1e-6) * uPx * 2.0 / uRes * gl_Position.w;`);
  };
  const lit = new Map();   // unit -> proxies
  function setHover(set) {
    for (const [u, proxies] of lit) if (!set.has(u)) { for (const p of proxies) p.removeFromParent(); lit.delete(u); }
    if (set.size) renderer.getDrawingBufferSize(lineRes.value);
    linePx.value = 3 * renderer.getPixelRatio();
    for (const u of set) {
      if (lit.has(u)) continue;
      const proxies = u.meshes.flatMap((m) => [hlMat, lineMat].map((mat) => {
        const p = m.isInstancedMesh ? new THREE.InstancedMesh(m.geometry, mat, m.count) : new THREE.Mesh(m.geometry, mat);
        if (m.isInstancedMesh) p.instanceMatrix = m.instanceMatrix;
        p.frustumCulled = false; p.castShadow = p.receiveShadow = false;
        p.userData.hoverProxy = true;   // partview.js leaves these out of the copy it shows
        m.add(p);
        return p;
      }));
      lit.set(u, proxies);
    }
  }

  function viewChanged(explode) {
    camera.updateMatrixWorld();
    const a = camera.matrixWorld.elements, b = camera.projectionMatrix.elements;
    let changed = false;
    for (let i = 0; i < 16; i++) { if (lastView[i] !== a[i]) { lastView[i] = a[i]; changed = true; } if (lastView[16 + i] !== b[i]) { lastView[16 + i] = b[i]; changed = true; } }
    if (lastView[32] !== explode) { lastView[32] = explode; changed = true; }
    return changed;
  }

  /** Redraws the ID buffer if the view or the teardown moved since the last one (rate limited). */
  function refresh(now, explode, force = false) {
    if (!force && now - lastAt < REFRESH_MS) return;
    if (!viewChanged(explode) && valid) return;
    lastAt = now;
    const w = Math.max(1, Math.round(window.innerWidth * ID_SCALE)), h = Math.max(1, Math.round(window.innerHeight * ID_SCALE));
    if (w !== bw || h !== bh) { bw = w; bh = h; rt.setSize(w, h); buf = new Uint8Array(w * h * 4); }
    for (const s of swaps) { s[2] = s[0].material; s[0].material = s[1]; }
    hlMat.visible = lineMat.visible = false;
    const bg = scene.background, nu = renderer.shadowMap.needsUpdate, au = renderer.shadowMap.autoUpdate;
    const ca = renderer.getClearAlpha(); renderer.getClearColor(clearC);
    scene.background = null; renderer.shadowMap.needsUpdate = false; renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(rt);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    renderer.setClearColor(clearC, ca);
    scene.background = bg; renderer.shadowMap.needsUpdate = nu; renderer.shadowMap.autoUpdate = au;
    hlMat.visible = lineMat.visible = true;
    for (const s of swaps) { s[0].material = s[2]; s[2] = null; }
    renderer.readRenderTargetPixels(rt, 0, 0, bw, bh, buf);
    valid = true;
    anchors.clear();
  }

  /**
   * Where to mark a part: the pixel of the part nearest the middle of what shows of it, in CSS
   * pixels. Always on the part, also for a ring or a belt whose middle is a hole. Null while
   * nothing of it shows. Kept until the ID buffer is next redrawn.
   */
  const anchors = new Map();
  function anchorOf(u) {
    if (!valid) return null;
    if (anchors.has(u)) return anchors.get(u);
    const id = u.index + 1;
    let n = 0, sx = 0, sy = 0;
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) if (idAt(x, y) === id) { n++; sx += x; sy += y; }
    let res = null;
    if (n) {
      const cx = sx / n, cy = sy / n;
      let bd = Infinity, bx = 0, by = 0;
      for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
        if (idAt(x, y) !== id) continue;
        const d = (x - cx) ** 2 + (y - cy) ** 2;
        if (d < bd) { bd = d; bx = x; by = y; }
      }
      res = { x: (bx + 0.5) * window.innerWidth / bw, y: (by + 0.5) * window.innerHeight / bh };
    }
    anchors.set(u, res);
    return res;
  }

  const idAt = (x, y) => { const i = ((bh - 1 - y) * bw + x) * 4; return buf[i] | (buf[i + 1] << 8); };
  /** The part at CSS point (x, y), else the nearest one within NEAR_PX, else null. */
  function partAt(x, y) {
    if (!valid) return null;
    const cx = Math.floor(x * bw / window.innerWidth), cy = Math.floor(y * bh / window.innerHeight);
    if (cx < 0 || cy < 0 || cx >= bw || cy >= bh) return null;
    const direct = idAt(cx, cy);
    if (direct) return units[direct - 1];
    const r = Math.ceil(NEAR_PX * bw / window.innerWidth);
    let best = 0, bestD = Infinity;
    for (let dy = -r; dy <= r; dy++) {
      const yy = cy + dy;
      if (yy < 0 || yy >= bh) continue;
      for (let dx = -r; dx <= r; dx++) {
        const xx = cx + dx, d = dx * dx + dy * dy;
        if (xx < 0 || xx >= bw || d > r * r || d >= bestD) continue;
        const id = idAt(xx, yy);
        if (id) { best = id; bestD = d; }
      }
    }
    return best ? units[best - 1] : null;
  }

  return { units, refresh, partAt, anchorOf, setHover, invalidate: () => { valid = false; }, get valid() { return valid; } };
}
