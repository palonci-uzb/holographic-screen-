// Room match. Over the webcam the engine has to look as if it hangs in that room:
// lit by the room's light, exposed like the camera exposes, no sharper and no cleaner than
// the camera picture. Three pieces, all used by stage.js:
//   createRoomProbe  reads the live camera picture at 16x9 a few times a second
//   createRoomLight  an image-based light and a key light built from those readings, held
//                    still relative to the viewer, so turning the engine moves the light over it
//   FinishPass       the last pass: soften, tone map, the camera's black level, sensor grain
//                    and the fade. The camera picture itself is never touched.
import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

// How hard the light takes the room's colour (0 = white light, 1 = the picture's average hue).
// Below 1 because most of that hue is the wood of the walls, not the lamp.
const TINT = 0.45;
const KEY_GAIN = 1.5;     // key light against the brightest things the camera sees
const PANEL_GAIN = 3.2;   // a lamp is several times brighter than the white cloth it lights
const WALL_GAIN = 1.25;   // room walls as the metal reflects them
const WALL_SAT = 0.65;    // and how much of their colour: full wood orange turns aluminium to brass
const SOFTEN_PX = 0.85;   // blur radius in pixels: a 720p camera picture is softer than the render
const GRAIN = 0.014;      // sensor noise the camera picture has and a render does not
// Depth of field: a lens close to something this size cannot hold all of it sharp,
// and a close-up where everything is sharp from front to back is the plainest sign of a
// render. Blur radius in pixels (at 980 lines) = DOF_K * |1 / distance - 1 / focus distance|,
// distances in metres. 5 is a small sensor stopped down: at the usual size of the engine in
// the frame it comes to under a pixel and the pass is skipped; only close-ups go soft.
const DOF_K = 5;
const DOF_MAX = 6;        // largest blur radius, pixels at 980 lines

const lin = (v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
const luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

/**
 * Reads the camera picture small. sample() gives linear colours as the viewer sees them (the
 * picture is mirrored on screen, so left here is left on screen): whole frame, the four edge
 * bands, the bright level (90th percentile) and the black level (5th, in display values).
 */
export function createRoomProbe(video) {
  const W = 16, H = 9;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d', { willReadFrequently: true });
  return {
    sample() {
      if (!video || video.readyState < 2 || !video.videoWidth) return null;
      g.drawImage(video, 0, 0, W, H);
      const d = g.getImageData(0, 0, W, H).data;
      const acc = { all: [0, 0, 0, 0], left: [0, 0, 0, 0], right: [0, 0, 0, 0], top: [0, 0, 0, 0], bottom: [0, 0, 0, 0] };
      const px = [];
      const add = (a, c) => { a[0] += c[0]; a[1] += c[1]; a[2] += c[2]; a[3]++; };
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4, c = [lin(d[i] / 255), lin(d[i + 1] / 255), lin(d[i + 2] / 255)];
        const sx = W - 1 - x; // mirrored on screen
        add(acc.all, c);
        if (sx < W / 3) add(acc.left, c); else if (sx >= W * 2 / 3) add(acc.right, c);
        if (y < H / 3) add(acc.top, c); else if (y >= H * 2 / 3) add(acc.bottom, c);
        px.push([luma(c), d[i] / 255, d[i + 1] / 255, d[i + 2] / 255]);
      }
      const out = {};
      for (const k in acc) out[k] = acc[k].slice(0, 3).map((v) => v / acc[k][3]);
      px.sort((a, b) => a[0] - b[0]);
      out.bright = px[Math.floor(px.length * 0.9)][0];
      const n = Math.max(1, Math.floor(px.length * 0.05)), black = [0, 0, 0];
      for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) black[k] += px[i][k + 1] / n;
      out.black = black;
      return out;
    },
  };
}

/**
 * The room as a light. Everything is laid out in the viewer's frame (x right on screen, y up,
 * z toward the viewer) and follows the camera's turn, because turning the engine by hand is an
 * orbit of the camera: with lights fixed to the engine the highlights would be painted on.
 */
export function createRoomLight(renderer, scene, camera, key, rim, video) {
  const env = new THREE.Scene();
  // Walls: one flat colour each, taken from that side of the camera picture.
  const wallMats = Array.from({ length: 6 }, () => new THREE.MeshBasicMaterial({ side: THREE.BackSide }));
  env.add(new THREE.Mesh(new THREE.BoxGeometry(22, 12, 22), wallMats)); // +x, -x, +y, -y, +z, -z
  // Inside the flat walls, the camera picture itself, small and soft, wrapped round
  // the engine. Flat walls give metal a reflection with nothing in it, which is the look of a
  // render; a real room has lamps, a pale shirt, dark corners, and smooth metal shows them.
  // The picture is what the camera sees in front of the screen, so it is laid on the half
  // toward the viewer (left on screen stays left) and mirrored onto the half behind.
  const PW = 64, PH = 36;
  const pic = document.createElement('canvas'); pic.width = PW; pic.height = PH;
  const pg = pic.getContext('2d');
  const picTex = new THREE.CanvasTexture(pic);
  picTex.colorSpace = THREE.SRGBColorSpace; picTex.wrapS = THREE.MirroredRepeatWrapping; picTex.repeat.x = 2;
  const around = new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), new THREE.MeshBasicMaterial({ map: picTex, side: THREE.BackSide }));
  around.material.color.setScalar(WALL_GAIN);
  around.visible = false;
  env.add(around);
  const panel = (w, h, pos) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    m.position.set(...pos); m.lookAt(0, 0, 0); env.add(m);
    return m;
  };
  // What lights the face: a broad source in front and above. Metal shows what is around it,
  // so without broad sources it would only mirror dark walls and lose its shape.
  const keyPanel = panel(7, 5, [-3.2, 4.2, 6.5]);
  const fillPanel = panel(6, 4, [6.5, 1.6, 4.5]);
  const topPanel = panel(9, 1.6, [0, 5.6, -1.5]); // the ceiling lamps, a strip overhead
  const lowPanel = panel(10, 1.2, [0, -3.5, 6]);  // the lit shirt and desk, seen by undersides
  const pmrem = new THREE.PMREMGenerator(renderer);
  let target = null;

  const st = { ready: false, baked: null, bakedAt: -1e9, side: 0 };
  const cur = { all: [0.1, 0.1, 0.1], left: [0.1, 0.1, 0.1], right: [0.1, 0.1, 0.1], top: [0.1, 0.1, 0.1], bottom: [0.1, 0.1, 0.1], bright: 0.4, black: [0.03, 0.03, 0.03] };
  const tint = new THREE.Color(1, 1, 1), c = new THREE.Color();
  const q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3();
  const set = (mat, rgb, k) => mat.color.setRGB(rgb[0] * k, rgb[1] * k, rgb[2] * k);
  const wall = (mat, rgb) => { const l = luma(rgb); set(mat, rgb.map((x) => l + (x - l) * WALL_SAT), WALL_GAIN); };

  /**
   * Takes a reading; the first one lands at once, later ones ease in over a few seconds:
   * hands cross the picture all the time and the camera's auto exposure hunts, and neither
   * is a change of the room.
   */
  function feed(s) {
    const k = st.ready ? 0.1 : 1;
    for (const name of ['all', 'left', 'right', 'top', 'bottom', 'black']) for (let i = 0; i < 3; i++) cur[name][i] += (s[name][i] - cur[name][i]) * k;
    // Held inside a band: in a very dark frame the engine must still read, in a blown one not glare.
    cur.bright += (Math.max(0.28, Math.min(0.7, s.bright)) - cur.bright) * k;
    st.ready = true;
    // Light colour: the picture's average hue, part of the way from white.
    const l = Math.max(1e-4, luma(cur.all));
    tint.setRGB(1 + (cur.all[0] / l - 1) * TINT, 1 + (cur.all[1] / l - 1) * TINT, 1 + (cur.all[2] / l - 1) * TINT);
    // Which side of the room is brighter decides which side the key comes from.
    const L = luma(cur.left), R = luma(cur.right);
    st.side = Math.max(-1, Math.min(1, 2.5 * (R - L) / Math.max(1e-4, L + R)));
  }

  // Never straight on: a key from dead ahead flattens every form. Left when the room is even.
  const keySide = () => (st.side > 0 ? 1 : -1) * Math.max(0.35, Math.abs(st.side));

  function bake(now) {
    const b = cur.bright;
    wall(wallMats[0], cur.right); wall(wallMats[1], cur.left);
    wall(wallMats[2], cur.top); wall(wallMats[3], cur.bottom);
    wall(wallMats[4], cur.all); wall(wallMats[5], cur.all);
    const t = [tint.r, tint.g, tint.b];
    set(keyPanel.material, t, b * PANEL_GAIN); set(fillPanel.material, t, b * PANEL_GAIN * 0.3);
    set(topPanel.material, t, b * PANEL_GAIN * 0.8); set(lowPanel.material, t, b * PANEL_GAIN * 0.25);
    if (video && video.readyState >= 2 && video.videoWidth) {
      // mirrored like the picture on screen, and less saturated (see WALL_SAT)
      pg.filter = `saturate(${WALL_SAT})`;
      pg.setTransform(-1, 0, 0, 1, PW, 0); pg.drawImage(video, 0, 0, PW, PH); pg.setTransform(1, 0, 0, 1, 0, 0);
      picTex.needsUpdate = true; around.visible = true;
    }
    keyPanel.position.x = 3.2 * keySide(); keyPanel.lookAt(0, 0, 0);
    fillPanel.position.x = -6.5 * Math.sign(keyPanel.position.x); fillPanel.lookAt(0, 0, 0);
    const old = target;
    target = pmrem.fromScene(env, 0.03);
    old?.dispose();
    st.baked = { ...cur, all: [...cur.all], left: [...cur.left], right: [...cur.right], top: [...cur.top], bottom: [...cur.bottom], side: st.side };
    st.bakedAt = now; st.bakes = (st.bakes || 0) + 1; st.bakeMs = performance.now() - now;
  }

  // A new bake is a step in the reflections, so it only happens when the room really changed.
  function drifted() {
    const b = st.baked;
    if (!b) return true;
    const rel = (x, y) => Math.abs(x - y) / Math.max(0.02, y);
    let m = Math.max(rel(cur.bright, b.bright), Math.abs(st.side - b.side) * 0.2);
    for (const name of ['all', 'left', 'right', 'top', 'bottom']) m = Math.max(m, rel(luma(cur[name]), luma(b[name])));
    return m > 0.12;
  }

  return {
    feed,
    get ready() { return st.ready; },
    get black() { return cur.black; },
    get reading() { return { ...cur, side: st.side, tint: [tint.r, tint.g, tint.b], bakes: st.bakes, bakeMs: st.bakeMs }; },
    /** Per frame while the room light is in use: lights follow the viewer, the map is renewed when the room changed. */
    apply(now) {
      if (st.ready && drifted() && now - st.bakedAt > 3000) bake(now);
      if (target) scene.environment = target.texture;
      // three turns the lookup by the negated angles, so the negated angles of the inverse
      // camera rotation make the map's axes the viewer's axes.
      e.setFromQuaternion(q.copy(camera.quaternion).invert());
      scene.environmentRotation.set(-e.x, -e.y, -e.z);
      const side = keySide();
      key.position.copy(key.target.position).add(v.set(1.5 * side, 2.6, 3.0).applyQuaternion(camera.quaternion));
      // A white surface facing a light of intensity I shows I / pi: so the brightest things in
      // the room set the key, and the engine cannot outshine a white shirt.
      key.color.copy(tint); key.intensity = Math.PI * cur.bright * KEY_GAIN;
      // The rim becomes the room's own bounce from behind, on the darker side.
      rim.position.copy(key.target.position).add(v.set(-2.6 * Math.sign(side), 1.2, -2.6).applyQuaternion(camera.quaternion));
      c.setRGB(...cur.all); const l = Math.max(1e-4, luma(cur.all));
      rim.color.setRGB(c.r / l, c.g / l, c.b / l); rim.intensity = Math.PI * l * 1.6;
    },
  };
}

/**
 * Last pass of the chain. Without a camera it does what the stock output pass did (ACES, sRGB)
 * and nothing else. Over the camera it also softens, lifts black to the camera's black level and
 * adds grain, all scaled by coverage so the camera picture itself is never touched; then the fade.
 */
export class FinishPass extends Pass {
  constructor() {
    super();
    this.uniforms = {
      tDiffuse: { value: null }, tGlow: { value: null }, uGlow: { value: 0 }, toneMappingExposure: { value: 1 }, uAces: { value: 1 }, uPx: { value: new THREE.Vector2() },
      uBlack: { value: new THREE.Color(0, 0, 0) }, uGrain: { value: 0 }, uTime: { value: 0 }, uKeep: { value: 1 },
      tDepth: { value: null }, uNearFar: { value: new THREE.Vector2(0.1, 40) }, uFocusUv: { value: new THREE.Vector2(0.5, 0.5) }, uFocusDist: { value: 2 },
      uDof: { value: 0 }, uDofMax: { value: 0 }, uTexel: { value: new THREE.Vector2() },
    };
    this.soften = 0; // blur radius in pixels, 0 = off
    this.material = new THREE.RawShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: /* glsl */`precision highp float;
        uniform mat4 modelViewMatrix; uniform mat4 projectionMatrix;
        uniform sampler2D tDepth; uniform vec2 uNearFar; uniform vec2 uFocusUv; uniform float uFocusDist; uniform float uDof;
        attribute vec3 position; attribute vec2 uv; varying vec2 vUv; varying float vInvFocus;
        void main() {
          vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          // Autofocus, worked out here once per corner instead of per pixel: the lens focuses on
          // the surface it finds where the subject is in the frame (mean of five spots, so a
          // gap between two parts does not throw it), else on the subject's centre distance.
          vInvFocus = 1.0 / uFocusDist;
          if (uDof > 0.0) {
            float sum = 0.0, n = 0.0;
            for (int i = 0; i < 5; i++) {
              vec2 o = i == 0 ? vec2(0.0) : 0.025 * vec2(i < 3 ? 1.0 : -1.0, i == 1 || i == 3 ? 1.0 : -1.0);
              float d = texture2DLod(tDepth, uFocusUv + o, 0.0).x;
              if (d < 0.9999) { sum += (uNearFar.y - d * (uNearFar.y - uNearFar.x)) / (uNearFar.x * uNearFar.y); n += 1.0; }
            }
            if (n > 0.0) vInvFocus = sum / n;
          }
        }`,
      fragmentShader: /* glsl */`precision highp float;
        uniform sampler2D tDiffuse; uniform sampler2D tGlow; uniform float uGlow; uniform float uAces; uniform vec2 uPx; uniform vec3 uBlack;
        uniform float uGrain; uniform float uTime; uniform float uKeep;
        uniform sampler2D tDepth; uniform vec2 uNearFar; uniform float uDof; uniform float uDofMax; uniform vec2 uTexel;
        #include <tonemapping_pars_fragment>
        #include <colorspace_pars_fragment>
        varying vec2 vUv; varying float vInvFocus;
        // 1 / distance in metres from a depth buffer value, and the blur radius there in pixels
        float invZ(vec2 uv) { float d = texture2D(tDepth, uv).x; return (uNearFar.y - d * (uNearFar.y - uNearFar.x)) / (uNearFar.x * uNearFar.y); }
        float blurAt(float iz) { return min(uDofMax, uDof * abs(iz - vInvFocus)); }
        void main() {
          vec4 c = texture2D(tDiffuse, vUv);
          if (uDof > 0.0) {
            // Samples on a spiral out to the largest radius. One counts where its own blur
            // reaches this pixel; what lies behind this pixel may blur over it no further than
            // this pixel is blurred itself, so a sharp edge keeps a clean line against a soft
            // background. Colour is premultiplied, so the room behind blurs in by coverage.
            float iz = invZ(vUv), own = blurAt(iz), n = 1.0, radius = 0.12 * uDofMax, a = 0.0;
            vec4 sum = c;
            for (int i = 0; i < 12; i++) { // the radius grows so the samples cover the disc evenly
              vec2 at = vUv + vec2(cos(a), sin(a)) * uTexel * radius;
              float sz = invZ(at), reach = blurAt(sz);
              if (sz < iz) reach = min(reach, own * 2.0);
              sum += mix(sum / n, texture2D(tDiffuse, at), smoothstep(radius - 0.5, radius + 0.5, reach));
              n += 1.0; a += 2.39996323; radius += uDofMax * uDofMax / (24.0 * radius);
            }
            c = sum / n;
          } else if (uPx.x > 0.0) {
            // before tone mapping, so a bright highlight spreads the way it does in a lens
            c = 0.36 * c + 0.16 * (texture2D(tDiffuse, vUv + uPx) + texture2D(tDiffuse, vUv - uPx)
              + texture2D(tDiffuse, vUv + vec2(uPx.x, -uPx.y)) + texture2D(tDiffuse, vUv + vec2(-uPx.x, uPx.y)));
          }
          // hot exhaust glow (stage.js renders it apart), added as light before tone mapping
          if (uGlow > 0.0) c.rgb += uGlow * texture2D(tGlow, vUv).rgb;
          c.rgb = uAces > 0.5 ? ACESFilmicToneMapping(c.rgb) : NeutralToneMapping(c.rgb);
          c = sRGBTransferOETF(c);
          // colour is premultiplied: everything added is scaled by coverage
          c.rgb = c.rgb * (1.0 - uBlack) + uBlack * c.a;
          float n = fract(sin(dot(gl_FragCoord.xy + uTime * vec2(37.0, 91.0), vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
          c.rgb += n * uGrain * c.a;
          c *= uKeep;
          gl_FragColor = c;
        }`,
    });
    this.fsQuad = new FullScreenQuad(this.material);
  }
  render(renderer, writeBuffer, readBuffer) {
    const u = this.uniforms;
    u.tDiffuse.value = readBuffer.texture;
    u.toneMappingExposure.value = renderer.toneMappingExposure;
    u.uPx.value.set(this.soften / readBuffer.width, this.soften / readBuffer.height);
    u.uTexel.value.set(1 / readBuffer.width, 1 / readBuffer.height);
    u.tDepth.value = readBuffer.depthTexture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.fsQuad.render(renderer);
  }
  dispose() { this.material.dispose(); this.fsQuad.dispose(); }
}

export const ROOM = { SOFTEN_PX, GRAIN, DOF_K, DOF_MAX };
