// Canvas 2D renderer for the background polyhedron scene.
//
// A wireframe icosahedron (see scene-geometry.ts) drawn with points and
// lines, slowly rotating behind every page. Three effective states:
//
//   ambient    — blurred and faint on blog/other pages
//   portfolio  — sharper, on the portfolio home
//   focus      — full intensity; unfolds into a geodesic sphere and links
//                the mouse pointer to nearby vertices (triggered by focus
//                requests, e.g. from the portfolio page in a later task)
//
// No DOM geometry libraries: plain Canvas 2D plus the math in
// scene-geometry.ts. Rotation is driven by `Date.now()` so it continues
// seamlessly across page navigations: the canvas persists
// (`transition:persist` in Scene.astro) and `syncScenePage()` — run on
// `astro:after-swap` — glides it to the new page's state via the existing
// lerp, with no redraw from scratch and no afterimage.

import {
  buildGeometry,
  positions,
  type Geometry,
} from './scene-geometry.ts';

type SceneState = 'ambient' | 'portfolio' | 'focus';

interface Targets {
  /** Morph parameter fed to `positions()` (0 = icosahedron, 1 = sphere). */
  m: number;
  /** Radius in CSS pixels. */
  R: number;
  /** Centre in CSS pixels. */
  cx: number;
  cy: number;
  /** Frame-rate cap. */
  fps: number;
  /** Internal resolution multiplier on top of dpr. */
  res: number;
  /** Gaussian blur in CSS pixels, written to the canvas every frame. */
  blur: number;
  /** Canvas opacity (0–1), written to the canvas every frame. */
  alpha: number;
}

interface Projected {
  x: number;
  y: number;
  z: number;
}

interface Pulse {
  i: number;
  j: number;
  /** `performance.now()` timestamp when the pulse started. */
  start: number;
}

const LERP_MS = 250;
const PULSE_DURATION = 900;
const PULSE_MIN_GAP = 1600;
const PULSE_MAX_GAP = 3000;
const POINTER_LINK_RADIUS = 180;
const POINTER_LINK_MAX = 3;
const TAU = Math.PI * 2;

let canvas: HTMLCanvasElement | null = null;
let ctx: CanvasRenderingContext2D | null = null;
let geometry: Geometry | null = null;
let inited = false;
let logged = false;

// --- state -----------------------------------------------------------------

let baseState: SceneState = 'ambient';
/** Set from `?scene=ambient|portfolio|focus`; forces the effective state. */
let forcedState: SceneState | null = null;
const focusKeys = new Set<string>();
const pulseTimers = new Map<string, ReturnType<typeof setTimeout>>();

let currentState: SceneState = 'ambient';
let targets: Targets = { m: 0, R: 0, cx: 0, cy: 0, fps: 30, res: 0.5, blur: 8, alpha: 0.35 };
/** Values that lerp toward `targets` every frame. */
const cur = { m: 0, R: 0, cx: 0, cy: 0, blur: 8, alpha: 0.35 };

// --- colours ---------------------------------------------------------------

let fgColor = '#1a1c1e';
let accentColor = '#009c39';

// --- canvas ----------------------------------------------------------------

let scale = 1; // device pixels per CSS pixel (dpr × resolution factor)
let cssW = 0;
let cssH = 0;

// --- animation loop ----------------------------------------------------------

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
let reduced = reduceMotion.matches;
let running = false;
let rafId = 0;
let lastDraw = -Infinity;
let lastFrame = 0;
/** Fixed rotation time for the static frame under reduced motion. */
let staticT = 0;

// --- pulses ------------------------------------------------------------------

let pulses: Pulse[] = [];
let nextPulseAt = 0;

// --- pointer -----------------------------------------------------------------

const pointerFine = window.matchMedia('(pointer: fine)');
let pointerX = 0;
let pointerY = 0;
let pointerSeen = false;

// --- state helpers -------------------------------------------------------------

function computeEffective(): SceneState {
  if (forcedState) return forcedState;
  if (baseState === 'portfolio' && focusKeys.size > 0) return 'focus';
  return baseState;
}

/** Re-read the current page's scene configuration: the base state from
 * `<html data-scene-base>` and the optional `?scene=` override. */
function readPageState() {
  baseState =
    document.documentElement.dataset.sceneBase === 'portfolio'
      ? 'portfolio'
      : 'ambient';

  // `?scene=ambient|portfolio|focus` forces the effective state (testing).
  const forced = new URLSearchParams(window.location.search).get('scene');
  forcedState =
    forced === 'ambient' || forced === 'portfolio' || forced === 'focus'
      ? forced
      : null;
}

/** Drop every focus the previous page may have left (the canvas persists
 * across navigations): focus keys and their pulse timers. */
function clearFocus() {
  focusKeys.clear();
  for (const timer of pulseTimers.values()) clearTimeout(timer);
  pulseTimers.clear();
}

function stateTargets(state: SceneState): Targets {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const t: Targets = {
    m: 0,
    R: 0,
    cx: 0,
    cy: 0,
    fps: 30,
    res: 0.5,
    blur: 8,
    alpha: 0.35,
  };
  // 1.5 is the maximum perspective scale (`3 / (3 + z)` with z → -1), so
  // `vw - 1.5 * R - margin` keeps the nearest vertices inside the viewport.
  if (state === 'ambient') {
    t.m = 0;
    t.R = Math.min(vw, vh) * 0.34;
    t.cx = Math.min(vw * 0.8, vw - 1.5 * t.R - 16);
    t.cy = vh * 0.7;
    t.fps = 30;
    t.res = 0.5;
    t.blur = 8;
    t.alpha = 0.35;
  } else if (state === 'portfolio') {
    t.m = 0.25;
    t.R = Math.min(vw, vh) * 0.28;
    t.cx = Math.min(vw * 0.72, vw - 1.5 * t.R - 24);
    t.cy = vh * 0.45;
    t.fps = 60;
    t.res = 1;
    t.blur = 0;
    t.alpha = 0.5;
  } else {
    // Focus: the portfolio radius scaled up by 1.15, same centre.
    t.m = 1;
    t.R = Math.min(vw, vh) * 0.28 * 1.15;
    t.cx = Math.min(vw * 0.72, vw - 1.5 * t.R - 24);
    t.cy = vh * 0.45;
    t.fps = 60;
    t.res = 1;
    t.blur = 0;
    t.alpha = 0.9;
  }
  // Narrow viewports: lower-centred, wider, and no pointer links.
  if (vw < 640) {
    t.cx = vw * 0.7;
    t.cy = vh * 0.78;
    t.R = vw * 0.45;
  }
  return t;
}

function snapToTargets() {
  cur.m = targets.m;
  cur.R = targets.R;
  cur.cx = targets.cx;
  cur.cy = targets.cy;
  cur.blur = targets.blur;
  cur.alpha = targets.alpha;
}

/** Recompute the effective state, write it to `<html data-scene>`, resize. */
function applyState(snap: boolean) {
  currentState = computeEffective();
  document.documentElement.dataset.scene = currentState;
  targets = stateTargets(currentState);
  if (snap || reduced) snapToTargets();
  resizeCanvas();
  if (reduced) draw();
}

/** Re-sync the scene to the current page after a client-side navigation
 * (`astro:after-swap`). The canvas and the animation loop persist, so the
 * shape simply glides — the existing lerp in `loop()` moves `m`, `R`, `cx`
 * and `cy` (plus `blur` and `alpha`, which `draw()` writes to the canvas
 * inline each frame) to the new page's targets, with no snap and no CSS
 * transition to cancel. `applyState` writes the new `data-scene` (other
 * code may read it) while the canvas stays alive. */
export function syncScenePage() {
  readPageState();
  clearFocus();
  applyState(false);
}

function resizeCanvas() {
  if (!canvas) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.round(cssW * dpr * targets.res));
  const h = Math.max(1, Math.round(cssH * dpr * targets.res));
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  scale = dpr * targets.res;
}

// --- focus requests --------------------------------------------------------------

export function requestFocus(key: string) {
  // Focus requests on ambient pages (or while the URL forces a state) are
  // ignored.
  if (forcedState || baseState !== 'portfolio') return;
  focusKeys.add(key);
  applyState(false);
}

export function releaseFocus(key: string) {
  const timer = pulseTimers.get(key);
  if (timer !== undefined) {
    clearTimeout(timer);
    pulseTimers.delete(key);
  }
  if (!focusKeys.has(key)) return;
  focusKeys.delete(key);
  applyState(false);
}

export function pulseFocus(key: string, ms: number) {
  if (forcedState || baseState !== 'portfolio') return;
  focusKeys.add(key);
  // Calling again restarts the timer.
  const existing = pulseTimers.get(key);
  if (existing !== undefined) clearTimeout(existing);
  pulseTimers.set(
    key,
    setTimeout(() => {
      pulseTimers.delete(key);
      releaseFocus(key);
    }, ms),
  );
  applyState(false);
}

// --- colours -----------------------------------------------------------------------

function readColors() {
  const styles = getComputedStyle(document.documentElement);
  fgColor = styles.getPropertyValue('--fg').trim() || fgColor;
  accentColor = styles.getPropertyValue('--accent').trim() || accentColor;
}

// --- animation loop ------------------------------------------------------------------

function schedulePulse(now: number) {
  nextPulseAt = now + PULSE_MIN_GAP + Math.random() * (PULSE_MAX_GAP - PULSE_MIN_GAP);
}

function startLoop() {
  if (running || reduced) return;
  running = true;
  const now = performance.now();
  lastFrame = now;
  lastDraw = -Infinity; // draw immediately on the first frame
  schedulePulse(now);
  rafId = requestAnimationFrame(loop);
}

function stopLoop() {
  if (!running) return;
  running = false;
  cancelAnimationFrame(rafId);
}

function loop(now: number) {
  if (!running) return;
  rafId = requestAnimationFrame(loop);
  // Skip frames to honour the fps cap.
  if (now - lastDraw < 1000 / targets.fps) return;
  const dt = now - lastFrame;
  lastFrame = now;
  lastDraw = now;
  // Lerp current values toward the targets.
  const k = 1 - Math.exp(-dt / LERP_MS);
  cur.m += (targets.m - cur.m) * k;
  cur.R += (targets.R - cur.R) * k;
  cur.cx += (targets.cx - cur.cx) * k;
  cur.cy += (targets.cy - cur.cy) * k;
  cur.blur += (targets.blur - cur.blur) * k;
  cur.alpha += (targets.alpha - cur.alpha) * k;
  draw();
}

// --- drawing ---------------------------------------------------------------------------

/** Depth alpha: nearer (z = -1) is brighter than farther (z = 1). */
function depthAlpha(z: number): number {
  return 0.55 + (0.12 - 0.55) * ((z + 1) / 2);
}

function draw() {
  if (!ctx || !geometry || !canvas) return;
  // Rotation is time-based so it continues across page navigations.
  const t = reduced ? staticT : Date.now();
  const yaw = t * 0.00011;
  const pitch = 0.45 + 0.25 * Math.sin(t * 0.00005);
  const roll = 0.1 * Math.sin(t * 0.00003);

  // Rotate (yaw → pitch → roll), then perspective-project.
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const cosP = Math.cos(pitch);
  const sinP = Math.sin(pitch);
  const cosR = Math.cos(roll);
  const sinR = Math.sin(roll);
  const pts = positions(geometry, cur.m);
  const proj: Projected[] = new Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0, z0] = pts[i];
    const x1 = x0 * cosY + z0 * sinY;
    const z1 = -x0 * sinY + z0 * cosY;
    const y2 = y0 * cosP - z1 * sinP;
    const z2 = y0 * sinP + z1 * cosP;
    const x3 = x1 * cosR - y2 * sinR;
    const y3 = x1 * sinR + y2 * cosR;
    const s = 3 / (3 + z2);
    proj[i] = {
      x: cur.cx + x3 * cur.R * s,
      y: cur.cy + y3 * cur.R * s,
      z: z2,
    };
  }

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(scale, 0, 0, scale, 0, 0);

  // Blur/opacity are driven here, not by CSS: the persisted canvas is
  // re-inserted during the swap, which cancels CSS transitions, so the
  // loop's lerp is what glides them between page states.
  canvas.style.filter =
    cur.blur > 0.05 ? `blur(${cur.blur.toFixed(2)}px)` : 'none';
  canvas.style.opacity = cur.alpha.toFixed(3);

  // Lines.
  ctx.lineWidth = 1;
  ctx.strokeStyle = fgColor;
  for (const line of geometry.lines) {
    const a = proj[line.i];
    const b = proj[line.j];
    let alpha = depthAlpha((a.z + b.z) / 2);
    if (line.kind === 'inner') alpha *= cur.m;
    if (alpha <= 0.004) continue;
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  // Points.
  ctx.fillStyle = fgColor;
  for (let i = 0; i < proj.length; i++) {
    const p = proj[i];
    let alpha = depthAlpha(p.z);
    // Midpoints fade in as the sphere unfolds.
    if (i >= 12) alpha *= 0.3 + 0.7 * cur.m;
    if (alpha <= 0.004) continue;
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 1.5 + 1.5 * ((1 - p.z) / 2), 0, TAU);
    ctx.fill();
  }

  // Pulses: a dot travels along a random line every 1.6–3 s.
  if (!reduced) {
    const clock = performance.now();
    if (clock >= nextPulseAt) {
      const lines = geometry.lines;
      const line = lines[(Math.random() * lines.length) | 0];
      pulses.push({ i: line.i, j: line.j, start: clock });
      schedulePulse(clock);
    }
    pulses = pulses.filter((p) => clock - p.start < PULSE_DURATION);
    if (pulses.length > 0) {
      ctx.save();
      ctx.shadowBlur = 8;
      ctx.shadowColor = accentColor;
      ctx.fillStyle = accentColor;
      ctx.globalAlpha = 1;
      for (const p of pulses) {
        const k = (clock - p.start) / PULSE_DURATION;
        const a = proj[p.i];
        const b = proj[p.j];
        ctx.beginPath();
        ctx.arc(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, 2.5, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  // Pointer links: focus state only, on wide viewports with a fine pointer,
  // and never under reduced motion.
  if (
    !reduced &&
    currentState === 'focus' &&
    cssW >= 640 &&
    pointerFine.matches &&
    pointerSeen
  ) {
    const near: { idx: number; d: number }[] = [];
    for (let i = 0; i < proj.length; i++) {
      const d = Math.hypot(proj[i].x - pointerX, proj[i].y - pointerY);
      if (d < POINTER_LINK_RADIUS) near.push({ idx: i, d });
    }
    near.sort((p, q) => p.d - q.d);
    ctx.strokeStyle = accentColor;
    ctx.lineWidth = 1;
    for (const n of near.slice(0, POINTER_LINK_MAX)) {
      const p = proj[n.idx];
      ctx.globalAlpha = 0.6 * (1 - n.d / POINTER_LINK_RADIUS);
      ctx.beginPath();
      ctx.moveTo(pointerX, pointerY);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
    }
    // Hollow node at the pointer.
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.arc(pointerX, pointerY, 3, 0, TAU);
    ctx.stroke();
  }

  ctx.globalAlpha = 1;
}

// --- resize -----------------------------------------------------------------------------

let resizePending = false;

function handleResize() {
  if (!canvas) return;
  cssW = canvas.clientWidth || window.innerWidth;
  cssH = canvas.clientHeight || window.innerHeight;
  targets = stateTargets(currentState);
  resizeCanvas();
  if (reduced) {
    snapToTargets();
    draw();
  }
}

// --- init -------------------------------------------------------------------------------

export function initScene(el: HTMLCanvasElement) {
  if (inited) return;
  inited = true;
  canvas = el;
  const context = canvas.getContext('2d');
  if (!context) return;
  ctx = context;
  geometry = buildGeometry();

  readPageState();
  readColors();
  cssW = canvas.clientWidth || window.innerWidth;
  cssH = canvas.clientHeight || window.innerHeight;
  staticT = Date.now();
  // `applyState` snaps to targets, resizes the canvas, and (under reduced
  // motion) draws the one static frame.
  applyState(true);
  // Draw the first frame synchronously: the canvas is on screen right away
  // (it persists across navigations), so nothing may flash empty.
  draw();
  if (!reduced) startLoop();

  // Focus requests from other pages, without importing this module.
  window.addEventListener('scene:focus', (event) => {
    const detail = (event as CustomEvent<{ key?: string; ms?: number }>).detail;
    if (!detail || typeof detail.key !== 'string') return;
    if (typeof detail.ms === 'number') pulseFocus(detail.key, detail.ms);
    else requestFocus(detail.key);
  });
  window.addEventListener('scene:release', (event) => {
    const detail = (event as CustomEvent<{ key?: string }>).detail;
    if (!detail || typeof detail.key !== 'string') return;
    releaseFocus(detail.key);
  });
  // A full focus reset without re-reading the page state (the base cannot
  // change while the page is live): dispatched by the portfolio page when
  // it is about to be swapped out.
  window.addEventListener('scene:reset', () => {
    clearFocus();
    applyState(false);
  });

  window.addEventListener('pointermove', (event) => {
    pointerX = event.clientX;
    pointerY = event.clientY;
    pointerSeen = true;
  });

  window.addEventListener('themechange', () => {
    readColors();
    if (reduced) draw();
  });
  window
    .matchMedia('(prefers-color-scheme: dark)')
    .addEventListener('change', () => {
      readColors();
      if (reduced) draw();
    });

  reduceMotion.addEventListener('change', (event) => {
    reduced = event.matches;
    if (reduced) {
      stopLoop();
      staticT = Date.now();
      snapToTargets();
      draw();
    } else {
      startLoop();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (reduced) return;
    if (document.hidden) stopLoop();
    else startLoop();
  });

  // Resize is rAF-throttled.
  window.addEventListener('resize', () => {
    if (resizePending) return;
    resizePending = true;
    requestAnimationFrame(() => {
      resizePending = false;
      handleResize();
    });
  });

  if (import.meta.env.DEV && !logged) {
    logged = true;
    console.log(
      `[scene] vertices=${geometry.base.length + geometry.mids.length} lines=${geometry.lines.length}`,
    );
  }
}