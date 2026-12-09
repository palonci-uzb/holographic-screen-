// Part view: one picked part alone, large, beside an info panel; then back.
//
// The picked part is a clone (shared geometry and materials, so the engine's own materials and
// lights) hung under a pivot at its centre. The originals are hidden while it is out. The rest of
// the engine fades through the composer's fade pass while the clone is drawn on top, solid;
// once the engine is gone the clone alone goes through the normal chain.
// Placement is in screen terms: a point on the frame and a size as a share of frame height,
// turned into a world spot in front of the camera every frame, so window, camera and the
// engine's projection offset never push the part off its spot.
import * as THREE from 'three';
import { PARTS_INFO } from './parts-info.js';
import { openPanel, closePanel } from './panel.js';

const FADE_S = 0.25;        // engine fade out on pick, fade in on return
const GLIDE_S = 0.6;        // part glides to its spot
const BACK_S = 0.55;        // and back
const SIZE = 0.58;          // part (its bounding sphere) as a share of frame height
// Steel that lives inside the crankcase is painted very dark (the crank webs reflect about 5
// percent), which reads right in the shadows of the block and as a black lump when the part is
// held up alone. Metals darker than this (linear luminance) are lifted to it on the shown copy.
const METAL_FLOOR = 0.42;
const FACE_X1 = 0.62;       // right edge of the face area (x 40 to 62 percent of the width)
const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

export function createPartView(R, stage, controls, sim, { engineRight }) {
  const { scene, camera, renderer } = stage;
  const pv = {
    state: 'engine',        // engine | in | part | out
    unit: null, info: null, dims: null,
    keep: 1,                // how much of the engine is drawn (1 = all)
    sx: null, sy: 0.42, k: 1,   // screen spot (null = default for the side) and size factor
  };
  let pivot = null, t = 0, start = null, from = null, radius = 1, xrayBefore = 0;
  const spinQ = new THREE.Quaternion();
  const v = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);

  /**
   * Default spot across the frame: as far in as it can be while its edge stays right of the face
   * area, mirrored about the face centre (51 percent, as F does) when the engine is on the left.
   */
  function defaultSx() {
    const sx = Math.min(0.95, Math.max(0.76, FACE_X1 + 0.01 + (SIZE / 2) * pv.k * window.innerHeight / window.innerWidth));
    return engineRight() ? sx : 1.02 - sx;
  }

  /** Where the part should be now: world position and scale for the current camera. */
  function target() {
    const sx = pv.sx ?? defaultSx();
    camera.updateMatrixWorld();
    v.set(sx * 2 - 1, 1 - pv.sy * 2, 0.5).unproject(camera).sub(camera.position).normalize();
    const D = camera.position.distanceTo(controls.target);
    const frameH = 2 * D * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / camera.zoom;
    return { pos: camera.position.clone().addScaledVector(v, D), scale: (SIZE / 2) * frameH * pv.k / radius };
  }

  function pick(unit) {
    if (pv.state !== 'engine' || !unit) return false;
    const info = PARTS_INFO[unit.info];
    R.root.updateMatrixWorld(true);
    const box = new THREE.Box3();
    for (const o of unit.objs) box.expandByObject(o);
    const centre = box.getCenter(new THREE.Vector3());
    radius = box.getBoundingSphere(new THREE.Sphere()).radius;

    // Clone in the engine root's frame (millimetres), under a pivot at the part's centre.
    const rootInv = R.root.matrixWorld.clone().invert();
    const inner = new THREE.Group();
    inner.matrixAutoUpdate = false;
    inner.matrix.makeTranslation(-centre.x, -centre.y, -centre.z).multiply(R.root.matrixWorld);
    for (const o of unit.objs) {
      const c = o.clone(true);
      // The part is lit when it is picked, and a deep copy takes the outline and lift along:
      // (Without this the part kept its blue hover outline for good.)
      const proxies = [];
      c.traverse((m) => { if (m.userData.hoverProxy) proxies.push(m); });
      for (const m of proxies) m.removeFromParent();
      rootInv.clone().multiply(o.matrixWorld).decompose(c.position, c.quaternion, c.scale);
      c.visible = true;
      c.traverse((m) => { if (m.isMesh) { m.castShadow = m.receiveShadow = false; m.material = shownMaterial(m.material); } });
      inner.add(c);
    }
    pivot = new THREE.Group();
    pivot.add(inner);
    pivot.position.copy(centre);
    scene.add(pivot);
    for (const o of unit.objs) o.visible = false;

    // Solid, not glass, while a part is shown; the see-through setting comes back on return.
    xrayBefore = sim.st.xrayTarget;
    sim.api.setXray(0); sim.st.xray = 0;

    pv.state = 'in'; pv.unit = unit; pv.info = info; pv.keep = 1;
    pv.sx = null; pv.sy = 0.42; pv.k = 1;
    spinQ.identity();
    t = 0;
    start = { pos: centre.clone() };
    controls.enabled = false;   // mouse drag spins the part, the wheel sizes it (main.js)
    const one = info.one ? findOne(inner, info.one.match) : null;
    pivot.updateMatrixWorld(true);
    pv.dims = openPanel({ info, oneLabel: one ? info.one.label : null, roots: one ? [one] : inner.children, rootMatrix: R.root.matrixWorld,
      renderer, scene, side: engineRight() ? 'left' : 'right' });
    return true;
  }

  /** The material a shown part is drawn with: its own, or a lifted copy for very dark metals. */
  const lifted = new Map();
  function shownMaterial(mat) {
    if (Array.isArray(mat) || !mat.isMeshStandardMaterial || mat.metalness < 0.5) return mat;
    const c = mat.color, lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    if (lum >= METAL_FLOOR) return mat;
    if (!lifted.has(mat)) {
      const m = mat.clone();
      m.color.multiplyScalar(METAL_FLOOR / Math.max(lum, 1e-3));
      lifted.set(mat, m);
    }
    return lifted.get(mat);
  }

  function findOne(root, re) {
    let hit = null;
    root.traverse((o) => { if (!hit && re.test(o.name)) hit = o; });
    return hit;
  }

  function putBack() {
    if (pv.state !== 'in' && pv.state !== 'part') return false;
    pv.state = 'out';
    t = 0;
    from = { pos: pivot.position.clone(), scale: pivot.scale.x, q: pivot.quaternion.clone() };
    closePanel();
    return true;
  }

  function finish() {
    scene.remove(pivot);
    pivot = null;
    for (const o of pv.unit.objs) o.visible = true;
    sim.api.setXray(xrayBefore);
    pv.state = 'engine'; pv.unit = null; pv.info = null; pv.keep = 1;
    R.root.visible = true;
    stage.setFade(1);
    controls.enabled = true;
  }

  /** Per frame: glide, fade and the screen spot. */
  function update(dt) {
    if (pv.state === 'engine') return;
    t += dt;
    if (pv.state === 'in' || pv.state === 'part') {
      const T = target();
      const k = pv.state === 'part' ? 1 : smooth(t / GLIDE_S);
      pivot.position.lerpVectors(start.pos, T.pos, k);
      pivot.scale.setScalar(Math.exp(Math.log(T.scale) * k));   // even growth, not a lurch at the end
      pivot.quaternion.copy(spinQ);
      pv.keep = 1 - Math.min(1, t / FADE_S);
      if (pv.state === 'in' && t >= GLIDE_S) pv.state = 'part';
    } else {
      const k = smooth(t / BACK_S);
      pivot.position.lerpVectors(from.pos, start.pos, k);
      pivot.scale.setScalar(Math.exp(Math.log(from.scale) * (1 - k)));
      pivot.quaternion.slerpQuaternions(from.q, new THREE.Quaternion(), k);
      // The engine comes back over the last part of the glide, so the part lands into it.
      pv.keep = Math.min(1, Math.max(0, (t - (BACK_S - FADE_S)) / FADE_S));
      if (t >= BACK_S && pv.keep >= 1) finish();
    }
  }

  /** Draws the frame: the normal chain, or the fading engine with the part on top. */
  function render(dt, hot, stillKey) {
    // (stillKey: what the page says the engine's state is; stage.js skips the scene draw while it and the view stay the same.)
    if (pv.state === 'engine') { stage.render(dt, hot, stillKey); return; }
    if (pv.keep <= 0.001) {
      R.root.visible = false; pivot.visible = true;
      stage.setFade(1);
      stage.render(dt, hot);
      return;
    }
    R.root.visible = true; pivot.visible = false;
    stage.setFade(pv.keep);
    stage.render(dt, hot);
    stage.setFade(1);
    R.root.visible = false; pivot.visible = true;
    stage.renderOver();
    R.root.visible = true;
  }

  /** One open palm (or a mouse drag, or the arrow keys) spins the part about its own centre. */
  function spin(dx, dy) {
    if (pv.state !== 'in' && pv.state !== 'part') return;
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
    spinQ.premultiply(new THREE.Quaternion().setFromAxisAngle(up, dx));
    spinQ.premultiply(new THREE.Quaternion().setFromAxisAngle(right, dy));
  }

  /** Two-hand pinch or wheel: k is a size factor, dx / dy a move in CSS pixels. */
  function scale(k, dx = 0, dy = 0) {
    if (pv.state !== 'in' && pv.state !== 'part') return;
    const W = window.innerWidth, H = window.innerHeight;
    if (pv.sx === null) pv.sx = defaultSx();
    pv.k = Math.min(2.4, Math.max(0.3, pv.k * k));
    pv.sx = Math.min(0.97, Math.max(0.03, pv.sx + dx / W));
    pv.sy = Math.min(0.95, Math.max(0.05, pv.sy + dy / H));
  }

  /** F while a part is shown: back to the default spot on the new side. */
  function reside() { pv.sx = null; pv.sy = 0.42; }

  /** How far the part has been turned by hand, in degrees (read by the readout and the checks). */
  const turned = () => 2 * Math.acos(Math.min(1, Math.abs(spinQ.w))) * 180 / Math.PI;

  /** Where the shown part sits on screen, as shares of the frame. */
  const spot = () => [pv.sx ?? defaultSx(), pv.sy];

  return Object.assign(pv, { pick, putBack, update, render, spin, scale, reside, turned, spot });
}
