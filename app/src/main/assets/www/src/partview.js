// Part view: one picked part alone, large; then back.
//
// The picked part is a copy of its meshes hung under a pivot at its centre. Nothing here is
// drawn as metal: the copy is only the shape the engine's own points fly to (
// particles.js gives them exact places on it, in the pivot's frame), so the part can be turned
// and sized by hand and the points on it follow.
// Placement is in screen terms: a point on the frame and a size as a share of frame height,
// turned into a world spot in front of the camera every frame, so window, camera and the
// engine's projection offset never push the part off its spot.
import * as THREE from 'three';
import { PARTS_INFO } from './parts-info.js';

// Nothing glides or fades. The copy stands at its place from the first frame and the
// particles do the travelling (particles.js): flow runs 0 to 1 while the engine's points fly to
// the part and to the waiting cloud beside it, and back to 0 on the return.
const POUR_S = 1.3;         // the engine's points fly to the part
const RETURN_S = 1.3;       // and back to their places on the engine
// Picked part forms at the same center lower spot as the cloud and engine, sized to stay below the face.
const SIZE = 0.42;          // part (its bounding sphere) as a share of frame height
const DEFAULT_SX = 0.50;
const DEFAULT_SY = 0.775;

export function createPartView(R, stage, controls, sim, { engineRight, onPick, onReturn }) {
  const { scene, camera } = stage;
  const pv = {
    state: 'engine',        // engine | in | part | out
    unit: null, info: null, dims: null,
    flow: 0,                // 0 = the engine, 1 = the part alone; in between the particles are on their way
    sx: null, sy: DEFAULT_SY, k: 1,   // screen spot (null = default center lower) and size factor
  };
  let pivot = null, t = 0, radius = 1;
  const spinQ = new THREE.Quaternion();
  const v = new THREE.Vector3(), fwd = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);

  /** Default spot across the frame: horizontal center, matching the cloud and engine. */
  function defaultSx() {
    return DEFAULT_SX;
  }

  /** Where the part should be now: world position and scale for the current camera. */
  function target() {
    const sx = pv.sx ?? defaultSx();
    camera.updateMatrixWorld();
    camera.getWorldDirection(fwd);
    v.set(sx * 2 - 1, 1 - pv.sy * 2, 0.5).unproject(camera).sub(camera.position).normalize();
    const D = camera.position.distanceTo(controls.target);
    const frameH = 2 * D * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / camera.zoom;
    // Project onto the engine's depth plane so off-center screen spots keep the exact target scale.
    const rayD = D / Math.max(0.2, v.dot(fwd));
    return { pos: camera.position.clone().addScaledVector(v, rayD), scale: (SIZE / 2) * frameH * pv.k / radius };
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
      // A deep copy takes the hover outline and the engine's own points along; the copy is
      // only a shape, it carries no points of its own.
      const proxies = [];
      c.traverse((m) => { if (m.userData.hoverProxy || m.userData.particles) proxies.push(m); });
      for (const m of proxies) m.removeFromParent();
      rootInv.clone().multiply(o.matrixWorld).decompose(c.position, c.quaternion, c.scale);
      c.visible = true;
      inner.add(c);
    }
    pivot = new THREE.Group();
    pivot.add(inner);
    pivot.position.copy(centre);
    scene.add(pivot);
    // The originals stay where they are and visible: their points are the ones that fly.
    // No drawing sheet in this build.
    pv.state = 'in'; pv.unit = unit; pv.info = info; pv.flow = 0; pv.dims = null;
    pv.sx = null; pv.sy = DEFAULT_SY; pv.k = 1;
    spinQ.identity();
    t = 0;
    controls.enabled = false;   // mouse drag spins the part, the wheel sizes it (main.js)
    place();
    pivot.updateMatrixWorld(true);
    onPick(inner, unit);
    return true;
  }

  function putBack() {
    if (pv.state !== 'in' && pv.state !== 'part') return false;
    // Leaving half way through the pour runs it back from where it is.
    t = (1 - pv.flow) * RETURN_S;
    pv.state = 'out';
    return true;
  }

  function finish() {
    onReturn();
    scene.remove(pivot);
    pivot = null;
    pv.state = 'engine'; pv.unit = null; pv.info = null; pv.flow = 0;
    controls.enabled = true;
  }

  /** The copy at its screen spot, turned and sized as the hands left it. */
  function place() {
    const T = target();
    pivot.position.copy(T.pos);
    pivot.scale.setScalar(T.scale);
    pivot.quaternion.copy(spinQ);
  }

  /** Per frame: the screen spot, and how far the pour has run. */
  function update(dt) {
    if (pv.state === 'engine') return;
    t += dt;
    place();
    if (pv.state === 'in') { pv.flow = Math.min(1, t / POUR_S); if (pv.flow >= 1) pv.state = 'part'; }
    else if (pv.state === 'out') { pv.flow = Math.max(0, 1 - t / RETURN_S); if (pv.flow <= 0) finish(); }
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

  /** F while a part is shown: back to the default center lower spot. */
  function reside() { pv.sx = null; pv.sy = DEFAULT_SY; }

  /** How far the part has been turned by hand, in degrees (read by the readout and the checks). */
  const turned = () => 2 * Math.acos(Math.min(1, Math.abs(spinQ.w))) * 180 / Math.PI;

  /** Where the shown part sits on screen, as shares of the frame. */
  const spot = () => [pv.sx ?? defaultSx(), pv.sy];

  /** Radius of the shown part on screen, as a share of the frame height. */
  const reach = () => (SIZE / 2) * pv.k;

  return Object.assign(pv, { pick, putBack, update, spin, scale, reside, turned, spot, reach, POUR_S, RETURN_S });
}
