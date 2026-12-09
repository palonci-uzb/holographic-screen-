// Assembles the whole engine scene graph from the spec. Shared by the browser
// page and by check/measure.mjs (which runs it in node without WebGL).
import * as THREE from 'three';
import { buildCore } from './parts-core.js';
import { buildExt } from './parts-ext.js';

export function buildEngine(D, M) {
  const root = new THREE.Group();
  root.name = 'ls3_engine';
  root.scale.setScalar(0.001); // built in mm, scene in metres
  const R = { root };
  buildCore(D, M, R);
  buildExt(D, M, R);
  // Crank centre sits 0.72 m above the studio floor on the stand.
  root.position.y = -R.floorY / 1000;
  return R;
}
