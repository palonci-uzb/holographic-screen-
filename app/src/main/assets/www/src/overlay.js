// Debug readout (bottom left, #swipeRead) and help card (#help), both in index.html and both
// on when the page opens. D turns the readout and the hand skeleton off. The help card shows
// only what works in the current state (HELP below); I hides and shows it.
// With the readout off, all timing work is skipped.

// The help card's rows by state: [what you do, what happens]. A word in [brackets] is a key cap.
// Every row is what the code does in that state (hands/gesture-core.js and the key handlers in
// main.js); the full list of keys is in the README.
export const HELP = {
  empty: [['Frame with both hands', 'engine appears'], ['[A]', 'same, no hands'], ['[K]', 'particle cloud']],
  engine: [['Pinch and drag', 'turn'], ['Two pinches', 'move and size'], ['Two fists apart', 'take it apart'], ['Snap fingers or [Enter]', 'start'], ['[M]', 'change look']],
  running: [['Left pinch, hold', 'gas'], ['[Enter]', 'stop'], ['[M]', 'change look']],
  // The dust ending belongs to the points look (one more row there).
  runningPoints: [['Left pinch, hold', 'gas'], ['Gas, close right hand, open', 'turns to dust'], ['[Enter]', 'stop'], ['[M]', 'change look']],
  apart: [['Open hand on a part, pinch', 'pick it'], ['Two fists together', 'assemble'], ['Pinch and drag', 'turn'], ['[M]', 'change look']],
  part: [['One fist', 'put it back'], ['Pinch and drag', 'turn it']],
  cloud: [['One fist', 'shape forms'], ['[K]', 'cloud off']],
  shape: [['One fist', 'engine forms'], ['[K]', 'cloud off']],
};
const rowsHtml = (rows) => rows.map(([a, b]) => `<div class="row"><span>${a.replace(/\[(\w+)\]/g, '<kbd>$1</kbd>')}</span><b>${b}</b></div>`).join('');

function shortenGpu(raw) {
  if (!raw) return 'WebGL';
  const str = String(raw).trim();
  if (/SwiftShader/i.test(str)) return 'SwiftShader';
  let s = str;
  const metal = s.match(/ANGLE Metal Renderer:\s*([^,)]+)/i);
  if (metal) s = metal[1].trim();
  else {
    const angle = s.match(/^ANGLE\s*\([^,]+,\s*([^,)]+)/i);
    if (angle) s = angle[1].trim();
  }
  s = s.replace(/\s*Direct3D\d+.*$/i, '').replace(/\s*OpenGL.*$/i, '').replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
  if (/^Apple M\d/i.test(s) && !/\bGPU\b/i.test(s)) s += ' GPU';
  return s || 'WebGL';
}

export function buildOverlay(api, stage) {
  const read = document.getElementById('swipeRead');
  const help = document.getElementById('help');
  const helpRows = document.getElementById('helpRows');
  const statusEl = document.getElementById('status');
  let showDebug = true, showHelp = true;
  let helpKey = '', lastStatusText = '', lastHelpUpdate = -1e9;

  // Read GPU renderer string once via WEBGL_debug_renderer_info; check WebGL2 timer query support.
  const gl = stage.renderer.getContext();
  const dbgInfo = gl.getExtension('WEBGL_debug_renderer_info');
  const rawGpu = dbgInfo ? gl.getParameter(dbgInfo.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  const gpuName = shortenGpu(rawGpu);
  const timerExt = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext
    ? gl.getExtension('EXT_disjoint_timer_query_webgl2') : null;

  const pendingQueries = [];
  let activeQuery = null;
  let gpuMs = null;
  let cpuMs = 0;
  let cpuSeen = false;
  let renderStart = 0;
  let drawCalls = 0;
  let lastReadText = '';
  let lastUiUpdate = -1e9;

  // Frame timing over a 1 s rolling window (live estimate before the first second finishes).
  const perf = { n: 0, sum: 0, t0: performance.now(), worst: 0, fps: 0, avgMs: 0, worstShown: 0 };

  function clearQueries() {
    if (activeQuery && timerExt) {
      try { gl.endQuery(timerExt.TIME_ELAPSED_EXT); } catch { /* context lost */ }
      gl.deleteQuery(activeQuery);
      activeQuery = null;
    }
    while (pendingQueries.length) gl.deleteQuery(pendingQueries.shift());
  }

  function setDebug(on) {
    showDebug = on;
    read.classList.toggle('hidden', !on);
    api.setSkeleton?.(on);
    if (!on) {
      stage.renderer.info.autoReset = true;
      clearQueries();
    } else {
      perf.n = 0; perf.sum = 0; perf.worst = 0; perf.t0 = performance.now();
      lastUiUpdate = -1e9;
    }
  }

  function setHelp(on) { showHelp = on; help.classList.toggle('folded', !on); lastHelpUpdate = -1e9; }

  /**
   * Which card fits what is on screen. While a step runs by itself (the engine coming in or
   * going, a shape forming, dust gathering) the card of the state before it stays.
   */
  function helpState(s, p) {
    if (s.busy) return helpKey || 'empty';
    if (s.empty) return 'empty';
    if (!s.formed) return s.shapeFormed ? 'shape' : 'cloud';
    if (p.state !== 'engine') return 'part';
    if (s.explodeTarget >= 0.5 || s.explode >= 0.03) return 'apart';
    if (s.on || s.starting) return s.look === 'points' ? 'runningPoints' : 'running';
    return 'engine';
  }
  /** The card's rows, and a line under them only while the camera or the hand tracking is not running. */
  function updateHelp(now) {
    if (!showHelp || now - lastHelpUpdate < 150) return;
    lastHelpUpdate = now;
    const key = helpState(api.getState(), api.getPick());
    if (key !== helpKey) { helpKey = key; helpRows.innerHTML = rowsHtml(HELP[key]); help.dataset.state = key; }
    const h = api.getHands();
    const stTxt = h.status === 'tracking' ? '' : `hands ${h.status}: the keys still work`;
    if (stTxt !== lastStatusText) { lastStatusText = stTxt; statusEl.textContent = stTxt; }
  }

  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || /input|textarea/i.test(e.target.tagName)) return;
    const k = e.key.toLowerCase();
    if (k === 'd') setDebug(!showDebug);
    else if (k === 'i') setHelp(!showHelp);
  });

  /** Called right before WebGL render passes in main.js; zero work when debug is off. */
  function beginRender() {
    if (!showDebug) return;
    if (timerExt) {
      while (pendingQueries.length) {
        const q = pendingQueries[0];
        const avail = gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE);
        const disjoint = gl.getParameter(timerExt.GPU_DISJOINT_EXT);
        if (!avail) break;
        pendingQueries.shift();
        if (!disjoint) {
          const ns = gl.getQueryParameter(q, gl.QUERY_RESULT);
          if (ns > 0) {
            const ms = ns / 1e6;
            gpuMs = gpuMs === null ? ms : gpuMs + 0.2 * (ms - gpuMs);
          }
        }
        gl.deleteQuery(q);
      }
    }
    stage.renderer.info.autoReset = false;
    stage.renderer.info.reset();
    if (timerExt && pendingQueries.length < 4) {
      activeQuery = gl.createQuery();
      gl.beginQuery(timerExt.TIME_ELAPSED_EXT, activeQuery);
    }
    renderStart = performance.now();
  }

  /** Called right after WebGL render passes in main.js; zero work when debug is off. */
  function endRender() {
    if (!showDebug) return;
    const cms = performance.now() - renderStart;
    cpuMs = cpuSeen ? cpuMs + 0.2 * (cms - cpuMs) : cms;
    cpuSeen = true;
    if (activeQuery) {
      gl.endQuery(timerExt.TIME_ELAPSED_EXT);
      pendingQueries.push(activeQuery);
      activeQuery = null;
    }
    drawCalls = stage.renderer.info.render.calls;
  }

  /** Called every rendered frame with the frame gap in ms. */
  function update(gapMs) {
    const now = performance.now();
    updateHelp(now);
    if (!showDebug) return;

    if (gapMs > 0 && gapMs < 5000) {
      perf.n++;
      perf.sum += gapMs;
      if (gapMs > perf.worst) perf.worst = gapMs;
    }
    const elapsed = now - perf.t0;
    if (elapsed >= 1000 && perf.n > 0) {
      perf.fps = perf.n * 1000 / elapsed;
      perf.avgMs = perf.sum / perf.n;
      perf.worstShown = perf.worst;
      perf.n = 0; perf.sum = 0; perf.worst = 0; perf.t0 = now;
    }

    // Update text about 4 times per second so live numbers stay readable on camera.
    if (now - lastUiUpdate < 250) return;
    lastUiUpdate = now;

    const h = api.getHands();
    const s = api.getState();
    const p = api.getPick();

    const liveFps = perf.fps > 0 ? perf.fps : (perf.n > 0 && elapsed > 0 ? perf.n * 1000 / elapsed : 0);
    const liveAvg = perf.avgMs > 0 ? perf.avgMs : (perf.n > 0 ? perf.sum / perf.n : 0);
    const liveWorst = perf.worstShown > 0 ? perf.worstShown : perf.worst;

    const pts = s.empty || s.lookMix >= 0.999 ? 0 : s.particles;
    const callsLabel = `${drawCalls} draw ${drawCalls === 1 ? 'call' : 'calls'}`;
    const renderTime = gpuMs !== null ? `gpu ${gpuMs.toFixed(1)} ms` : `cpu ${cpuMs.toFixed(1)} ms`;
    const cw = stage.renderer.domElement.width, ch = stage.renderer.domElement.height;
    const tracked = (h.hands || []).filter((x) => x.visible).length;
    const handsLine = h.status === 'tracking'
      ? `hands ${tracked} tracked  21 landmarks each  model ${h.detectMs.toFixed(1)} ms  ${h.fps}/s`
      : `hands ${h.status}`;
    const camLine = h.camera
      ? `camera ${h.camera}${h.cameraFps ? ` ${Math.round(h.cameraFps)} fps` : ''}`
      : 'camera off';
    const recTxt = document.body.classList.contains('record') ? '  record' : '';
    const engState = s.empty ? 'none' : !s.formed ? (s.gather > 0.02 ? 'gathering' : s.shapeFormed ? 'shape' : s.shapeK > 0.02 && !s.dusting ? 'gathering' : 'cloud')
      : p.state === 'part' || p.state === 'in' ? 'part'
      : s.explodeTarget >= 0.5 ? (s.explode < 0.985 ? 'taking apart' : 'apart')
      : s.explode > 0.015 ? 'assembling'
      : s.starting ? 'starting'
      : s.on ? (s.look === 'metal' ? 'running metal' : s.look === 'glass' ? 'running see-through' : 'running')
      : 'off';
    const thrPct = (s.on || s.starting) ? Math.round(Math.max(s.throttle, s.gas) * 100) : 0;

    const text = [
      `particles ${pts.toLocaleString('en-US')} points  ${callsLabel}`,
      `frame ${Math.round(liveFps)} fps  ${liveAvg.toFixed(1)} ms (worst ${Math.round(liveWorst)})`,
      `render ${renderTime}  ${gpuName}  ${cw}x${ch}`,
      handsLine,
      camLine + recTxt,
      `engine ${engState}  ${Math.round(s.rpm)} rpm  throttle ${thrPct}%`,
    ].join('\n');

    if (text !== lastReadText) {
      lastReadText = text;
      read.textContent = text;
    }
  }

  return { update, beginRender, endRender };
}
