// Tests for `constellationSlots()` in src/scripts/scene-geometry.ts.
//
// Runs with plain Node (≥ 23.6 strips the types from the .ts import):
//   node scripts/test-scene-geometry.mjs
// Prints `OK` and exits 0 when every assertion holds, otherwise throws.
import {
  buildGeometry,
  constellationSlots,
} from '../src/scripts/scene-geometry.ts';

const g = buildGeometry();
const s = constellationSlots(g);

function assert(cond, msg) {
  if (!cond) throw new Error(`test-scene-geometry: ${msg}`);
}

const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
const edgeKey = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);
const edgeSet = new Set(g.edges.map(([a, b]) => edgeKey(a, b)));
const adjacent = (a, b) => edgeSet.has(edgeKey(a, b));

// 1. top/bottom are antipodal (and top is 0).
assert(s.top === 0, 'top must be vertex 0');
assert(
  Math.abs(dot(g.base[s.top], g.base[s.bottom]) + 1) < 1e-9,
  `top (${s.top}) and bottom (${s.bottom}) are not antipodal`,
);

// 2. upper/lower/top/bottom are 12 distinct corners in 0–11.
assert(s.upper.length === 5 && s.lower.length === 5, 'each ring needs 5 corners');
const corners = [s.top, s.bottom, ...s.upper, ...s.lower];
assert(
  corners.every((c) => Number.isInteger(c) && c >= 0 && c < 12),
  'corner indices must be integers in 0–11',
);
assert(new Set(corners).size === 12, 'the 12 corners must be distinct');

// 3. every upper[k] is adjacent to upper[k±1] (and likewise for lower).
for (let k = 0; k < 5; k++) {
  assert(
    adjacent(s.upper[k], s.upper[(k + 1) % 5]),
    `upper[${k}] and upper[${(k + 1) % 5}] are not adjacent`,
  );
  assert(
    adjacent(s.lower[k], s.lower[(k + 1) % 5]),
    `lower[${k}] and lower[${(k + 1) % 5}] are not adjacent`,
  );
}

// 4. band: 10 distinct midpoint vertices; consecutive band edges share a
//    corner (closed cycle); every band edge joins the two rings.
assert(s.band.length === 10, 'band must have 10 entries');
assert(new Set(s.band).size === 10, 'band midpoints must be distinct');
const isUpper = new Set(s.upper);
const isLower = new Set(s.lower);
for (let k = 0; k < 10; k++) {
  const mid = s.band[k];
  assert(
    Number.isInteger(mid) && mid >= 12 && mid < 12 + g.mids.length,
    `band[${k}] = ${mid} is not a midpoint vertex index`,
  );
  const [a, b] = g.edges[mid - 12];
  const joinsRings =
    (isUpper.has(a) && isLower.has(b)) || (isUpper.has(b) && isLower.has(a));
  assert(joinsRings, `band[${k}] edge (${a},${b}) does not join the rings`);
  const next = g.edges[s.band[(k + 1) % 10] - 12];
  const shares = a === next[0] || a === next[1] || b === next[0] || b === next[1];
  assert(
    shares,
    `band edges ${k} and ${(k + 1) % 10} share no corner`,
  );
}

// 5. every incident list has exactly the 5 midpoints of the corner's edges.
assert(s.incident.length === 12, 'incident must cover all 12 corners');
for (let v = 0; v < 12; v++) {
  assert(s.incident[v].length === 5, `incident[${v}] must have 5 entries`);
  const expected = g.edges
    .map(([a, b], e) => (a === v || b === v ? 12 + e : -1))
    .filter((m) => m >= 0);
  assert(
    s.incident[v].length === expected.length &&
      s.incident[v].every((m, i) => m === expected[i]),
    `incident[${v}] does not match the corner's incident edges`,
  );
}

console.log('OK');