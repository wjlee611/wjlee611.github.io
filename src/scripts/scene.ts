// Canvas 2D renderer for the background constellation scene.
//
// A wireframe icosahedron (see scene-geometry.ts) that morphs into a
// 42-point geodesic sphere, drawn behind every page. Two effective states:
//
//   ambient    — blurred and faint on blog/other pages (icosahedron, m = 0)
//   portfolio  — sharp and bright, the full sphere (m = 1): the shape acts
//                as a constellation whose vertices can carry labels and act
//                as portfolio items
//
// Orientation is a unit quaternion `q` (module state). `draw()` rotates
// every vertex by `q`, then applies the perspective `s = 3 / (3 + z)`
// (z = -1 is nearest the viewer). On top of the orientation:
//
//   - a slow auto-rotation about the screen Y axis (ω = 0.11 rad/s),
//   - pointer drag (about the screen axes) with release inertia,
//   - shortest-arc slerps that bring a chosen vertex to the front
//     (`focusVertex`, used by `scene:select`),
//   - touch/pen presses get a larger hit radius (22 px vs 14 px for fine
//     pointers); the radius follows the last pointer event's type.
//
// The canvas persists across page navigations (`transition:persist` in
// Scene.astro) and `syncScenePage()` — run on `astro:after-swap` — glides it
// to the new page's state via the existing lerp, with no redraw from
// scratch and no afterimage.
//
// Event API on `window` (CustomEvent, `detail` as below):
//   IN  scene:nodes       { nodes: { vertex, label, kind: 'major'|'minor' }[] }
//                         replaces the label set (empty array clears)
//   IN  scene:select      { vertex: number | null; focus?: boolean }
//                         selected vertex (default focus: true → focusVertex)
//   IN  scene:highlight   { vertices: number[] }   highlighted set (clears)
//   IN  scene:anchor      { x: number; y: number } | null
//                         screen point (CSS px) the selection connects to
//   IN  scene:stage       { cx, cy, R, horizon?, ceiling?, front?,
//                           reflection? } | null
//                         "dome" placement in CSS px (viewport coords):
//                         centre (cx, cy), radius R. `horizon` (a viewport
//                         y) clips the sphere to the part ABOVE the line:
//                         a 32 px gradient fade erases everything between
//                         horizon - 32 and horizon (nothing below it),
//                         labels and hit-tests ignore vertices at or below
//                         horizon - 8, presses at/below the horizon are
//                         ignored — while the anchor line and its node
//                         still draw unclipped across it (they connect the
//                         vertex to a card below the horizon). `reflection`
//                         (boolean, default false) turns the area below the
//                         horizon into a water surface: the band above the
//                         line is copied mirrored below it in 3 px
//                         horizontal strips, each shifted sideways by a
//                         slowly drifting sine ripple (a static ripple
//                         under reduced motion), drawn at low alpha and
//                         faded out with depth. `ceiling`
//                         (a viewport y) hides the sphere's upper half
//                         behind the page header: drawing is NOT clipped
//                         at it (the sphere simply continues behind /
//                         off-screen), but labels and hit-tests ignore
//                         vertices above ceiling + 8, and presses at/above
//                         the ceiling are ignored.
//                         `front` (a direction, normalised; default
//                         [0, 0, -1]) is where focused vertices are
//                         rotated to.
//                         The legacy rect { left, top, width, height }
//                         keeps working (detected by 'width'): centre =
//                         left + width/2, top + height/2, R = 0.34 ×
//                         min(width, height). null (or leaving the
//                         portfolio page) resets stage/horizon/ceiling/
//                         front/reflection.
//   IN  scene:interactive { on: boolean }  enables pointer handling
//   OUT scene:hover       { vertex: number | null }  hovered vertex changed
//   OUT scene:pick        { vertex: number | null }  click on a vertex
//
// No DOM geometry libraries: plain Canvas 2D plus the math in
// scene-geometry.ts.

import {
  buildGeometry,
  constellationSlots,
  positions,
  type Geometry,
  type Vec3,
} from './scene-geometry.ts';

type SceneState = 'ambient' | 'portfolio';

/** Unit quaternion `[w, x, y, z]` (Hamilton, w first). */
type Quat = [number, number, number, number];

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
  /** Gaussian blur in CSS pixels, written to the canvas inline style. */
  blur: number;
  /** Canvas opacity (0–1), written to the canvas inline style. */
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

interface SceneNode {
  label: string;
  kind: 'major' | 'minor';
}

/** Legacy `scene:stage` detail: a rect the shape is placed in. */
interface StageRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Dome placement: the new `scene:stage` format — explicit centre/radius
 *  in CSS px (viewport coords). */
interface StageDome {
  cx: number;
  cy: number;
  R: number;
}

/** The active stage placement: either `scene:stage` format. */
type Stage = { kind: 'rect'; rect: StageRect } | { kind: 'dome'; dome: StageDome };

/** In-flight focus rotation (see `focusVertex`). */
interface Slerp {
  from: Quat;
  to: Quat;
  /** `performance.now()` timestamp when the slerp started. */
  start: number;
}

const LERP_MS = 250;
const PULSE_DURATION = 900;
const PULSE_MIN_GAP = 1600;
const PULSE_MAX_GAP = 3000;
/** Auto-rotation speed about the screen Y axis, rad/s. */
const AUTO_SPIN = 0.11;
/** Drag rotation per pixel of pointer travel, rad/px. */
const DRAG_RAD_PER_PX = 0.005;
/** Pointer travel (px) beyond which a press becomes a drag, not a click. */
const DRAG_THRESHOLD = 4;
/** Release-inertia angular-velocity decay time constant, ms. */
const INERTIA_MS = 400;
/** Angular velocity below which inertia is considered over, rad/s. */
const SPIN_EPS = 0.002;
/** Focus slerp duration, ms. */
const FOCUS_SLERP_MS = 700;
/** Pointer hit-test radius for labelled vertices, px (fine pointers). */
const HIT_RADIUS = 14;
/** Hit-test radius for touch/pen pointers, px (fingers/stylus are less
 *  precise than a mouse). */
const HIT_RADIUS_TOUCH = 22;
/** Hit test / labels: vertices with z ≥ this are not front-facing. */
const FRONT_Z = 0.35;
/** Major labels draw while the vertex z is below this. */
const LABEL_Z = 0.25;
/** Dome mode: height of the horizon fade band, px. The sphere fades in
 *  (transparent → erased) over this distance above the horizon line. */
const HORIZON_FADE = 32;
/** Dome mode: labels and hit-tests ignore vertices within this many px of
 *  a stage boundary line — below the horizon (their dot/label would
 *  straddle the fade) and, in ceiling mode, above the ceiling (the hidden
 *  half of the sphere behind the header). */
const HORIZON_MARGIN = 8;
/** Water reflection (dome mode, `reflection` on): the band above the
 *  horizon is copied mirrored below it in strips of `REFLECT_STRIP` CSS
 *  px; the strip at depth `d` is shifted sideways by
 *  `sin(d * REFLECT_RIPPLE_FREQ + t * REFLECT_RIPPLE_TIME) *
 *  (REFLECT_RIPPLE_BASE + d * REFLECT_RIPPLE_GROWTH)` px; the depth fade
 *  ends at `min(REFLECT_FADE_MAX, (cssH - horizon) * REFLECT_FADE_RATIO)`.
 *  Nothing draws when less than `REFLECT_MIN_BELOW` px remain below the
 *  horizon. */
const REFLECT_STRIP = 3;
/** Upper bound on the reflection strip count per frame: when the visible
 *  span would need more than this many `REFLECT_STRIP`-tall strips, the
 *  strip height grows instead (see `drawReflection`), so the strip loop
 *  stays bounded at any viewport height. */
const REFLECT_MAX_STRIPS = 80;
/** Below this many px, no reflection (the water is too thin). */
const REFLECT_MIN_BELOW = 8;
/** Reflection alpha: dark theme slightly brighter than light. */
const REFLECT_ALPHA_DARK = 0.38;
const REFLECT_ALPHA_LIGHT = 0.28;
/** Ripple phase per px of depth, rad. */
const REFLECT_RIPPLE_FREQ = 0.09;
/** Ripple phase per ms of clock, rad. */
const REFLECT_RIPPLE_TIME = 0.0016;
/** Ripple shift at the horizon, px. */
const REFLECT_RIPPLE_BASE = 0.4;
/** Extra ripple shift per px of depth, px. */
const REFLECT_RIPPLE_GROWTH = 0.012;
/** Depth fade end, px (uncapped: the fade spans the whole water). */
const REFLECT_FADE_MAX = Infinity;
/** Depth fade end as a fraction of the space below the horizon. */
const REFLECT_FADE_RATIO = 1;
/** Touch devices: cap device px per CSS px; 1px line art looks the same,
 *  ~44% fewer pixels than 2x. */
const MAX_SCALE_COARSE = 1.5;
/** Alpha quantisation: 1/32 steps, so same-alpha primitives share one path. */
const ALPHA_LEVELS = 32;
const TAU = Math.PI * 2;
// The old time-based rotation rates, kept ONLY for the one-time initial
// orientation conversion (`initialQuaternion()`): the running rotation is
// quaternion-based now and nothing per-frame reads the clock.
const OLD_YAW_RATE = 0.00011;
const OLD_PITCH_RATE = 0.00005;
const OLD_ROLL_RATE = 0.00003;

let canvas: HTMLCanvasElement | null = null;
let ctx: CanvasRenderingContext2D | null = null;
/** Offscreen buffer for the water reflection: the band above the horizon
 *  is copied here ONCE per frame (device px), then the mirrored strips are
 *  drawn from the buffer instead of copying the canvas onto itself (see
 *  `drawReflection`). Created lazily on first use. */
let reflectBuf: HTMLCanvasElement | null = null;
let reflectCtx: CanvasRenderingContext2D | null = null;
let geometry: Geometry | null = null;
let inited = false;
let logged = false;

// --- state -----------------------------------------------------------------

let baseState: SceneState = 'ambient';
/** Set from `?scene=ambient|portfolio`; forces the effective state. */
let forcedState: SceneState | null = null;

let currentState: SceneState = 'ambient';
let targets: Targets = { m: 0, R: 0, cx: 0, cy: 0, fps: 30, res: 0.5, blur: 8, alpha: 0.35 };
/** Values that lerp toward `targets` every frame. */
const cur = { m: 0, R: 0, cx: 0, cy: 0, blur: 8, alpha: 0.35 };

// --- orientation ---------------------------------------------------------------

/** The scene orientation; `draw()` rotates every position by it. */
let q: Quat = [1, 0, 0, 0];
/** In-flight focus rotation, if any (pauses auto-rotation). */
let slerp: Slerp | null = null;
/** Screen-space angular velocity (rad/s) kept for release inertia. */
let spinVelY = 0;
let spinVelX = 0;

// --- colours ---------------------------------------------------------------

let fgColor = '#1a1c1e';
let accentColor = '#009c39';
/** Page mono font stack (read from `--font-mono`), for vertex labels. */
let monoFont = 'ui-monospace, SFMono-Regular, Menlo, monospace';

// --- canvas ----------------------------------------------------------------

let scale = 1; // device px per CSS px (dpr × resolution factor, capped on touch)
let cssW = 0;
let cssH = 0;
/** Canvas viewport position (CSS px), cached from the canvas' viewport
 *  rect in `handleResize()` / `initScene()` — pointer events must not
 *  force a layout read on every event. */
let canvasLeft = 0;
let canvasTop = 0;
/** Last-written canvas inline styles; `draw()` skips unchanged writes. */
let lastFilter = '';
let lastOpacity = '';

// --- animation loop ----------------------------------------------------------

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const coarsePointer = window.matchMedia('(pointer: coarse)');
let reduced = reduceMotion.matches;
let running = false;
let rafId = 0;
let lastDraw = -Infinity;
let lastFrame = 0;
/** Reduced motion has no loop: one scheduled frame shows a state change. */
let stillPending = false;

// --- pulses ------------------------------------------------------------------

let pulses: Pulse[] = [];
let nextPulseAt = 0;

// --- projected vertices (CSS px, refreshed every frame) -----------------------

let proj: Projected[] = [];

// --- constellation state (set through the window events) ----------------------

/** Labelled vertices: index → node. Replaced wholesale by `scene:nodes`. */
const nodes = new Map<number, SceneNode>();
/** Per-vertex label cache: upper-cased text + measured width (see
 *  `drawLabels`). Cleared when `scene:nodes` replaces the node set or
 *  `clearConstellation()` runs. */
const labelCache = new Map<number, { text: string; width: number }>();
let selected: number | null = null;
const highlighted = new Set<number>();
let anchor: { x: number; y: number } | null = null;
let stage: Stage | null = null;
/** Dome mode: viewport y below which the sphere is clipped. When set, the
 *  sphere (lines, points, rings/halos, labels, pulses) draws only above it,
 *  with a soft fade over the `HORIZON_FADE` px band ending at the line; the
 *  anchor line draws unclipped. `null` = no clip (today's behaviour). */
let horizon: number | null = null;
/** Ceiling mode: viewport y above which the sphere is hidden behind the
 *  page header. Drawing is NOT clipped at it (the sphere simply continues
 *  behind / off-screen), but labels and hit-tests ignore vertices above
 *  (ceiling + HORIZON_MARGIN), and presses at/above it are ignored.
 *  `null` = no ceiling. Cleared together with horizon/front. */
let ceiling: number | null = null;
/** Dome mode: the direction (unit vector) a focused vertex is rotated onto;
 *  `null` = the default [0, 0, -1] (straight at the viewer). */
let frontDir: Vec3 | null = null;
/** Dome mode: draw a mirrored water-surface reflection of the band above
 *  the horizon into the area below it (see `drawReflection`). Set through
 *  `scene:stage`'s `reflection` option; cleared with the other stage
 *  options. `false` = no reflection (today's behaviour). */
let reflection = false;
let interactive = false;

// --- pointer -----------------------------------------------------------------

let pointerX = 0;
let pointerY = 0;
/** `pointerType` of the last pointer event; touch/pen get the larger hit
 *  radius (hover via the loop uses the last type too). */
let lastPointerType = 'mouse';
/** True while the pointer is over the canvas (and interactive). */
let pointerOnCanvas = false;
let hovered: number | null = null;
/** One-shot hover frame scheduled under reduced motion. */
let hoverFramePending = false;

// Drag state: a press is a drag candidate until it travels > 4 px.
let dragCandidate = false;
let dragging = false;
let dragMoved = false;
let dragPointerId = -1;
let dragStartX = 0;
let dragStartY = 0;
let dragLastX = 0;
let dragLastY = 0;
/** `performance.now()` of the last processed drag move (velocity timing). */
let dragVelTime = 0;

// --- quaternion helpers --------------------------------------------------------

function quatMul(a: Quat, b: Quat): Quat {
  const [aw, ax, ay, az] = a;
  const [bw, bx, by, bz] = b;
  return [
    aw * bw - ax * bx - ay * by - az * bz,
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
  ];
}

function quatNormalize(quat: Quat): Quat {
  const len = Math.hypot(quat[0], quat[1], quat[2], quat[3]) || 1;
  return [quat[0] / len, quat[1] / len, quat[2] / len, quat[3] / len];
}

function quatFromAxisAngle(axis: Vec3, angle: number): Quat {
  const h = angle / 2;
  const s = Math.sin(h);
  return [Math.cos(h), axis[0] * s, axis[1] * s, axis[2] * s];
}

/** Rotate `v` by the unit quaternion `quat` (v' = q v q*). */
function quatRotate(quat: Quat, v: Vec3): Vec3 {
  const [w, x, y, z] = quat;
  const [vx, vy, vz] = v;
  // t = 2 (q_vec × v);  v' = v + w t + q_vec × t
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  return [
    vx + w * tx + (y * tz - z * ty),
    vy + w * ty + (z * tx - x * tz),
    vz + w * tz + (x * ty - y * tx),
  ];
}

/** Shortest-arc spherical interpolation between two unit quaternions. */
function quatSlerp(a: Quat, b: Quat, t: number): Quat {
  let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  let end: Quat = b;
  if (dot < 0) {
    // Take the shorter way around the 4-sphere.
    dot = -dot;
    end = [-b[0], -b[1], -b[2], -b[3]];
  }
  if (dot > 0.9995) {
    // Nearly identical: lerp is numerically safer than the trig path.
    return quatNormalize([
      a[0] + (end[0] - a[0]) * t,
      a[1] + (end[1] - a[1]) * t,
      a[2] + (end[2] - a[2]) * t,
      a[3] + (end[3] - a[3]) * t,
    ]);
  }
  const theta = Math.acos(Math.min(1, Math.max(-1, dot)));
  const sinTheta = Math.sin(theta);
  const wa = Math.sin((1 - t) * theta) / sinTheta;
  const wb = Math.sin(t * theta) / sinTheta;
  return [
    wa * a[0] + wb * end[0],
    wa * a[1] + wb * end[1],
    wa * a[2] + wb * end[2],
    wa * a[3] + wb * end[3],
  ];
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function cross3(u: Vec3, v: Vec3): Vec3 {
  return [
    u[1] * v[2] - u[2] * v[1],
    u[2] * v[0] - u[0] * v[2],
    u[0] * v[1] - u[1] * v[0],
  ];
}

/**
 * The orientation the OLD time-based rotation would have at this instant
 * (yaw → pitch → roll, roll applied last, as a quaternion product).
 * Evaluated once at init so the first frame looks exactly like the previous
 * scene; nothing per-frame reads the clock any more.
 */
function initialQuaternion(): Quat {
  const now = Date.now();
  const yaw = now * OLD_YAW_RATE;
  const pitch = 0.45 + 0.25 * Math.sin(now * OLD_PITCH_RATE);
  const roll = 0.1 * Math.sin(now * OLD_ROLL_RATE);
  return quatMul(
    quatFromAxisAngle([0, 0, 1], roll),
    quatMul(quatFromAxisAngle([1, 0, 0], pitch), quatFromAxisAngle([0, 1, 0], yaw)),
  );
}

// --- state helpers -------------------------------------------------------------

/** Re-read the current page's scene configuration: the base state from
 * `<html data-scene-base>` and the optional `?scene=` override. */
function readPageState() {
  baseState =
    document.documentElement.dataset.sceneBase === 'portfolio'
      ? 'portfolio'
      : 'ambient';

  // `?scene=ambient|portfolio` forces the effective state (testing).
  const forced = new URLSearchParams(window.location.search).get('scene');
  forcedState = forced === 'ambient' || forced === 'portfolio' ? forced : null;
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
    t.m = 0; // icosahedron
    t.R = Math.min(vw, vh) * 0.34;
    t.cx = Math.min(vw * 0.8, vw - 1.5 * t.R - 16);
    t.cy = vh * 0.7;
    t.fps = 30;
    t.res = 0.5;
    t.blur = 8;
    t.alpha = 0.35;
  } else {
    // Portfolio: the full 42-point geodesic sphere, sharp and bright.
    t.m = 1;
    t.R = Math.min(vw, vh) * 0.28;
    t.cx = Math.min(vw * 0.72, vw - 1.5 * t.R - 24);
    t.cy = vh * 0.45;
    t.fps = 60;
    t.res = 1;
    t.blur = 0;
    t.alpha = 0.9;
    // A page-set stage (`scene:stage`) places the shape explicitly: the
    // dome format gives cx/cy/R directly; the legacy rect derives them.
    if (stage) {
      if (stage.kind === 'dome') {
        t.cx = stage.dome.cx;
        t.cy = stage.dome.cy;
        t.R = stage.dome.R;
      } else {
        t.cx = stage.rect.left + stage.rect.width / 2;
        t.cy = stage.rect.top + stage.rect.height / 2;
        t.R = 0.34 * Math.min(stage.rect.width, stage.rect.height);
      }
    }
  }
  // Narrow viewports: lower-centred and wider (a stage rect still wins).
  if (vw < 640 && !stage) {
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
  currentState = forcedState ?? baseState;
  document.documentElement.dataset.scene = currentState;
  targets = stateTargets(currentState);
  if (snap || reduced) snapToTargets();
  resizeCanvas();
  if (reduced) draw();
}

/** Drop every constellation state the previous page may have left (the
 *  canvas persists across navigations). Called from `syncScenePage()` when
 *  the new page is not the portfolio. */
function clearConstellation() {
  nodes.clear();
  labelCache.clear();
  highlighted.clear();
  selected = null;
  anchor = null;
  stage = null;
  horizon = null;
  ceiling = null;
  frontDir = null;
  reflection = false;
  slerp = null;
  spinVelY = 0;
  spinVelX = 0;
  setInteractive(false);
}

/** Re-sync the scene to the current page after a client-side navigation
 * (`astro:after-swap`). The canvas and the animation loop persist, so the
 * shape simply glides — the existing lerp in `loop()` moves `m`, `R`, `cx`
 * and `cy` (plus `blur` and `alpha`, which `draw()` writes to the canvas
 * inline) to the new page's targets, with no snap and no CSS
 * transition to cancel. `applyState` writes the new `data-scene` (other
 * code may read it) while the canvas stays alive. */
export function syncScenePage() {
  readPageState();
  if ((forcedState ?? baseState) !== 'portfolio') clearConstellation();
  applyState(false);
}

function resizeCanvas() {
  if (!canvas) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  // Touch devices: cap device px per CSS px (see MAX_SCALE_COARSE).
  let s = dpr * targets.res;
  if (coarsePointer.matches) s = Math.min(s, MAX_SCALE_COARSE);
  const w = Math.max(1, Math.round(cssW * s));
  const h = Math.max(1, Math.round(cssH * s));
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  scale = s;
}

// --- focus ------------------------------------------------------------------------

/** Validate + normalise a `front` direction `[x, y, z]` from a
 *  `scene:stage` detail; `null` when missing/invalid (→ default front). */
function parseFront(v: unknown): Vec3 | null {
  if (!Array.isArray(v) || v.length !== 3) return null;
  const [x, y, z] = v;
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof z !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(z)
  ) {
    return null;
  }
  const len = Math.hypot(x, y, z);
  if (len < 1e-9) return null;
  return [x / len, y / len, z / len];
}

/** True when two parsed `front` directions are equal (both `null` = the
 *  default front). Both sides are normalised, so a small component-wise
 *  epsilon suffices. */
function sameFront(a: Vec3 | null, b: Vec3 | null): boolean {
  if (a === null || b === null) return a === null && b === null;
  return (
    Math.abs(a[0] - b[0]) < 1e-6 &&
    Math.abs(a[1] - b[1]) < 1e-6 &&
    Math.abs(a[2] - b[2]) < 1e-6
  );
}

/**
 * Rotate the shape so vertex `i` comes to the front direction: the stage's
 * `front` when set, else (0, 0, -1) — straight at the viewer. The
 * shortest-arc rotation from the CURRENT rotated position of the vertex is
 * premultiplied onto `q`, and the result is slerped to over
 * FOCUS_SLERP_MS with an ease-in-out. Under reduced motion the orientation
 * simply snaps.
 */
function focusVertex(i: number) {
  if (!geometry) return;
  const pts = positions(geometry, cur.m);
  // Current rotated position, normalised: midpoints are only unit-length at
  // m = 1, and the shortest-arc math below needs a unit vector.
  const raw = quatRotate(q, pts[i]);
  const rawLen = Math.hypot(raw[0], raw[1], raw[2]) || 1;
  const p: Vec3 = [raw[0] / rawLen, raw[1] / rawLen, raw[2] / rawLen];
  // `frontDir` is stored normalised (see `parseFront`); the default is the
  // old fixed behaviour.
  const target: Vec3 = frontDir ?? [0, 0, -1];
  const dot = p[0] * target[0] + p[1] * target[1] + p[2] * target[2];
  const axis = cross3(p, target);
  const axisLen = Math.hypot(axis[0], axis[1], axis[2]);
  let rot: Quat;
  if (axisLen < 1e-6) {
    if (dot > 0) return; // already facing front
    // Exactly behind: rotate 180° about any axis perpendicular to p.
    const ref: Vec3 =
      Math.abs(p[0]) <= Math.abs(p[1]) && Math.abs(p[0]) <= Math.abs(p[2])
        ? [1, 0, 0]
        : Math.abs(p[1]) <= Math.abs(p[2])
          ? [0, 1, 0]
          : [0, 0, 1];
    const perp = normalize3(cross3(p, ref));
    rot = quatFromAxisAngle(perp, Math.PI);
  } else {
    const angle = Math.acos(Math.min(1, Math.max(-1, dot)));
    rot = quatFromAxisAngle(
      [axis[0] / axisLen, axis[1] / axisLen, axis[2] / axisLen],
      angle,
    );
  }
  const to = quatMul(rot, q); // premultiply: rotation in screen space
  if (reduced) {
    q = to;
    slerp = null;
    redrawStill();
    return;
  }
  slerp = { from: q, to, start: performance.now() };
}

function normalize3(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

// --- colours -----------------------------------------------------------------------

function readColors() {
  const styles = getComputedStyle(document.documentElement);
  fgColor = styles.getPropertyValue('--fg').trim() || fgColor;
  accentColor = styles.getPropertyValue('--accent').trim() || accentColor;
}

function readFont() {
  const font = getComputedStyle(document.documentElement)
    .getPropertyValue('--font-mono')
    .trim();
  if (font) monoFont = font;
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
  updateOrientation(dt, now);
  // Hover hit-testing happens at most once per frame.
  if (interactive && !dragging && pointerOnCanvas) {
    setHover(hitTest(pointerX, pointerY));
  } else if (hovered !== null) {
    setHover(null);
  }
  draw();
}

/** Advance the orientation: focus slerp, auto-rotation, drag inertia. */
function updateOrientation(dt: number, now: number) {
  const dtSec = dt / 1000;
  // A focus slerp wins over everything else (and pauses auto-rotation).
  if (slerp) {
    const t = (now - slerp.start) / FOCUS_SLERP_MS;
    if (t >= 1) {
      q = slerp.to;
      slerp = null;
    } else {
      q = quatSlerp(slerp.from, slerp.to, easeInOutCubic(t));
    }
    return;
  }
  // Auto-rotation: slow spin about the screen Y axis, paused while a vertex
  // is selected or the shape is being dragged.
  if (selected === null && !dragging) {
    q = quatMul(quatFromAxisAngle([0, 1, 0], AUTO_SPIN * dtSec), q);
  }
  // Release inertia: the angular velocity from the last drag decays away.
  if (!dragging && (Math.abs(spinVelY) > SPIN_EPS || Math.abs(spinVelX) > SPIN_EPS)) {
    q = quatMul(
      quatFromAxisAngle([0, 1, 0], spinVelY * dtSec),
      quatMul(quatFromAxisAngle([1, 0, 0], spinVelX * dtSec), q),
    );
    const decay = Math.exp(-dt / INERTIA_MS);
    spinVelY *= decay;
    spinVelX *= decay;
    if (Math.abs(spinVelY) <= SPIN_EPS) spinVelY = 0;
    if (Math.abs(spinVelX) <= SPIN_EPS) spinVelX = 0;
  }
  // A pointer held still during a drag bleeds its velocity away, so a
  // release after a pause does not fling.
  if (dragging && now - dragVelTime > 100) {
    const decay = Math.exp(-dt / 120);
    spinVelY *= decay;
    spinVelX *= decay;
  }
}

/** Reduced motion has no loop: schedule the single frame that shows a state
 *  change. No-op while the loop runs (it draws every frame anyway). */
function redrawStill() {
  if (!reduced || running || stillPending) return;
  stillPending = true;
  requestAnimationFrame(() => {
    stillPending = false;
    draw();
  });
}

// --- drawing ---------------------------------------------------------------------------

/** Reusable per-frame batching buckets for lines and dots (see `draw`):
 *  index = alpha level + (accent ? ALPHA_LEVELS + 1 : 0). Reused every
 *  frame by setting `.length = 0` — no per-frame allocation. */
const lineBuckets: number[][] = Array.from(
  { length: 2 * (ALPHA_LEVELS + 1) },
  () => [],
);
const dotBuckets: number[][] = Array.from(
  { length: 2 * (ALPHA_LEVELS + 1) },
  () => [],
);

/** Depth alpha: nearer (z = -1) is brighter than farther (z = 1). */
function depthAlpha(z: number): number {
  return 0.55 + (0.12 - 0.55) * ((z + 1) / 2);
}

/**
 * Dot radius. Unlabelled vertices keep the original 1.5–3 px range;
 * labelled ones are slightly larger (major 3.5, minor 2.5 at the front),
 * all scaling linearly with depth (`depth`: 0 far, 1 near) like the
 * original formula.
 */
function vertexRadius(i: number, depth: number): number {
  const node = nodes.get(i);
  if (!node) return 1.5 + 1.5 * depth;
  return (node.kind === 'major' ? 3.5 : 2.5) * (0.5 + 0.5 * depth);
}

/** Accent ring `extra` px outside a vertex's dot. */
function drawVertexRing(i: number, extra: number, alpha: number) {
  if (!ctx) return;
  const p = proj[i];
  if (!p) return;
  const r = vertexRadius(i, (1 - p.z) / 2) + extra;
  ctx.strokeStyle = accentColor;
  ctx.globalAlpha = alpha;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, TAU);
  ctx.stroke();
}

/** Labels: an 8 px tick to the upper right, then the text — mirrored to the
 *  upper left (tick upper-left, text right-aligned to the left of the tick
 *  end) when the text would end beyond `cssW - 8`, so labels near the right
 *  viewport edge stay fully on screen. */
function drawLabels() {
  if (!ctx) return;
  ctx.textBaseline = 'middle';
  ctx.font = `11px ${monoFont}`;
  // `letterSpacing` is ignored where unsupported.
  ctx.letterSpacing = '1px';
  for (const [i, node] of nodes) {
    const p = proj[i];
    if (!p) continue;
    // Dome mode: no labels at/below the horizon fade band.
    if (horizon !== null && p.y > horizon - HORIZON_MARGIN) continue;
    // Ceiling mode: no labels in the hidden band above the ceiling.
    if (ceiling !== null && p.y < ceiling + HORIZON_MARGIN) continue;
    if (node.kind === 'major') {
      // Major labels only while the vertex is front-facing.
      if (p.z >= LABEL_Z) continue;
    } else if (i !== hovered && i !== selected && !highlighted.has(i)) {
      // Minor labels only for hovered / selected / highlighted vertices.
      continue;
    }
    const alpha = depthAlpha(p.z);
    const d = vertexRadius(i, (1 - p.z) / 2) + 2;
    // Text + measured width are cached per vertex (the font is fixed above);
    // a miss recomputes both.
    let entry = labelCache.get(i);
    if (!entry) {
      const text = node.label.toUpperCase();
      entry = { text, width: ctx.measureText(text).width };
      labelCache.set(i, entry);
    }
    // Text is drawn 3 px past the tick's end; if that run would end beyond
    // cssW - 8, flip the whole label to the left side of the vertex.
    const flip = p.x + Math.SQRT1_2 * (d + 8) + 3 + entry.width > cssW - 8;
    const tx = flip ? -Math.SQRT1_2 : Math.SQRT1_2;
    const ty = -Math.SQRT1_2;
    ctx.strokeStyle = fgColor;
    ctx.fillStyle = fgColor;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = 1;
    ctx.textAlign = flip ? 'right' : 'left';
    ctx.beginPath();
    ctx.moveTo(p.x + tx * d, p.y + ty * d);
    ctx.lineTo(p.x + tx * (d + 8), p.y + ty * (d + 8));
    ctx.stroke();
    ctx.fillText(entry.text, p.x + tx * (d + 8) + (flip ? -3 : 3), p.y + ty * (d + 8));
  }
}

/** Water-surface reflection (dome mode, `reflection` on): copy the band
 *  above the horizon, mirrored vertically about the line, into the area
 *  below it. The band is copied ONCE per frame into an offscreen buffer
 *  (`reflectBuf`, device px, created lazily and resized on demand); the
 *  mirror then runs strip by strip FROM THE BUFFER — the canvas is never
 *  copied onto itself. The strip at depth `d` below the horizon samples
 *  the mirrored buffer rows at depth `d` above it and is shifted sideways
 *  by `sin(d * 0.09 + t * 0.0016) * (1 + d * 0.035)` px (t =
 *  `performance.now()`; under reduced motion t = 0, a static ripple). The
 *  reflection draws at low alpha (0.22 dark / 0.16 light — decided from the
 *  `.dark` class on `<html>`) and is faded out with depth by a
 *  `destination-out` gradient.
 *
 *  Mirroring needs a flip, and `drawImage` cannot flip without a transform
 *  (negative source/destination sizes do NOT mirror — the spec processes
 *  the pixels in the original direction), so during the strip loop the
 *  transform is set to the device-pixel mirror about the horizon,
 *  `setTransform(1, 0, 0, -1, 0, 2 * horizon * scale)`, with BOTH
 *  drawImage rectangles in canvas (device) pixels: the destination rect is
 *  given at the source rect's position and renders flipped below the line.
 *  The scene's `scale` transform is restored before returning. Only the
 *  band `[horizon - (cssH - horizon), horizon]` (clamped to ≥ 0) is
 *  mirrored; nothing draws when less than `REFLECT_MIN_BELOW` px remain
 *  below the horizon. The strips read the buffer — a snapshot of the band
 *  taken before this step draws — so they never sample pixels the
 *  reflection itself has written. */
function drawReflection() {
  if (!ctx || !canvas || horizon === null) return;
  const below = cssH - horizon;
  if (below < REFLECT_MIN_BELOW) return;
  // Band above the horizon to mirror, clamped to the canvas top.
  const bandH = Math.min(below, Math.max(0, horizon));
  if (bandH <= 0) return;
  // The depth fade ends here; strips past it would be fully erased anyway,
  // and REFLECT_MAX_STRIPS caps the strip count at any viewport height.
  const fadeEnd = Math.min(REFLECT_FADE_MAX, below * REFLECT_FADE_RATIO);
  const span = Math.min(bandH, fadeEnd);
  // Strip height: `REFLECT_STRIP`, grown only so the strip count stays at
  // or below `REFLECT_MAX_STRIPS`.
  const stripH = Math.max(REFLECT_STRIP, Math.ceil(span / REFLECT_MAX_STRIPS));
  const stripCount = Math.ceil(span / stripH);
  const t = reduced ? 0 : performance.now();
  // One canvas -> buffer copy per frame, BEFORE the globalAlpha /
  // mirror-transform changes below: the band above the horizon in device
  // px, identity transform on reflectCtx. The strips draw FROM the buffer,
  // so the canvas is never copied onto itself.
  if (!reflectBuf || !reflectCtx) {
    reflectBuf = document.createElement('canvas');
    reflectCtx = reflectBuf.getContext('2d');
  }
  if (!reflectBuf || !reflectCtx) return;
  const bufW = Math.max(1, Math.round(cssW * scale));
  const bufH = Math.max(1, Math.round(bandH * scale));
  if (reflectBuf.width !== bufW || reflectBuf.height !== bufH) {
    // Assigning width/height clears the buffer (and resets its state).
    reflectBuf.width = bufW;
    reflectBuf.height = bufH;
  } else {
    reflectCtx.clearRect(0, 0, bufW, bufH);
  }
  reflectCtx.drawImage(canvas, 0, (horizon - bandH) * scale, bufW, bufH, 0, 0, bufW, bufH);
  ctx.globalAlpha = document.documentElement.classList.contains('dark')
    ? REFLECT_ALPHA_DARK
    : REFLECT_ALPHA_LIGHT;
  // Device-pixel mirror about the horizon: user (x, y) → device (x,
  // 2 * horizon * scale - y).
  ctx.setTransform(1, 0, 0, -1, 0, 2 * horizon * scale);
  for (let k = 0; k < stripCount; k++) {
    const d0 = k * stripH;
    const d1 = Math.min(d0 + stripH, bandH);
    // Depth of the strip's middle, used for the ripple phase and shift.
    const d = (d0 + d1) / 2;
    const shift =
      Math.sin(d * REFLECT_RIPPLE_FREQ + t * REFLECT_RIPPLE_TIME) *
      (REFLECT_RIPPLE_BASE + d * REFLECT_RIPPLE_GROWTH);
    const sh = (d1 - d0) * scale;
    // Source: the strip's rows in the buffer — depth [d0, d1] below the
    // horizon maps to buffer rows [(bandH - d1) * scale, (bandH - d0) *
    // scale]. Destination: the same rows at the horizon, shifted sideways
    // — under the mirror transform it renders flipped at depth [d0, d1]
    // below the line.
    ctx.drawImage(
      reflectBuf,
      0,
      (bandH - d1) * scale,
      bufW,
      sh,
      shift * scale,
      (horizon - d1) * scale,
      bufW,
      sh
    );
  }
  // Restore the scene transform, then fade the reflection out with depth:
  // destination-out from transparent at the horizon to fully erased at
  // horizon + fadeEnd. Coordinates are CSS px; the transform carries
  // `scale` again.
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'destination-out';
  const fade = ctx.createLinearGradient(0, horizon, 0, horizon + fadeEnd);
  fade.addColorStop(0, 'rgba(0, 0, 0, 0)');
  fade.addColorStop(1, 'rgba(0, 0, 0, 1)');
  ctx.fillStyle = fade;
  ctx.fillRect(0, horizon, cssW, fadeEnd);
  ctx.globalCompositeOperation = 'source-over';
}

function draw() {
  if (!ctx || !geometry || !canvas) return;
  // Rotate by the orientation quaternion, then perspective-project.
  const pts = positions(geometry, cur.m);
  proj = new Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    const [x, y, z] = quatRotate(q, pts[i]);
    const s = 3 / (3 + z);
    proj[i] = {
      x: cur.cx + x * cur.R * s,
      y: cur.cy + y * cur.R * s,
      z,
    };
  }

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(scale, 0, 0, scale, 0, 0);

  // Blur/opacity are driven here, not by CSS: the persisted canvas is
  // re-inserted during the swap, which cancels CSS transitions, so the
  // loop's lerp is what glides them between page states. The inline
  // styles are written only when the value actually changes.
  const filter = cur.blur > 0.05 ? `blur(${cur.blur.toFixed(2)}px)` : 'none';
  if (filter !== lastFilter) {
    canvas.style.filter = filter;
    lastFilter = filter;
  }
  const opacity = cur.alpha.toFixed(3);
  if (opacity !== lastOpacity) {
    canvas.style.opacity = opacity;
    lastOpacity = opacity;
  }

  // Lines. Lines touching the hovered vertex, and lines whose both ends are
  // highlighted, draw in the accent colour. Batched by (colour, quantised
  // alpha): every same-alpha primitive shares one path and one stroke.
  ctx.lineWidth = 1;
  for (const bucket of lineBuckets) bucket.length = 0;
  for (const line of geometry.lines) {
    const a = proj[line.i];
    const b = proj[line.j];
    let alpha = depthAlpha((a.z + b.z) / 2);
    if (line.kind === 'inner') alpha *= cur.m;
    if (alpha <= 0.004) continue;
    const accent =
      (hovered !== null && (line.i === hovered || line.j === hovered)) ||
      (highlighted.has(line.i) && highlighted.has(line.j));
    const level = Math.round(alpha * ALPHA_LEVELS);
    if (level === 0) continue;
    lineBuckets[level + (accent ? ALPHA_LEVELS + 1 : 0)].push(a.x, a.y, b.x, b.y);
  }
  for (let idx = 0; idx < lineBuckets.length; idx++) {
    const bucket = lineBuckets[idx];
    if (bucket.length === 0) continue;
    const accent = idx >= ALPHA_LEVELS + 1;
    ctx.strokeStyle = accent ? accentColor : fgColor;
    ctx.globalAlpha = (accent ? idx - (ALPHA_LEVELS + 1) : idx) / ALPHA_LEVELS;
    ctx.beginPath();
    for (let k = 0; k < bucket.length; k += 4) {
      ctx.moveTo(bucket[k], bucket[k + 1]);
      ctx.lineTo(bucket[k + 2], bucket[k + 3]);
    }
    ctx.stroke();
  }

  // Points. Hovered / selected / highlighted vertices fill accent. Batched
  // by (colour, quantised alpha) like the lines: one path and one fill per
  // bucket.
  for (const bucket of dotBuckets) bucket.length = 0;
  for (let i = 0; i < proj.length; i++) {
    const p = proj[i];
    let alpha = depthAlpha(p.z);
    // Midpoints fade in as the sphere unfolds.
    if (i >= 12) alpha *= 0.3 + 0.7 * cur.m;
    if (alpha <= 0.004) continue;
    const accent = i === selected || i === hovered || highlighted.has(i);
    const level = Math.round(alpha * ALPHA_LEVELS);
    if (level === 0) continue;
    const r = vertexRadius(i, (1 - p.z) / 2);
    dotBuckets[level + (accent ? ALPHA_LEVELS + 1 : 0)].push(p.x, p.y, r);
  }
  for (let idx = 0; idx < dotBuckets.length; idx++) {
    const bucket = dotBuckets[idx];
    if (bucket.length === 0) continue;
    const accent = idx >= ALPHA_LEVELS + 1;
    ctx.fillStyle = accent ? accentColor : fgColor;
    ctx.globalAlpha = (accent ? idx - (ALPHA_LEVELS + 1) : idx) / ALPHA_LEVELS;
    ctx.beginPath();
    for (let k = 0; k < bucket.length; k += 3) {
      const x = bucket[k];
      const y = bucket[k + 1];
      const r = bucket[k + 2];
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
    ctx.fill();
  }

  // Hovered vertex: an accent ring just outside the dot.
  if (hovered !== null) drawVertexRing(hovered, 4, 1);

  // Selected vertex: filled accent (above) plus a softer halo ring. (The
  // anchor line draws after the horizon fade — see below.)
  if (selected !== null) drawVertexRing(selected, 7, 0.35);

  // Labels: in dome mode they draw AFTER the horizon erase and the water
  // reflection (see below) — they stay crisp over the fade band and sit
  // above the water — so here they only draw when there is no horizon.
  if (horizon === null) drawLabels();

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
      // No blur shadow (expensive on mobile): each pulse draws as a soft
      // halo (alpha 0.25, r = 6) under a solid core (alpha 1, r = 2.5),
      // both accent-coloured. Halos batch into one path, cores into
      // another.
      ctx.fillStyle = accentColor;
      ctx.globalAlpha = 0.25;
      ctx.beginPath();
      for (const p of pulses) {
        const k = (clock - p.start) / PULSE_DURATION;
        const a = proj[p.i];
        const b = proj[p.j];
        const x = a.x + (b.x - a.x) * k;
        const y = a.y + (b.y - a.y) * k;
        ctx.moveTo(x + 6, y);
        ctx.arc(x, y, 6, 0, TAU);
      }
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.beginPath();
      for (const p of pulses) {
        const k = (clock - p.start) / PULSE_DURATION;
        const a = proj[p.i];
        const b = proj[p.j];
        const x = a.x + (b.x - a.x) * k;
        const y = a.y + (b.y - a.y) * k;
        ctx.moveTo(x + 2.5, y);
        ctx.arc(x, y, 2.5, 0, TAU);
      }
      ctx.fill();
    }
  }

  // Horizon clip (dome mode): erase everything at/below the horizon with a
  // `destination-out` vertical gradient — transparent at `horizon - 32`,
  // opaque at `horizon` (the gradient pads opaque below the end stop) — so
  // the sphere fades softly into the line and nothing shows under it.
  // Coordinates are CSS px; the active transform carries `scale`.
  //
  // Dome-mode draw order: sphere (lines, points, rings, pulses) → horizon
  // erase → water reflection (when `reflection`) → labels → anchor.
  if (horizon !== null) {
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'destination-out';
    const fade = ctx.createLinearGradient(0, horizon - HORIZON_FADE, 0, horizon);
    fade.addColorStop(0, 'rgba(0, 0, 0, 0)');
    fade.addColorStop(1, 'rgba(0, 0, 0, 1)');
    ctx.fillStyle = fade;
    ctx.fillRect(0, horizon - HORIZON_FADE, cssW, cssH - horizon + HORIZON_FADE);
    ctx.globalCompositeOperation = 'source-over';

    // Water reflection: the band above the horizon, mirrored below the
    // line, rippling and fading out with depth.
    if (reflection) drawReflection();

    // Labels (dome mode): after the erase and the reflection.
    drawLabels();
  }

  // Anchor line + hollow node: drawn AFTER the fade, unclipped — the line
  // connects the selected vertex to a card below the horizon. The line
  // follows the vertex every frame.
  if (selected !== null) {
    const p = proj[selected];
    if (anchor && p) {
      ctx.strokeStyle = accentColor;
      ctx.globalAlpha = 1;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(anchor.x, anchor.y);
      ctx.stroke();
      // A small hollow node marks the anchor end.
      ctx.beginPath();
      ctx.arc(anchor.x, anchor.y, 3, 0, TAU);
      ctx.stroke();
    }
  }

  ctx.globalAlpha = 1;
}

// --- pointer handling -------------------------------------------------------------------

/** Pointer position in canvas-relative CSS pixels, from the cached canvas
 *  viewport position (`canvasLeft`/`canvasTop`, refreshed on resize/init). */
function canvasPoint(event: PointerEvent): { x: number; y: number } {
  return {
    x: event.clientX - canvasLeft,
    y: event.clientY - canvasTop,
  };
}

/**
 * Nearest front-facing LABELLED vertex within the hit radius of the point;
 * unlabelled vertices are not interactive. The radius is 22 px for touch/pen
 * (the last pointer event's type), 14 px otherwise. With a horizon set,
 * vertices at/below the fade band (`y > horizon - 8`) are ignored; with a
 * ceiling set, vertices in the hidden band above it (`y < ceiling + 8`)
 * are ignored — both hover (via the loop) and pick (via pointerup) go
 * through here.
 */
function hitTest(x: number, y: number): number | null {
  const radius =
    lastPointerType === 'touch' || lastPointerType === 'pen'
      ? HIT_RADIUS_TOUCH
      : HIT_RADIUS;
  let best: number | null = null;
  let bestDist = radius;
  for (const i of nodes.keys()) {
    const p = proj[i];
    if (!p || p.z >= FRONT_Z) continue;
    // Dome mode: vertices at/below the horizon fade band are not interactive.
    if (horizon !== null && p.y > horizon - HORIZON_MARGIN) continue;
    // Ceiling mode: vertices in the hidden band above the ceiling are not
    // interactive either.
    if (ceiling !== null && p.y < ceiling + HORIZON_MARGIN) continue;
    const d = Math.hypot(p.x - x, p.y - y);
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return best;
}

function setHover(i: number | null) {
  if (i === hovered) return;
  hovered = i;
  canvas?.classList.toggle('is-over-node', i !== null);
  window.dispatchEvent(new CustomEvent('scene:hover', { detail: { vertex: i } }));
}

/** One-shot hover frame for reduced motion (the loop handles it otherwise). */
function scheduleHoverFrame() {
  if (hoverFramePending) return;
  hoverFramePending = true;
  requestAnimationFrame(() => {
    hoverFramePending = false;
    if (!interactive || dragging || !pointerOnCanvas) return;
    const next = hitTest(pointerX, pointerY);
    if (next !== hovered) {
      setHover(next);
      draw();
    }
  });
}

function onPointerDown(event: PointerEvent) {
  if (!interactive || !canvas) return;
  if (dragCandidate || dragging) return; // one pointer at a time
  const pt = canvasPoint(event);
  lastPointerType = event.pointerType;
  // Dome mode: a press at/below the horizon belongs to the page content
  // below (detail cards), not the sphere — no drag, no capture, no pick.
  if (horizon !== null && pt.y >= horizon) return;
  // Ceiling mode: a press at/above the ceiling belongs to the page chrome
  // above (the header), not the sphere — no drag, no capture, no pick.
  if (ceiling !== null && pt.y <= ceiling) return;
  pointerX = pt.x;
  pointerY = pt.y;
  pointerOnCanvas = true;
  dragCandidate = true;
  dragMoved = false;
  dragPointerId = event.pointerId;
  dragStartX = dragLastX = pt.x;
  dragStartY = dragLastY = pt.y;
  dragVelTime = performance.now();
  try {
    canvas.setPointerCapture(event.pointerId);
  } catch {
    // Capture is best-effort (e.g. the pointer is already gone).
  }
}

function onPointerMove(event: PointerEvent) {
  if (!interactive) return;
  lastPointerType = event.pointerType;
  const pt = canvasPoint(event);
  pointerX = pt.x;
  pointerY = pt.y;
  pointerOnCanvas = true;
  if (dragCandidate || dragging) {
    if (event.pointerId !== dragPointerId) return;
    handleDragMove(pt.x, pt.y);
    return;
  }
  // Hover hit-testing is throttled to once per frame: the loop does it when
  // running; under reduced motion schedule a single frame instead.
  if (reduced) scheduleHoverFrame();
}

function handleDragMove(x: number, y: number) {
  const now = performance.now();
  const dx = x - dragLastX;
  const dy = y - dragLastY;
  dragLastX = x;
  dragLastY = y;
  if (!dragMoved) {
    // Below the threshold this is still a click candidate.
    if (Math.hypot(x - dragStartX, y - dragStartY) <= DRAG_THRESHOLD) {
      dragVelTime = now;
      return;
    }
    dragMoved = true;
    dragging = true;
    canvas?.classList.add('is-dragging');
    setHover(null);
  }
  const dtSec = Math.max(1 / 240, (now - dragVelTime) / 1000);
  dragVelTime = now;
  // Screen-space rotation: the front point follows the pointer (drag right
  // turns the shape right, drag down turns it down).
  const thY = -dx * DRAG_RAD_PER_PX;
  const thX = dy * DRAG_RAD_PER_PX;
  q = quatMul(
    quatFromAxisAngle([0, 1, 0], thY),
    quatMul(quatFromAxisAngle([1, 0, 0], thX), q),
  );
  // Smoothed angular velocity, used for the release inertia.
  spinVelY += (thY / dtSec - spinVelY) * 0.35;
  spinVelX += (thX / dtSec - spinVelX) * 0.35;
  if (reduced) draw(); // no loop: show the rotation right away
}

function endDrag(keepVelocity: boolean) {
  const wasDragging = dragging;
  dragging = false;
  dragCandidate = false;
  dragPointerId = -1;
  canvas?.classList.remove('is-dragging');
  if (!keepVelocity) {
    spinVelY = 0;
    spinVelX = 0;
  }
  return wasDragging;
}

function onPointerUp(event: PointerEvent) {
  if (!interactive) return;
  if (event.pointerId !== dragPointerId) return;
  const wasDragging = endDrag(true); // keep the velocity → inertia
  if (!wasDragging) {
    // A click (not a drag): pick the vertex under the pointer, if any.
    const pt = canvasPoint(event);
    pointerX = pt.x;
    pointerY = pt.y;
    const hit = hitTest(pt.x, pt.y);
    window.dispatchEvent(new CustomEvent('scene:pick', { detail: { vertex: hit } }));
  }
}

function onPointerCancel(event: PointerEvent) {
  if (event.pointerId !== dragPointerId) return;
  endDrag(false); // interrupted: no inertia
}

function onPointerLeave() {
  pointerOnCanvas = false;
  if (!dragging && !dragCandidate) setHover(null);
}

/** `scene:interactive {on}`: pointer handling on/off. Off ends any drag. */
function setInteractive(on: boolean) {
  if (on === interactive) return;
  interactive = on;
  if (on) {
    canvas?.classList.add('is-interactive');
  } else {
    if (dragPointerId !== -1 && canvas) {
      try {
        if (canvas.hasPointerCapture(dragPointerId)) {
          canvas.releasePointerCapture(dragPointerId);
        }
      } catch {
        // ignore
      }
    }
    endDrag(false);
    pointerOnCanvas = false;
    canvas?.classList.remove('is-interactive', 'is-over-node');
    setHover(null);
  }
}

// --- resize -----------------------------------------------------------------------------

let resizePending = false;

function handleResize() {
  if (!canvas) return;
  cssW = canvas.clientWidth || window.innerWidth;
  cssH = canvas.clientHeight || window.innerHeight;
  const rect = canvas.getBoundingClientRect();
  canvasLeft = rect.left;
  canvasTop = rect.top;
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
  readFont();
  cssW = canvas.clientWidth || window.innerWidth;
  cssH = canvas.clientHeight || window.innerHeight;
  const rect = canvas.getBoundingClientRect();
  canvasLeft = rect.left;
  canvasTop = rect.top;
  // First orientation: the old time-based formula evaluated once, so the
  // scene looks exactly like the previous one on the first frame.
  q = initialQuaternion();
  // `applyState` snaps to targets, resizes the canvas, and (under reduced
  // motion) draws the one static frame.
  applyState(true);
  // Draw the first frame synchronously: the canvas is on screen right away
  // (it persists across navigations), so nothing may flash empty.
  draw();
  if (!reduced) startLoop();

  // --- scene API (window events; see the module header) -----------------------
  window.addEventListener('scene:nodes', (event) => {
    const detail = (
      event as CustomEvent<{
        nodes?: { vertex: number; label: string; kind?: string }[];
      }>
    ).detail;
    if (!detail || !Array.isArray(detail.nodes)) return;
    nodes.clear();
    labelCache.clear();
    for (const n of detail.nodes) {
      if (!n || typeof n.vertex !== 'number' || typeof n.label !== 'string') {
        continue;
      }
      nodes.set(n.vertex, {
        label: n.label,
        kind: n.kind === 'minor' ? 'minor' : 'major',
      });
    }
    // A vertex that lost its label can no longer be hovered or picked.
    if (hovered !== null && !nodes.has(hovered)) setHover(null);
    redrawStill();
  });

  window.addEventListener('scene:select', (event) => {
    const detail = (
      event as CustomEvent<{ vertex?: number | null; focus?: boolean }>
    ).detail;
    if (!detail) return;
    const vertex = typeof detail.vertex === 'number' ? detail.vertex : null;
    selected = vertex;
    if (vertex !== null && detail.focus !== false) focusVertex(vertex);
    redrawStill();
  });

  window.addEventListener('scene:highlight', (event) => {
    const detail = (event as CustomEvent<{ vertices?: number[] }>).detail;
    if (!detail || !Array.isArray(detail.vertices)) return;
    highlighted.clear();
    const max = 12 + (geometry ? geometry.mids.length : 30);
    for (const v of detail.vertices) {
      if (Number.isInteger(v) && v >= 0 && v < max) highlighted.add(v);
    }
    redrawStill();
  });

  window.addEventListener('scene:anchor', (event) => {
    const detail = (event as CustomEvent<{ x?: number; y?: number } | null>).detail;
    anchor =
      detail && typeof detail.x === 'number' && typeof detail.y === 'number'
        ? { x: detail.x, y: detail.y }
        : null;
    redrawStill();
  });

  window.addEventListener('scene:stage', (event) => {
    const detail = (event as CustomEvent<Record<string, unknown> | null>).detail;
    // The front BEFORE this event, to tell whether it changed below.
    const prevFront = frontDir;
    if (!detail || typeof detail !== 'object') {
      // null (or junk): default placement, no horizon, no ceiling,
      // default front, no reflection.
      stage = null;
      horizon = null;
      ceiling = null;
      frontDir = null;
      reflection = false;
    } else {
      const num = (v: unknown): number | null =>
        typeof v === 'number' && Number.isFinite(v) ? v : null;
      // 'width' present → the legacy rect format { left, top, width,
      // height }; otherwise the dome format { cx, cy, R }. `horizon`,
      // `ceiling`, `front` and `reflection` are optional in either format.
      if ('width' in detail) {
        const left = num(detail.left);
        const top = num(detail.top);
        const width = num(detail.width);
        const height = num(detail.height);
        stage =
          left !== null && top !== null && width !== null && height !== null
            ? { kind: 'rect', rect: { left, top, width, height } }
            : null;
      } else {
        const cx = num(detail.cx);
        const cy = num(detail.cy);
        const R = num(detail.R);
        stage =
          cx !== null && cy !== null && R !== null
            ? { kind: 'dome', dome: { cx, cy, R } }
            : null;
      }
      horizon = num(detail.horizon);
      ceiling = num(detail.ceiling);
      frontDir = parseFront(detail.front);
      reflection = detail.reflection === true;
    }
    // The new placement feeds `stateTargets`; the loop lerps cx/cy/R to it.
    applyState(false);
    // A changed front re-targets an existing selection: the page may publish
    // the stage before its first `scene:select` (or re-publish it later),
    // and the selection must end up facing the NEW front — focusing against
    // the old one would leave the vertex stuck behind the horizon.
    if (selected !== null && !sameFront(prevFront, frontDir)) {
      focusVertex(selected);
      redrawStill();
    }
  });

  window.addEventListener('scene:interactive', (event) => {
    const detail = (event as CustomEvent<{ on?: boolean }>).detail;
    setInteractive(detail?.on === true);
  });

  // --- pointer handling on the canvas (gated by `interactive`) -----------------
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerCancel);
  canvas.addEventListener('pointerleave', onPointerLeave);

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
    const slots = constellationSlots(geometry);
    console.log(
      `[scene] vertices=${geometry.base.length + geometry.mids.length} lines=${geometry.lines.length} slots=top:${slots.top}/bottom:${slots.bottom}/band:${slots.band.length}`,
    );
  }
}