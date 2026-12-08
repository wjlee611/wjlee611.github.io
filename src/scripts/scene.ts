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
// seamlessly across page navigations (the canvas carries
// `view-transition-name: scene`).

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
let targets: Targets = { m: 0, R: 0, cx: 0, cy: 0, fps: 30, res: 0.5 };
/** Values that lerp toward `targets` every frame. */
const cur = { m: 0, R: 0, cx: 0, cy: 0 };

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

// --- cross-document handoff -----------------------------------------------------

/** sessionStorage key carrying the leaving page's scene state. */
const HANDOFF_KEY = 'scene-handoff';
/** A handoff at least this old is ignored (the navigation did not complete). */
const HANDOFF_MAX_AGE_MS = 2000;

interface SavedScene {
  m: number;
  R: number;
  cx: number;
  cy: number;
  state: SceneState;
  vw: number;
  vh: number;
  t: number;
}

/** True while the `data-scene` attribute write is deferred, so a pending
 * handoff state switch is not overwritten by `applyState`. */
let stateAttrDeferred = false;
/** Set once a usable handoff has been applied (debug log). */
let handoffUsed = false;
/** `document.prerendering` at init time (debug log). */
let prerenderedAtInit = false;

// --- state helpers -------------------------------------------------------------

function computeEffective(): SceneState {
  if (forcedState) return forcedState;
  if (baseState === 'portfolio' && focusKeys.size > 0) return 'focus';
  return baseState;
}

function stateTargets(state: SceneState): Targets {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const t: Targets = { m: 0, R: 0, cx: 0, cy: 0, fps: 30, res: 0.5 };
  // 1.5 is the maximum perspective scale (`3 / (3 + z)` with z → -1), so
  // `vw - 1.5 * R - margin` keeps the nearest vertices inside the viewport.
  if (state === 'ambient') {
    t.m = 0;
    t.R = Math.min(vw, vh) * 0.34;
    t.cx = Math.min(vw * 0.8, vw - 1.5 * t.R - 16);
    t.cy = vh * 0.7;
    t.fps = 30;
    t.res = 0.5;
  } else if (state === 'portfolio') {
    t.m = 0.25;
    t.R = Math.min(vw, vh) * 0.28;
    t.cx = Math.min(vw * 0.72, vw - 1.5 * t.R - 24);
    t.cy = vh * 0.45;
    t.fps = 60;
    t.res = 1;
  } else {
    // Focus: the portfolio radius scaled up by 1.15, same centre.
    t.m = 1;
    t.R = Math.min(vw, vh) * 0.28 * 1.15;
    t.cx = Math.min(vw * 0.72, vw - 1.5 * t.R - 24);
    t.cy = vh * 0.45;
    t.fps = 60;
    t.res = 1;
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
}

/** Recompute the effective state, write it to `<html data-scene>`, resize.
 * While a handoff state switch is pending (`stateAttrDeferred`), the
 * attribute write is skipped so the CSS filter/opacity transition can run
 * from the old state to the new one (see `applySceneHandoff`). */
function applyState(snap: boolean) {
  currentState = computeEffective();
  if (!stateAttrDeferred) document.documentElement.dataset.scene = currentState;
  targets = stateTargets(currentState);
  if (snap || reduced) snapToTargets();
  resizeCanvas();
  if (reduced) draw();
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

// --- cross-document handoff: save / read / apply ---------------------------------

/** Write the current scene state for the next page's `initScene`, so the
 * destination can glide the shape in from here instead of snapping. */
function saveHandoff() {
  try {
    sessionStorage.setItem(
      HANDOFF_KEY,
      JSON.stringify({
        m: cur.m,
        R: cur.R,
        cx: cur.cx,
        cy: cur.cy,
        state: currentState,
        vw: window.innerWidth,
        vh: window.innerHeight,
        t: Date.now(),
      }),
    );
  } catch {}
}

/** Read and REMOVE the handoff written by the leaving page. Returns null
 * when absent, malformed, stale (the navigation did not complete), from a
 * different viewport size, or unusable (reduced motion / forced state). */
function readHandoff(): SavedScene | null {
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(HANDOFF_KEY);
    sessionStorage.removeItem(HANDOFF_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  let saved: SavedScene;
  try {
    saved = JSON.parse(raw) as SavedScene;
  } catch {
    return null;
  }
  if (
    typeof saved.m !== 'number' ||
    typeof saved.R !== 'number' ||
    typeof saved.cx !== 'number' ||
    typeof saved.cy !== 'number' ||
    typeof saved.t !== 'number' ||
    (saved.state !== 'ambient' && saved.state !== 'portfolio' && saved.state !== 'focus')
  ) {
    return null;
  }
  if (Date.now() - saved.t >= HANDOFF_MAX_AGE_MS) return null;
  if (saved.vw !== window.innerWidth || saved.vh !== window.innerHeight) return null;
  if (reduced || forcedState) return null;
  return saved;
}

/** Apply a usable handoff: start the shape at the old page's values (the
 * targets stay the new page's, so the lerp in `loop()` glides it across)
 * and run the CSS filter/opacity transition from the old state to the new
 * one by showing the old `data-scene` first and switching two frames later. */
function applySceneHandoff() {
  const saved = readHandoff();
  if (!saved) return;
  handoffUsed = true;
  if (saved.state !== currentState) {
    document.documentElement.dataset.scene = saved.state;
    stateAttrDeferred = true;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        stateAttrDeferred = false;
        document.documentElement.dataset.scene = currentState;
      }),
    );
  }
  cur.m = saved.m;
  cur.R = saved.R;
  cur.cx = saved.cx;
  cur.cy = saved.cy;
}

// --- first-frame marker + debug log -----------------------------------------------

/** Append this page's view-transition timings to `sessionStorage['vtlog']`
 * (last 20 entries). No-op unless the inline script in BaseLayout created
 * `window.__vtlog` (only when `localStorage.vtdebug` is set). */
function writeVtLog() {
  const log = window.__vtlog;
  if (!log) return;
  try {
    log.firstDrawAt = Math.round(performance.now());
    log.handoff = handoffUsed;
    log.prerendered = prerenderedAtInit;
    let entries: unknown[] = [];
    try {
      const raw = sessionStorage.getItem('vtlog');
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) entries = parsed;
      }
    } catch {}
    entries.push(log);
    if (entries.length > 20) entries = entries.slice(entries.length - 20);
    sessionStorage.setItem('vtlog', JSON.stringify(entries));
  } catch {}
}

/** Called right after the FIRST `draw()` of a page: tells the BaseLayout
 * hold script that the new canvas has painted (it can release the old scene
 * snapshot) and records the debug log entry. */
function markDrawn() {
  window.__sceneDrawn = true;
  const hold = window.__sceneHold;
  if (hold) {
    try {
      hold.finish();
    } catch {}
    const log = window.__vtlog;
    if (log) log.holdFinishedAt = Math.round(performance.now());
  }
  writeVtLog();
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

  baseState =
    document.documentElement.dataset.sceneBase === 'portfolio'
      ? 'portfolio'
      : 'ambient';

  // `?scene=ambient|portfolio|focus` forces the effective state (testing).
  const forced = new URLSearchParams(window.location.search).get('scene');
  if (forced === 'ambient' || forced === 'portfolio' || forced === 'focus') {
    forcedState = forced;
  }

  readColors();
  cssW = canvas.clientWidth || window.innerWidth;
  cssH = canvas.clientHeight || window.innerHeight;
  staticT = Date.now();
  prerenderedAtInit = document.prerendering === true;
  // `applyState` snaps to targets, resizes the canvas, and (under reduced
  // motion) draws the one static frame.
  applyState(true);

  if (prerenderedAtInit) {
    // Speculation Rules prerender: the document is hidden and rAF is
    // paused, so defer the handoff read and the first draw until the
    // document becomes visible — the first visible frame must use the
    // current time and the handed-over state.
    window.addEventListener(
      'prerenderingchange',
      () => {
        applySceneHandoff();
        draw();
        markDrawn();
        if (!reduced) startLoop();
      },
      { once: true },
    );
  } else {
    // Cross-document navigation handoff: start the shape at the old page's
    // values so the lerp in `loop()` glides it to this page's targets.
    applySceneHandoff();
    // Draw the first frame synchronously: the view transition may end
    // before the first rAF fires (module scripts can run after first
    // render), and the hold script in BaseLayout keeps the old scene
    // snapshot visible until `markDrawn()` sets `window.__sceneDrawn`.
    draw();
    markDrawn();
    if (!reduced) startLoop();
  }

  // Cross-document handoff: save the scene state while leaving, so the
  // destination page can glide the shape in from here (`pagehide` covers
  // navigations where `pageswap` does not fire).
  window.addEventListener('pageswap', saveHandoff);
  window.addEventListener('pagehide', saveHandoff);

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