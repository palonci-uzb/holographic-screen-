// Applies the kinematics to the scene graph for a given crank angle.
import { DEG } from './geom.js';
import { pinDistance, crankPin, cyclePhase, tappetLift, camAngle } from './kinematics.js';
import * as THREE from 'three';
import { ROD_PHASES, smoothRange } from './teardown.js';

const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v3 = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
const zAxis = new THREE.Vector3(0, 0, 1);

// theta: crank angle in degrees (clockwise from the front, unbounded).
// throttle: 0..1. Returns per-valve lifts for testing.
export function applyKinematics(R, D, theta, throttle = 0, explode = 0) {
  const th = theta * DEG;
  R.crank.rotation.z = -th;
  R.flexplate.rotation.z = -th;
  R.crankSprocket.rotation.z = -th;
  R.balancer.rotation.z = -th;
  const camTh = camAngle(theta) * DEG;
  R.cam.rotation.z = -camTh;
  R.camSprocket.rotation.z = -camTh;

  // Teardown phases for the rods: caps drop off the pins, then each rod is pushed
  // up its own axis off the pin and swung onto the bore axis before the carrier
  // lifts piston and rod out of the bore.
  const capOut = smoothRange(ROD_PHASES.capOff, explode);
  const align = smoothRange(ROD_PHASES.align, explode);
  const cOff = R.crank.position;
  const L = D.rodLength;
  for (const c of R.cyls) {
    const x = pinDistance(D, theta + c.phi - c.beta);
    const b = c.beta * DEG;
    const ux = Math.sin(b), uy = Math.cos(b);
    const [px, py] = crankPin(D, c, theta);
    let wx = x * ux, wy = x * uy;
    const rx = (wx - px) / L, ry = (wy - py) / L; // rod axis, big end to small end
    const ang0 = Math.atan2(-rx, ry);
    const cap = R.rodCaps[c.n];
    cap.position.set(px - rx * 75 * capOut + cOff.x, py - ry * 75 * capOut + cOff.y, c.z + cOff.z);
    cap.rotation.z = ang0;
    let bx = px, by = py;
    if (align > 0) {
      const k1 = Math.min(1, align * 2), k2 = Math.max(0, align * 2 - 1);
      const b1x = px + rx * 40 * k1, b1y = py + ry * 40 * k1;
      const tx = ux * (x - L + 70), ty = uy * (x - L + 70);
      bx = b1x + (tx - (px + rx * 40)) * k2; by = b1y + (ty - (py + ry * 40)) * k2;
      // keep the wrist pin on the bore axis, one rod length from the big end
      const along = bx * ux + by * uy;
      const perp = Math.hypot(bx - along * ux, by - along * uy);
      const xs = along + Math.sqrt(L * L - perp * perp);
      wx = xs * ux; wy = xs * uy;
    }
    R.pistons[c.n].position.set(wx, wy, c.z);
    const rod = R.rods[c.n];
    rod.position.set(bx, by, c.z);
    rod.rotation.z = Math.atan2(-(wx - bx), wy - by);
  }

  const VT = R.VT;
  for (const v of R.valves) {
    const c = R.cyls[v.n - 1];
    const h = tappetLift(R.profile, v.kind, cyclePhase(c, theta));
    v.lift = h;
    const lb = VT.cam.b + VT.d.b * (VT.baseR + h), la = VT.cam.a + VT.d.a * (VT.baseR + h);
    v.lifter.position.set(lb, la, v.z);
    // The pushrod rides on the lifter cup, so it moves up the lifter axis by h.
    const pb = VT.cup.b + VT.d.b * h, pa = VT.cup.a + VT.d.a * h;
    v.pushrod.position.set(pb, pa, v.z);
    // Rocker turns so its cup rises by h; the valve end moves ratio * h.
    const phi = Math.asin(Math.min(1, h / VT.armP));
    v.rocker.rotation.z = phi;
    // The pushrod top follows the rocker cup on its arc, so the rod tilts a little.
    const qb = VT.pivot.b + VT.armP * Math.cos(phi), qa = VT.pivot.a + VT.armP * Math.sin(phi);
    v.pushrod.rotation.z = Math.atan2(-(qb - pb), qa - pa);
    const vl = h * D.rockerRatio;
    v.valveLift = vl;
    v.valve.position.set(VT.face.b - VT.w.b * vl, VT.face.a - VT.w.a * vl, v.z);
    const tSeat = (VT.springSeatA - VT.face.a) / VT.w.a;
    v.spring.position.set(VT.face.b + VT.w.b * tSeat, VT.face.a + VT.w.a * tSeat, v.z);
    v.spring.scale.y = (VT.stemLen - 13 - vl - tSeat) / R.springNom;
  }

  // Timing chain: links ride the path at crank sprocket surface speed.
  const ch = R.chain;
  const off = -th * ch.rCrank; // clockwise travel on a counter-clockwise path
  for (let i = 0; i < ch.n; i++) {
    const s0 = i * ch.pitch + off;
    const a = ch.path.at(s0), b = ch.path.at(s0 + ch.pitch);
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    q.setFromAxisAngle(zAxis, ang);
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    const dz = i % 2 ? 5.2 : 7.2; // inner and outer plates alternate
    m4.compose(v3.set(mx, my, ch.z + dz), q, one); ch.plates.setMatrixAt(i * 2, m4);
    m4.compose(v3.set(mx, my, ch.z - dz), q, one); ch.plates.setMatrixAt(i * 2 + 1, m4);
    m4.compose(v3.set(a.x, a.y, ch.z), q, one); ch.pins.setMatrixAt(i, m4);
  }
  ch.plates.instanceMatrix.needsUpdate = true;
  ch.pins.instanceMatrix.needsUpdate = true;

  // Serpentine belt: surface speed = crank angle * balancer radius.
  const sBelt = th * R.belt.crankR;
  if (R.belt.mesh.material.map) R.belt.mesh.material.map.offset.x = sBelt / 160;
  for (const p of R.belt.pulleys) p.obj.rotation.z = -p.side * sBelt / p.r;

  if (R.throttleBlade) R.throttleBlade.rotation.x = (6 + 80 * throttle) * DEG;
}
