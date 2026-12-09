// The info sheet beside a picked part, laid out as a drawing sheet a mechanical engineer
// would recognise: two aligned orthographic views with dimension lines, a data table, numbered
// notes and a title block, on a frosted pane with a hairline rim.
import * as THREE from 'three';
import { loadSpecJson } from './spec.js';

const el = document.getElementById('live');
const claude = el.querySelector('.claude');
let spec = null;
loadSpecJson().then((j) => { spec = j.values; });

// Text sizes follow the pane width, so the sheet reads the same at any size.
const HANDS_W = 0.34;
const FS_PER_W = 0.04 * 9 / 16 / HANDS_W;
const PANE_W = 0.36;        // share of the window width; at 3.5 percent from the edge it ends at 39.5 percent, clear of the face
const PANE_ASPECT = 1.06;   // a little taller than wide: two views stacked need the height
// livejson.js timing: header, then lines top to bottom.
const T_HEAD = 0.12, T_LINES = 0.25, T_STEP = 0.055;

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const SVGNS = 'http://www.w3.org/2000/svg';
function svg(tag, attrs, parent) {
  const e = document.createElementNS(SVGNS, tag);
  for (const [a, v] of Object.entries(attrs)) e.setAttribute(a, v);
  parent.append(e);
  return e;
}

// ---- measuring: an oriented box from the part's own vertices, in millimetres ----

/** Calls fn(x, y, z) for every vertex of every visible mesh under roots, in the root frame (mm). */
function eachVertex(roots, rootInv, fn) {
  const m = new THREE.Matrix4(), mi = new THREE.Matrix4(), p = new THREE.Vector3();
  for (const r of roots) r.traverse((o) => {
    if (!o.isMesh || !o.visible || !o.geometry.attributes.position) return;
    let a = o; while (a) { if (!a.visible) return; a = a.parent; }
    const pos = o.geometry.attributes.position;
    const base = rootInv.clone().multiply(o.matrixWorld);
    const count = o.isInstancedMesh ? o.count : 1;
    // Big castings have hundreds of thousands of vertices: a stride keeps this under ~20 ms.
    const step = Math.max(1, Math.floor(pos.count * count / 150000));
    for (let k = 0; k < count; k++) {
      if (o.isInstancedMesh) { o.getMatrixAt(k, mi); m.multiplyMatrices(base, mi); } else m.copy(base);
      for (let i = 0; i < pos.count; i += step) { p.fromBufferAttribute(pos, i).applyMatrix4(m); fn(p.x, p.y, p.z); }
    }
  });
}

/** Eigenvectors of a symmetric 3x3 (Jacobi), as columns of a Matrix3-like array of Vector3. */
function eigen(c) {
  const a = [[c[0], c[1], c[2]], [c[1], c[3], c[4]], [c[2], c[4], c[5]]];
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let it = 0; it < 30; it++) {
    let p = 0, qq = 1, off = Math.abs(a[0][1]);
    if (Math.abs(a[0][2]) > off) { p = 0; qq = 2; off = Math.abs(a[0][2]); }
    if (Math.abs(a[1][2]) > off) { p = 1; qq = 2; off = Math.abs(a[1][2]); }
    if (off < 1e-9) break;
    const th = 0.5 * Math.atan2(2 * a[p][qq], a[qq][qq] - a[p][p]);
    const cs = Math.cos(th), sn = Math.sin(th);
    for (let k = 0; k < 3; k++) { const x = a[k][p], y = a[k][qq]; a[k][p] = cs * x - sn * y; a[k][qq] = sn * x + cs * y; }
    for (let k = 0; k < 3; k++) { const x = a[p][k], y = a[qq][k]; a[p][k] = cs * x - sn * y; a[qq][k] = sn * x + cs * y; }
    for (let k = 0; k < 3; k++) { const x = v[k][p], y = v[k][qq]; v[k][p] = cs * x - sn * y; v[k][qq] = sn * x + cs * y; }
  }
  return [0, 1, 2].map((j) => ({ val: a[j][j], vec: new THREE.Vector3(v[0][j], v[1][j], v[2][j]).normalize() }));
}

/**
 * Oriented box of the part: principal axes of its vertices, snapped to the part's own frame
 * axes when they agree (most parts are built square to their frame, which gives clean numbers).
 * Returns axes sorted longest first with extents in mm and the box centre in the root frame.
 */
function measure(roots, rootInv) {
  let n = 0; const s = [0, 0, 0], ss = [0, 0, 0, 0, 0, 0];
  eachVertex(roots, rootInv, (x, y, z) => { n++; s[0] += x; s[1] += y; s[2] += z; ss[0] += x * x; ss[1] += x * y; ss[2] += x * z; ss[3] += y * y; ss[4] += y * z; ss[5] += z * z; });
  const mx = s[0] / n, my = s[1] / n, mz = s[2] / n;
  const cov = [ss[0] / n - mx * mx, ss[1] / n - mx * my, ss[2] / n - mx * mz, ss[3] / n - my * my, ss[4] / n - my * mz, ss[5] / n - mz * mz];
  const eig = eigen(cov);
  // The part's own frame (the first root's rotation in the engine frame).
  const fq = new THREE.Quaternion();
  rootInv.clone().multiply(roots[0].matrixWorld).decompose(new THREE.Vector3(), fq, new THREE.Vector3());
  const frame = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)].map((a) => a.applyQuaternion(fq));
  const snapped = eig.filter((e) => frame.some((f) => Math.abs(f.dot(e.vec)) > 0.985)).length;
  const vals = eig.map((e) => e.val).sort((a, b) => b - a);
  const roundPlane = vals[1] > 0 && (vals[0] - vals[1]) / vals[0] < 0.15 || (vals[1] - vals[2]) / Math.max(vals[1], 1e-9) < 0.15;
  const axes = snapped >= 2 || (snapped >= 1 && roundPlane) ? frame : eig.map((e) => e.vec);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  eachVertex(roots, rootInv, (x, y, z) => {
    for (let k = 0; k < 3; k++) { const d = axes[k].x * x + axes[k].y * y + axes[k].z * z; if (d < lo[k]) lo[k] = d; if (d > hi[k]) hi[k] = d; }
  });
  const out = axes.map((a, k) => ({ axis: a, ext: hi[k] - lo[k], mid: (hi[k] + lo[k]) / 2 })).sort((a, b) => b.ext - a.ext);
  const centre = new THREE.Vector3();
  for (const o of out) centre.addScaledVector(o.axis, o.mid);
  return { axes: out, centre };
}

const mm = (v) => (v < 30 ? Math.round(v * 10) / 10 : Math.round(v));

/** Size rows for the data: a shaft gets length and diameter, a disc diameter and thickness. */
function sizeRows(ax) {
  const [a, b, c] = ax.map((o) => o.ext);
  if (b / c < 1.05 && a > 1.3 * b) return { rows: [['length', mm(a)], ['diameter', mm(b)]], h: ['length', a], v: ['dia', b] };
  if (a / b < 1.05 && c < 0.6 * a) return { rows: [['diameter', mm(a)], ['thickness', mm(c)]], h: ['dia', a], v: null };
  return { rows: [['length', mm(a)], ['width', mm(b)], ['height', mm(c)]], h: ['length', a], v: ['width', b] };
}

// ---- the line drawing ----

const normalMat = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide });
const DRAW_LAYER = 3;

/**
 * One orthographic view of the part as a line drawing, drawn once per pick: a normal pass into
 * a small target, then outline (where the part meets empty space) and creases (where the
 * surface turns sharply) picked out on the CPU as thin white lines.
 * hor / ver: the box axes that run across and up the view; look: the axis looked along.
 * pxPerMm is given, so several views of one part share a scale. Returns the canvas.
 */
function drawView(roots, box, rootMatrix, renderer, scene, areaW, areaH, hor, ver, look, pxPerMm) {
  const dpr = window.devicePixelRatio || 1;
  const W = Math.max(8, Math.round(areaW * dpr)), H = Math.max(8, Math.round(areaH * dpr));
  const halfW = areaW / 2 / pxPerMm * 0.001, halfH = areaH / 2 / pxPerMm * 0.001;   // metres
  const cam = new THREE.OrthographicCamera(-halfW, halfW, halfH, -halfH, 0.001, 20);
  const centre = box.centre.clone().applyMatrix4(rootMatrix);
  const toWorld = (a) => a.clone().transformDirection(rootMatrix);
  // The camera's right is up x back. It is put on the side of the part from which the hor axis
  // points right, so the long axis runs the same way in every view and the views line up.
  const side = new THREE.Vector3().crossVectors(ver.axis, look.axis).dot(hor.axis) >= 0 ? 1 : -1;
  cam.position.copy(centre).addScaledVector(toWorld(look.axis), side * (look.ext * 0.001 + 2));
  cam.up.copy(toWorld(ver.axis));
  cam.lookAt(centre);
  cam.updateMatrixWorld();
  cam.layers.set(DRAW_LAYER);
  const marked = [];
  for (const r of roots) r.traverse((o) => { if (o.isMesh) { o.layers.enable(DRAW_LAYER); marked.push(o); } });

  const rt = new THREE.WebGLRenderTarget(W, H, { type: THREE.UnsignedByteType });
  const bg = scene.background, nu = renderer.shadowMap.needsUpdate, au = renderer.shadowMap.autoUpdate;
  const cc = new THREE.Color(); renderer.getClearColor(cc); const ca = renderer.getClearAlpha();
  scene.background = null; renderer.shadowMap.needsUpdate = false; renderer.shadowMap.autoUpdate = false;
  scene.overrideMaterial = normalMat;
  renderer.setRenderTarget(rt);
  renderer.setClearColor(0x000000, 0);
  renderer.clear();
  renderer.render(scene, cam);
  renderer.setRenderTarget(null);
  scene.overrideMaterial = null;
  renderer.setClearColor(cc, ca);
  scene.background = bg; renderer.shadowMap.needsUpdate = nu; renderer.shadowMap.autoUpdate = au;
  for (const o of marked) o.layers.disable(DRAW_LAYER);
  const px = new Uint8Array(W * H * 4);
  renderer.readRenderTargetPixels(rt, 0, 0, W, H, px);
  rt.dispose();

  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  canvas.style.cssText = `position:absolute;left:0;top:0;width:${areaW}px;height:${areaH}px`;
  const g = canvas.getContext('2d');
  const img = g.createImageData(W, H);
  const at = (x, y) => ((H - 1 - y) * W + x) * 4;   // read buffer rows run bottom up
  const n = (i) => [px[i] / 127.5 - 1, px[i + 1] / 127.5 - 1, px[i + 2] / 127.5 - 1];
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = at(x, y);
      if (px[i + 3] < 128) continue;
      let edge = 0;
      const a = n(i);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const j = at(x + dx, y + dy);
        if (px[j + 3] < 128) { edge = 1; break; }
        const b = n(j);
        if (a[0] * b[0] + a[1] * b[1] + a[2] * b[2] < 0.8) edge = Math.max(edge, 0.5);
      }
      if (!edge) continue;
      const o = (y * W + x) * 4;
      img.data[o] = img.data[o + 1] = img.data[o + 2] = 255;
      img.data[o + 3] = edge === 1 ? 240 : 120;
    }
  }
  g.putImageData(img, 0, 0);
  return canvas;
}

// ---- the sheet ----

/** A spec key such as intake_valve_mm as a table label and unit: ['Intake valve', 'mm']. */
function specLabel(key) {
  const words = key.split('_');
  const unit = { mm: 'mm', deg: '°' }[words[words.length - 1]] || '';
  if (unit) words.pop();
  const text = words.join(' ');
  return [text.charAt(0).toUpperCase() + text.slice(1), unit];
}

/**
 * Opens the sheet for a picked part. roots: the cloned objects to measure and draw (one member
 * for a set). side: 'left' or 'right' of the frame. Returns the size rows shown.
 */
export function openPanel({ info, oneLabel, roots, rootMatrix, renderer, scene, side }) {
  const W = window.innerWidth;
  const dpr = window.devicePixelRatio || 1;
  const snap = (v) => Math.round(v * dpr) / dpr;
  const pw = snap(PANE_W * W), ph = snap(pw / PANE_ASPECT);
  el.className = 'json sheet';
  el.style.width = `${pw}px`;
  el.style.height = `${ph}px`;
  placePanel(side);
  el.style.setProperty('--fs', `${(pw * FS_PER_W).toFixed(2)}px`);
  const u = pw / 100;
  claude.classList.remove('still');
  claude.style.width = `${pw}px`;
  claude.style.height = `${ph}px`;
  claude.style.setProperty('--u', `${u}px`);

  const rootInv = rootMatrix.clone().invert();
  const box = measure(roots, rootInv);
  const sz = sizeRows(box.axes);
  const [A, B, C] = box.axes;
  const shaft = B.ext / C.ext < 1.05 && A.ext > 1.3 * B.ext, disc = A.ext / B.ext < 1.05 && C.ext < 0.6 * A.ext;

  // Data table: the model's own sizes, then the published figures from the spec.
  const data = sz.rows.map(([name, x]) => [name.charAt(0).toUpperCase() + name.slice(1), `${x}`, 'mm']);
  for (const [label, key] of info.spec || []) {
    if (!spec || !spec[key] || typeof spec[key].value !== 'number') continue;
    const [text, unit] = specLabel(label);
    data.push([text, `${spec[key].value}`, unit]);
  }

  claude.innerHTML = `<div class="border a"></div>
    <div class="views"></div>
    <div class="side">
      <div class="cap a" style="animation-delay:${T_LINES}s">Data</div>
      <div class="table">${data.map(([k, v, unit], i) => `<div class="tr a" style="animation-delay:${(T_LINES + (i + 1) * T_STEP).toFixed(3)}s"><span>${esc(k)}</span><b>${esc(v)}<i>${esc(unit)}</i></b></div>`).join('')}</div>
      <div class="cap a" style="animation-delay:${(T_LINES + 0.3).toFixed(3)}s">Notes</div>
      <ol class="notes">${info.does.map((d, i) => `<li class="a" style="animation-delay:${(T_LINES + 0.35 + i * T_STEP).toFixed(3)}s">${esc(d)}</li>`).join('')}</ol>
    </div>
    <div class="tblock a" style="animation-delay:${T_HEAD}s">
      <div class="cell name"><span>Part</span><b>${esc(info.name)}</b></div>
      <div class="cell"><span>Material</span><b>${esc(info.material || 'not stated')}</b></div>
      <div class="cell"><span>Shown</span><b>${esc(oneLabel || 'whole part')}</b></div>
      <div class="cell"><span>Units</span><b>mm</b></div>
      <div class="cell"><span>Engine</span><b>GM LS3 6.2 L V8</b></div>
    </div>`;

  // Two views, stacked and lined up on the long axis as on a drawing: from above (long axis
  // across, the middle axis up), and from the side (long axis across, the thin axis up). One
  // scale for both. Room is kept under the lower view and right of both for dimension lines.
  const views = claude.querySelector('.views');
  const vw = views.clientWidth, vh = views.clientHeight;
  const dimR = 7 * u, dimB = 6 * u, gap = 7 * u, capH = 3 * u;
  const pxPerMm = Math.min((vw - dimR - 2 * u) / A.ext, (vh - dimB - gap - 2 * capH) / (B.ext + C.ext));
  const aw = A.ext * pxPerMm, bh = B.ext * pxPerMm, ch = C.ext * pxPerMm;
  const x0 = (vw - dimR - aw) / 2, x1 = x0 + aw;
  const top0 = capH + (vh - dimB - gap - 2 * capH - bh - ch) / 2, top1 = top0 + bh;
  const side0 = top1 + gap + capH, side1 = side0 + ch;
  const pad = 2 * u;   // the view canvas is a little larger than the part, so edge lines are not cut
  const place = (canvas, x, y, delay) => {
    const h = document.createElement('div');
    h.className = 'a';
    h.style.cssText = `position:absolute;left:${(x - pad).toFixed(1)}px;top:${(y - pad).toFixed(1)}px;animation-delay:${delay.toFixed(3)}s`;
    h.append(canvas);
    views.append(h);
  };
  place(drawView(roots, box, rootMatrix, renderer, scene, aw + 2 * pad, bh + 2 * pad, A, B, C, pxPerMm), x0, top0, T_LINES);
  place(drawView(roots, box, rootMatrix, renderer, scene, aw + 2 * pad, ch + 2 * pad, A, C, B, pxPerMm), x0, side0, T_LINES + 0.1);
  const cap = (text, y, delay) => {
    const c = document.createElement('div');
    c.className = 'cap a';
    c.textContent = text;
    c.style.cssText = `position:absolute;left:${x0.toFixed(1)}px;top:${(y - capH - 0.6 * u).toFixed(1)}px;animation-delay:${delay.toFixed(3)}s`;
    views.append(c);
  };
  cap('Top view', top0, T_LINES);
  cap('Side view', side0, T_LINES + 0.1);

  // Dimension lines the way a drawing has them: extension lines off the part, a line between
  // them with an arrowhead at each end, the figure on the line. No unit on the figures (the
  // title block says mm); a diameter carries its sign.
  const wires = svg('svg', { class: 'wires', width: vw, height: vh }, views);
  const arrow = 1.3 * u;
  const dim = (ax, ay, bx, by, text, delay) => {
    const horiz = ay === by;
    const ex = horiz ? `M${ax} ${ay - 2.6 * u}V${ay + 0.9 * u}M${bx} ${by - 2.6 * u}V${by + 0.9 * u}` : `M${ax - 2.6 * u} ${ay}H${ax + 0.9 * u}M${bx - 2.6 * u} ${by}H${bx + 0.9 * u}`;
    svg('path', { class: 'hair', d: ex }, wires);
    svg('path', { class: 'link draw', pathLength: 1, d: `M${ax} ${ay}L${bx} ${by}`, style: `animation-delay:${delay.toFixed(3)}s` }, wires);
    const head = (x, y, dx, dy) => svg('path', { class: 'arrowhd a', style: `animation-delay:${(delay + 0.25).toFixed(3)}s`,
      d: `M${x} ${y}L${x + dx * arrow - dy * arrow * 0.3} ${y + dy * arrow + dx * arrow * 0.3}L${x + dx * arrow + dy * arrow * 0.3} ${y + dy * arrow - dx * arrow * 0.3}Z` }, wires);
    if (horiz) { head(ax, ay, 1, 0); head(bx, by, -1, 0); } else { head(ax, ay, 0, 1); head(bx, by, 0, -1); }
    const f = document.createElement('div');
    f.className = 'fig a';
    f.textContent = text;
    f.style.cssText = `left:${((ax + bx) / 2).toFixed(1)}px;top:${((ay + by) / 2).toFixed(1)}px;animation-delay:${(delay + 0.2).toFixed(3)}s${horiz ? '' : ';rotate:-90deg'}`;
    views.append(f);
  };
  const T0 = T_LINES + 0.25;
  const dia = (on, v) => `${on ? '⌀' : ''}${mm(v)}`;
  dim(x0, side1 + 3.4 * u, x1, side1 + 3.4 * u, dia(disc, A.ext), T0);
  dim(x1 + 3.6 * u, top0, x1 + 3.6 * u, top1, dia(shaft || disc, B.ext), T0 + 0.1);
  dim(x1 + 3.6 * u, side0, x1 + 3.6 * u, side1, dia(shaft, C.ext), T0 + 0.2);

  el.classList.add('shown');
  return { rows: sz.rows, axes: box.axes.map((a) => +a.ext.toFixed(1)), vertical: false };
}

// The pane can be taken hold of: a pinch on it drags
// it, both hands pinched size it. pos is its top left corner in CSS px, k its size factor;
// both start fresh for every part.
const pane = { x: 0, y: 0, k: 1 };
function applyPane() {
  const dpr = window.devicePixelRatio || 1;
  const snap = (v) => Math.round(v * dpr) / dpr;
  el.style.transformOrigin = '0 0';
  el.style.transform = `translate3d(${snap(pane.x)}px,${snap(pane.y)}px,0) scale(${pane.k.toFixed(4)})`;
}

/** Puts the pane on one side of the frame, 3.5 percent in from the edge ). */
export function placePanel(side) {
  const W = window.innerWidth, H = window.innerHeight;
  const pw = parseFloat(el.style.width) || 0, ph = parseFloat(el.style.height) || 0;
  pane.k = 1;
  pane.x = side === 'left' ? 0.035 * W : W - 0.035 * W - pw;
  pane.y = 0.47 * H - ph / 2;
  applyPane();
}

/** Moves the pane by CSS px; a third of it always stays inside the window, so it cannot be lost. */
export function movePanel(dx, dy) {
  const W = window.innerWidth, H = window.innerHeight;
  const w = (parseFloat(el.style.width) || 0) * pane.k, h = (parseFloat(el.style.height) || 0) * pane.k;
  pane.x = Math.min(W - w / 3, Math.max(-2 * w / 3, pane.x + dx));
  pane.y = Math.min(H - h / 3, Math.max(-2 * h / 3, pane.y + dy));
  applyPane();
}

/** Sizes the pane by a factor, about its own centre. */
export function scalePanel(f) {
  const w = parseFloat(el.style.width) || 0, h = parseFloat(el.style.height) || 0;
  const k = Math.min(2.2, Math.max(0.45, pane.k * f));
  pane.x -= w * (k - pane.k) / 2; pane.y -= h * (k - pane.k) / 2;
  pane.k = k;
  applyPane();
}

/** Is this point (CSS px) on the open pane? */
export function panelHit(x, y) {
  if (!el.classList.contains('shown')) return false;
  const w = (parseFloat(el.style.width) || 0) * pane.k, h = (parseFloat(el.style.height) || 0) * pane.k;
  return x >= pane.x && x <= pane.x + w && y >= pane.y && y <= pane.y + h;
}

/** Lights the pane's rim while a hand points at it (the .held look in index.html). */
export function panelHot(on) { el.classList.toggle('held', on); }

export const panelState = () => ({ ...pane, shown: el.classList.contains('shown') });

export function closePanel() {
  el.classList.remove('shown');
}
