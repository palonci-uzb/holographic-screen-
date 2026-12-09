// The hand skeleton drawn over the camera picture (D toggles it with the debug readout).

// The standard 21 point hand connections, as start and end index pairs.
export const EDGES = [0, 1, 1, 2, 2, 3, 3, 4, 0, 5, 5, 6, 6, 7, 7, 8, 5, 9, 9, 10, 10, 11, 11, 12,
  9, 13, 13, 14, 14, 15, 15, 16, 13, 17, 17, 18, 18, 19, 19, 20, 0, 17];

export function drawSkeletons(ctx, hands) {
  ctx.strokeStyle = '#fff';
  ctx.fillStyle = '#fff';
  ctx.lineWidth = 1;
  for (const h of hands) {
    if (!h.visible) continue;
    const p = h.pts;
    ctx.globalAlpha = 0.35;
    ctx.beginPath();
    for (let e = 0; e < EDGES.length; e += 2) {
      const a = EDGES[e] * 2, b = EDGES[e + 1] * 2;
      ctx.moveTo(p[a], p[a + 1]);
      ctx.lineTo(p[b], p[b + 1]);
    }
    ctx.stroke();
    ctx.globalAlpha = 0.7;
    ctx.beginPath();
    for (let k = 0; k < 42; k += 2) {
      ctx.moveTo(p[k] + 2.5, p[k + 1]);
      ctx.arc(p[k], p[k + 1], 2.5, 0, Math.PI * 2);
    }
    ctx.fill();
  }
}
