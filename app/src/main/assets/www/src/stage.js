// Renderer, lights and post-processing of the metal and see-through looks. The canvas is
// transparent and sits over the live webcam picture, and the engine is lit by what the camera
// sees (room.js). Without a camera the fixed studio light below is used instead: a large soft
// key (panels in the environment map plus a shadow-casting directional), a cool rim light so
// dark parts separate, and a low fill.
// Bloom is selective: a separate glow pass renders only hot exhaust and combustion flashes
// (everything else black, as occluders), so nothing else can flare.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { Pass } from 'three/addons/postprocessing/Pass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { createRoomProbe, createRoomLight, FinishPass, ROOM } from './room.js';

// Image-based light: a dark room holding large softboxes. Metals show what is around
// them, so broad bright panels are what give the castings their soft gradients; the
// room itself stays near black so the heat glow keeps its contrast.
function studioEnvironment(renderer) {
  const env = new THREE.Scene();
  env.add(new THREE.Mesh(new THREE.BoxGeometry(24, 12, 24), new THREE.MeshBasicMaterial({ color: 0x0c0d10, side: THREE.BackSide })));
  const panel = (w, h, pos, k, color = 0xffffff) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(k), side: THREE.DoubleSide }));
    m.position.set(...pos); m.lookAt(0, 0.6, 0); env.add(m);
  };
  panel(10, 7, [0.5, 5.2, 1.4], 4.2, 0xfff5ea); // overhead softbox
  panel(7, 4.4, [5.4, 2.6, 4.0], 3.6, 0xfff1e2); // broad key side
  panel(6.5, 4, [-6.0, 2.0, 3.2], 2.5, 0xe2eaff); // fill on the shadow side
  panel(1.4, 5.5, [-5.2, 2.6, -5.4], 6.5, 0xcfe0ff); // rim strips behind
  panel(1.4, 5.5, [5.6, 2.6, -5.2], 5.5, 0xcfe0ff);
  panel(10, 1.0, [0, 0.35, 7.5], 1.0); // low front strip, lifts the undersides
  const bounce = new THREE.Mesh(new THREE.PlaneGeometry(16, 16), new THREE.MeshBasicMaterial({ color: new THREE.Color(0x9aa0aa).multiplyScalar(0.3) }));
  bounce.rotation.x = -Math.PI / 2; bounce.position.y = -0.05; env.add(bounce);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const tex = pmrem.fromScene(env, 0.035).texture;
  pmrem.dispose();
  return tex;
}

// Renders occluders black, then only layer-1 objects with their glow materials.
class GlowPass extends Pass {
  constructor(scene, camera, ctx) {
    super();
    this.scene = scene; this.camera = camera; this.ctx = ctx;
    this.black = new THREE.MeshBasicMaterial({ color: 0x000000 });
    this.needsSwap = false;
  }
  render(renderer, writeBuffer, readBuffer) {
    const { scene, camera, ctx } = this;
    const sm = renderer.shadowMap.autoUpdate, mask = camera.layers.mask;
    const hidden = [];
    for (const o of ctx.hideInGlow()) if (o.visible) { o.visible = false; hidden.push(o); }
    renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(readBuffer);
    const clearAlpha = renderer.getClearAlpha();
    renderer.setClearColor(0x000000, 1);
    renderer.clear();
    renderer.setClearAlpha(clearAlpha); // the main pass clears to alpha 0 so the webcam shows through
    scene.overrideMaterial = this.black;
    renderer.render(scene, camera);
    scene.overrideMaterial = null;
    const swaps = ctx.glowSwaps();
    for (const [m, g] of swaps) { m.userData.mat = m.material; m.material = g; }
    camera.layers.set(1);
    const ac = renderer.autoClear; renderer.autoClear = false;
    renderer.render(scene, camera);
    renderer.autoClear = ac;
    for (const [m] of swaps) m.material = m.userData.mat;
    camera.layers.mask = mask;
    for (const o of hidden) o.visible = true;
    renderer.shadowMap.autoUpdate = sm;
  }
}

// X-ray uses the same idea on the glass alone (see renderGlass).
// Main colour pass with a depth pre-pass in front of it. The castings are large single
// meshes with deep overlap (bulkheads, ribs, pan walls); without the pre-pass every
// hidden layer runs the full lit shader. Depth first, then each pixel is shaded once.
// Skipped while anything is glass or faded (x-ray), where layers must blend.
// The depth pass draws the large castings only (layer OCCLUDER, set by markOccluders). They are
// what hides things; the 500 small parts hide next to nothing, so drawing them twice was all
// cost (measured: 1 to 2 ms a frame with the engine large).
// (Layer 6: 2 is the points' own layer, 3 the drawing sheet's, 4 and 5 the points' depth passes, 7 the occlusion bake.)
export const OCCLUDER = 6;
class PrepassRenderPass extends Pass {
  constructor(scene, camera, ctx) {
    super();
    this.scene = scene; this.camera = camera; this.ctx = ctx;
    this.depthOnly = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
    this.needsSwap = false;
  }
  render(renderer, writeBuffer, readBuffer) {
    const { scene, camera, ctx } = this;
    renderer.setRenderTarget(readBuffer);
    renderer.clear();
    const glass = ctx.glass();
    if (glass) { this.renderGlass(renderer, glass); return; }
    if (!ctx.usePrepass()) { renderer.render(scene, camera); return; }
    const hidden = [], ac = renderer.autoClear, nu = renderer.shadowMap.needsUpdate, mask = camera.layers.mask;
    for (const o of ctx.hideInPrepass()) if (o.visible) { o.visible = false; hidden.push(o); }
    scene.overrideMaterial = this.depthOnly;
    camera.layers.set(OCCLUDER);
    // three resolves a multisampled target after every render call. Between the depth pass and
    // the colour pass that is a full copy of colour and depth for nothing (with the glow mix
    // below, needless copies came to 5 to 7 ms a frame), so for this one call the target says it has no samples. The framebuffer bound
    // above stays bound; shadows wait for the colour pass, because drawing them would bind it again.
    const samples = readBuffer.samples;
    readBuffer.samples = 0; renderer.shadowMap.needsUpdate = false;
    renderer.render(scene, camera);
    readBuffer.samples = samples; renderer.shadowMap.needsUpdate = nu;
    camera.layers.mask = mask;
    scene.overrideMaterial = null;
    for (const o of hidden) o.visible = true;
    renderer.autoClear = false;
    // The depth is only copied out when the finish pass wants it (depth of field in a close-up).
    readBuffer.resolveDepthBuffer = ctx.depthOut();
    renderer.render(scene, camera);
    readBuffer.resolveDepthBuffer = true;
    renderer.autoClear = ac;
  }
  // X-ray: solid parts first, then only the nearest glass surface in front of them.
  // Shading every stacked glass layer (bulkheads, bays, pan walls) was the slowest thing
  // in the app and only made the view milky. Materials are switched by their own
  // visible / colorWrite flags, so no per-object bookkeeping is needed.
  renderGlass(renderer, { glassMats, otherMats }) {
    const { scene, camera, ctx } = this;
    const ac = renderer.autoClear, sm = renderer.shadowMap.autoUpdate, hidden = [];
    for (const m of glassMats) m.visible = false;
    renderer.render(scene, camera);
    renderer.autoClear = false; renderer.shadowMap.autoUpdate = false;
    for (const o of ctx.hideInPrepass()) if (o.visible) { o.visible = false; hidden.push(o); }
    for (const m of otherMats) m.visible = false;
    for (const m of glassMats) { m.visible = true; m.colorWrite = false; m.depthWrite = true; }
    renderer.render(scene, camera);
    for (const m of glassMats) { m.colorWrite = true; m.depthWrite = false; }
    renderer.render(scene, camera);
    for (const m of otherMats) m.visible = true;
    for (const o of hidden) o.visible = true;
    renderer.autoClear = ac; renderer.shadowMap.autoUpdate = sm;
  }
}

export function createStage(canvas) {
  // alpha: the canvas sits over the webcam <video>. The composer chain keeps alpha
  // (half float RGBA targets, the bloom mix passes b.a through, OutputPass only touches
  // rgb), so clearing to alpha 0 leaves the camera picture untouched by tone mapping.
  // The MSAA resolve gives premultiplied edges, which is what the default
  // premultipliedAlpha canvas expects; the glow lands with alpha 0, so it adds on top.
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: true, powerPreference: 'high-performance' });
  renderer.setClearColor(0x000000, 0);
  // Up to 1.3 device pixels per CSS pixel: sharper than 1 on a retina screen. resize() passes
  // the same ratio on to the composers.
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.3));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.06;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap; // this filter honours shadow.radius, so edges go soft

  const scene = new THREE.Scene();
  scene.environment = studioEnvironment(renderer);
  scene.environmentIntensity = 1.12;

  const camera = new THREE.PerspectiveCamera(30, window.innerWidth / window.innerHeight, 0.12, 40);

  // The broad soft key and fill are panels in the environment map (free per pixel);
  // one directional light adds direction and the cast shadow.
  const key = new THREE.DirectionalLight(0xfff2e4, 1.25);
  key.position.set(1.8, 3.4, 2.0);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.left = -1.2; key.shadow.camera.right = 1.2;
  key.shadow.camera.top = 1.2; key.shadow.camera.bottom = -1.2;
  key.shadow.camera.near = 1; key.shadow.camera.far = 8;
  key.shadow.bias = -0.0004; key.shadow.normalBias = 0.015;
  key.shadow.radius = 5;
  key.target.position.set(0, 0.4, 0);
  scene.add(key, key.target);
  // Rims: cool, from behind both sides, to cut edges on black parts.
  const rimL = new THREE.DirectionalLight(0xcfdcff, 1.5); rimL.position.set(-2.6, 1.8, -2.6);
  scene.add(rimL); // the right-hand rim is a strip in the environment map

  const fill = new THREE.HemisphereLight(0xe4eaf2, 0x2a2c31, 0.42);
  scene.add(fill);
  // Inside light for x-ray, and warm lights for combustion and hot headers.
  const innerLight = new THREE.PointLight(0xdfe8ff, 0, 0.9, 2);
  innerLight.position.set(0, 0.6, 0);
  scene.add(innerLight);
  const fireLight = new THREE.PointLight(0xff7a2a, 0, 0.7, 2);
  scene.add(fireLight);
  const heatLights = [new THREE.PointLight(0xff5a1a, 0, 1.1, 2), new THREE.PointLight(0xff5a1a, 0, 1.1, 2)];
  heatLights[0].position.set(0.36, 0.32, -0.05); heatLights[1].position.set(-0.36, 0.32, -0.05);
  scene.add(...heatLights);

  // Glow (bloom) chain, then the main chain that adds it before tone mapping.
  const glowCtx = { hideInGlow: () => [], glowSwaps: () => [] };
  const bloomComposer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType }));
  bloomComposer.renderToScreen = false;
  bloomComposer.addPass(new GlowPass(scene, camera, glowCtx));
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.55, 0.3, 0.0);
  bloomComposer.addPass(bloom);

  const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4, depthTexture: new THREE.DepthTexture(1, 1) });
  const composer = new EffectComposer(renderer, rt);
  const prepassCtx = { usePrepass: () => true, glass: () => null, hideInPrepass: () => [], depthOut: () => finish.uniforms.uDof.value > 0 };
  composer.addPass(new PrepassRenderPass(scene, camera, prepassCtx));
  // Output, and the fade in the same pass: it scales the finished picture, colour and alpha
  // together (the canvas is premultiplied), so the engine fades into the camera picture. The
  // match to the camera picture happens there too (room.js), and the glow is added there: as a
  // pass of its own it was one more full-screen draw into a multisampled target every frame.
  const finish = new FinishPass();
  finish.uniforms.tGlow.value = bloomComposer.renderTarget2.texture;
  composer.addPass(finish);
  function resize() {
    const w = window.innerWidth, h = window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h; camera.updateProjectionMatrix();
    const pr = renderer.getPixelRatio();
    composer.setPixelRatio(pr); composer.setSize(w, h);
    bloomComposer.setPixelRatio(pr * 0.5); bloomComposer.setSize(w, h);
    finish.uniforms.tGlow.value = bloomComposer.renderTarget2.texture;
  }
  window.addEventListener('resize', resize);
  resize();

  // Room match (room.js): over the camera the metal engine is lit by what the camera sees.
  // Without a camera the studio settings stay.
  const STUDIO = { env: scene.environment, envI: scene.environmentIntensity, exposure: renderer.toneMappingExposure,
    key: [key.color.clone(), key.intensity, key.position.clone()], rim: [rimL.color.clone(), rimL.intensity, rimL.position.clone()], fill: fill.intensity };
  const probe = createRoomProbe(document.getElementById('cam'));
  const room = createRoomLight(renderer, scene, camera, key, rimL, document.getElementById('cam'));
  const keyWas = new THREE.Vector3();
  let matched = false, probeAt = -1e9, keyMoved = 0;
  // Where the subject is in the frame (0..1, y up) and how far its centre is from the lens.
  const focus = { x: 0.5, y: 0.5, dist: 3 };
  /** The engine's or the shown part's place in the frame and its distance: what the lens focuses on. */
  function setFocus(x, y, dist) { focus.x = x; focus.y = y; focus.dist = dist; }
  /** Reads the camera picture (three times a second at most) for the room light. Also called by the page while the metal is not drawn. */
  function feedRoom() {
    const now = performance.now();
    if (now - probeAt > 330) { probeAt = now; const s = probe.sample(); if (s) room.feed(s); }
  }
  function matchRoom(dt) {
    const now = performance.now();
    feedRoom();
    const want = room.ready;
    if (want !== matched) {
      matched = want;
      // Neutral keeps mid tones as they are, so a surface lit like a shirt comes out as
      // bright as a shirt; ACES would add a contrast the camera picture does not have.
      // Only parts drawn straight to the canvas (renderOver) read this setting, so they are
      // compiled again here, in the background, instead of at the first pick.
      renderer.toneMapping = want ? THREE.NeutralToneMapping : THREE.ACESFilmicToneMapping;
      renderer.compileAsync?.(scene, camera).catch(() => {});
      if (!want) {
        scene.environment = STUDIO.env; scene.environmentRotation.set(0, 0, 0);
        key.color.copy(STUDIO.key[0]); key.intensity = STUDIO.key[1]; key.position.copy(STUDIO.key[2]);
        rimL.color.copy(STUDIO.rim[0]); rimL.intensity = STUDIO.rim[1]; rimL.position.copy(STUDIO.rim[2]);
      }
      scene.environmentIntensity = want ? 1 : STUDIO.envI;
      fill.intensity = want ? 0 : STUDIO.fill; // the room's own light is in the map already
    }
    const metal = matched;
    if (matched) {
      room.apply(now);
      // The key follows the viewer, so its shadows move when the engine is turned.
      // (Every second frame of a turn: the shadow pass redraws every casting, and one frame of a
      // turn moves the light too little to see in the shadow.)
      if (keyWas.distanceToSquared(key.position) > 1e-6 && ++keyMoved % 2 === 0) { renderer.shadowMap.needsUpdate = true; keyWas.copy(key.position); }
    }
    renderer.toneMappingExposure = metal ? 1 : STUDIO.exposure;
    const u = finish.uniforms;
    u.uAces.value = metal ? 0 : 1;
    finish.soften = metal ? ROOM.SOFTEN_PX * renderer.getPixelRatio() : 0;
    if (metal) u.uBlack.value.setRGB(...room.black.map((v) => Math.min(0.1, v))); else u.uBlack.value.setRGB(0, 0, 0);
    u.uGrain.value = metal ? ROOM.GRAIN : 0;
    // Depth of field, metal over the camera only, and only when it would show: the subject is
    // taken as 0.4 m deep either side of its centre, and under a pixel of blur at its near and
    // far ends the pass (and the depth copy it needs) is skipped. In the see-through look the
    // depth buffer holds the glass, not what is seen through it, so there it stays off.
    const lines = renderer.domElement.height / 980;
    const ends = Math.max(Math.abs(1 / Math.max(0.15, focus.dist - 0.4) - 1 / focus.dist), Math.abs(1 / (focus.dist + 0.4) - 1 / focus.dist));
    const dofOn = metal && !prepassCtx.glass() && prepassCtx.usePrepass() && ROOM.DOF_K * ends >= 1;
    u.uDof.value = dofOn ? ROOM.DOF_K * lines : 0; u.uDofMax.value = ROOM.DOF_MAX * lines;
    u.uNearFar.value.set(camera.near, camera.far); u.uFocusUv.value.set(focus.x, focus.y); u.uFocusDist.value = focus.dist;
    u.uTime.value = (u.uTime.value + dt * 7.3) % 1;
  }

  /**
   * Marks the meshes the depth pass draws for the metal look: the large castings (see
   * PrepassRenderPass). Copies made of them later (the part view) carry the mark along.
   */
  function markOccluders(root) {
    root.traverse((o) => {
      if (!o.isMesh || Array.isArray(o.material) || o.material.transparent) return;
      const g = o.geometry, tris = (g.index ? g.index.count : g.attributes.position.count) / 3;
      if (tris >= 20000) o.layers.enable(OCCLUDER);
    });
  }

  // A frame in which nothing in the scene changed is not drawn again. The drawn scene is still
  // in the composer's buffer, so only the finish pass runs (grain and fade stay live). Drawing the unchanged metal engine 60 times a second took about 10 ms of GPU a frame.
  let stillKey = null, stillAge = 0;
  const STILL_MAX = 30;   // frames; a real draw at least this often, in case something is not in the key
  function sceneKey(appKey) {
    const c = camera.matrixWorld.elements, p = camera.projectionMatrix.elements, cv = renderer.domElement, k = key, r = rimL;
    return [appKey, cv.width, cv.height, c[0], c[1], c[2], c[4], c[5], c[6], c[8], c[9], c[10], c[12], c[13], c[14], p[0], p[5], p[8], p[9],
      scene.environment && scene.environment.uuid, scene.environmentIntensity, renderer.toneMapping,
      k.castShadow, k.intensity, k.color.r, k.color.g, k.color.b, k.position.x, k.position.y, k.position.z,
      r.intensity, r.color.r, r.color.g, r.color.b, r.position.x, r.position.y, r.position.z,
      fill.intensity, finish.uniforms.uDof.value > 0].join('|');   // (the inside, fire and heat lights follow values that are in the page's key)
  }
  function render(dt, hasGlow, appKey) {
    if (appKey !== undefined && !hasGlow && finish.renderToScreen) {
      matchRoom(dt);
      const now = sceneKey(appKey);
      if (now === stillKey && !renderer.shadowMap.needsUpdate && ++stillAge < STILL_MAX) {
        finish.uniforms.uGlow.value = 0;
        const rt = renderer.getRenderTarget();
        finish.render(renderer, composer.writeBuffer, composer.readBuffer, dt);
        renderer.setRenderTarget(rt);
        return;
      }
      stillKey = now; stillAge = 0;
      finish.uniforms.uGlow.value = 0;
      composer.render(dt);
      return;
    }
    stillKey = null;
    if (hasGlow) { bloomComposer.render(dt); finish.uniforms.tGlow.value = bloomComposer.renderTarget2.texture; }
    finish.uniforms.uGlow.value = hasGlow ? 1 : 0;
    matchRoom(dt);
    composer.render(dt);
  }
  /** keep 1 = normal picture, 0 = nothing; in between the whole composed picture fades. */
  function setFade(keep) {
    finish.uniforms.uKeep.value = keep;
  }
  /**
   * Draws the scene straight to the canvas on top of what is there, depth cleared, no shadow
   * refresh. Used for the picked part during the short engine fade, so the part stays
   * solid while the engine behind it fades. Tone mapping and sRGB happen in the material shaders
   * when drawing to the canvas, so it matches the composed look apart from bloom.
   */
  function renderOver() {
    const ac = renderer.autoClear, nu = renderer.shadowMap.needsUpdate;
    renderer.shadowMap.needsUpdate = false;
    renderer.autoClear = false;
    renderer.setRenderTarget(null);
    renderer.clearDepth();
    renderer.render(scene, camera);
    renderer.autoClear = ac; renderer.shadowMap.needsUpdate = nu;
  }

  return {
    renderer, scene, camera, fireLight, heatLights, innerLight,
    render, resize, setFade, feedRoom, renderOver, markOccluders, setFocus, glowCtx, prepassCtx,
  };
}
