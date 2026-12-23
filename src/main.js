// Timeline, input, adaptive quality and the self-typing code panel.

import { CONFIG } from './config.js';
import { buildBouquet } from './bouquet.js';
import { Renderer, Particles } from './renderer.js';

window.__booted = true;

const params = new URLSearchParams(location.search);
const FROZEN = params.has('t') ? Math.max(0, parseFloat(params.get('t')) || 0) : null;
const FIXED_QUALITY = params.has('fixed') || FROZEN !== null;

const app = document.getElementById('app');
const stage = document.getElementById('stage');
const canvas = document.getElementById('scene');
const titleEl = document.getElementById('title');
const messageEl = document.getElementById('message');
const codeEl = document.getElementById('code');
const linesEl = document.getElementById('code-lines');

const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
let reduced = motionQuery.matches;

// ---------- text from config (always textContent, never innerHTML) ----------
if (CONFIG.TITLE) {
  titleEl.textContent = CONFIG.TITLE;
  titleEl.hidden = false;
  document.title = CONFIG.TITLE;
}
if (CONFIG.MESSAGE) {
  messageEl.textContent = CONFIG.MESSAGE;
  messageEl.hidden = false;
}
if (!CONFIG.SHOW_CODE_PANEL || params.has('nocode')) {
  app.classList.add('no-code');
  codeEl.hidden = true;
}

function showFallback() {
  document.documentElement.classList.add('nogl');
  const img = document.getElementById('fallback');
  if (!img.getAttribute('src')) img.src = './assets/fallback.png';
}

// ---------- code panel ----------
const KEYWORDS =
  /^(const|let|var|function|return|if|else|for|while|of|in|new|class|export|import|from|this|continue|break|true|false|null|undefined|async|await|try|catch|throw|typeof)$/;
const TOKEN =
  /(\/\/.*$)|('(?:[^'\\]|\\.)*'?|`(?:[^`\\]|\\.)*`?|"(?:[^"\\]|\\.)*"?)|([A-Za-z_$][\w$]*)|(\d+(?:\.\d+)?(?:e-?\d+)?)/g;

function highlight(target, text) {
  target.textContent = '';
  let last = 0;
  TOKEN.lastIndex = 0;
  let m;
  while ((m = TOKEN.exec(text))) {
    if (m.index > last) target.append(text.slice(last, m.index));
    let cls = null;
    if (m[1]) cls = 'c-com';
    else if (m[2]) cls = 'c-str';
    else if (m[3]) cls = KEYWORDS.test(m[3]) ? 'c-kw' : /^[A-Z]/.test(m[3]) ? 'c-type' : null;
    else if (m[4]) cls = 'c-num';
    if (cls) {
      const s = document.createElement('span');
      s.className = cls;
      s.textContent = m[0];
      target.append(s);
    } else {
      target.append(m[0]);
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) target.append(text.slice(last));
}

// Starts at the top like a terminal, then scrolls up into the fade.
class CodePanel {
  constructor(root) {
    this.root = root;
    this.text = '';
    this.pos = 0;
    this.lineNo = 0;
    this.acc = 0;
    this.wait = 0;
    this.cur = null;
    this.dirty = false;
    this.cursor = document.createElement('span');
    this.cursor.className = 'cursor';
  }

  async load() {
    try {
      const res = await fetch('./src/bouquet.js');
      if (!res.ok) throw new Error(String(res.status));
      this.text = (await res.text()).replace(/\r\n/g, '\n');
    } catch {
      this.text = '// bouquet.js\nexport function buildBouquet(seed) {\n  // ...\n}\n';
    }
    this.reset();
    if (reduced) this.showStatic();
  }

  reset() {
    this.root.textContent = '';
    this.pos = 0;
    this.lineNo = 0;
    this.newLine();
  }

  newLine() {
    const row = document.createElement('div');
    row.className = 'row';
    const no = document.createElement('span');
    no.className = 'no';
    no.textContent = String(++this.lineNo);
    const src = document.createElement('span');
    src.className = 'src';
    row.append(no, src, this.cursor);
    this.root.append(row);
    while (this.root.childElementCount > 60) this.root.firstElementChild.remove();
    this.cur = { src, text: '' };
    // Scroll once per line (not per character) to avoid layout work every frame.
    this.root.scrollTop = this.root.scrollHeight;
  }

  showStatic() {
    if (!this.text) return;
    const lines = this.text.split('\n').slice(0, 60);
    this.root.textContent = '';
    this.lineNo = 0;
    for (const line of lines) {
      this.newLine();
      this.cur.text = line;
      highlight(this.cur.src, line);
    }
    this.pos = this.text.length;
    this.wait = 0;
  }

  update(dt, t) {
    if (!this.text || reduced || t < 0.8) return;
    if (this.wait > 0) {
      this.wait -= dt;
      if (this.wait <= 0) this.reset();
      return;
    }
    // Uneven typing speed feels more like a person at a terminal.
    const speed = 70 + 50 * Math.max(0, Math.sin(t * 0.9) * Math.sin(t * 2.3));
    this.acc += Math.min(dt, 0.1) * speed;
    let n = Math.floor(this.acc);
    if (n <= 0) return;
    this.acc -= n;
    while (n > 0) {
      if (this.pos >= this.text.length) {
        this.wait = 3;
        break;
      }
      const ch = this.text[this.pos++];
      if (ch === '\n') {
        highlight(this.cur.src, this.cur.text);
        this.newLine();
      } else {
        this.cur.text += ch;
        // Indentation appears instantly.
        if (ch === ' ' && this.cur.text.trim() === '') continue;
      }
      this.dirty = true;
      n--;
    }
    if (this.dirty) {
      highlight(this.cur.src, this.cur.text);
      this.dirty = false;
    }
  }
}

// ---------- renderer setup ----------
let gl = null;
try {
  gl = canvas.getContext('webgl2', {
    antialias: false,
    alpha: false,
    depth: false,
    premultipliedAlpha: false,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: params.has('capture'),
  });
} catch {
  gl = null;
}

const mesh = buildBouquet();
let renderer = null;
let particles = new Particles(mesh.palette, reduced, mesh.buildEnd);

function createRenderer() {
  try {
    renderer = new Renderer(gl, mesh, particles);
    return true;
  } catch (err) {
    console.warn(err);
    renderer = null;
    return false;
  }
}

if (!gl || !createRenderer()) showFallback();

// Quality levels: [max devicePixelRatio, tile size multiplier]. The first steps
// lower the backing-store resolution (the main cost) and keep ~120 columns.
const QUALITY = [
  [2, 1],
  [1.5, 1],
  [1.25, 1],
  [1, 1.15],
];
let quality = 0;
let lastState = null;

function resize() {
  if (!renderer) return;
  const w = Math.max(1, stage.clientWidth);
  const h = Math.max(1, stage.clientHeight);
  const [dprMax, tileMul] = QUALITY[quality];
  const dpr = Math.min(window.devicePixelRatio || 1, dprMax);
  const W = Math.max(1, Math.round(w * dpr));
  const H = Math.max(1, Math.round(h * dpr));
  if (canvas.width !== W) canvas.width = W;
  if (canvas.height !== H) canvas.height = H;
  // About 120-130 tiles across a phone; tiles are always square.
  // On small screens never more than ~150 columns, even on a landscape phone.
  const capCols = w < 700 ? w / 150 : 0;
  const tileCss = Math.min(9, Math.max(2.5, Math.max(Math.min(w, h * 0.9) / 120, capCols) * tileMul));
  // Round (slightly down) so lowering the DPR never increases the tile count.
  const tile = Math.max(2, Math.round(tileCss * dpr * 0.98));
  renderer.resize(W, H, tile);
  // Resizing clears the canvas; redraw now so there is no black flash.
  if (lastState && !gl.isContextLost()) renderer.render(lastState);
}

new ResizeObserver(() => resize()).observe(stage);
window.addEventListener('orientationchange', () => setTimeout(resize, 200));
matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`).addEventListener?.('change', () => resize());

// ---------- clock (starts at the first rendered frame) ----------
let t0 = 0;
let offset = reduced ? mesh.buildEnd + 2 : 0;
let clockStarted = false;
let last = performance.now();

function sceneTime(now) {
  if (FROZEN !== null) return FROZEN;
  if (!clockStarted) {
    clockStarted = true;
    t0 = now;
  }
  return (now - t0) / 1000 + offset;
}

function replay() {
  if (reduced) return;
  t0 = performance.now();
  clockStarted = true;
  offset = 0;
  messageEl.classList.remove('show');
}

motionQuery.addEventListener?.('change', (e) => {
  reduced = e.matches;
  particles = new Particles(mesh.palette, reduced, mesh.buildEnd);
  if (renderer) renderer.particles = particles;
  if (reduced) {
    offset = Math.max(sceneTime(performance.now()), mesh.buildEnd + 2);
    t0 = performance.now();
    code.showStatic();
  }
});

// ---------- input: drag to rotate, double tap to replay ----------
let dragId = null;
let dragYaw = 0;
let dragPitch = 0;
let lastX = 0;
let lastY = 0;
let moved = 0;
let lastTap = 0;
let lastTapX = 0;
let lastTapY = 0;

stage.addEventListener('pointerdown', (e) => {
  if (dragId !== null || (e.pointerType === 'mouse' && e.button !== 0)) return;
  dragId = e.pointerId;
  moved = 0;
  lastX = e.clientX;
  lastY = e.clientY;
  try {
    stage.setPointerCapture(e.pointerId);
  } catch {
    /* capture is optional */
  }
});
stage.addEventListener('pointermove', (e) => {
  if (e.pointerId !== dragId) return;
  const dx = e.clientX - lastX;
  const dy = e.clientY - lastY;
  lastX = e.clientX;
  lastY = e.clientY;
  moved += Math.abs(dx) + Math.abs(dy);
  dragYaw += dx * 0.008;
  dragPitch = Math.max(-0.35, Math.min(0.35, dragPitch + dy * 0.004));
});
const endDrag = (e) => {
  if (e.pointerId !== dragId) return;
  dragId = null;
  dragYaw = Math.atan2(Math.sin(dragYaw), Math.cos(dragYaw));
  if (e.type !== 'pointerup' || moved > 12) return;
  const now = performance.now();
  if (now - lastTap < 350 && Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) < 40) {
    replay();
    lastTap = 0;
  } else {
    lastTap = now;
    lastTapX = e.clientX;
    lastTapY = e.clientY;
  }
};
stage.addEventListener('pointerup', endDrag);
stage.addEventListener('pointercancel', endDrag);
// Keep the page from scrolling or zooming while touching it.
document.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('dblclick', (e) => e.preventDefault());

// ---------- main loop ----------
const code = new CodePanel(linesEl);
if (!codeEl.hidden) code.load();

let raf = 0;
let slowTime = 0;
let lastQualityChange = 0;
let ema = 16.7;
let frames = 0;
let minDt = 1000;
let minDtAge = 0;
const debug = {};
window.__bouquet = debug;

function smoothstep(a, b, x) {
  const k = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return k * k * (3 - 2 * k);
}

function frame(now) {
  raf = requestAnimationFrame(frame);
  const dtMs = Math.min(100, now - last);
  const dt = dtMs / 1000;
  last = now;
  const t = sceneTime(now);

  // Slow sway (about +/-25 degrees, 9 s per cycle) once the bouquet is built.
  const swayStart = mesh.buildEnd + 0.2;
  const amp = (reduced ? 0.05 : 0.436) * smoothstep(swayStart, swayStart + 2.5, t);
  const sway = params.has('still') ? 0 : amp * Math.sin(((t - swayStart) * Math.PI * 2) / 9);
  if (dragId === null) {
    dragYaw *= Math.exp(-dt * 2.2);
    dragPitch *= Math.exp(-dt * 2.6);
  }

  if (CONFIG.MESSAGE && t > 6) messageEl.classList.add('show');
  code.update(dt, t);

  if (renderer && !gl.isContextLost()) {
    lastState = {
      time: t,
      yaw: sway + dragYaw,
      pitch: dragPitch,
      beams: smoothstep(mesh.buildEnd, mesh.buildEnd + 2, t),
    };
    renderer.render(lastState);
  }

  // Adaptive quality: if frames are slower than the display refresh, lower the
  // backing-store resolution. A device capped at 30 Hz is not 'slow'.
  frames++;
  ema = ema * 0.94 + dtMs * 0.06;
  minDtAge += dt;
  if (dtMs < minDt || minDtAge > 3) {
    minDt = dtMs;
    minDtAge = 0;
  }
  const slow = ema > 22 && ema > minDt * 1.3;
  if (!FIXED_QUALITY && renderer && frames > 90 && slow) slowTime += dt;
  else slowTime = Math.max(0, slowTime - dt);
  if (slowTime > 1.2 && quality < QUALITY.length - 1 && now - lastQualityChange > 2500) {
    quality++;
    lastQualityChange = now;
    slowTime = 0;
    resize();
  }
  debug.time = t;
  debug.fps = Math.round(1000 / ema);
  debug.quality = quality;
  debug.cols = renderer ? renderer.fbW : 0;
  debug.rows = renderer ? renderer.fbH : 0;
  debug.vertices = mesh.vertexCount;
  debug.triangles = mesh.index.length / 3;
}

function startLoop() {
  if (raf) return;
  last = performance.now();
  raf = requestAnimationFrame(frame);
}
function stopLoop() {
  cancelAnimationFrame(raf);
  raf = 0;
}

// Pause while the tab is hidden; resume where it stopped.
let hiddenAt = document.hidden ? performance.now() : 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    hiddenAt = performance.now();
    stopLoop();
  } else {
    if (hiddenAt && clockStarted) t0 += performance.now() - hiddenAt;
    hiddenAt = 0;
    frames = 0;
    startLoop();
  }
});

// WebGL context loss: stop drawing, then rebuild every GL resource on restore.
// If it is never restored, show the static image rather than a dead canvas.
let lostTimer = 0;
canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  renderer = null;
  clearTimeout(lostTimer);
  lostTimer = setTimeout(() => {
    if (!renderer) showFallback();
  }, 3000);
});
canvas.addEventListener('webglcontextrestored', () => {
  clearTimeout(lostTimer);
  if (createRenderer()) {
    document.documentElement.classList.remove('nogl');
    resize();
  } else {
    showFallback();
  }
});

if (renderer) {
  resize();
  startLoop();
} else {
  // Still type the code even without WebGL.
  const tick = (now) => {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    code.update(dt, sceneTime(now));
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
