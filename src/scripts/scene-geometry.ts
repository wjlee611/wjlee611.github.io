// Pure geometry for the background polyhedron scene (no DOM).
//
// The scene is an icosahedron that can morph into a frequency-2 geodesic
// sphere. Vertex index space used for drawing:
//   0–11   base icosahedron vertices
//   12–41  edge midpoints (index `12 + edgeIndex`)
//
// This file must stay type-strippable by Node (no enums, namespaces, or
// parameter properties) so it can be imported directly with plain `node`.

export type Vec3 = [number, number, number];

export type LineKind = 'half' | 'inner';

export interface SceneLine {
  /** Index of the start vertex. */
  i: number;
  /** Index of the end vertex. */
  j: number;
  kind: LineKind;
}

export interface Geometry {
  /** The 12 normalized icosahedron vertices. */
  base: Vec3[];
  /** The 30 edges, as pairs of base-vertex indices. */
  edges: [number, number][];
  /** The 20 triangular faces, as triples of base-vertex indices. */
  faces: [number, number, number][];
  /** One entry per edge: the two base vertices it connects. */
  mids: { a: number; b: number }[];
  /**
   * The 120 drawing lines: 60 `'half'` lines (each edge split at its
   * midpoint) plus 60 `'inner'` lines (the midpoint triangle of each face).
   */
  lines: SceneLine[];
}

const PHI = (1 + Math.sqrt(5)) / 2;

/** Scale a vector to unit length. */
function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / len, v[1] / len, v[2] / len];
}

/** Edge lookup key for an unordered vertex pair (a < b). */
function pairKey(a: number, b: number): number {
  return a < b ? a * 12 + b : b * 12 + a;
}

export function buildGeometry(): Geometry {
  // The 12 icosahedron vertices: (0, ±1, ±φ), (±1, ±φ, 0), (±φ, 0, ±1),
  // normalized to unit length.
  const base: Vec3[] = [];
  for (const s of [1, -1]) {
    for (const t of [1, -1]) {
      base.push(normalize([0, s, t * PHI]));
      base.push(normalize([s, t * PHI, 0]));
      base.push(normalize([s * PHI, 0, t]));
    }
  }

  // Edges: the vertex pairs at the minimum pairwise distance (exactly 30).
  let minDist = Infinity;
  for (let a = 0; a < 12; a++) {
    for (let b = a + 1; b < 12; b++) {
      const va = base[a];
      const vb = base[b];
      const d = Math.hypot(va[0] - vb[0], va[1] - vb[1], va[2] - vb[2]);
      if (d < minDist) minDist = d;
    }
  }
  const edges: [number, number][] = [];
  const edgeIndex = new Map<number, number>();
  for (let a = 0; a < 12; a++) {
    for (let b = a + 1; b < 12; b++) {
      const va = base[a];
      const vb = base[b];
      const d = Math.hypot(va[0] - vb[0], va[1] - vb[1], va[2] - vb[2]);
      if (d < minDist * 1.000001) {
        edgeIndex.set(pairKey(a, b), edges.length);
        edges.push([a, b]);
      }
    }
  }

  // Faces: vertex triples that are pairwise edges (exactly 20).
  const faces: [number, number, number][] = [];
  for (let a = 0; a < 12; a++) {
    for (let b = a + 1; b < 12; b++) {
      for (let c = b + 1; c < 12; c++) {
        if (
          edgeIndex.has(pairKey(a, b)) &&
          edgeIndex.has(pairKey(a, c)) &&
          edgeIndex.has(pairKey(b, c))
        ) {
          faces.push([a, b, c]);
        }
      }
    }
  }

  // One midpoint entry per edge.
  const mids = edges.map(([a, b]) => ({ a, b }));

  // The 120 drawing lines.
  const lines: SceneLine[] = [];
  // Each edge (a, b) with midpoint m is drawn as two half lines.
  edges.forEach(([a, b], e) => {
    const m = 12 + e;
    lines.push({ i: a, j: m, kind: 'half' });
    lines.push({ i: m, j: b, kind: 'half' });
  });
  // Each face (a, b, c) contributes its midpoint triangle.
  for (const [a, b, c] of faces) {
    const mab = 12 + (edgeIndex.get(pairKey(a, b)) as number);
    const mbc = 12 + (edgeIndex.get(pairKey(b, c)) as number);
    const mca = 12 + (edgeIndex.get(pairKey(a, c)) as number);
    lines.push({ i: mab, j: mbc, kind: 'inner' });
    lines.push({ i: mbc, j: mca, kind: 'inner' });
    lines.push({ i: mca, j: mab, kind: 'inner' });
  }

  return { base, edges, faces, mids, lines };
}

export interface ConstellationSlots {
  /** Pole vertex index (always 0). */
  top: number;
  /** The antipode of `top`. */
  bottom: number;
  /**
   * The 5 corners adjacent to `top`, in angular order around the top–bottom
   * axis. Consecutive entries are icosahedron neighbours (a pentagon).
   */
  upper: number[];
  /** The 5 corners adjacent to `bottom`, same axis and rotational
   * direction as `upper`. */
  lower: number[];
  /**
   * The 10 midpoint vertex indices (`12 + edgeIndex`) of the edges that
   * connect the two rings, in ring order: a closed zig-zag cycle in which
   * consecutive edges share a corner.
   */
  band: number[];
  /**
   * For each corner 0–11: the 5 midpoint vertex indices (`12 + edgeIndex`)
   * of the edges incident to it, in edge-index order.
   */
  incident: number[][];
}

function dot3(u: Vec3, v: Vec3): number {
  return u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
}

function cross3(u: Vec3, v: Vec3): Vec3 {
  return [
    u[1] * v[2] - u[2] * v[1],
    u[2] * v[0] - u[0] * v[2],
    u[0] * v[1] - u[1] * v[0],
  ];
}

/**
 * The constellation slots of the icosahedron: a top pole (vertex 0) and its
 * antipode, the two pentagonal rings of corners around them, the zig-zag
 * band of midpoint vertices between the rings, and the incident-edge
 * midpoints of every corner. Pure and type-strippable (tested by
 * `scripts/test-scene-geometry.mjs`).
 */
export function constellationSlots(g: Geometry): ConstellationSlots {
  const top = 0;
  // `bottom`: the vertex closest to `-base[top]` — exactly its antipode.
  let bottom = 1;
  let bestDot = Infinity;
  for (let i = 1; i < g.base.length; i++) {
    const d = dot3(g.base[top], g.base[i]);
    if (d < bestDot) {
      bestDot = d;
      bottom = i;
    }
  }

  // Edge adjacency.
  const adj: number[][] = g.base.map(() => []);
  for (const [a, b] of g.edges) {
    adj[a].push(b);
    adj[b].push(a);
  }

  // Angular frame around the top–bottom axis; both rings are ordered in the
  // same rotational direction around it.
  const axis = normalize([
    g.base[bottom][0] - g.base[top][0],
    g.base[bottom][1] - g.base[top][1],
    g.base[bottom][2] - g.base[top][2],
  ]);
  let ref: Vec3 = [1, 0, 0];
  if (Math.abs(dot3(axis, ref)) > 0.9) ref = [0, 1, 0];
  const u = normalize(cross3(axis, ref));
  const v = cross3(axis, u); // unit: axis and u are unit and perpendicular
  const angleOf = (idx: number): number =>
    Math.atan2(dot3(g.base[idx], v), dot3(g.base[idx], u));
  /** Signed angular delta in (-180°, 180°]. */
  const delta = (from: number, to: number): number => {
    let d = ((to - from) * 180) / Math.PI;
    while (d > 180) d -= 360;
    while (d <= -180) d += 360;
    return d;
  };

  const ring = (pole: number): number[] =>
    adj[pole].slice().sort((p, q) => angleOf(p) - angleOf(q));
  const upper = ring(top);
  const lower = ring(bottom);
  const isUpper = new Set(upper);
  const isLower = new Set(lower);

  // The zig-zag cycle between the rings: from each corner step to the
  // opposite-ring neighbour that lies ahead in angular order. The icosahedron
  // offsets the rings by half a step (36°), so exactly one candidate is
  // ahead at every step and the walk closes after 10 edges.
  const edgeIndexOf = new Map<number, number>();
  g.edges.forEach(([a, b], e) => edgeIndexOf.set(pairKey(a, b), e));
  const band: number[] = [];
  let prev = -1;
  let cur = upper[0];
  for (let step = 0; step < 10; step++) {
    const ac = angleOf(cur);
    let pick = -1;
    let bestDelta = 0;
    for (const nb of adj[cur]) {
      const inOtherRing =
        (isUpper.has(nb) && isLower.has(cur)) || (isLower.has(nb) && isUpper.has(cur));
      if (!inOtherRing || nb === prev) continue;
      const d = delta(ac, angleOf(nb));
      if (d > 0 && (pick === -1 || d < bestDelta)) {
        pick = nb;
        bestDelta = d;
      }
    }
    if (pick === -1) throw new Error('constellationSlots: no ring neighbour ahead');
    band.push(12 + (edgeIndexOf.get(pairKey(cur, pick)) as number));
    prev = cur;
    cur = pick;
  }
  if (cur !== upper[0]) {
    throw new Error('constellationSlots: band is not a closed cycle');
  }

  // Incident midpoints per corner, in edge-index order.
  const incident: number[][] = g.base.map((_, vertex) =>
    g.edges
      .map(([a, b], e) => (a === vertex || b === vertex ? 12 + e : -1))
      .filter((m) => m >= 0),
  );

  return { top, bottom, upper, lower, band, incident };
}

/**
 * The 42 vertex positions for a morph parameter `m` in [0, 1].
 *
 * Base vertices (0–11) are unchanged. The midpoint of edge (a, b) at index
 * `12 + e` is `lerp((a+b)/2, normalize((a+b)/2), m)`:
 *
 * - `m = 0`: midpoints sit on the edge chords, so the half lines are
 *   collinear with the original edges — it looks exactly like an
 *   icosahedron.
 * - `m = 1`: midpoints are pushed onto the unit sphere — a frequency-2
 *   geodesic sphere (42 points, 120 lines, 80 faces).
 */
export function positions(g: Geometry, m: number): Vec3[] {
  const out: Vec3[] = new Array(g.base.length + g.mids.length);
  for (let i = 0; i < g.base.length; i++) {
    const v = g.base[i];
    out[i] = [v[0], v[1], v[2]];
  }
  g.mids.forEach(({ a, b }, e) => {
    const va = g.base[a];
    const vb = g.base[b];
    const mx = (va[0] + vb[0]) / 2;
    const my = (va[1] + vb[1]) / 2;
    const mz = (va[2] + vb[2]) / 2;
    const len = Math.hypot(mx, my, mz);
    out[12 + e] = [
      mx + (mx / len - mx) * m,
      my + (my / len - my) * m,
      mz + (mz / len - mz) * m,
    ];
  });
  return out;
}