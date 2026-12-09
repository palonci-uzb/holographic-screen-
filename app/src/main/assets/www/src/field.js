// What the free points need to know: a handful of uniforms for the vertex shader in
// particles.js, which stays stateless (a point's place is a pure function of them and of its
// own seeds).
//   the cloud        where the one soft cloud hangs (the place the engine will form) and its size
//   the hands        where each hand is at the engine's depth, and a gentle push that follows a
//                    moving hand and springs back
import * as THREE from 'three';

// Anisotropic cloud radii (metres): about twice as large on screen as 0.66 / 0.17 / 0.60,
// which read as a small flat patch; the vertical one raised the most. Still lower than it is wide,
// so the top of the haze thins out below the face.
const CLOUD_RX = 0.92;
const CLOUD_RY = 0.34;
const CLOUD_RZ = 0.84;
const HAND_S = 0.08;              // smoothing of the hand's place
const DRAG_S = 0.45;              // a pushed point springs back in about this time
const PUSH = 0.45;                // how far the cloud gives way, as a share of how far the hand is ahead of its own lag

export function createField(R, camera) {
  const U = {
    uCloud: { value: new THREE.Vector4(0, 0, 0, CLOUD_RX) },
    uCloudScale: { value: new THREE.Vector3(CLOUD_RX, CLOUD_RY, CLOUD_RZ) },
    uHand: { value: [new THREE.Vector3(), new THREE.Vector3()] }, uDrag: { value: [new THREE.Vector3(), new THREE.Vector3()] },
    uHasDrag: { value: 0 },
  };
  // The cloud hangs where the engine will be: the middle of the assembled engine's castings.
  {
    const box = new THREE.Box3(), c = new THREE.Vector3();
    R.root.updateMatrixWorld(true);
    for (const name of ['block', 'intake_manifold']) { const o = R.root.getObjectByName(name); if (o) box.expandByObject(o); }
    box.getCenter(c);
    U.uCloud.value.set(c.x, c.y, c.z, CLOUD_RX);
  }

  const ray = new THREE.Vector3(), fwd = new THREE.Vector3(), v = new THREE.Vector3();
  const hands = ['R', 'L'].map(() => ({ seen: false, pos: new THREE.Vector3(), lag: new THREE.Vector3() }));

  /**
   * Per frame, before the points are drawn. f: { g, focus (camera to engine, metres),
   * hands: [{ hand: 'R' | 'L', x, y (CSS px) }] }.
   */
  function update(dt, f) {
    camera.updateMatrixWorld();
    camera.getWorldDirection(fwd);
    // nothing to push once the points are the engine, or a shape on the way to it
    const free = 1 - Math.min(1, Math.max(0, f.g, f.shape || 0));
    hands.forEach((h, i) => {
      const src = f.hands.find((p) => p.hand === (i ? 'L' : 'R'));
      if (src) {
        const nx = src.x / window.innerWidth * 2 - 1, ny = 1 - src.y / window.innerHeight * 2;
        // the world point seen at the hand's place on screen, at the engine's depth
        ray.set(nx, ny, 0.5).unproject(camera).sub(camera.position).normalize();
        v.copy(camera.position).addScaledVector(ray, f.focus / ray.dot(fwd));
        if (!h.seen) { h.pos.copy(v); h.lag.copy(v); }
        h.pos.lerp(v, 1 - Math.exp(-dt / HAND_S));
      }
      h.seen = !!src;
      h.lag.lerp(h.pos, 1 - Math.exp(-dt / DRAG_S));
      U.uHand.value[i].copy(h.pos);
      U.uDrag.value[i].copy(h.pos).sub(h.lag).multiplyScalar(PUSH * free);
    });
    // Lets the particle vertex shader skip per-vertex exp() drag math when both hands are still.
    U.uHasDrag.value = (U.uDrag.value[0].lengthSq() + U.uDrag.value[1].lengthSq()) > 1e-10 ? 1 : 0;
  }

  return { uniforms: U, update };
}
