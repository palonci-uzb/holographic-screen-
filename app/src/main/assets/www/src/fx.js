// The frame's hairline after the gesture is recognised (kept plain on purpose: a first
// version had a blue grid, glitch, flash and shock rings, and it read as a computer
// game). What is left is in the manner of the hand skeleton: thin white lines that do one
// job. The outline the two corners made draws itself closed, holds while the engine comes
// in, and fades. Nothing reads this back except main.js asking when to let the engine in.

export const SUMMON_S = 0.95;      // whole sequence
export const SUMMON_POP = 0.26;    // the engine starts to appear here

export function createFx() {
  const cv = document.createElement('canvas');
  cv.id = 'fx';
  cv.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:6';
  document.body.appendChild(cv);
  const ctx = cv.getContext('2d');
  let summon = null;       // { t, x0, y0, x1, y1 }
  let dirty = false;
  const ease = (k) => 1 - Math.pow(1 - Math.max(0, Math.min(1, k)), 3);

  function drawSummon(s) {
    const { t, x0, y0, x1, y1 } = s, w = x1 - x0, h = y1 - y0;
    const k = ease(t / SUMMON_POP);                                              // outline closing
    const a = t < 0.5 ? 1 : Math.max(0, 1 - (t - 0.5) / (SUMMON_S - 0.5));       // then fading
    ctx.save();
    // The hairline: white, 1 px, with a faint dark edge so it holds on a bright wall.
    for (const [style, width] of [[`rgba(0,0,0,${0.12 * a})`, 3], [`rgba(255,255,255,${0.85 * a})`, 1]]) {
      ctx.strokeStyle = style; ctx.lineWidth = width;
      ctx.beginPath();
      // From each of the two corners the hands made, along both edges, up to share k.
      ctx.moveTo(x0 + w * k, y0); ctx.lineTo(x0, y0); ctx.lineTo(x0, y0 + h * k);
      ctx.moveTo(x1 - w * k, y1); ctx.lineTo(x1, y1); ctx.lineTo(x1, y1 - h * k);
      ctx.stroke();
    }
    // Corner points, like the joints of the hand skeleton.
    ctx.fillStyle = `rgba(255,255,255,${a})`;
    for (const [px, py] of [[x0, y0], [x1, y1], ...(k >= 1 ? [[x1, y0], [x0, y1]] : [])]) { ctx.beginPath(); ctx.arc(px, py, 3, 0, Math.PI * 2); ctx.fill(); }
    ctx.restore();
  }

  return {
    /** Start the sequence in a rectangle given in CSS px. */
    summon(x0, y0, x1, y1) { summon = { t: 0, x0, y0, x1, y1 }; },
    /** False only while the outline is still closing. */
    get summonReady() { return !summon || summon.t >= SUMMON_POP; },
    get summoning() { return !!summon; },
    cancel() { summon = null; },
    render(dt) {
      if (!summon) { if (dirty) { ctx.clearRect(0, 0, cv.width, cv.height); dirty = false; } return; }
      if (cv.width !== window.innerWidth || cv.height !== window.innerHeight) { cv.width = window.innerWidth; cv.height = window.innerHeight; }
      ctx.clearRect(0, 0, cv.width, cv.height);
      dirty = true;
      summon.t += dt;
      if (summon.t >= SUMMON_S) summon = null; else drawSummon(summon);
    },
  };
}
