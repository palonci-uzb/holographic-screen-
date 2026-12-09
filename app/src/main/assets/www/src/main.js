// The app: one V8 engine over the webcam picture, three looks, driven by bare hands.
// This file wires spec -> geometry -> renderers -> engine state -> gestures and runs the frame loop.
//
// What is on screen, in order:
//   empty    the page opens with the camera picture and the hand skeleton only
//   engine   the frame gesture (or A) calls the engine up in the metal look. M cycles the three
//            looks of the same engine in place: metal, see-through, points
//   cloud    exists in the points look only: it is what the dust ending leaves. From the cloud
//            one fist forms the gyroid, the next fist builds the engine again (flow.js)
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { loadDims } from './spec.js';
import { makeMaterials } from './materials.js';
import { buildEngine } from './engine.js';
import { applyKinematics } from './animate.js';
import { buildTeardown, runFactor, setStaged, isStaged } from './teardown.js';
import { createStage } from './stage.js';
import { createSim } from './sim.js';
import { buildOverlay } from './overlay.js';
import { cyclePhase } from './kinematics.js';
import { attachHands } from './hands.js';
import { loadCastCache } from './castcache.js';
import { setCastCache } from './cast.js';
import { createTapeSound } from './tape-sound.js';
import { createFx } from './fx.js';
import { loadOcclusion } from './occlusion.js';
import { createParticles } from './particles.js';
import { createFlow, SHUTTER_S, DUST_S, BREATH_S } from './flow.js';
import { SHAPE_NAMES } from './shapes.js';
import { createPicker } from './pick.js';
import { createPartView } from './partview.js';
import { createPartView as createMetalPartView } from './partview-metal.js';
import { createMotionSmoother } from './smooth.js';
import { movePanel, scalePanel, panelHit, panelHot, panelState } from './panel.js';

// Picking needs the engine clearly apart: by explode 0.5 every top-end part (rails, intake,
// coils, covers, belt, accessories, rockers, pushrods) has finished its move (teardown.js, the
// pushrods end at 0.50). It switches off again below 0.45 so it does not flicker at the edge.
const PICK_ON = 0.5, PICK_OFF = 0.45;

// The view the engine is shown from: camera position and the point it orbits (metres).
const HERO = { pos: [1.6, 1.0, 1.92], target: [-0.03, 0.3, 0.06] };
const HERO_TARGET_LIFT = 0.18;   // from that low aim point up to the engine's middle, so a spin turns it about its own centre

// The three looks of the same engine, in the order M cycles them. 'glass' is the see-through
// look: the metal renderer with the castings turned to glass at this x-ray value.
const LOOKS = ['metal', 'glass', 'points'];
const SEE_XRAY = 0.8;
// The metal looks' teardown plays its staged move by itself at this ease rate.
const TEARDOWN_EASE = 1.6;

const smooth = (t) => t * t * (3 - 2 * t);

async function main() {
  const { D } = await loadDims();
  const M = makeMaterials();
  setCastCache(await loadCastCache()); // baked meshes if present and current, else mesh now
  const R = buildEngine(D, M);
  await loadOcclusion(R.root); // baked shade per vertex, if cache/occ.bin is there and current
  const stage = createStage(document.getElementById('c'));
  const { scene, camera, renderer } = stage;
  scene.add(R.root);
  stage.markOccluders(R.root);
  const td = buildTeardown(R);
  const sim = createSim(D);
  const st = sim.st;

  // Parts that fade out of the way in x-ray (front drive, belt, headers) get their own
  // material copies so the internals that share a base material stay solid.
  const fadeMats = new Map();
  const fadeGroups = [R.accessories, R.balancer, R.belt.mesh, R.headers.L, R.headers.R, R.root.getObjectByName('fuel_rails'), R.coils.L, R.coils.R, R.root.getObjectByName('throttle_body'), R.stand,
    // the firing order plate would sit in front of the valvetrain in x-ray, so it fades too
    R.root.getObjectByName('firing_order_plate'), R.root.getObjectByName('firing_order_plate_base')];
  for (const g of fadeGroups) g.traverse((o) => {
    if (!o.isMesh || o.material === M.header) return;
    let c = fadeMats.get(o.material);
    // clone() drops the shader hooks, so carry the surface shader over by hand
    if (!c) { c = o.material.clone(); c.onBeforeCompile = o.material.onBeforeCompile; c.customProgramCacheKey = o.material.customProgramCacheKey; c.userData.base = o.material.opacity; c.userData.single = o.material.userData.single; fadeMats.set(o.material, c); }
    o.material = c;
  });
  // Glass meshes are hidden from the glow pass in x-ray so flashes show through them.
  const glassMeshes = [];
  R.root.traverse((o) => { if (o.isMesh && M.xrayList.includes(Array.isArray(o.material) ? o.material[0] : o.material)) glassMeshes.push(o); });
  // The x-ray value being drawn: the sim's, except in the warm-up frames (see warmMetal).
  let xNow = 0;
  const headerMeshes = [R.root.getObjectByName('header_L_primaries'), R.root.getObjectByName('header_R_primaries')];
  stage.glowCtx.glowSwaps = () => headerMeshes.map((m) => [m, M.headerGlow]);
  stage.glowCtx.hideInGlow = () => (xNow > 0.3 ? glassMeshes : []);
  for (const n in R.flash) R.flash[n].layers.enable(1);
  stage.prepassCtx.usePrepass = () => xNow < 0.011;
  // Material sets for the x-ray pass: what turns to glass or fades, and everything else.
  const allMats = new Set();
  R.root.traverse((o) => { if (o.isMesh) for (const m of (Array.isArray(o.material) ? o.material : [o.material])) allMats.add(m); });
  const glassMats = [...M.xrayList, ...fadeMats.values(), M.header].filter((m) => allMats.has(m));
  const xrayPass = { glassMats, otherMats: [...allMats].filter((m) => !glassMats.includes(m)) };
  stage.prepassCtx.glass = () => (xNow > 0.011 ? xrayPass : null);
  // Cast-mark decals are see-through planes: kept out of the depth pre-pass (they would
  // punch holes in the casting behind them) and hidden once the castings turn to glass.
  const decals = [];
  R.root.traverse((o) => { if (o.isMesh && o.material.userData && o.material.userData.decal) decals.push(o); });
  stage.prepassCtx.hideInPrepass = () => decals;

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true; controls.dampingFactor = 0.07;
  controls.minDistance = 0.45;
  controls.maxPolarAngle = Math.PI * 0.53;
  controls.maxDistance = 9; // room for a small engine over the camera
  controls.target.set(...HERO.target);
  camera.position.set(...HERO.pos);

  let viewTween = null;   // a running move of the camera back to the hero view
  // Where the engine sits in the frame is a projection offset (camera.view), not a pan: the
  // orbit centre stays inside the engine, so spinning turns it in place instead of swinging it
  // across the frame. offX / offY are shares of the frame (the engine centre lands at
  // 0.5 - offX, 0.5 - offY); dist scales the hero distance, so it sets the size.
  // The frame gesture sets all three; two pinches, Shift + drag and the wheel change them. Kept
  // in localStorage, for the A key.
  // Default: horizontal centre, lower part of the frame (in front of the chest, below the face).
  const PLACE_DEFAULT = { offX: 0.0, offY: -0.275, dist: 2.12 };
  const PLACE_KEY = 'v8-engine-place';
  const camFrame = { on: false, ...PLACE_DEFAULT };
  try { Object.assign(camFrame, JSON.parse(localStorage.getItem(PLACE_KEY)) || {}); } catch { /* private window: defaults */ }
  const savePlace = () => { try { localStorage.setItem(PLACE_KEY, JSON.stringify({ offX: camFrame.offX, offY: camFrame.offY, dist: camFrame.dist })); } catch { /* not kept */ } };
  // Resolution independent offset (full size 1 x 1), so window resizes keep the same placement.
  camera.view = { enabled: false, fullWidth: 1, fullHeight: 1, offsetX: 0, offsetY: 0, width: 1, height: 1 };
  function applyPlace() {
    camera.view.enabled = camFrame.on;
    camera.view.offsetX = camFrame.offX; camera.view.offsetY = camFrame.offY;
    camera.updateProjectionMatrix();
  }
  // The hero view is composed for 16:9. In a narrower window the same engine needs more
  // distance to fit across.
  const fitFor = () => (camera.aspect < 1.5 ? Math.min(2.6, Math.pow(1.5 / camera.aspect, 0.82)) : 1);
  // The hero distance at size 1, so a wheel zoom can be stored as a size.
  const baseDist = () => new THREE.Vector3(...HERO.pos).distanceTo(new THREE.Vector3(...HERO.target)) * fitFor();
  function rememberSize() {
    if (!camFrame.on || viewTween) return;
    camFrame.dist = camera.position.distanceTo(controls.target) / baseDist();
    savePlace();
  }
  /** Moves the camera to the hero view over dur seconds, at the stored size. */
  function toHero(dur) {
    const t1 = new THREE.Vector3(...HERO.target), p1 = new THREE.Vector3(...HERO.pos);
    p1.sub(t1).multiplyScalar(fitFor() * (camFrame.on ? camFrame.dist : 1)).add(t1);
    if (camFrame.on) { t1.y += HERO_TARGET_LIFT; p1.y += HERO_TARGET_LIFT; }
    viewTween = { t: 0, dur, p0: camera.position.clone(), t0: controls.target.clone(), p1, t1 };
  }
  // Orbit and zoom by increments (radians and log-distance).
  const sph = new THREE.Spherical(), off = new THREE.Vector3();
  function orbitBy(dx, dy) {
    off.copy(camera.position).sub(controls.target); sph.setFromVector3(off);
    sph.theta -= dx; sph.phi = Math.min(controls.maxPolarAngle, Math.max(0.15, sph.phi - dy));
    off.setFromSpherical(sph); camera.position.copy(controls.target).add(off);
  }
  function zoomBy(dz) {
    off.copy(camera.position).sub(controls.target);
    const d = Math.min(controls.maxDistance, Math.max(controls.minDistance, off.length() * Math.exp(-dz)));
    camera.position.copy(controls.target).add(off.setLength(d));
    rememberSize();
  }

  toHero(0.001); // start on the hero view, fitted to this window's shape

  // Nothing on screen but the camera picture: at load, and after the engine was sent away (A).
  let empty = true;
  // The look that is wanted (M cycles LOOKS), and how far the picture is over to the metal
  // renderer (0 = points, 1 = metal), a fade of 0.8 s.
  let look = 'points', lookMix = 0, lookDur = 0.8;
  // Calling the engine up as metal (frame gesture or A) and sending it away (A): popping while
  // it comes in, vanishing while it goes. appear is the metal renderer's own fade (0 to 1) on
  // top of the look fade.
  let popping = null, vanishing = false, appear = 1;
  // K: the cloud is fading in (to 1) or out (to 0) on the empty page; null when neither.
  const cloudFade = { k: 1, to: null };
  const lightFx = createFx();
  // The dust ending: waiting for the metal to fade out first; its sound is fading by itself.
  let pendingEnding = false, endingSoundDying = false;
  const api = {
    /**
     * M: the next look, in place (same position, size, rotation, running state). Works on the
     * engine together and on the engine apart at rest; does nothing while a teardown move runs,
     * while a part is held up, and while the engine is being called up or sent away.
     */
    cycleLook: () => api.setLook(LOOKS[(LOOKS.indexOf(look) + 1) % LOOKS.length]),
    setLook: (name, dur = 0.8) => {
      if (!LOOKS.includes(name) || name === look) return false;
      if (!flow.formed || popping || vanishing || pendingEnding || partView.state !== 'engine') return false;
      if (Math.abs(st.explode - st.explodeTarget) > 0.015) return false;
      setLookNow(name, dur);
      return true;
    },
    // While a part is shown, a turn acts on the part instead of the camera.
    orbitBy: (dx, dy) => (partView.state !== 'engine' ? partView.spin(dx, dy) : orbitBy(dx, dy)),
    /** What the readout (overlay.js) and the check script read. */
    getState: () => ({
      empty, busy: !!popping || vanishing || pendingEnding || cloudFade.to !== null || flow.busy(), rpm: st.rpm, throttle: st.throttle, gas: +st.gas.toFixed(3), theta: st.theta,
      on: st.on, starting: !!st.starting, explodeTarget: st.explodeTarget, explode: st.explode, xray: st.xray,
      look, lookMix: +smooth(lookMix).toFixed(3), appear: +appear.toFixed(3), stagedTeardown: isStaged(),
      gather: flow.g, formed: flow.formed, shapeK: flow.shapeK, shapeFormed: flow.shapeFormed, dusting: flow.dusting,
      pour: partViewP.flow, label: stateText, particles: particles.count, partPoints: particles.partCount,
    }),
  };
  const smoother = createMotionSmoother();
  // Picking. The picker knows the parts and what is under a screen point.
  const picker = createPicker(R, stage);
  // The points look (particles.js). The metal and see-through looks are drawn by the stage.
  const particles = createParticles(R, stage, picker);
  const flow = createFlow();
  // Two part views: the points' own (the engine's points pour into the part) and the metal
  // one (the metal part alone with its drawing sheet). partView is the one of the current
  // look; it only changes while both are idle (setLookNow).
  const partViewP = createPartView(R, stage, controls, sim, { onPick: (copy, unit) => particles.attachPart(copy, unit), onReturn: () => particles.detachPart() });
  const partViewM = createMetalPartView(R, stage, controls, sim, { engineRight: () => camFrame.offX < -0.01 });
  let partView = partViewP;
  function setLookNow(name, dur = 0.8) {
    look = name; lookDur = Math.max(0.05, dur);
    // A metal look that starts during the warm-up ends it. The warm-up only counts down while
    // the points are the picture, and its first frames draw the engine see-through: called up
    // in the first seconds after loading, the metal engine stayed see-through.
    if (name !== 'points') warmMetal = 0;
    partView = name === 'points' ? partViewP : partViewM;
    document.body.classList.toggle('look-metal', name !== 'points');   // the grab dot's style (index.html)
  }
  let stateText = 'EMPTY';   // the state by name, for getState() (the check script reads it)
  let pourWas = 0;
  flow.staged = true;   // the cloud gathers into the engine from the inside out
  // Gas (left pinch or Space) is held; and the engine has caught, so the throttle is really open.
  let gasHeld = false, throttleHeld = false;
  let pickOn = false;
  let handPts = [], handPtsAt = -1e9;
  const mouse = { x: 0, y: 0, at: -1e9, down: null };
  let hover = new Set();
  // The state the hand rules are locked to (hands/gesture-core.js, MODES), so a gesture of one
  // state can never fire in another.
  api.gestureMode = () => {
    if (popping || vanishing || cloudFade.to !== null) return 'busy';   // the engine is being called up or sent away, or the cloud is fading
    if (flow.busy()) return 'busy';   // a step is running by itself: no gesture acts
    if (empty) return 'empty';        // only the frame gesture acts
    if (!flow.formed) return flow.shapeFormed ? 'shape' : 'cloud';
    if (partView.state !== 'engine') return 'part';
    if (st.explodeTarget >= 0.5 || st.explode >= 0.03) return 'pick';
    if (st.on || st.starting) return 'running';
    return 'engine';
  };
  // The hand model reads on the CPU while the metal engine is drawn (hands/hand-worker.js says why).
  api.handsOnCpu = () => lookMix > 0;
  // The dust ending is a gesture of the points look only (read by hands/hand-control.js every camera frame).
  api.gestureFlags = () => ({ dustEnding: look === 'points' });
  /**
   * Frame gesture or A, with no engine on screen: the engine pops up in the metal look. If the
   * cloud or the gyroid is there it fades first (0.35 s), then the engine is placed and let in:
   * inside the framed rectangle (CSS px), or without one (the A key) at its stored place.
   */
  api.summon = (x0, y0, x1, y1) => {
    if (flow.formed || flow.busy() || popping || vanishing || cloudFade.to !== null) return;
    popping = { wait: true, rect: x0 === undefined ? null : [x0, y0, x1, y1] };
    appear = 0;
    setLookNow('metal', 0.35);
    // The frame is recognised at once, then the rectangle draws itself closed (fx.js); the
    // engine is let in at the pop, see appear in frame().
    if (popping.rect) lightFx.summon(x0, y0, x1, y1);
  };
  /** The engine centred on the framed rectangle, as tall as it allows. */
  function place(x0, y0, x1, y1) {
    const W = window.innerWidth, H = window.innerHeight;
    camFrame.offX = Math.max(-0.45, Math.min(0.45, 0.5 - (x0 + x1) / 2 / W));
    camFrame.offY = Math.max(-0.45, Math.min(0.45, 0.5 - (y0 + y1) / 2 / H));
    // The assembled engine is about a quarter of the frame height at size 2.17 and about 1.25
    // times as wide as it is tall; it is sized to fit inside the rectangle.
    const share = Math.min(0.6, Math.max(0.15, 0.9 * Math.min((y1 - y0) / H, (x1 - x0) / H / 1.25)));
    camFrame.dist = 0.25 * 2.17 / share;
    applyPlace();
    off.copy(camera.position).sub(controls.target);
    camera.position.copy(controls.target).add(off.setLength(Math.min(controls.maxDistance, Math.max(controls.minDistance, baseDist() * camFrame.dist))));
    savePlace();
    // Always the same entrance: whatever angle it was left at, it comes in a quarter turn off
    // the hero view and settles into it while it fades up.
    viewTween = null;
    const tgt = new THREE.Vector3(...HERO.target);
    controls.target.copy(tgt);
    off.set(...HERO.pos).sub(tgt).setLength(baseDist() * camFrame.dist).applyAxisAngle(new THREE.Vector3(0, 1, 0), -0.75);
    camera.position.copy(tgt).add(off);
    toHero(1.4);
  }
  /**
   * A with the metal or see-through engine on screen: it fades away, everything is reset behind
   * it, and the picture is empty again. Not in the points look and not while a part is held up.
   */
  api.dismiss = () => {
    if (!flow.formed || look === 'points' || popping || vanishing || partView.state !== 'engine') return;
    vanishing = true; throttleHeld = false; gasHeld = false; pendingEnding = false; endingSoundDying = false; lightFx.cancel();
    sim.api.setGas(0); sim.api.stop();
  };
  /**
   * K: the particle cloud by itself. On the empty page it fades in; with the cloud or the shape
   * on screen it fades out and the page is empty again. From the cloud everything goes on as
   * after the dust ending: a fist forms the shape, the next one the engine.
   */
  api.toggleCloud = () => {
    if (flow.formed || flow.busy() || popping || vanishing || cloudFade.to !== null) return;
    if (empty) { empty = false; cloudFade.k = 0; cloudFade.to = 1; } else cloudFade.to = 0;
  };
  api.handPointers = (list) => { handPts = list; handPtsAt = performance.now(); };
  api.pickPart = (unit) => (pickOn && partView.state === 'engine' ? partView.pick(unit) : false);
  // A pick always looks at a buffer of the current view (redrawn only if the view moved).
  const partNow = (x, y) => { picker.refresh(performance.now(), st.explode, true); return picker.partAt(x, y); };
  // Closing a pinch moves the point between thumb and index (the index tip travels to the thumb),
  // so a hand picks the part it had lit while its fingers were still open (under 0.7 s ago), not
  // whatever the closed point ends up on.
  const openHover = {};
  const litBy = { R: -1e9, L: -1e9 };   // when each hand last had a part lit
  const grabDots = [0, 1, 2].map(() => document.body.appendChild(Object.assign(document.createElement('div'), { className: 'grabdot' })));
  api.handPick = (hand, x, y) => {
    const h = openHover[hand];
    return api.pickPart(h && performance.now() - h.t < 700 ? h.u : partNow(x, y));
  };
  api.putBack = () => partView.putBack();
  // Taking apart and assembling. Points look: one wave (slow start, long soft settle; see
  // teardown.js and sim.js). Metal looks: the staged move in the mechanic's order at its own
  // ease, and the see-through look goes solid for it. The manner only changes at rest
  // (teardown.js); a move that starts within a hair of rest is snapped to it first.
  function moveTo(target) {
    const metal = look !== 'points';
    if (metal !== isStaged() && Math.abs(st.explode - Math.round(st.explode)) < 0.02) {
      sim.api.setExplode(Math.round(st.explode), 12); sim.api.snapExplode();
      setStaged(metal);
    }
    if (isStaged()) sim.api.setExplodeEased(target, TEARDOWN_EASE); else sim.api.setExplode(target);
  }
  api.takeApart = () => {
    if (flow.formed && partView.state === 'engine' && !popping && !vanishing) {
      throttleHeld = false; gasHeld = false; pendingEnding = false; endingSoundDying = false;
      sim.api.setGas(0); sim.api.stop();
      if (look === 'glass') setLookNow('metal');
      moveTo(1);
    }
  };
  api.putTogether = () => { if (partView.state !== 'engine') partView.putBack(); else if (!popping && !vanishing) moveTo(0); };
  api.startStop = () => {
    if (st.on || st.starting) {
      throttleHeld = false; gasHeld = false; sim.api.setGas(0); sim.api.stop();
    } else if (flow.formed && !popping && !vanishing && st.explodeTarget <= 0.2) {
      endingSoundDying = false; pendingEnding = false; sim.api.start();
    }
  };
  // Finger snap (or key S): starts the assembled stopped engine only.
  api.handSnap = () => {
    if (!flow.formed || popping || vanishing || partView.state !== 'engine' || st.explodeTarget >= 0.2 || st.on || st.starting) return;
    endingSoundDying = false; pendingEnding = false;
    sim.api.start();
  };

  const assembled = () => flow.formed && partView.state === 'engine' && st.explodeTarget < 0.5;
  // Space held: the gas, as the left pinch.
  api.throttle = (on) => {
    if (on && !assembled()) return;
    if (!st.on && !st.starting) { throttleHeld = false; sim.api.setGas(0); return; }
    throttleHeld = !!on && st.on;
    sim.api.setGas(on ? 1 : 0);
  };
  // The gas ring's rev gauge (hands/hand-control.js): 0 at idle, 1 at the limit.
  api.revs = () => sim.api.revs();
  // A fist is a trigger: it starts the next step (cloud to gyroid, gyroid to engine), which then
  // runs by itself (flow.js). Letting go does nothing.
  api.handGather = (on) => { if (on) flow.trigger(); };
  // Left-hand pinch gas: only while the engine is running.
  api.handGas = (on) => {
    gasHeld = !!on && (st.on || !!st.starting) && assembled();
    throttleHeld = gasHeld && st.on;
    sim.api.setGas(gasHeld ? 1 : 0);
  };
  // The dust ending (points look, engine running): the whole engine lets go at once into the
  // cloud, the revs fall to zero in 1.0 s and the sound falls and fades (tape-sound.js).
  // By hand: left pinch holds the gas, the right hand makes a fist and opens. By key: V.
  api.handEnding = () => {
    if (look !== 'points') return;   // the dust ending belongs to the points look
    if (!flow.formed || partView.state !== 'engine' || !(st.on || st.starting)) return;
    gasHeld = false; throttleHeld = false;
    sim.api.setGas(0);
    sim.api.stopSoft(1.0);
    endingSoundDying = true;
    tape.dieDown();
    sndOn = false; sndRev = false;
    if (lookMix > 0.02) {
      // (M was pressed a moment ago and the metal is still fading out: it goes quickly first.)
      pendingEnding = true;
      lookDur = 0.35;
    } else {
      lookMix = 0;
      flow.releaseSoft();
    }
  };
  api.handOrbit = (dx, dy) => { smoother.pushOrbit(dx, dy); };
  // Two fists pulled apart or pushed together.
  api.handPull = (dir) => { if (dir === 'apart') api.takeApart(); else api.putTogether(); };
  // A pinch on the drawing sheet drags it.
  api.handDrag = (dx, dy) => movePanel(dx, dy);
  // What each hand points at, for the hand rules: the drawing sheet, a lit part, or nothing.
  api.handHover = () => {
    const now = performance.now();
    const what = (hand) => (paneHover[hand] && now - paneHover[hand] < 600 ? 'pane' : pickOn && partView.state === 'engine' && now - litBy[hand] < 300 ? 'part' : '');
    return { R: what('R'), L: what('L') };
  };
  const paneHover = {};   // when each hand last pointed at the sheet with open fingers
  // Two-hand pinch: in engine view it sizes the engine (camera distance) and moves it on screen
  // (the same projection offset Shift drag sets); in part view it sizes and moves the part.
  let placeSaveT = 0;
  api.handScale = (k, dx, dy, target) => {
    if (target === 'pane') { movePanel(dx, dy); scalePanel(k); return; }
    // Push normalized screen-fraction moves and log scale into the 60 Hz smoother.
    smoother.pushScale(Math.log(Math.max(k, 1e-4)), dx / Math.max(1, window.innerWidth), dy / Math.max(1, window.innerHeight));
  };
  api.getPick = () => ({
    pickable: pickOn, state: partView.state, shown: partView.info ? partView.info.name : '', key: partView.unit ? partView.unit.key : '', dims: partView.dims,
    turned: +partView.turned().toFixed(1), size: +partView.k.toFixed(3), spot: [partView.sx, partView.sy],
    hover: [...hover].map((u) => u.key), units: picker.units.map((u) => u.key), pointers: handPts.map((q) => [Math.round(q.x), Math.round(q.y), q.pose]),
  });

  // For the check script (check/one.mjs) only: nothing in the app reads these.
  api.pickByKey = (key) => api.pickPart(picker.units.find((u) => u.key === key));
  api.partAt = (x, y) => partNow(x, y)?.key || null;
  api.getPanel = () => panelState();
  api.getPlace = () => ({ on: camFrame.on, offX: camFrame.offX, offY: camFrame.offY, dist: camFrame.dist });
  api.screenOf = (name) => { const o = name === 'piston1' ? R.pistons[1] : R.root.getObjectByName(name); o.getWorldPosition(v3).project(camera); return [(v3.x + 1) / 2 * window.innerWidth, (1 - v3.y) / 2 * window.innerHeight]; };
  window.__check = { camera, controls, td };

  window.engine = api;
  const overlay = buildOverlay(api, stage);
  R.stand.visible = false;   // the engine hangs in the room; a stand standing on nothing reads as a cut-out
  attachHands(api, { onCamera: (ok) => {
    camFrame.on = ok;
    applyPlace();
    toHero(0.001);
  } });

  // Placement by mouse. Shift + drag moves the engine on screen; OrbitControls is switched off
  // for that drag (it would pan, which moves the orbit centre off the engine). The capture
  // listener on window runs before the canvas's own handler.
  let placeDrag = null;
  // Record mode (X) draws the page mirrored, so the mouse x is mirrored with it (as the hands are).
  const mx = (e) => (document.body.classList.contains('record') ? window.innerWidth - e.clientX : e.clientX);
  window.addEventListener('pointerdown', (e) => {
    if (e.button === 0 && !e.shiftKey) mouse.down = { x: mx(e), y: e.clientY, at: performance.now(), lx: mx(e), ly: e.clientY };
    if (!e.shiftKey || !camFrame.on || e.button !== 0) return;
    placeDrag = { x: mx(e), y: e.clientY, offX: camFrame.offX, offY: camFrame.offY };
    controls.enabled = false;
  }, { capture: true });
  window.addEventListener('pointermove', (e) => {
    mouse.x = mx(e); mouse.y = e.clientY; mouse.at = performance.now();
    // Part view: a plain drag spins the part (one window width is a full turn, like a palm).
    if (mouse.down && partView.state !== 'engine' && (e.buttons & 1)) {
      partView.spin((mx(e) - mouse.down.lx) / window.innerWidth * Math.PI * 2, (e.clientY - mouse.down.ly) / window.innerWidth * Math.PI * 2);
      mouse.down.lx = mx(e); mouse.down.ly = e.clientY;
    }
    if (!placeDrag) return;
    // Clamped so the engine centre cannot be dragged off screen and lost.
    camFrame.offX = Math.max(-0.45, Math.min(0.45, placeDrag.offX - (mx(e) - placeDrag.x) / window.innerWidth));
    camFrame.offY = Math.max(-0.45, Math.min(0.45, placeDrag.offY - (e.clientY - placeDrag.y) / window.innerHeight));
    applyPlace();
  });
  window.addEventListener('pointerup', (e) => {
    // A click (no drag) on a part while the engine is apart picks it.
    const d = mouse.down;
    mouse.down = null;
    if (d && e.button === 0 && Math.hypot(mx(e) - d.x, e.clientY - d.y) < 6 && performance.now() - d.at < 500 && pickOn && partView.state === 'engine') {
      api.pickPart(partNow(mx(e), e.clientY));
    }
    if (!placeDrag) return;
    placeDrag = null; controls.enabled = true;
    savePlace();
  });
  // Wheel zoom is OrbitControls' own; its size is stored once the wheel stops.
  let wheelT = 0;
  renderer.domElement.addEventListener('wheel', (e) => {
    if (partView.state !== 'engine') { partView.scale(Math.exp(-e.deltaY * 0.0015)); return; }   // OrbitControls is off in part view
    clearTimeout(wheelT); wheelT = setTimeout(rememberSize, 400);
  }, { passive: true });
  // Keys that mirror the gestures, so everything can be driven without a camera.
  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || /input|textarea/i.test(e.target.tagName)) return;
    const k = e.key.toLowerCase();
    if (k === 'arrowleft' || k === 'arrowright') { e.preventDefault(); api.orbitBy(k === 'arrowleft' ? -0.12 : 0.12, 0); }
    else if (k === 'escape' || k === 'backspace') { e.preventDefault(); partView.putBack(); }   // back from a part
    else if (k === ']') api.takeApart();
    else if (k === '[') api.putTogether();
    else if (k === 'enter') api.startStop();
    else if (k === 's') api.handSnap();
    else if (k === ' ') { e.preventDefault(); if (!e.repeat) api.throttle(true); }   // held: the gas
    else if (e.repeat) return;
    else if (k === 'm') api.cycleLook();
    else if (k === 'a') { if (flow.formed) api.dismiss(); else api.summon(); }
    else if (k === 'c') { if (!empty) flow.trigger(); }   // one fist
    else if (k === 'v') api.handEnding();                 // the dust ending
    else if (k === 'k') api.toggleCloud();
    else if (k === 'b') document.body.classList.toggle('black');   // black background (index.html)
    else if (k === 'p') { if (!empty) saveNext = true; }   // the next frame is drawn large and saved
  });
  window.addEventListener('keyup', (e) => { if (e.key === ' ') api.throttle(false); });

  // Engine sound: a real recording played as tape (tape-sound.js). Browsers allow no sound
  // before a click or key press, so the first click or key unlocks playback silently.
  const tape = createTapeSound({ startIdleUrl: './audio/start-idle.wav', pullUrl: './audio/pull.wav', mapUrl: './audio/pull-rpm-map.json',
    pullFrom: 2.0 });   // the pull proper starts here in the file (about 2800 rpm)
  const startSound = () => { tape.unlock(); api.unlockSnapAudio?.(); };
  window.addEventListener('keydown', startSound, { once: true });
  window.addEventListener('pointerdown', startSound, { once: true });
  let sndOn = false, sndRev = false;

  const v3 = new THREE.Vector3();
  let last = performance.now();
  let lastExplode = NaN, lastTheta = NaN, lastThrottle = NaN, wasPartView = false;
  renderer.shadowMap.autoUpdate = false;
  // Metal shaders compile on their first draw (a stall of a second or more). warmMetal draws the
  // metal engine a few times with nothing kept of it, shortly after load (first as glass, then
  // solid, so both sets of shaders are there), and the first switch is smooth.
  // P: the picture as a PNG file, 3840 pixels wide, the engine alone on black. The frame is
  // drawn once at that size into the same canvas (nothing else on the page is in a canvas
  // picture: not the camera, the hand skeleton, the readout or the help card), copied out, and
  // the canvas goes back to its own size before the browser shows anything.
  const SAVE_W = 3840;
  let saveNext = false;
  const toast = document.getElementById('toast');
  let toastT = 0;
  function note(text) {
    toast.textContent = text; toast.classList.add('on');
    clearTimeout(toastT); toastT = setTimeout(() => toast.classList.remove('on'), 1400);
  }
  function savePicture() {
    const gl = renderer.domElement;
    const pic = document.createElement('canvas');
    pic.width = gl.width; pic.height = gl.height;
    const g = pic.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, pic.width, pic.height);
    g.drawImage(gl, 0, 0);
    const d = new Date(), two = (n) => String(n).padStart(2, '0');
    const time = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
    const name = `v8-engine-${look === 'glass' ? 'see-through' : look}-${time}.png`;
    pic.toBlob((blob) => {
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      api.lastSave = { name, width: pic.width, height: pic.height };
      note(`saved ${pic.width} x ${pic.height}`);
    }, 'image/png');
  }
  let warmMetal = 0, shadowTick = 0, shadowKey = '', shadowTheta = NaN, metalWas = false;

  function frame(now) {
    overlay.update(now - last);
    // Never negative: the first frame's time stamp can be older than the moment the loop was
    // set up (the page was busy building the engine), and a negative step runs the gather backward.
    const dt = Math.max(0, Math.min(0.05, (now - last) / 1000));
    last = now;
    sim.update(dt);

    // 60 Hz weighted follow + release inertia for hand-driven orbit, move, and resize.
    const inPartView = partView.state !== 'engine';
    if (inPartView !== wasPartView) { smoother.reset(); wasPartView = inPartView; }
    const hm = api.getHandMotion();
    const sm = smoother.step(dt, hm.orbit, hm.scale);
    if (sm.orbitX !== 0 || sm.orbitY !== 0) {
      if (inPartView) partView.spin(sm.orbitX, sm.orbitY);
      else orbitBy(sm.orbitX, sm.orbitY);
    }
    if (sm.logK !== 0 || sm.moveX !== 0 || sm.moveY !== 0) {
      const mxPx = sm.moveX * window.innerWidth, myPx = sm.moveY * window.innerHeight;
      if (inPartView) {
        partView.scale(Math.exp(sm.logK), mxPx, myPx);
      } else if (!camFrame.on) {
        if (sm.logK !== 0) zoomBy(sm.logK);
      } else {
        if (sm.logK !== 0) zoomBy(sm.logK);
        if (sm.moveX !== 0 || sm.moveY !== 0) {
          camFrame.offX = Math.max(-0.45, Math.min(0.45, camFrame.offX - sm.moveX));
          camFrame.offY = Math.max(-0.45, Math.min(0.45, camFrame.offY - sm.moveY));
          applyPlace();
          clearTimeout(placeSaveT); placeSaveT = setTimeout(savePlace, 400);
        }
      }
    }
    api.tickHandOverlay?.(now);

    if (viewTween) {
      const tw = viewTween;
      tw.t += dt;
      const k = smooth(Math.min(1, tw.t / tw.dur));
      camera.position.lerpVectors(tw.p0, tw.p1, k);
      controls.target.lerpVectors(tw.t0, tw.t1, k);
      if (k >= 1) viewTween = null;
    }
    controls.update();

    // Only touch scene graph transforms and upload timing-chain instance matrices when state moved.
    const explodeChanged = st.explode !== lastExplode;
    const kinChanged = explodeChanged || st.theta !== lastTheta || st.throttle !== lastThrottle;
    if (explodeChanged) { td.apply(st.explode); lastExplode = st.explode; }
    if (kinChanged) { applyKinematics(R, D, st.theta, st.throttle, st.explode); lastTheta = st.theta; lastThrottle = st.throttle; }

    // Pick mode and hover: the part under each hand's pinch point and under a resting mouse
    // lights up. The ID buffer is only redrawn when someone points and the view has moved.
    if (!pickOn && st.explode >= PICK_ON) pickOn = true;
    else if (pickOn && st.explode < PICK_OFF) pickOn = false;
    // Hands over the drawing sheet take hold of the sheet, not of parts behind it. Settled while the
    // fingers are clearly open, since the point between them slides as they close.
    const livePts = now - handPtsAt < 300 ? handPts : [];
    // Cloud, gyroid, engine: the running step moves on by itself (flow.js).
    const flowEvent = flow.update(dt);
    // The gyroid is stood in front of the camera as the camera is while it forms, so it always
    // comes up in its entry view.
    if ((flow.rising || flow.shapeFormed) && particles.shape !== flow.shape) particles.setShape(flow.shape);
    if (flow.rising || flowEvent === 'stood') particles.placeShape(camera.position.distanceTo(controls.target));
    // The gyroid lets go: if it was turned, the view is back at the hero view by the time the
    // dust starts to gather, so the engine forms seen as it always is.
    if (flowEvent === 'dust') toHero(DUST_S + BREATH_S);
    // Gas held while the engine catches: the throttle opens once it runs.
    if (gasHeld && st.on && !throttleHeld && assembled()) throttleHeld = true;
    const onPane = new Set();
    for (const p of livePts) {
      const over = panelHit(p.x, p.y);
      if (over && !p.pinching && p.gap > 0.55) paneHover[p.hand] = now;
      else if (!over && !p.pinching && p.gap > 0.55) paneHover[p.hand] = 0;
      if (paneHover[p.hand] && now - paneHover[p.hand] < 600) onPane.add(p.hand);
    }
    panelHot(onPane.size > 0);

    const nextHover = new Set();
    const dotUnits = [];   // the lit part of each pointing hand, for its grab dot
    if (pickOn && partView.state === 'engine') {
      const pts = livePts.filter((p) => !onPane.has(p.hand));
      const mouseLive = now - mouse.at < 4000 && !mouse.down;
      if (pts.length || mouseLive) {
        picker.refresh(now, st.explode);
        for (const p of pts) {
          const h = openHover[p.hand];
          let u = picker.partAt(p.x, p.y);
          // Fingers clearly open (thumb to index over 0.55 hand sizes; a pinch starts at 0.30):
          // the part to take is settled here, because the point between the fingertips drifts
          // as they close. A hand that comes in half closed still lights what it is on.
          if (!p.pinching && p.gap > 0.55) openHover[p.hand] = { u, t: now };
          else if (h && h.u && now - h.t < 700) u = h.u;   // keep the lit part while the fingers close
          if (u) { nextHover.add(u); dotUnits.push(u); litBy[p.hand] = now; }
        }
        if (mouseLive) { const u = picker.partAt(mouse.x, mouse.y); if (u) { nextHover.add(u); dotUnits.push(u); } }
      }
    }
    hover = nextHover;
    picker.setHover(hover);
    particles.setLit(hover);
    // Grab dot: a mark on each lit part, at a point that is on the part and near its middle,
    // so it is plain which part a pinch will take and where it is held.
    grabDots.forEach((el, i) => {
      const a = dotUnits[i] ? picker.anchorOf(dotUnits[i]) : null;
      el.classList.toggle('on', !!a);
      if (a) el.style.transform = `translate3d(${a.x.toFixed(1)}px,${a.y.toFixed(1)}px,0)`;
    });
    partView.update(dt);

    // Look fade (0 = the points, 1 = the metal renderer), 0.8 s (0.35 s for the pop-up and the ending).
    const lookTarget = look === 'points' ? 0 : 1;
    if (lookMix !== lookTarget) {
      const step = dt / Math.max(0.05, lookDur);
      if (lookMix < lookTarget) lookMix = Math.min(lookTarget, lookMix + step);
      else lookMix = Math.max(lookTarget, lookMix - step);
    }
    const lookEased = smooth(lookMix);
    if (pendingEnding && lookMix <= 0.01) {
      pendingEnding = false;
      lookMix = 0;
      flow.releaseSoft();
    }

    // Calling the engine up as metal, and sending it away (see api.summon, api.dismiss).
    if (popping) {
      if (popping.wait && lookMix >= 0.999) {
        // Nothing is drawn now: the engine takes its place and stands formed.
        popping.wait = false; empty = false;
        if (popping.rect) place(...popping.rect); else toHero(0.001);
        flow.setFormed();
      }
      // During the summoning sequence the engine waits for the pop, then comes in fast.
      if (!popping.wait && lightFx.summonReady) appear = Math.min(1, appear + dt / 0.6);
      if (appear >= 1) popping = null;
    } else if (vanishing) {
      appear = Math.max(0, appear - dt / 0.3);
      if (appear <= 0) {
        // Gone: a full reset behind the empty picture.
        vanishing = false; empty = true;
        sim.api.setExplode(0, 12); sim.api.snapExplode(); setStaged(false);
        sim.api.setXray(0); st.xray = 0;
        flow.setCloud();
        setLookNow('points');
      }
    } else if (lookMix <= 0) appear = 1;
    lightFx.render(dt);
    // The cloud's own fade (K): the whole canvas, 0.5 s. The cloud is the only thing drawn then.
    if (cloudFade.to !== null) {
      cloudFade.k = Math.max(0, Math.min(1, cloudFade.k + (cloudFade.to ? dt : -dt) / 0.5));
      if (cloudFade.k === cloudFade.to) {
        if (!cloudFade.to) { empty = true; flow.setCloud(); cloudFade.k = 1; }
        cloudFade.to = null;
      }
      renderer.domElement.style.opacity = cloudFade.to === null ? '' : String(cloudFade.k);
    }

    // The metal engine is drawn while a metal look is up or on its way in or out (and for the
    // warm-up frames).
    const metalOn = lookEased > 0.001 || warmMetal > 0;
    // See-through: the sim eases the x-ray value. Going back to the points
    // the glass stays glass until the metal has faded out. A held metal part owns the value
    // itself (partview-metal.js shows the part solid and puts the setting back).
    if (partViewM.state === 'engine') {
      if (look === 'points') { if (lookMix <= 0 && (st.xray !== 0 || st.xrayTarget !== 0)) { sim.api.setXray(0); st.xray = 0; } }
      else { const wantX = look === 'glass' ? SEE_XRAY : 0; if (st.xrayTarget !== wantX) sim.api.setXray(wantX); }
    }
    xNow = warmMetal > 4 ? SEE_XRAY : st.xray;

    if (metalOn) {
      // x-ray: cast and composite shells become thin tinted glass (shader in materials.js);
      // front drive, belt and headers fade out of the way; a cool light fills the inside.
      const x = xNow;
      M.U.xray.value = x;
      for (const m of M.xrayList) {
        const tr = x > 0.01;
        // single-sided glass: double-sided transparent meshes cost two passes each
        if (m.transparent !== tr) { m.transparent = tr; m.depthWrite = !tr; m.side = tr || m.userData.single ? THREE.FrontSide : THREE.DoubleSide; m.needsUpdate = true; }
      }
      const fx = Math.min(1, x * 1.25);
      for (const m of fadeMats.values()) {
        const tr = fx > 0.01;
        if (m.transparent !== tr) { m.transparent = tr; m.depthWrite = !tr; m.side = tr || m.userData.single ? THREE.FrontSide : THREE.DoubleSide; m.needsUpdate = true; }
        m.opacity = 1 - 0.88 * fx;
      }
      M.U.fade.value = fx;
      if ((fx > 0.01) !== M.header.transparent) { M.header.transparent = fx > 0.01; M.header.depthWrite = !(fx > 0.01); M.header.needsUpdate = true; }
      stage.innerLight.intensity = 2.5 * x;
      for (const d of decals) d.visible = x < 0.05;

      // exhaust heat: gradient and ramp live in the header shader; warm spill light here
      M.U.heat.value = st.heat;
      // The shade parts cast on each other goes as they move apart (occlusion.js); by the time
      // the covers are off, each part only carries the shade of its own recesses.
      M.U.apart.value = smooth(Math.min(1, st.explode / 0.25));
      const gi = Math.max(0, Math.min(1, (st.heat - 0.35) / 0.65));
      stage.heatLights.forEach((l) => { l.intensity = 0.8 * gi * gi; });

      // combustion flash per cylinder, visible through the glass
      let best = 0, bestC = null;
      for (const c of R.cyls) {
        const psi = cyclePhase(c, st.theta);
        const f = st.running && psi < 110 ? Math.exp(-psi / 24) : 0;
        const m = R.flash[c.n];
        m.material.opacity = x * f * (0.45 + 0.55 * st.throttle);
        m.visible = m.material.opacity > 0.01;
        if (f > best) { best = f; bestC = m; }
      }
      if (bestC && x > 0.05) {
        bestC.getWorldPosition(v3);
        stage.fireLight.position.copy(v3);
        stage.fireLight.intensity = 1.6 * x * best;
      } else stage.fireLight.intensity = 0;

      // The shadow pass redraws every casting, so it only runs when a shadow can have changed:
      // when the metal comes up; while the engine turns over, every third frame (the
      // pulley spokes); a teardown move, the see-through look and a part leaving or coming
      // back: every frame. The light moving with the viewer is stage.js's own business (matchRoom).
      shadowTick++;
      const sKey = `${st.explode}|${x > 0.011 ? x : 0}|${partViewM.state}`;
      const turned = st.theta !== shadowTheta && shadowTick % 3 === 0;
      if (!metalWas || sKey !== shadowKey || turned) { renderer.shadowMap.needsUpdate = true; shadowKey = sKey; shadowTheta = st.theta; }
      // What the lens focuses on (stage.js, depth of field in close-ups): the engine where it sits
      // in the frame, or the part held up.
      const d = camera.position.distanceTo(controls.target);
      if (partViewM.state === 'engine') stage.setFocus(camFrame.on ? 0.5 - camFrame.offX : 0.5, camFrame.on ? 0.5 + camFrame.offY : 0.5, d);
      else { const [sx, sy] = partViewM.spot(); stage.setFocus(sx, 1 - sy, d); }
    } else stage.feedRoom();   // the room's light is kept read, so the metal comes up lit by the room as it is now
    metalWas = metalOn;

    // The picture: the points (lookEased = 0), a metal look (lookEased = 1), or the 0.8 s
    // crossfade between them.
    const camDist = camera.position.distanceTo(controls.target);
    const [spx, spy] = partViewP.spot();
    const pour = partViewP.flow;

    const pArgs = {
      g: flow.g, gWas: flow.gWas, shape: flow.shapeK, shapeWas: flow.shapeKWas, pour, pourWas: dt > 0 ? pour - (pour - pourWas) / dt * SHUTTER_S : pour,
      motion: st.explode * 71 + st.theta * 0.37 + pour * 13 + partViewP.turned() * 0.11 + partViewP.k * 5 + spx * 3 + spy * 7,
      explode: st.explode, explodeChanged, kinChanged,
      // The dust ending moves all points together at once, never stage by stage.
      staged: !flow.softReleasing,
      softRelease: flow.softReleasing, shapeSoft: flow.dusting,
      focus: camDist, hands: livePts.filter((p) => p.pose !== 'none'),
      lookMix: lookEased, skipClear: false, empty,
    };

    overlay.beginRender();
    const saving = saveNext;
    const prWas = renderer.getPixelRatio();
    if (saving) { saveNext = false; renderer.setPixelRatio(SAVE_W / window.innerWidth); stage.resize(); }
    if (lookEased > 0.001) {
      // The metal engine through the stage's composer (glass pass, room light, finish pass), faded
      // as one picture. A held metal part runs its own fade (partview-metal.js), which only happens at full metal.
      if (partViewM.state === 'engine') stage.setFade((lookEased >= 0.999 ? 1 : smooth(Math.min(1, Math.max(0, (lookEased - 0.08) / 0.84)))) * appear);
      // What the metal scene's picture depends on from this side (stage.js adds camera and lights):
      // while it stays the same the scene is not drawn again. A lit part or a part on its way is
      // always drawn.
      const stillKey = hover.size || partViewM.state !== 'engine' ? undefined
        // (Throttle, see-through and heat ease toward their targets for ever in ever smaller
        // steps; rounded here, far below one step of a colour on screen.)
        : `${st.explode}|${st.theta}|${st.throttle.toFixed(4)}|${xNow.toFixed(4)}|${st.heat.toFixed(3)}|${st.running}|${R.stand.visible}`;
      partViewM.render(dt, st.heat > 0.36, stillKey);
      pArgs.skipClear = true;
      particles.render(dt, pArgs);   // draws nothing once the look is fully metal
    } else {
      if (warmMetal > 0) { warmMetal--; stage.setFade(0); stage.render(dt, false); }
      particles.render(dt, pArgs);
    }
    if (saving) { savePicture(); renderer.setPixelRatio(prWas); stage.resize(); }
    overlay.endRender();
    pourWas = pour;
    stateText = partView.state === 'in' || partView.state === 'part' ? `PART: ${partView.info.name.toUpperCase()}`
      : flow.formed ? (st.explodeTarget >= 0.5 ? (st.explode < 0.985 ? 'TAKING APART' : 'APART')
        : st.explode > 0.015 ? 'ASSEMBLING' : throttleHeld || (gasHeld && (st.on || st.starting)) ? 'GAS' : (st.on || st.starting) ? 'ENGINE RUNNING' : 'ENGINE')
        : flow.g >= 0.02 && !flow.softReleasing ? `GATHERING ${flow.g.toFixed(2)}`
          // (A shape letting go into dust is the cloud, as the ending's dust is.)
          : flow.shapeFormed ? SHAPE_NAMES[flow.shape] : flow.shapeK >= 0.02 && !flow.dusting ? `GATHERING ${flow.shapeK.toFixed(2)}` : empty ? 'EMPTY' : 'CLOUD';
    // Sound follows the engine's state; during the ending die-down, tape.dieDown() owns the fade.
    // Nothing below touches that tail: sndOn is already false, so stop() is not called, and
    // setLive stays at 1 until the next start.
    const running = st.on || !!st.starting;
    if (running !== sndOn) {
      sndOn = running;
      if (running) { endingSoundDying = false; tape.start(); }
      else if (!endingSoundDying) tape.stop();
    }
    const rev = throttleHeld && st.on;
    if (rev !== sndRev) { sndRev = rev; tape.throttle(rev, st.rpm); if (!rev) sim.api.setRpm(D.idle); }
    if (rev) {
      // The revs on screen follow the recording. Without sound yet they ramp by themselves;
      // held past the end of the recording they stay up.
      const r = tape.rpm();
      if (r !== null) sim.api.setRpm(r);
      else if (!tape.ready) sim.api.setRpm(Math.min(D.redline, st.rpmTarget + 1400 * dt));
      else sim.api.setRpm(Math.min(D.redline, Math.max(D.idle + 2400, st.rpmTarget)));
    }
    tape.setLive(endingSoundDying ? 1 : runFactor(st.explode));
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  document.body.dataset.ready = '1';
  // Warm-up, so the first pick does not stall: the part is drawn straight to the canvas during
  // its fade (stage.renderOver), which needs each material's on-screen shader variant (the
  // composer only ever draws into targets); and the ID pass needs its flat shaders. Compiled in
  // the background a second after load, while nobody is picking yet.
  setTimeout(() => {
    renderer.compileAsync?.(scene, camera).catch(() => {});
    picker.refresh(performance.now(), st.explode, true);
    if (look === 'points' && lookMix <= 0) warmMetal = 8;
  }, 1200);
}

main().catch((e) => { console.error(e); document.body.dataset.error = String(e); });
