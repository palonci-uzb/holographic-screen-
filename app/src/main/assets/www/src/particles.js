// The points look: the engine drawn as points, never as metal. Every mesh carries points
// sampled on its surface and, more densely, along its edges (psample.js). All points are merged
// into one GPU-batched Points object driven by a per-mesh world-matrix palette texture (1 draw
// call instead of about 500), so teardown, running kinematics and camera motion cost little.
// The meshes themselves only write depth, so hidden surfaces go dark and the engine reads solid.
//
// All motion is in the vertex shader, and it is stateless: a point's place is a pure function
// of a few numbers and of the point's own seeds. Every place is a place in the world (metres),
// so every flight is a path through space. The same points are drawn in every state; none is
// made, removed or faded out to hide it.
//   uG      0 = the free cloud, 1 = the engine. The cloud is one soft shapeless body of fog
//           hanging where the engine will form.
//   uShapeK 0 = the free cloud, 1 = the gyroid that stands between cloud and engine (shapes.js).
//   uPour   0 = the engine, 1 = one picked part: every point is given a second address, an
//           exact sampled place on the part where it is shown, and flies there. Backward it is
//           the return.
// Every flight is nearly a straight line with a slight bow, each point with its own delay, so
// nothing moves as one block; a moving point is drawn stretched along its movement over a short
// shutter time (the streaks). Where the cloud hangs and the hands: field.js.
import * as THREE from 'three';
import { analyse, sampleInto, rng } from './psample.js';
import { createField } from './field.js';
import { shapePoints } from './shapes.js';

// ---- the constants worth changing ----
export const PARTICLE_COLOR = 0xdce8ff;   // pale cool white: the one colour of the whole look
// The shape between cloud and engine (shapes.js): its width on screen as a share of the frame
// height at the default engine size (about the engine's own width), and the camera distance that
// size belongs to.
const SHAPE_WIDTH = 0.36;
const SHAPE_REF_DIST = 5.45;
const HIDDEN = 0.05;                      // brightness left to a point covered by a nearer surface
const BASE_SHELL = 200000;                // baseline shell points (1x density)
const BASE_INNER = 80000;                 // baseline inner moving-part points (1x density)
const BASE_TOTAL = BASE_SHELL + BASE_INNER;
const POINTS = 1120000;                   // 4x the baseline density: holds 60 fps at 1700x980 without blotting
const PART_POINTS = 130000;               // the point count a picked part's look was tuned at (see syncDensityUniforms)
const EDGE_SHARE = 0.62;                  // share of the points that sit on edges and creases
const LAYER = 2;                          // the points' render layer; meshes stay on 0
const STATIC_DEPTH_LAYER = 4;             // static castings cached during running depth passes
const KIN_DEPTH_LAYER = 5;                // moving kinematic meshes drawn on top of cached static depth
const TEX_COLS = 8;                       // 4 vec4 world matrix + 3 vec4 normal matrix/lit/hidden + 1 pad

const VERT = /* glsl */`
uniform float uTime, uPxPerM, uPr, uOcc, uGain, uSizeScale, uPartGain, uPartSize, uStaged, uOccPart, uMeshCount, uHasDrag, uAnyLit, uLookMix, uSoftRelease, uShapeSoft;
uniform vec2 uG, uPour, uShapeK, uNearFar, uRes;
uniform mat4 uShapeM;           // the shape's frame: the camera it was stood in front of
uniform vec3 uShapeC;           // the point it turns about (the orbit centre when it formed)
uniform vec2 uShapeP;           // metres per unit of the shape (its entry width), distance of that point from the eye it was built for
uniform float uShapeOcc;
uniform float uShapeHidden;     // brightness left to a point covered by a nearer part of the shape
uniform vec4 uCloud;
uniform vec3 uCloudScale;
uniform vec3 uHand[2], uDrag[2];
uniform mat4 uPartM;
uniform sampler2D uDepth;
uniform sampler2D uMeshTex;
attribute vec4 aSeed;
attribute float aKind, aRole, aMesh;
attribute vec3 aPart, aPartN;
attribute vec4 aShape;
attribute vec3 aShapeN;
varying vec3 vShape;
varying float vA;
varying float vSoft;

const float TAU = 6.2831853;
const float SHUTTER = ${(1 / 28).toFixed(5)};   // streak length: how far a point moves in this time
const float SPREAD = 1.25;     // how far apart in time the points start (in units of the whole move)
const float PSPREAD = 0.5;
const float BOW = 0.07;        // how far a flight bows out sideways at its middle, as a share of its length
const float OCC_BIAS = 0.009;  // metres a point may sit behind the nearest surface and still count as on it
const float CLOUD_A = 0.17;    // brightness of a point of the free cloud
const float FLIGHT_DIM = 0.14; // dimmer in mid-flight so 1.12M converging points stay airy instead of flashing hot white

float h1, h2;                  // two more random numbers per point, made from its seeds in main()
float flight;                  // how much a point is mid flight to or from a picked part
float shapeK;                  // how much the point is a point of the shape (before it is one of the engine)

// The point's place on the shape (shapes.js): a rigid object standing in the world, seen with
// the camera's own perspective like the engine.
vec3 shapePlace() { return uShapeC + mat3(uShapeM) * (aShape.xyz * uShapeP.x); }

// A settled point of a surface, of the engine and of the shape before it alike: how bright
// and how large. kind: 1 for a point of an edge. r: the point's own random number. halo: 1 for one
// of the few large soft points. fc: how squarely its surface faces the eye (1 face on, 0 edge on,
// below 0 turned away).
float formedLook(float kind, float r, float halo, float fc) {
  float r2 = r * r;
  float a = mix(0.2, 0.85, kind) * (0.35 + 1.9 * r2 * r2) * mix(1.0, 0.14, halo);
  // Surfaces seen edge-on are brighter (the outline of a form), surfaces facing away fainter.
  float away = 1.0 - abs(fc);
  return a * (0.7 + 1.7 * away * away) * mix(1.0, 0.35, smoothstep(0.05, -0.3, fc) * (1.0 - 0.6 * kind));
}
float formedPx(float kind, float halo, float szScale, float w) {
  // On the engine a few points stay large and soft: a faint halo along its edges, which is all
  // the glow there is. At higher point counts uSizeScale shrinks dots so fine detail sharpens.
  float minSz = max(1.05 * uPr, 1.7 * szScale * uPr);
  float maxSz = 5.0 * szScale * uPr;
  return clamp((kind > 0.5 ? 0.0032 : 0.0036) * szScale * uPxPerM / w, minSz, maxSz) * (1.0 + 2.6 * halo);
}

// A point's place in a soft shapeless cloud of radii s, about its centre. Anisotropic s lets the
// haze spread loosely across the chest while staying low enough to keep the face free.
vec3 fog(vec3 s, float t) {
  vec3 c = vec3(aSeed.x + h1 + h2, aSeed.y + fract(h1 * 7.3) + fract(h2 * 5.1), aSeed.w + fract(h1 * 13.7) + fract(h2 * 11.3)) * 2.0 - 3.0;
  // The broad bend has no time in it. With time it carried the whole cloud up to 0.6 of its
  // radius off centre and back, which read as a patch that wanders. Without a phase it is odd
  // in c, so it leaves the centre where it is.
  c += 0.7 * sin(c.yzx * 0.6);
  // What moves is fine grained: neighbours go different ways, the cloud as a whole stays put.
  c += 0.22 * sin(c.zxy * 2.2 + vec3(1.3, 3.9, 0.4) - t * vec3(0.31, 0.26, -0.35));
  return c * s;
}

// The point's place in the world for one moment (one set of the moving numbers). kk: how much
// it is a settled point of a surface; sp: how much that surface is the picked part.
vec3 place(float g, float pour, float lg, float t, vec3 homeW, out float kk, out float sp) {
  // Cloud to engine. With the build order on, the engine fills in from the inside out: the
  // point's stage (crank 0 .. covers and accessories 5) sets when it starts, and its own delay
  // spreads it inside the stage. During the dust ending (uSoftRelease) every point lets go
  // together with only a small spread (0.18), so the whole engine dissolves in one soft movement.
  float u = uSoftRelease > 0.5
    ? g * 1.18 - aSeed.w * 0.18
    : uStaged > 0.5 ? (g - floor(aKind * 0.5) * 0.108 - aSeed.w * 0.16) / 0.3 : g * (1.0 + SPREAD) - aSeed.w * SPREAD;
  float k = clamp(u, 0.0, 1.0);
  k = k * k * (3.0 - 2.0 * k);
  kk = clamp(k, 0.0, 1.0);
  sp = 0.0; flight = 0.0;
  // Cloud to shape, each point with its own delay like the gather below.
  // Shape to dust is the ending's kind of move: every point lets go together.
  float lk = clamp(uShapeSoft > 0.5 ? lg * 1.18 - h2 * 0.18 : lg * (1.0 + SPREAD) - h2 * SPREAD, 0.0, 1.0);
  lk = lk * lk * (3.0 - 2.0 * lk);
  shapeK = lk;
  vec3 P = homeW;
  // (A point that has arrived needs none of the cloud's arithmetic.)
  if (k < 1.0) {
    vec3 C = vec3(0.0);
    if (lk < 1.0) {
      C = uCloud.xyz + fog(uCloudScale, t);
      // a moving hand pushes the fog near it along; the push springs back (field.js). Only near it
      // (about a hand's width): a wider reach carried the whole cloud along with the hand.
      if (uHasDrag > 0.5) {
        for (int i = 0; i < 2; i++) { vec3 o = C - uHand[i]; C += uDrag[i] * exp(-dot(o, o) / 0.14); }
      }
    }
    // The shape takes the cloud's place as where the engine's points come from.
    if (lk > 0.0) {
      vec3 T = shapePlace();
      vec3 d = C - T;
      C = lk < 1.0 ? T + d * (1.0 - lk) + cross(d, normalize(vec3(h1 - 0.5, h2 - 0.5, 0.6))) * BOW * 4.0 * lk * (1.0 - lk) : T;
    }
    if (k == 0.0) {
      P = C;
    } else {
      vec3 side = normalize(vec3(h2 - 0.5, h1 - 0.5, 0.6));   // the way this point's flights bow
      vec3 d = C - homeW;
      P = homeW + d * (1.0 - k) + cross(d, side) * BOW * 4.0 * kk * (1.0 - kk);
    }
  }
  float pu = clamp(pour * (1.0 + PSPREAD) - aSeed.x * PSPREAD, 0.0, 1.0);
  if (pu > 0.0) {
    float s = pu * pu * (3.0 - 2.0 * pu);
    float mid = 4.0 * s * (1.0 - s);
    vec3 T = (uPartM * vec4(aPart, 1.0)).xyz;
    vec3 side = normalize(vec3(h2 - 0.5, h1 - 0.5, 0.6));
    vec3 d = T - P;
    P += d * s + cross(d, side) * BOW * mid;
    flight = mid;
    sp = s; kk = mix(kk, 1.0, s) * (1.0 - 0.8 * mid);
  }
  return P;
}

void main() {
  h1 = fract(aSeed.x * 37.7 + aSeed.y * 91.3 + aSeed.w * 17.1);
  h2 = fract(aSeed.z * 53.3 + aSeed.x * 71.9 + aSeed.y * 13.7);
  float mv_v = (aMesh + 0.5) / uMeshCount;
  // Pure free cloud does not reference homeW (k == 0 cancels homeW), so skip 4 matrix fetches.
  vec3 homeW = vec3(0.0);
  if (uG.x != 0.0 || uG.y != 0.0 || uPour.x != 0.0 || uPour.y != 0.0) {
    vec4 mc0 = texture2D(uMeshTex, vec2(0.0625, mv_v));
    vec4 mc1 = texture2D(uMeshTex, vec2(0.1875, mv_v));
    vec4 mc2 = texture2D(uMeshTex, vec2(0.3125, mv_v));
    vec4 mc3 = texture2D(uMeshTex, vec2(0.4375, mv_v));
    homeW = (mat4(mc0, mc1, mc2, mc3) * vec4(position, 1.0)).xyz;
  }
  float kk, sp, k0, s0;
  vec3 P = place(uG.x, uPour.x, uShapeK.x, uTime, homeW, kk, sp);
  float flightNow = flight, shapeNow = shapeK;
  vec4 mv = viewMatrix * vec4(P, 1.0);
  vec4 clip = projectionMatrix * mv;
  // A point behind the camera has no place on screen; clip before any remaining work.
  if (clip.w < 0.2) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    vA = 0.0; vShape = vec3(1.0, 0.0, 0.0); vSoft = 0.0;
    return;
  }
  float w = clip.w;
  vec2 p = clip.xy / w;
  // Movement over the shutter time, in pixels: the point is drawn as a streak along it. Worked
  // out a second time only while something is on the move.
  vec2 vel = vec2(0.0);
  if (uG.x != uG.y || uPour.x != uPour.y || uShapeK.x != uShapeK.y) {
    vec4 c0 = projectionMatrix * (viewMatrix * vec4(place(uG.y, uPour.y, uShapeK.y, uTime - SHUTTER, homeW, k0, s0), 1.0));
    vel = (p - c0.xy / max(c0.w, 0.05)) * 0.5 * uRes;
  }
  float len = min(length(vel), 46.0 * uPr);
  // Shape to dust: every point moves at once (no delays to spread them), and a million long
  // streaks at a time cost a third of the frame rate. It is a soft drift, so short streaks suit it.
  if (uShapeSoft > 0.5) len *= 0.3;
  vec2 dir = len > 0.5 ? normalize(vel) : vec2(1.0, 0.0);
  if (len <= 0.5) len = 0.0;

  float r = h1;
  float litVal = 0.0;
  float hiddenVal = ${HIDDEN.toFixed(4)};
  float formedA = 0.0;
  float halo = 0.0;
  float kind = 0.0;
  // In pure cloud (kk == 0) formedA, normalMatrix and occlusion are unused, so skip them.
  if (kk > 0.0 || uAnyLit > 0.5) {
    vec4 nm0 = texture2D(uMeshTex, vec2(0.5625, mv_v));
    vec4 nm1 = texture2D(uMeshTex, vec2(0.6875, mv_v));
    vec4 nm2 = texture2D(uMeshTex, vec2(0.8125, mv_v));
    litVal = nm0.w;
    hiddenVal = nm1.w;
    if (kk > 0.0) {
      halo = step(0.95, aSeed.z);
      kind = mix(mod(aKind, 2.0), aRole - 1.0, sp);   // 1 = an edge point, of the engine or of the part
      // An edge folded flat on itself has no bisector: its normal is zero, and normalising that
      // gives a point that is not a number and draws as a white bar.
      vec3 n = mat3(viewMatrix) * (mat3(nm0.xyz, nm1.xyz, nm2.xyz) * normal);
      if (sp > 0.0) n = mix(n, mat3(viewMatrix) * (mat3(uPartM) * aPartN), sp);
      n = dot(n, n) > 1e-8 ? normalize(n) : vec3(0.0, 0.0, 1.0);
      formedA = formedLook(kind, r, halo, dot(n, normalize(-mv.xyz)));
    }
  }
  float pSize = mix(1.0, uPartSize, sp);
  float szScale = uSizeScale * pSize;
  float formedSize = kk > 0.0 ? formedPx(kind, halo, szScale, w) * (1.0 + 0.35 * litVal) : 0.0;
  float cloudSize = (1.95 + 1.1 * aSeed.z * aSeed.z) * uPr * mix(1.0, uSizeScale, 0.65);
  // The shape: its points are the engine's settled points, through the same two functions, so it
  // is the same grain in the same colour, lit by its own surface direction as the engine is.
  float shapeA = 0.0, shapeHalo = 0.0;
  if (shapeNow > 0.0 && kk < 1.0) {
    // (code + 4 is a point that waits on the shape unlit: see shapes.js.)
    float dark = step(3.5, aShape.w);
    float edge = aShape.w - 4.0 * dark;
    shapeHalo = step(0.95, aSeed.z);
    // (The gyroid is a sheet, lit alike from both sides.)
    float fc = abs(dot(normalize(mat3(viewMatrix) * (mat3(uShapeM) * aShapeN)), normalize(-mv.xyz)));
    shapeA = formedLook(edge, r, shapeHalo, fc) * (1.0 - dark);
    float shapeSize = formedPx(edge, shapeHalo, uSizeScale, w);
    cloudSize = mix(cloudSize, shapeSize, shapeNow);
    shapeHalo *= shapeNow;
  }
  float size = mix(cloudSize, formedSize, kk);
  float soft = max(halo * kk, shapeHalo * (1.0 - kk));
  len *= 1.0 - soft;   // the large soft points do not streak: a wide disc smeared along its path is a white bar

  // Brightness: most points faint, a few bright, so it sparkles instead of filling in.
  float tw = 0.84 + 0.16 * sin(uTime * (0.8 + 2.6 * r) + r * 40.0);
  // (All cloud points are nearly alike: at this strength a faint one would round to nothing.)
  float cloudA = 0.0;
  if (kk < 1.0) {
    float r2 = r * r;
    float r4 = r2 * r2;
    cloudA = (0.6 + 0.8 * r2 + 3.0 * r4 * r4) * CLOUD_A;
    cloudA = mix(cloudA, shapeA, shapeNow);
  }
  float softDim = uSoftRelease > 0.5 ? mix(1.0, 0.22, 4.0 * kk * (1.0 - kk)) : 1.0;
  float a = mix(cloudA, formedA, kk) * tw * uGain * mix(1.0, uPartGain, sp) * (1.0 + 1.5 * litVal) * mix(1.0, FLIGHT_DIM, flightNow) * softDim;
  // Hidden behind a nearer surface (of the engine, or of the shown part) once it has settled: nearly dark.
  float occ = uOcc * smoothstep(uSoftRelease > 0.5 ? 0.35 : 0.75, 1.0, kk) * mix(1.0, uOccPart, sp);
  if (occ > 0.0) {
    float zn = texture2D(uDepth, p * 0.5 + 0.5).x * 2.0 - 1.0;
    float scene = 2.0 * uNearFar.x * uNearFar.y / (uNearFar.y + uNearFar.x - zn * (uNearFar.y - uNearFar.x));
    a *= mix(1.0, mix(1.0, hiddenVal, smoothstep(OCC_BIAS, OCC_BIAS * 3.0, clip.w - scene)), occ);
  }
  // What a nearer part of the shape covers is dark, or faint where the shape is to be seen
  // through (its own depth picture): this is what makes it a solid thing and not layers of fog.
  float locc = uShapeOcc * smoothstep(0.45, 0.9, shapeNow) * step(kk, 0.0);
  if (locc > 0.0) {
    float zn = texture2D(uDepth, p * 0.5 + 0.5).x * 2.0 - 1.0;
    float scene = 2.0 * uNearFar.x * uNearFar.y / (uNearFar.y + uNearFar.x - zn * (uNearFar.y - uNearFar.x));
    float bias = 0.0017 * uShapeP.y;
    a *= 1.0 - locc * (1.0 - uShapeHidden) * smoothstep(bias, bias * 3.0, clip.w - scene);
  }
  // A streak spreads the point's light along its length, and is dimmed nearly in full for it:
  // every flight here starts or ends in a small crowded place.
  if (len > 0.0) a *= pow(size / (size + len), 0.92);
  // Look change (points to metal and back): the points fade out as the metal comes in.
  if (uLookMix > 0.001) a *= 1.0 - smoothstep(0.0, 0.68, uLookMix);
  // Cull completely dark points before rasterization to avoid empty overdraw.
  if (a <= 0.0002) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    vA = 0.0; vShape = vec3(1.0, 0.0, 0.0); vSoft = 0.0;
    return;
  }
  vec2 mid = p - dir * len / uRes;   // the sprite is centred between where the point was and is
  gl_Position = vec4(mid, 0.0, 1.0);
  gl_PointSize = size + len;
  vShape = vec3(dir, len / (size + len));
  vA = a;
  vSoft = soft;
}`;

const FRAG = /* glsl */`
uniform vec3 uColor;
uniform float uAlphaK;
varying vec3 vShape;
varying float vA;
varying float vSoft;
void main() {
  vec2 q = (gl_PointCoord - 0.5) * 2.0;   // -1..1 over the sprite
  float h = vShape.z;                     // half the streak, in sprite units
  float d;
  float tail = 1.0;
  if (h > 0.0) {
    q.y = -q.y;                           // y up like the screen
    float along = clamp(dot(q, vShape.xy), -h, h);
    d = length(q - vShape.xy * along) / max(1.0 - h, 1e-3);
    // Brightest at the head of a streak, fading down its tail.
    tail = mix(0.2, 1.0, (along + h) / (2.0 * h));
  } else {
    float d2 = dot(q, q);
    if (d2 >= 1.0) discard;               // corners add vec4(0.0) under additive blending
    d = sqrt(d2);
  }
  if (d >= 1.0) discard;
  float a = 1.0 - d;
  // An out of focus point is a flat disc with a soft rim; a sharp one peaks in the middle.
  a = vSoft > 0.0 ? mix(pow(a, 0.8), smoothstep(0.0, 0.4, a), vSoft) : pow(a, 0.8);
  a *= tail * vA;
  // Colour is added to the camera picture; the alpha takes a little of the picture away
  // behind dense points, which is what keeps the engine readable against a bright wall.
  gl_FragColor = vec4(uColor * a, a * uAlphaK);
}`;

export function createParticles(R, stage, picker) {
  const { renderer, scene, camera } = stage;
  const res = new THREE.Vector2(1, 1);
  const depthRT = new THREE.WebGLRenderTarget(1, 1, { depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType), minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
  // Cached depth of static castings when the engine is assembled and running, avoiding ~1.84M static tris per frame.
  const staticDepthRT = new THREE.WebGLRenderTarget(1, 1, { depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType), minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
  const depthMat = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
  // Full-screen triangle that copies staticDepthRT.depthTexture into depthRT's depth buffer on the GPU.
  const copyDepthMat = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: { uSrc: { value: staticDepthRT.depthTexture } },
    vertexShader: `in vec3 position; out vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: `precision highp float; uniform sampler2D uSrc; in vec2 vUv; out vec4 outColor; void main() { gl_FragDepth = texture(uSrc, vUv).r; outColor = vec4(0.0); }`,
    // WebGL disables depth writes when depthTest is false, so use AlwaysDepth to copy gl_FragDepth.
    depthTest: true, depthFunc: THREE.AlwaysDepth, depthWrite: true, colorWrite: false,
  });
  const copyDepthGeo = new THREE.BufferGeometry();
  copyDepthGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const copyDepthMesh = new THREE.Mesh(copyDepthGeo, copyDepthMat);
  copyDepthMesh.frustumCulled = false;
  const copyDepthScene = new THREE.Scene();
  copyDepthScene.add(copyDepthMesh);
  const copyDepthCam = new THREE.Camera();

  const field = createField(R, camera);

  const m4 = new THREE.Matrix4(), n3 = new THREE.Matrix3(), v = new THREE.Vector3();
  /** Splits a budget over meshes by surface area and by edge length: [{ mesh, a, nS, nE }]. */
  function share(meshes, count, rand) {
    const rootScale = R.root.scale.x;
    const rows = meshes.map((mesh) => {
      const a = analyse(mesh.geometry);
      mesh.updateWorldMatrix(true, false);
      const s = Math.cbrt(Math.abs(mesh.matrixWorld.determinant())) / rootScale, k = mesh.isInstancedMesh ? mesh.count : 1;
      return { mesh, a, area: a.area * k * s * s, edge: a.edgeLen * k * s };
    });
    const A = rows.reduce((t, r) => t + r.area, 0) || 1, E = rows.reduce((t, r) => t + r.edge, 0) || 1;
    for (const r of rows) {
      // the fraction decides by chance, so the many small parts get their fair share of few points
      r.nS = r.a.area > 0 ? Math.floor(count * (1 - EDGE_SHARE) * r.area / A + rand()) : 0;
      r.nE = r.a.edgeLen > 0 ? Math.floor(count * EDGE_SHARE * r.edge / E + rand()) : 0;
    }
    return rows;
  }
  /** Samples one row's points in its mesh's own frame (instances baked in) into P, N, kind at point number at. */
  function sampleRow(r, rand, P, Nf, kind, at) {
    const n = r.nS + r.nE;
    sampleInto(r.a, r.nS, r.nE, rand, P, Nf, kind, at);
    if (r.mesh.isInstancedMesh) {
      for (let i = at; i < at + n; i++) {
        r.mesh.getMatrixAt(Math.floor(rand() * r.mesh.count), m4);
        v.fromArray(P, i * 3).applyMatrix4(m4).toArray(P, i * 3);
        v.fromArray(Nf, i * 3).applyMatrix3(n3.setFromMatrix4(m4)).normalize().toArray(Nf, i * 3);
      }
    }
    return at + n;
  }

  // The engine: every mesh except the stand, the combustion flashes and the cast-mark decals.
  const skip = new Set();
  R.stand.traverse((o) => skip.add(o));
  for (const n in R.flash) skip.add(R.flash[n]);
  // What is inside, and the order the engine builds in: crank, then pistons and rods, then
  // cam and valve train; then block, heads, and everything that closes round them.
  const inside = new Set(), stageOf = new Map();
  const mark = (o, stageNo, isInside = true) => { if (o) o.traverse((m) => { if (isInside) inside.add(m); stageOf.set(m, stageNo); }); };
  [R.crank, R.crankSprocket].forEach((o) => mark(o, 0));
  for (const c of R.cyls) [R.cylCarriers[c.n], R.pistons[c.n], R.rods[c.n], R.rodCaps[c.n]].forEach((o) => mark(o, 1));
  [R.cam, R.camSprocket, R.oilPump, R.root.getObjectByName('timing_set'), R.chain && R.chain.plates, R.chain && R.chain.pins].forEach((o) => mark(o, 2));
  for (const vv of R.valves) [vv.valve, vv.spring, vv.lifter, vv.pushrod, vv.rocker].forEach((o) => mark(o, 2));
  for (const tag of ['L', 'R']) [R['lifters' + tag], R['pushrods' + tag], R['rockers' + tag], R.valveSets[tag].springs, R.valveSets[tag].valves].forEach((o) => mark(o, 2));
  // The crank's own stage wins over anything marked again as part of a larger group above.
  [R.crank, R.crankSprocket].forEach((o) => mark(o, 0));
  mark(R.root.getObjectByName('block'), 3, false);
  R.mainCaps.forEach(({ cap, bolts }) => { mark(cap, 3, false); mark(bolts, 3, false); });
  for (const tag of ['L', 'R']) mark(R.heads[tag], 4, false);

  // Meshes moved by applyKinematics() when running (used for both depth caching and partial matrix updates).
  const kinSet = new Set();
  const markKin = (o) => { if (o) o.traverse((m) => { if (m.isMesh) kinSet.add(m); }); };
  [R.crank, R.flexplate, R.crankSprocket, R.balancer, R.cam, R.camSprocket,
    R.chain && R.chain.plates, R.chain && R.chain.pins, R.throttleBlade].forEach(markKin);
  for (const c of R.cyls) [R.pistons[c.n], R.rods[c.n], R.rodCaps[c.n]].forEach(markKin);
  for (const vv of R.valves) [vv.lifter, vv.pushrod, vv.rocker, vv.valve, vv.spring].forEach(markKin);
  for (const p of R.belt.pulleys) markKin(p.obj);

  const shell = [], inner = [];
  R.root.updateMatrixWorld(true);
  R.root.traverse((o) => {
    if (!o.isMesh || skip.has(o)) return;
    o.layers.enable(kinSet.has(o) ? KIN_DEPTH_LAYER : STATIC_DEPTH_LAYER);
    if (!(o.material.userData && o.material.userData.decal)) (inside.has(o) ? inner : shell).push(o);
  });

  const unitOf = new Map();
  for (const u of picker.units) for (const mesh of u.meshes) unitOf.set(mesh, u);

  const byStage = [[], [], [], [], [], []];
  for (const mesh of [...shell, ...inner]) byStage[stageOf.get(mesh) ?? 5].push(mesh);

  let total = 0;
  let allPart = null, allPartN = null, allRole = null;
  let records = [], kinRecords = [], unitRecords = new Map();
  let mergedGeo = null, meshTex = null, meshData = null, meshCount = 1;

  function writeMeshMatrices(list) {
    for (let i = 0; i < list.length; i++) {
      const rec = list[i];
      const base = rec.idx * (TEX_COLS * 4);
      const e = rec.mesh.matrixWorld.elements;
      for (let j = 0; j < 16; j++) meshData[base + j] = e[j];
      const ne = n3.getNormalMatrix(rec.mesh.matrixWorld).elements;
      meshData[base + 16] = ne[0]; meshData[base + 17] = ne[1]; meshData[base + 18] = ne[2];
      meshData[base + 20] = ne[3]; meshData[base + 21] = ne[4]; meshData[base + 22] = ne[5];
      meshData[base + 24] = ne[6]; meshData[base + 25] = ne[7]; meshData[base + 26] = ne[8];
    }
  }

  // Uniform objects for the single batched particle material.
  const colour = { value: new THREE.Color(PARTICLE_COLOR) };
  const engineU = { uG: { value: new THREE.Vector2(0, 0) }, uGain: { value: 1 } };
  const shared = {
    uTime: { value: 0 }, uPxPerM: { value: 1 }, uPr: { value: 1 }, uRes: { value: res },
    uNearFar: { value: new THREE.Vector2(camera.near, camera.far) }, uDepth: { value: depthRT.depthTexture },
    uMeshTex: { value: null }, uMeshCount: { value: 1 }, uAnyLit: { value: 0 }, uLookMix: { value: 0 }, uSoftRelease: { value: 0 },
    uSizeScale: { value: 1 }, uPartGain: { value: 1 }, uPartSize: { value: 1 },
    uAlphaK: { value: 0.55 }, uStaged: { value: 1 }, uOccPart: { value: 0 }, uOcc: { value: 1 },
    uPour: { value: new THREE.Vector2(0, 0) }, uPartM: { value: new THREE.Matrix4() },
    uColor: colour,
    uShapeK: { value: new THREE.Vector2(0, 0) }, uShapeM: { value: new THREE.Matrix4() }, uShapeOcc: { value: 0 },
    uShapeC: { value: new THREE.Vector3() }, uShapeSoft: { value: 0 },
    uShapeHidden: { value: 0 },
    uShapeP: { value: new THREE.Vector2(1e-4, SHAPE_REF_DIST) },
    ...engineU,
    ...field.uniforms,
  };
  const mergedMat = new THREE.ShaderMaterial({
    uniforms: shared,
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true, depthTest: false, depthWrite: false,
    // straight addition, colour and alpha alike (the canvas is premultiplied)
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
  });

  // The shape's solid, drawn into the depth picture only (never seen), placed by the same
  // arithmetic as its points.
  const shapeSolid = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.ShaderMaterial({
    uniforms: { uShapeM: shared.uShapeM, uShapeP: shared.uShapeP, uShapeC: shared.uShapeC },
    vertexShader: `uniform mat4 uShapeM; uniform vec2 uShapeP; uniform vec3 uShapeC;
      void main() { gl_Position = projectionMatrix * viewMatrix * vec4(uShapeC + mat3(uShapeM) * (position * uShapeP.x), 1.0); }`,
    fragmentShader: 'void main() { gl_FragColor = vec4(0.0); }',
    colorWrite: false, side: THREE.DoubleSide,
  }));
  shapeSolid.frustumCulled = false;
  const shapeScene = new THREE.Scene();
  shapeScene.add(shapeSolid);
  /**
   * Stands the shape in front of the camera as it is now, turning about the orbit centre, seen
   * from its entry view. Called while it forms. Its size on screen follows the engine's (dist is
   * the camera's distance to the orbit centre).
   */
  function placeShape(dist) {
    camera.updateMatrixWorld();
    shared.uShapeM.value.copy(camera.matrixWorld);
    camera.getWorldDirection(shapeAxis);
    shared.uShapeC.value.copy(camera.position).addScaledVector(shapeAxis, dist);
    const k = Math.min(1.5, Math.max(0.6, SHAPE_REF_DIST / dist));
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / camera.zoom;
    shared.uShapeP.value.set(SHAPE_WIDTH * 2 * tanHalf * k * dist, dist);
    shapeSig++;
  }
  // The shape's points are made with the engine's (buildBuffers) and kept: made on demand, the
  // first fist stood still for a quarter of a second.
  let shapes = [], shapeNo = 0;
  function setShape(i) {
    shapeNo = i;
    if (!shapes[i]) {
      const sh = shapePoints(i, total);
      const solid = new THREE.BufferGeometry();
      solid.setAttribute('position', new THREE.BufferAttribute(sh.mesh, 3));
      shapes[i] = { at: new THREE.BufferAttribute(sh.at, 4), normal: new THREE.BufferAttribute(sh.normal, 3, true), solid, hidden: sh.hidden };
    }
    const sh = shapes[i];
    mergedGeo.setAttribute('aShape', sh.at);
    mergedGeo.setAttribute('aShapeN', sh.normal);
    shapeSolid.geometry = sh.solid;
    shared.uShapeHidden.value = sh.hidden;
    shapeSig++;
  }
  let shapeSig = 0;
  const shapeAxis = new THREE.Vector3();

  const pointsObj = new THREE.Points(new THREE.BufferGeometry(), mergedMat);
  pointsObj.frustumCulled = false;       // a point's place on screen has little to do with its mesh's bounds
  pointsObj.layers.set(LAYER);
  pointsObj.userData.particles = true;   // partview.js leaves these out of the copy it shows
  pointsObj.raycast = () => {};
  R.root.add(pointsObj);

  function syncDensityUniforms() {
    const density = Math.max(0.25, total / BASE_TOTAL);
    // Shrink dot size and brightness as count rises so higher density sharpens fine detail instead of blotting white.
    shared.uSizeScale.value = density > 1 ? Math.pow(1 / density, 0.28) : 1;
    engineU.uGain.value = density > 1 ? Math.pow(1 / density, 0.48) : 1;
    // All engine points pour into one picked part, about 2.15 times the density its look was
    // tuned at (PART_POINTS): size and gain are trimmed a little so it stays sharp.
    const extra = total / Math.max(1, PART_POINTS * density);
    shared.uPartSize.value = Math.pow(1 / Math.max(1, extra), 0.22);
    shared.uPartGain.value = Math.pow(1 / Math.max(1, extra), 0.48);
  }

  function buildBuffers() {
    const mult = POINTS / BASE_TOTAL;
    const shellBudget = Math.round(BASE_SHELL * mult);
    const innerBudget = Math.round(BASE_INNER * mult);
    const chunks = [];
    let nextTotal = 0;
    function collect(meshes, count, rand, isInner) {
      for (const r of share(meshes, count, rand)) {
        const n = r.nS + r.nE;
        if (!n) continue;
        const P = new Float32Array(n * 3), Nf = new Float32Array(n * 3), kind = new Uint8Array(n);
        sampleRow(r, rand, P, Nf, kind, 0);
        const seed = new Uint16Array(n * 4);
        for (let i = 0; i < n * 4; i++) seed[i] = Math.floor(rand() * 65536);
        chunks.push({ mesh: r.mesh, unit: unitOf.get(r.mesh) || null, isInner, stageNo: stageOf.get(r.mesh) ?? 5, n, P, Nf, kind, seed, start: nextTotal });
        nextTotal += n;
      }
    }
    collect(shell, shellBudget, rng(14), false);
    collect(inner, innerBudget, rng(15), true);
    total = nextTotal;

    const allPos = new Float32Array(total * 3);
    const allN8 = new Int8Array(total * 3);
    const allSeed = new Uint16Array(total * 4);
    const allKind = new Uint8Array(total);
    const allMesh = new Uint16Array(total);
    allPart = new Float32Array(total * 3);
    allPartN = new Int8Array(total * 3);
    allRole = new Uint8Array(total);

    records = [];
    kinRecords = [];
    unitRecords = new Map();
    chunks.forEach((ch, mIdx) => {
      const { n, start, P, Nf, kind, seed, stageNo, mesh, unit, isInner } = ch;
      allPos.set(P, start * 3);
      for (let i = 0; i < n * 3; i++) allN8[start * 3 + i] = Math.round(Nf[i] * 127);
      allSeed.set(seed, start * 4);
      for (let i = 0; i < n; i++) {
        allKind[start + i] = kind[i] + 2 * stageNo;
        allMesh[start + i] = mIdx;
      }
      const rec = { idx: mIdx, mesh, unit, isInner, start, count: n };
      records.push(rec);
      if (kinSet.has(mesh)) kinRecords.push(rec);
      if (unit) {
        let entry = unitRecords.get(unit);
        if (!entry) { entry = { lit: 0, list: [] }; unitRecords.set(unit, entry); }
        entry.list.push(rec);
      }
    });

    mergedGeo = new THREE.BufferGeometry();
    mergedGeo.setAttribute('position', new THREE.BufferAttribute(allPos, 3));
    mergedGeo.setAttribute('normal', new THREE.BufferAttribute(allN8, 3, true));
    mergedGeo.setAttribute('aSeed', new THREE.BufferAttribute(allSeed, 4, true));
    mergedGeo.setAttribute('aKind', new THREE.BufferAttribute(allKind, 1));
    mergedGeo.setAttribute('aMesh', new THREE.BufferAttribute(allMesh, 1));
    mergedGeo.setAttribute('aPart', new THREE.BufferAttribute(allPart, 3));
    mergedGeo.setAttribute('aPartN', new THREE.BufferAttribute(allPartN, 3, true));
    mergedGeo.setAttribute('aRole', new THREE.BufferAttribute(allRole, 1));
    setShape(0);
    pointsObj.geometry.dispose();
    pointsObj.geometry = mergedGeo;

    // Per-mesh transform + normal matrix + hover lit + hidden brightness packed into an RGBAFloat texture.
    meshCount = Math.max(1, records.length);
    meshData = new Float32Array(TEX_COLS * meshCount * 4);
    meshTex = new THREE.DataTexture(meshData, TEX_COLS, meshCount, THREE.RGBAFormat, THREE.FloatType);
    meshTex.minFilter = THREE.NearestFilter;
    meshTex.magFilter = THREE.NearestFilter;
    meshTex.generateMipmaps = false;
    meshTex.flipY = false;
    for (const rec of records) {
      const base = rec.idx * (TEX_COLS * 4);
      meshData[base + 19] = 0;
      meshData[base + 23] = HIDDEN;
    }
    writeMeshMatrices(records);
    meshTex.needsUpdate = true;
    shared.uMeshTex.value = meshTex;
    shared.uMeshCount.value = meshCount;
    matricesSynced = true;
    syncDensityUniforms();
  }

  // The picked part. Its copy (made by partview.js) is only a shape to fly to: all engine points
  // fly onto it.
  let part = null;   // { pivot, group, unit, n }
  function attachPart(group, unit) {
    const pivot = group.parent, rand = rng(1000 + unit.index);
    pivot.updateMatrixWorld(true);
    const n = total;
    // n places on the part, in the pivot's frame, in a shuffled order (the samples come mesh by
    // mesh, and so do the points that take them).
    const list = [];
    group.traverse((o) => { if (o.isMesh) list.push(o); });
    const rows = share(list, n, rand);
    const m = rows.reduce((t, r) => t + r.nS + r.nE, 0);
    const P = new Float32Array(m * 3), Nf = new Float32Array(m * 3), kind = new Uint8Array(m);
    const inv = new THREE.Matrix4().copy(pivot.matrixWorld).invert(), rel = new THREE.Matrix4();
    let at = 0;
    for (const r of rows) {
      const from = at;
      at = sampleRow(r, rand, P, Nf, kind, at);
      rel.multiplyMatrices(inv, r.mesh.matrixWorld); n3.setFromMatrix4(rel);
      for (let i = from; i < at; i++) {
        v.fromArray(P, i * 3).applyMatrix4(rel).toArray(P, i * 3);
        v.fromArray(Nf, i * 3).applyMatrix3(n3).normalize().toArray(Nf, i * 3);
      }
    }
    const order = new Uint32Array(m);
    for (let i = 0; i < m; i++) order[i] = i;
    for (let i = m - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)), t = order[i]; order[i] = order[j]; order[j] = t; }
    let next = 0;
    for (let i = 0; i < total; i++) {
      const s = order[next++ % m] * 3;   // the split by chance can come out a few short of n: a few places are then used twice
      allPart[i * 3] = P[s]; allPart[i * 3 + 1] = P[s + 1]; allPart[i * 3 + 2] = P[s + 2];
      allPartN[i * 3] = Math.round(Nf[s] * 127); allPartN[i * 3 + 1] = Math.round(Nf[s + 1] * 127); allPartN[i * 3 + 2] = Math.round(Nf[s + 2] * 127);
      allRole[i] = 1 + kind[s / 3];
    }
    mergedGeo.attributes.aRole.needsUpdate = mergedGeo.attributes.aPart.needsUpdate = mergedGeo.attributes.aPartN.needsUpdate = true;
    part = { pivot, group, unit, n };
  }
  // Nothing to undo: with the pour back at 0 the second address is not used.
  function detachPart() { part = null; }

  let depthSig = NaN;
  let staticDepthSig = NaN;
  let matricesSynced = false;
  buildBuffers();

  // Lit parts (the one a hand points at) brighten, eased so it does not blink.
  let litSet = new Set();
  function setLit(set) { litSet = set; }


  /**
   * Draws the frame. f: { g, gWas, shape, shapeWas, pour, pourWas (each "was" is the value one
   * shutter time ago), staged: build order on, motion: a number that changes when a part moves,
   * lookMix: how far the picture is over to the metal look, skipClear: the metal pass has drawn
   * the canvas already, and what field.js reads (see its update) }.
   */
  function render(dt, f) {
    const lookMix = f.lookMix || 0;
    shared.uLookMix.value = lookMix;
    shared.uSoftRelease.value = f.softRelease ? 1 : 0;
    shared.uTime.value += dt;
    // Fully metal: nothing of the points is drawn.
    if (lookMix >= 0.999) {
      matricesSynced = false;
      return;
    }
    // No engine and no cloud on screen: only the camera picture shows.
    if (f.empty) {
      if (!f.skipClear) { renderer.setRenderTarget(null); renderer.setClearColor(0x000000, 0); renderer.clear(); }
      matricesSynced = false;
      return;
    }
    renderer.getDrawingBufferSize(res);
    if (depthRT.width !== res.x || depthRT.height !== res.y) {
      depthRT.setSize(res.x, res.y);
      staticDepthSig = NaN;
    }
    shared.uPr.value = renderer.getPixelRatio();
    shared.uPxPerM.value = camera.projectionMatrix.elements[5] * res.y * 0.5;
    shared.uPour.value.set(f.pour, f.pourWas);
    shared.uStaged.value = f.staged ? 1 : 0;
    // Fade part depth occlusion in as converging points arrive so mid-pour never flashes hot white.
    shared.uOccPart.value = Math.min(1, Math.max(0, (f.pour - 0.56) / 0.28));
    if (part) { part.pivot.updateMatrixWorld(true); shared.uPartM.value.copy(part.pivot.matrixWorld); }
    engineU.uG.value.set(f.g, f.gWas);
    const sk = f.shape || 0;
    shared.uShapeK.value.set(sk, f.shapeWas ?? sk);
    // The shape's covered parts are hidden only while it stands: once the engine starts to gather
    // the depth picture is the engine's.
    // (From early in its forming: a point on its way to a covered place dims as it nears it, or
    // every layer of the lattice adds up to a white flash until the last point is in.)
    const shapeDepth = sk > 0.2 && f.g <= 0.05 && f.pour === 0;
    shared.uShapeOcc.value = shapeDepth ? Math.min(1, Math.max(0, 1 - f.g / 0.05)) : 0;
    shared.uShapeSoft.value = f.shapeSoft ? 1 : 0;
    field.update(dt, f);

    // Sync the GPU mesh matrix palette only when transforms or the hover lit state changed.
    let texDirty = false;
    if (!matricesSynced || f.explodeChanged) {
      R.root.updateMatrixWorld(true);
      writeMeshMatrices(records);
      matricesSynced = true;
      texDirty = true;
    } else if (f.kinChanged) {
      R.root.updateMatrixWorld(false);
      writeMeshMatrices(kinRecords);
      texDirty = true;
    }
    let anyLit = false;
    for (const [unit, entry] of unitRecords) {
      const target = litSet.has(unit) ? 1 : 0;
      if (entry.lit !== target) {
        const next = entry.lit + (target - entry.lit) * Math.min(1, dt * 14);
        entry.lit = Math.abs(target - next) < 1e-4 ? target : next;
        for (let i = 0; i < entry.list.length; i++) meshData[entry.list[i].idx * (TEX_COLS * 4) + 19] = entry.lit;
        texDirty = true;
      }
      if (entry.lit > 0) anyLit = true;
    }
    shared.uAnyLit.value = anyLit ? 1 : 0;
    if (texDirty) meshTex.needsUpdate = true;

    const pivot = part ? part.pivot : null;
    const partOnly = !!pivot && f.pour >= 0.5;
    const ca = renderer.getClearAlpha(), ac = renderer.autoClear, bg = scene.background;
    scene.background = null;
    renderer.autoClear = true;
    // Depth of what the points sit on: the engine, or the shown part once the points are on
    // their way to it. Not needed while everything is cloud.
    // It is also skipped while nothing it shows has moved (camera, parts, the shown part): the
    // depth pass redraws two million triangles, the points are the cheap part.
    // While the engine builds from the inside out, a stage hides what is behind it only once most
    // of its own points have arrived: the crank is seen forming, then is covered by the block.
    const building = f.staged && f.g > 0 && f.g < 1 && f.pour === 0;
    // (So the depth is redrawn when a stage joins, six times in a gather, not every frame of it.)
    const stagesIn = building ? Math.max(0, Math.ceil((f.g - 0.3) / 0.108)) : 0;
    let camSig = res.x * 3 + res.y;
    for (const e of camera.matrixWorld.elements) camSig = camSig * 1.0000001 + e * 131.7;
    camSig += camera.projectionMatrix.elements[8] * 977 + camera.projectionMatrix.elements[9] * 613 + camera.projectionMatrix.elements[5] * 37;
    const sig = camSig + f.motion + (partOnly ? 1e3 : 0) + stagesIn * 1013;
    if ((f.g > (f.staged ? 0.05 : 0.3) || f.pour > 0) && sig !== depthSig) {
      depthSig = sig;
      const assembled = !building && !partOnly && f.explode === 0;
      if (assembled) {
        // Assembled engine (idle or running): cache static castings once per camera pose, then
        // copy that depth texture and render only moving kinematic parts on top.
        if (staticDepthRT.width !== res.x || staticDepthRT.height !== res.y) {
          staticDepthRT.setSize(res.x, res.y);
          staticDepthSig = NaN;
        }
        R.root.visible = true; if (pivot) pivot.visible = false;
        if (camSig !== staticDepthSig) {
          staticDepthSig = camSig;
          scene.overrideMaterial = depthMat;
          camera.layers.set(STATIC_DEPTH_LAYER);
          renderer.setRenderTarget(staticDepthRT);
          renderer.autoClear = true;
          renderer.render(scene, camera);
          scene.overrideMaterial = null;
        }
        copyDepthMat.uniforms.uSrc.value = staticDepthRT.depthTexture;
        renderer.setRenderTarget(depthRT);
        renderer.autoClear = true;
        renderer.render(copyDepthScene, copyDepthCam);
        scene.overrideMaterial = depthMat;
        camera.layers.set(KIN_DEPTH_LAYER);
        renderer.autoClear = false;
        renderer.render(scene, camera);
        scene.overrideMaterial = null;
        renderer.autoClear = true;
      } else {
        const late = [];
        if (building) byStage.forEach((list, n) => { if (f.g < n * 0.108 + 0.3) for (const mesh of list) if (mesh.visible) { mesh.visible = false; late.push(mesh); } });
        R.root.visible = !partOnly; if (pivot) pivot.visible = partOnly;
        scene.overrideMaterial = depthMat;
        camera.layers.set(0);
        renderer.setRenderTarget(depthRT);
        renderer.render(scene, camera);
        scene.overrideMaterial = null;
        for (const mesh of late) mesh.visible = true;
      }
    } else if (shapeDepth && camSig + shapeSig * 7919 + 0.5 !== depthSig) {
      depthSig = camSig + shapeSig * 7919 + 0.5;
      camera.layers.set(0);
      renderer.setRenderTarget(depthRT);
      renderer.render(shapeScene, camera);
    }
    // The points, straight to the canvas, added to the camera picture behind it. During a look
    // change the metal pass has already cleared and drawn the canvas, so the points go on top.
    R.root.visible = true; if (pivot) pivot.visible = true;
    camera.layers.set(LAYER);
    renderer.setRenderTarget(null);
    renderer.autoClear = !f.skipClear;
    if (!f.skipClear) renderer.setClearColor(0x000000, 0);
    renderer.render(scene, camera);
    renderer.setClearAlpha(ca);
    camera.layers.set(0);
    renderer.autoClear = ac; scene.background = bg;
  }

  return { render, attachPart, detachPart, setLit, placeShape, setShape,
    get shape() { return shapeNo; }, get count() { return total; }, get partCount() { return part ? part.n : 0; },
  };
}
