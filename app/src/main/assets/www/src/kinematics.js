// Pure engine kinematics. No three.js here so node can import and test it.
//
// Frame: engine front = +Z, driver (left) side = +X, up = +Y, crank centre at origin.
// Angles are measured clockwise as seen from the front, starting at straight up,
// because GM small-blocks turn clockwise viewed from the front. So a crank pin at
// angle a sits at (sin a, cos a) * r in the X/Y plane, and the driver bank axis is +45.

const RAD = Math.PI / 180;
export const mod = (a, m) => ((a % m) + m) % m;

// Per-cylinder layout derived from the spec: bank, crank pin, axial position, TDC timing.
export function cylinderLayout(D) {
  const half = D.bankAngle / 2;
  const cyls = [];
  for (let n = 1; n <= 8; n++) {
    const left = D.leftBank.includes(n);
    const s = left ? 1 : -1; // +1 = driver bank (+X)
    const order = left ? D.leftBank.indexOf(n) : D.rightBank.indexOf(n); // front to back
    const pin = order; // pin k carries the k-th cylinder of each bank
    const pinZ = (1.5 - pin) * D.boreSpacing;
    // Two rods share a pin, so the driver bank sits half a rod width forward.
    const z = pinZ + s * D.bankStagger / 2;
    const beta = s * half;
    const phi = D.pinAngles[pin];
    cyls.push({ n, s, pin, z, pinZ, beta, phi });
  }
  // Compression TDC timing: cylinder #1 TDC is the first crank angle where its pin
  // lines up with its bore; each next cylinder in the firing order follows 720/8 later.
  const c1 = cyls[0];
  const f0 = mod(c1.beta - c1.phi, 360);
  D.firingOrder.forEach((n, i) => { cyls[n - 1].fire = f0 + i * (720 / 8); });
  return cyls;
}

// Distance from crank centre to wrist pin along the bore axis.
// alpha = angle between crank pin and bore axis. Classic slider-crank:
// x = r cos a + sqrt(l^2 - r^2 sin^2 a). Max r+l at TDC, min l-r at BDC.
export function pinDistance(D, alphaDeg) {
  const r = D.crankRadius, l = D.rodLength, a = alphaDeg * RAD;
  const sa = r * Math.sin(a);
  return r * Math.cos(a) + Math.sqrt(l * l - sa * sa);
}

// Crank pin centre (X,Y) for a cylinder at crank angle theta.
export function crankPin(D, cyl, thetaDeg) {
  const a = (thetaDeg + cyl.phi) * RAD;
  return [D.crankRadius * Math.sin(a), D.crankRadius * Math.cos(a)];
}

// Wrist pin centre (X,Y) and distance along the bore.
export function wristPin(D, cyl, thetaDeg) {
  const x = pinDistance(D, thetaDeg + cyl.phi - cyl.beta);
  const b = cyl.beta * RAD;
  return { x, pos: [x * Math.sin(b), x * Math.cos(b)] };
}

// Cam lobe lift profile. Only the 0.050 in durations are published, so the lobe is
// a raised cosine whose width is solved so tappet lift crosses 0.050 in exactly at
// the published duration. Lift is in tappet (lobe) mm; valve lift = lobe * rocker ratio.
function lobeHalfWidth(D, kind) {
  const lobeMax = (kind === 'in' ? D.intakeLift : D.exhaustLift) / D.rockerRatio;
  const q = D.check050 / lobeMax; // fraction of peak at the checking height
  const x050 = Math.acos(2 * q - 1) / Math.PI; // where (1+cos(pi x))/2 = q
  const dur = kind === 'in' ? D.intakeDur050 : D.exhaustDur050;
  return { half: dur / 2 / x050, lobeMax };
}

export function camProfile(D) {
  const inn = lobeHalfWidth(D, 'in');
  const ex = lobeHalfWidth(D, 'ex');
  // Centrelines in crank degrees after firing TDC. The overlap TDC is at 360.
  const inCenter = 360 + D.icl;
  const exCenter = 360 - (2 * D.lsa - D.icl);
  return { in: { ...inn, center: inCenter }, ex: { ...ex, center: exCenter } };
}

// Tappet lift (mm) for a cycle phase psi (crank deg after firing TDC, 0..720).
export function tappetLift(P, kind, psi) {
  const L = P[kind];
  let d = mod(psi - L.center + 360, 720) - 360; // signed distance, wraps over 720
  const x = d / L.half;
  if (Math.abs(x) >= 1) return 0;
  return L.lobeMax * (1 + Math.cos(Math.PI * x)) / 2;
}

export function cyclePhase(cyl, thetaDeg) {
  return mod(thetaDeg - cyl.fire, 720);
}

// Cam turns at half crank speed, same direction (chain drive).
export const CAM_RATIO = 0.5;
export function camAngle(thetaDeg) { return thetaDeg * CAM_RATIO; }
