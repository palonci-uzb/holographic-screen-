// Android layer: lighter camera request + on-screen buttons that press the same keys the
// desktop version uses (A, K, M, ], [, Enter, Space...). Loaded before the app by MainActivity.
(() => {
  // A phone does not need a 4K camera; 720p keeps hand tracking smooth. Front camera = mirror view.
  const md = navigator.mediaDevices;
  if (md && md.getUserMedia) {
    const orig = md.getUserMedia.bind(md);
    md.getUserMedia = (c) => {
      if (c && c.video) {
        const v = typeof c.video === 'object' ? c.video : {};
        c = { ...c, video: { ...v, facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } };
      }
      return orig(c);
    };
  }

  const key = (type, k) => window.dispatchEvent(new KeyboardEvent(type, { key: k, bubbles: true }));
  const tap = (k) => { key('keydown', k); key('keyup', k); };

  // label, key, hold?
  const BTN = [
    ['Engine', 'a'], ['Start / Stop', 'Enter'], ['Gas', ' ', true], ['Look', 'm'],
    ['Take apart', ']'], ['Assemble', '['], ['Back', 'Escape'], ['Cloud', 'k'],
    ['Fist', 'c'], ['Dust', 'v'], ['Black', 'b'], ['Hands', 'g'],
  ];

  const css = document.createElement('style');
  css.textContent = `
    html, body { touch-action: none; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
    #apad { position: fixed; left: 0; right: 0; bottom: 0; z-index: 99999; display: flex; gap: 8px;
      padding: 8px 12px calc(8px + env(safe-area-inset-bottom)); overflow-x: auto; touch-action: pan-x;
      background: linear-gradient(transparent, rgba(0,0,0,.55)); }
    #apad.off { display: none; }
    #apad button { flex: 0 0 auto; min-width: 74px; padding: 12px 14px; border-radius: 14px; font: 600 14px system-ui, sans-serif;
      color: #dff4ff; background: rgba(10,24,40,.62); border: 1px solid rgba(88,196,255,.55);
      -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px); touch-action: manipulation; }
    #apad button.on { background: rgba(88,196,255,.45); }
    #apad-toggle { position: fixed; right: 10px; top: calc(10px + env(safe-area-inset-top)); z-index: 100000; width: 44px; height: 44px;
      border-radius: 22px; font: 700 20px system-ui; color: #dff4ff; background: rgba(10,24,40,.55);
      border: 1px solid rgba(88,196,255,.55); }
  `;
  document.addEventListener('DOMContentLoaded', () => {
    document.head.appendChild(css);
    const pad = document.createElement('div');
    pad.id = 'apad';
    const stop = (e) => e.stopPropagation(); // keep button touches away from the engine's drag handler
    ['pointerdown', 'pointermove', 'pointerup', 'touchstart'].forEach((t) => pad.addEventListener(t, stop));
    BTN.forEach(([label, k, hold]) => {
      const b = document.createElement('button');
      b.textContent = label;
      if (hold) {
        let down = false;
        const on = (e) => { e.preventDefault(); if (!down) { down = true; b.classList.add('on'); key('keydown', k); } };
        const off = () => { if (down) { down = false; b.classList.remove('on'); key('keyup', k); } };
        b.addEventListener('pointerdown', on);
        ['pointerup', 'pointercancel', 'pointerleave'].forEach((t) => b.addEventListener(t, off));
      } else {
        b.addEventListener('click', () => tap(k));
      }
      pad.appendChild(b);
    });
    const t = document.createElement('button');
    t.id = 'apad-toggle';
    t.textContent = '≡';
    ['pointerdown', 'pointerup', 'touchstart'].forEach((e) => t.addEventListener(e, stop));
    t.addEventListener('click', () => pad.classList.toggle('off'));
    document.body.append(pad, t);
  });
})();
