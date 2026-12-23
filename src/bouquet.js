// Procedural geometry for the tulip bouquet.
// Every part is a parametric surface turned into a triangle grid with
// normals, vertex colour and baked ambient occlusion. Grids are then cut
// into small chunks; each chunk gets a start time and a random offset so
// the vertex shader can fly it into place during the build animation.

import { CONFIG } from './config.js';

// Floats per vertex:
// pos3 normal3 colour3 | aoFront aoBack kind | chunkCentre3 start | flyOffset3 spin | appear
export const STRIDE = 21;
export const KIND = { PAPER: 0, PETAL: 1, GREEN: 2, RIBBON: 3, FILLER: 4 };

// When each part starts flying in (first chunk, last chunk), in seconds.
export const TIMELINE = {
  skirt: [0.6, 1.15],
  cone: [1.0, 2.0],
  stems: [1.85, 2.35],
  leaves: [2.15, 2.55],
  tulips: [2.45, 3.5],
  filler: [3.4, 3.75],
  ribbonBand: [3.95, 3.95],
  ribbonKnot: [4.05, 4.05],
  ribbonLoop: [4.05, 4.15],
  ribbonTail: [4.1, 4.2],
};
export const FLIGHT = 0.75;

const TAU = Math.PI * 2;
const WAIST_Y = -0.3;
const WAIST_R = 0.07;
const CONE_H = 0.98;
const DOME_C = [0, 0.48, 0.04];
const DOME_R = 0.58;
const TIE = [0, WAIST_Y, 0];
const DOME_TILT = 0.06;

// ---------- small vector helpers ----------
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const mix = (a, b, t) => a + (b - a) * t;
const mix3 = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

// Seeded random generator: same seed, same bouquet.
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Cheap deterministic noise for paper speckle.
const hash2 = (x, y) => {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
};

const randUnit = (rng) => {
  const z = rng() * 2 - 1;
  const a = rng() * TAU;
  const r = Math.sqrt(1 - z * z);
  return [r * Math.cos(a), z, r * Math.sin(a)];
};

function hex(h) {
  const n = parseInt(h.replace('#', ''), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

// ---------- colours ----------
const NAMED = {
  'soft pink': ['#d86f8f', '#f0a3b9', '#fde7df'],
  pink: ['#d4477a', '#ee86a8', '#fcd8de'],
  red: ['#b51d35', '#de4a55', '#f8b6aa'],
  white: ['#e4d6c6', '#f5eee4', '#fffdf8'],
  yellow: ['#e2ae22', '#f5d45a', '#fff4c6'],
  peach: ['#ea8d6e', '#f7b898', '#fee7d7'],
  orange: ['#de6328', '#f1994d', '#fdd9b0'],
  purple: ['#7a3d98', '#a873c1', '#e7d3ef'],
  lilac: ['#ad83cc', '#cfb2e5', '#f3e9fa'],
};

export function palette(name = CONFIG.FLOWER_COLOR) {
  const key = String(name || '').trim().toLowerCase();
  let deep, mid, edge;
  if (NAMED[key]) {
    [deep, mid, edge] = NAMED[key].map(hex);
  } else if (/^#?[0-9a-f]{6}$/.test(key)) {
    mid = hex(key);
    deep = mid.map((c) => c * 0.8);
    edge = mix3(mid, [1, 0.97, 0.93], 0.72);
  } else {
    [deep, mid, edge] = NAMED['soft pink'].map(hex);
  }
  return {
    deep,
    mid,
    edge,
    base: hex('#e2ead0'),
    paper: hex('#eadcc2'),
    paperLight: hex('#f6eedf'),
    ribbon: hex('#b9707d'),
    ribbonLight: hex('#d99aa4'),
    stem: hex('#5f8a3e'),
    leaf: hex('#4f7a45'),
    leafLight: hex('#86a86a'),
    filler: hex('#f4f6ea'),
    fillerCenter: hex('#c9dca6'),
  };
}

// ---------- grids ----------
// fn(u, v) returns { p, c, a, b }: position, colour, front AO and back AO.
function grid(nu, nv, kind, fn, { closedU = false, orient = null } = {}) {
  const P = [];
  const C = [];
  const A = [];
  for (let j = 0; j <= nv; j++) {
    for (let i = 0; i <= nu; i++) {
      const r = fn(i / nu, j / nv);
      P.push(r.p);
      C.push(r.c);
      A.push([r.a ?? 1, r.b ?? 0.6]);
    }
  }
  const at = (i, j) => P[j * (nu + 1) + i];
  const N = [];
  for (let j = 0; j <= nv; j++) {
    for (let i = 0; i <= nu; i++) {
      const iL = i > 0 ? i - 1 : closedU ? nu - 1 : 0;
      const iR = i < nu ? i + 1 : closedU ? 1 : nu;
      const du = sub(at(iR, j), at(iL, j));
      const dv = sub(at(i, Math.min(nv, j + 1)), at(i, Math.max(0, j - 1)));
      let n = cross(du, dv);
      const ref = orient ? orient(at(i, j), i / nu, j / nv) : null;
      if (len(n) < 1e-10) n = ref || [0, 1, 0];
      n = norm(n);
      if (ref && dot(n, ref) < 0) n = mul(n, -1);
      N.push(n);
    }
  }
  return { nu, nv, kind, P, N, C, A };
}

// Sphere occluders approximate the shadowing between flower heads.
function occlude(g, spheres, owner, strength) {
  for (let k = 0; k < g.P.length; k++) {
    const p = g.P[k];
    const n = g.N[k];
    let f = 0;
    let b = 0;
    for (const s of spheres) {
      if (s.owner === owner) continue;
      const D = sub(s.c, p);
      const d2 = dot(D, D);
      const d = Math.sqrt(d2);
      if (d < s.r) {
        f += 0.3;
        b += 0.3;
        continue;
      }
      const k2 = (s.r * s.r) / d2;
      const c = dot(n, D) / d;
      f += k2 * Math.max(c * 0.8 + 0.2, 0);
      b += k2 * Math.max(-c * 0.8 + 0.2, 0);
    }
    g.A[k][0] *= 1 - Math.min(f * strength, 0.7);
    g.A[k][1] *= 1 - Math.min(b * strength, 0.7);
  }
}

function tiltDir(th, ph) {
  const x = Math.sin(th) * Math.sin(ph);
  const y = Math.cos(th);
  const z = Math.sin(th) * Math.cos(ph);
  const c = Math.cos(DOME_TILT);
  const s = Math.sin(DOME_TILT);
  return [x, y * c - z * s, y * s + z * c];
}

const coneR = (t) => WAIST_R + 0.76 * t * (1.12 - 0.12 * t);
const skirtR = (t) => WAIST_R + 0.34 * Math.pow(clamp(t, 0, 1), 1.2);
const SKIRT_H = 0.5;
const BAND_R = WAIST_R * 1.4;

// Darkening for things that sit deep inside the paper cone.
function insideCone(p) {
  const t = (p[1] - WAIST_Y) / CONE_H;
  if (t < 0) return 0.35;
  const r = Math.hypot(p[0], p[2]);
  if (t > 1 || r > coneR(t) * 1.05) return 1;
  return mix(0.42, 1, smooth(0.0, 0.8, t));
}

// Darkening towards the middle of the flower dome.
const depthAO = (p) => mix(0.55, 1, smooth(DOME_R * 0.55, DOME_R + 0.3, len(sub(p, DOME_C))));

const bezier3 = (a, b, c, d) => (t) => {
  const s = 1 - t;
  return add(add(mul(a, s * s * s), mul(b, 3 * s * s * t)), add(mul(c, 3 * s * t * t), mul(d, t * t * t)));
};
const bezier2 = (a, b, c) => (t) => {
  const s = 1 - t;
  return add(add(mul(a, s * s), mul(b, 2 * s * t)), mul(c, t * t));
};
const tangent = (curve, v) => norm(sub(curve(Math.min(1, v + 0.01)), curve(Math.max(0, v - 0.01))));

function tube(curve, radius, nu, nv, kind, colourFn) {
  return grid(
    nu,
    nv,
    kind,
    (u, v) => {
      const c = curve(v);
      const t = tangent(curve, v);
      const ref = Math.abs(t[1]) < 0.95 ? [0, 1, 0] : [1, 0, 0];
      const X = norm(cross(t, ref));
      const Y = cross(t, X);
      const th = u * TAU;
      const p = add(c, add(mul(X, Math.cos(th) * radius), mul(Y, Math.sin(th) * radius)));
      return { p, ...colourFn(v, p) };
    },
    { closedU: true, orient: (p, u, v) => sub(p, curve(v)) }
  );
}

function ellipsoid(c, rx, ry, rz, nu, nv, kind, colourFn) {
  return grid(
    nu,
    nv,
    kind,
    (u, v) => {
      const th = u * TAU;
      const ph = v * Math.PI;
      const d = [Math.sin(ph) * Math.cos(th), -Math.cos(ph), Math.sin(ph) * Math.sin(th)];
      const p = [c[0] + d[0] * rx, c[1] + d[1] * ry, c[2] + d[2] * rz];
      return { p, ...colourFn(d, p) };
    },
    { closedU: true, orient: (p) => sub(p, c) }
  );
}

// ---------- mesh builder with chunks ----------
class Builder {
  constructor() {
    this.v = [];
    this.idx = [];
    this.count = 0;
    this.chunks = [];
    this.cur = null;
  }

  begin(part) {
    this.cur = { part, v0: this.count, sum: [0, 0, 0], n: 0 };
  }

  vert(p, n, c, a, b, kind) {
    this.v.push(p[0], p[1], p[2], n[0], n[1], n[2], c[0], c[1], c[2], a, b, kind);
    this.v.push(0, 0, 0, 0, 0, 0, 0, 0, 0);
    const cur = this.cur;
    cur.sum[0] += p[0];
    cur.sum[1] += p[1];
    cur.sum[2] += p[2];
    cur.n++;
    return this.count++;
  }

  end() {
    const c = this.cur;
    c.v1 = this.count;
    c.centre = mul(c.sum, 1 / Math.max(1, c.n));
    this.chunks.push(c);
    this.cur = null;
  }

  // Emit one block of a grid. Border vertices are duplicated per chunk,
  // so each chunk can move on its own without tearing its neighbours.
  block(g, i0, i1, j0, j1) {
    const base = this.count;
    const w = i1 - i0 + 1;
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const k = j * (g.nu + 1) + i;
        this.vert(g.P[k], g.N[k], g.C[k], g.A[k][0], g.A[k][1], g.kind);
      }
    }
    for (let j = 0; j < j1 - j0; j++) {
      for (let i = 0; i < i1 - i0; i++) {
        const a = base + j * w + i;
        const b = a + 1;
        const c = a + w;
        const d = c + 1;
        this.idx.push(a, b, d, a, d, c);
      }
    }
  }

  grid(g, cu, cv, part) {
    for (let j0 = 0; j0 < g.nv; j0 += cv) {
      for (let i0 = 0; i0 < g.nu; i0 += cu) {
        this.begin(part);
        this.block(g, i0, Math.min(g.nu, i0 + cu), j0, Math.min(g.nv, j0 + cv));
        this.end();
      }
    }
  }

  // Give every chunk its start time (bottom to top inside each part),
  // a fly-in offset, a spin and the moment it first appears.
  finalize(rng) {
    const byPart = {};
    for (const c of this.chunks) (byPart[c.part] = byPart[c.part] || []).push(c);
    for (const part of Object.keys(byPart)) {
      const list = byPart[part];
      const [t0, t1] = TIMELINE[part];
      let lo = Infinity;
      let hi = -Infinity;
      for (const c of list) {
        lo = Math.min(lo, c.centre[1]);
        hi = Math.max(hi, c.centre[1]);
      }
      for (const c of list) {
        let f = hi > lo ? (c.centre[1] - lo) / (hi - lo) : 0.5;
        if (part === 'ribbonTail') f = 1 - f; // tails unroll from the knot down
        c.start = t0 + (t1 - t0) * f + (rng() - 0.5) * 0.16;
        let radial = [c.centre[0], 0, c.centre[2]];
        if (len(radial) < 0.05) radial = [Math.cos(rng() * TAU), 0, Math.sin(rng() * TAU)];
        const dir = norm(add(norm(radial), [(rng() - 0.5) * 0.8, rng() * 0.6 - 0.15, (rng() - 0.5) * 0.8]));
        dir[2] *= 0.5; // do not rush the camera
        c.offset = mul(dir, 0.3 + rng() * 0.4);
        const sx = c.centre[0] + c.offset[0];
        if (Math.abs(sx) > 1.15) c.offset[0] = Math.sign(sx) * 1.15 - c.centre[0];
        c.spin = (rng() * 2 - 1) * 1.6;
        if (part === 'stems') {
          // Stems grow up out of the tie point.
          c.offset = mul(sub(TIE, c.centre), 0.8);
          c.spin = 0;
        } else if (part.startsWith('ribbon')) {
          // The ribbon swings around the waist instead (see the vertex shader).
          c.offset = mul(dir, 0.08);
        }
        c.appear = Math.max(0.62, c.start - 0.3 - rng() * 0.12);
      }
    }
    // A few small clusters show up early and float in the dark before the build.
    const pool = this.chunks.filter((c) => c.part === 'tulips' || c.part === 'filler');
    for (let k = 0; k < 8; k++) {
      const c = pool[Math.floor(rng() * pool.length)];
      c.appear = 0.08 + rng() * 0.3;
      c.offset = mul(c.offset, 1.6);
    }
    const data = new Float32Array(this.v);
    for (const c of this.chunks) {
      for (let i = c.v0; i < c.v1; i++) {
        const o = i * STRIDE + 12;
        data[o] = c.centre[0];
        data[o + 1] = c.centre[1];
        data[o + 2] = c.centre[2];
        data[o + 3] = c.start;
        data[o + 4] = c.offset[0];
        data[o + 5] = c.offset[1];
        data[o + 6] = c.offset[2];
        data[o + 7] = c.spin;
        data[o + 8] = c.appear;
      }
    }
    // Bounds used to frame the camera, including the sway rotation.
    let minY = Infinity;
    let maxY = -Infinity;
    let halfW = 0;
    const yaws = [-0.45, 0, 0.45].map((a) => [Math.cos(a), Math.sin(a)]);
    for (let i = 0; i < this.count; i++) {
      const o = i * STRIDE;
      const x = data[o];
      const y = data[o + 1];
      const z = data[o + 2];
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      for (const [cs, sn] of yaws) halfW = Math.max(halfW, Math.abs(x * cs + z * sn));
    }
    let buildEnd = 0;
    for (const c of this.chunks) buildEnd = Math.max(buildEnd, c.start + FLIGHT);
    return {
      data,
      index: this.count < 65536 ? new Uint16Array(this.idx) : new Uint32Array(this.idx),
      vertexCount: this.count,
      chunkCount: this.chunks.length,
      bounds: { minY, maxY, halfW },
      buildEnd,
    };
  }
}

// ---------- tulips ----------
// Radius of the cup along the petal (v = 0 base, 1 tip) for openness o.
function rProf(v, o) {
  const closed = 0.05 + 0.34 * Math.sin(v * Math.PI * 0.78);
  const open = 0.06 + 0.46 * Math.sin(v * Math.PI * 0.55);
  return mix(closed, open, o);
}
const hProf = (v, o) => v * (1 - 0.16 * o * v);
// Petal width: narrow base, widest past the middle, rounded tip.
const wProf = (v) => {
  if (v < 0.55) return 0.3 + 0.7 * Math.sin(((v / 0.55) * Math.PI) / 2);
  const x = (v - 0.55) / 0.45;
  return Math.pow(Math.max(0, 1 - x * x), 0.75) * (1 - 0.5 * x);
};

function layoutHeads(rng) {
  const rings = [
    [0, 1, 0.43],
    [0.52, 6, 0.41],
    [0.98, 9, 0.39],
  ];
  const heads = [];
  for (const [th, n, size] of rings) {
    const off = rng() * TAU;
    for (let k = 0; k < n; k++) {
      const t2 = th ? th + (rng() - 0.5) * 0.12 : 0.05;
      const p2 = off + (k * TAU) / n + (rng() - 0.5) * 0.18;
      const d = tiltDir(t2, p2);
      const base = add(DOME_C, mul(d, DOME_R * (0.96 + rng() * 0.08)));
      const fromTie = norm(sub(base, TIE));
      const axis = norm(add(add(mul(d, 0.42), mul(fromTie, 0.38)), [0, 0.35, 0]));
      const S = size * (0.94 + rng() * 0.12);
      heads.push({
        id: heads.length,
        base,
        axis,
        S,
        open: Math.pow(rng(), 1.6) * 0.6,
        twist: rng() * TAU,
        shade: 0.95 + rng() * 0.08,
        centre: add(base, mul(axis, 0.56 * S)),
      });
    }
  }
  // A couple of flowers are clearly more open than the rest.
  heads[3].open = 0.7;
  heads[11].open = 0.62;
  return heads;
}

function buildTulip(B, rng, h, pal, spheres) {
  const A = h.axis;
  const ref = Math.abs(A[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const X = norm(cross(A, ref));
  const Y = cross(A, X);
  const radial = (p) => {
    const q = sub(p, h.base);
    return sub(q, mul(A, dot(q, A)));
  };
  for (let k = 0; k < 6; k++) {
    const outer = k < 3;
    const phi0 = h.twist + ((outer ? k : k - 3 + 0.5) * TAU) / 3 + (rng() - 0.5) * 0.2;
    const radS = outer ? 1 + 0.025 * k : 0.78;
    const hS = outer ? 1.12 : 1.04;
    const wMul = outer ? 0.56 : 0.5;
    const op = clamp(h.open * (outer ? 1 : 0.45) + (rng() - 0.5) * 0.2, 0, 1);
    const g = grid(
      10,
      12,
      KIND.PETAL,
      (u, v) => {
        const s = u * 2 - 1;
        const r = rProf(v, op) * radS;
        const half = Math.min((wProf(v) * wMul) / Math.max(r, 0.04), 1.3);
        const ang = phi0 + s * half;
        const rr = r * (1 - 0.05 * s * s) + 0.012 * (1 - s * s) * Math.sin(Math.PI * v);
        const hh = hProf(v, op) * hS;
        const dir = add(mul(X, Math.cos(ang)), mul(Y, Math.sin(ang)));
        const p = add(add(h.base, mul(A, hh * h.S)), mul(dir, rr * h.S));
        const as = Math.abs(s);
        const edgeT = clamp(Math.pow(as, 2.4) * 0.6 + smooth(0.74, 1.0, v) * 0.45, 0, 0.75);
        const core = (1 - as) * smooth(0.12, 0.5, v) * (1 - smooth(0.8, 1, v));
        let c = mix3(pal.mid, pal.deep, core * 0.9);
        c = mix3(c, pal.edge, edgeT);
        c = mix3(c, pal.base, Math.max(1 - smooth(0.03, 0.32, v), outer ? 0.5 * (1 - smooth(0, 0.35, v)) : 0));
        const vein = Math.pow(Math.abs(Math.cos(s * Math.PI * 2.5)), 6) * smooth(0.12, 0.5, v) * (1 - v) * 0.22;
        c = mul(c, (1 - vein) * h.shade);
        const cup = mix(0.5, 1, smooth(0, 0.6, v));
        // Darker creases where petals overlap their neighbours.
        const crease = 1 - (outer ? 0.18 : 0.25) * smooth(0.7, 1, as);
        return { p, c, a: cup * (outer ? 1 : 0.85) * crease, b: mix(0.8, 1, smooth(0.1, 1, v)) };
      },
      { orient: radial }
    );
    occlude(g, spheres, h.id, 0.75);
    B.grid(g, 2, 3, 'tulips');
  }
  if (h.open > 0.6) {
    // Pistil, only visible in the open flowers.
    const c = add(h.base, mul(A, 0.22 * h.S));
    const g = ellipsoid(c, 0.05 * h.S, 0.12 * h.S, 0.05 * h.S, 6, 4, KIND.FILLER, () => ({
      c: hex('#c8cf86'),
      a: 0.6,
      b: 0.5,
    }));
    B.grid(g, 6, 4, 'tulips');
  }
}

// ---------- wrapping paper ----------
function buildPaper(B, rng, pal, spheres) {
  const seed = rng() * 10;
  const gap = (t) => 0.04 + 0.42 * Math.pow(t, 1.3);
  const topT = (pa) => 0.58 + 0.62 * smooth(0.3, 2.4, pa) + 0.05 * Math.sin(pa * 5 + seed);
  const flapW = (t) => 0.04 + 0.2 * t;
  const ripple = (phi, t) =>
    1 + 0.06 * Math.sin(phi * 6 + 1.3) * smooth(0.05, 0.5, t) + 0.02 * Math.sin(phi * 15 + seed) * t;
  const speck = (a, b) => 0.97 + 0.05 * hash2(a * 40, b * 40);
  const outward = (p) => [p[0], 0, p[2]];
  const END = Math.PI + 0.45;

  for (const side of [-1, 1]) {
    const rf = side > 0 ? 1.025 : 1.0;
    // Main sheet: from the front edge of the V around the side to the back.
    const sheet = grid(
      44,
      22,
      KIND.PAPER,
      (u, v) => {
        const t = v * topT(mix(gap(v * 0.8), END, u));
        const pa = mix(gap(t), END, u);
        const phi = side * pa;
        const r = coneR(t) * rf * ripple(phi, t) * (1 + 0.1 * smooth(0.82, 1, v));
        const y = WAIST_Y + t * CONE_H + 0.012 * Math.sin(phi * 11) * smooth(0.85, 1, v);
        const fold = 0.5 + 0.5 * Math.sin(phi * 6 + 1.3);
        const dEdge = pa - (gap(t) + flapW(t));
        const flapShadow = dEdge > 0 ? 1 - 0.45 * Math.exp(-((dEdge / 0.06) ** 2)) : 1;
        const a = (0.6 + 0.4 * smooth(0, 0.2, t)) * (0.62 + 0.38 * fold) * flapShadow;
        const b = 0.42 + 0.5 * smooth(0.1, 1, v);
        return { p: [r * Math.sin(phi), y, r * Math.cos(phi)], c: mul(pal.paper, speck(u, v)), a, b };
      },
      { orient: outward }
    );
    occlude(sheet, spheres, -1, 0.45);
    B.grid(sheet, 2, 2, 'cone');

    // Folded-over strip along the front edge, showing the lighter back of the paper.
    const flap = grid(
      4,
      20,
      KIND.PAPER,
      (u, v) => {
        const t = mix(0.02, 1, v) * topT(gap(v * 0.6) + u * flapW(v * 0.6));
        const pa = gap(t) + u * flapW(t);
        const phi = side * pa;
        const r = coneR(t) * rf * ripple(phi, t) * (1.035 + 0.02 * u) * (1 + 0.1 * smooth(0.82, 1, v));
        const y = WAIST_Y + t * CONE_H;
        const crease = u < 0.2 ? 1.06 : 1;
        return {
          p: [r * Math.sin(phi), y, r * Math.cos(phi)],
          c: mul(pal.paperLight, crease * speck(u + 3, v)),
          a: (0.7 + 0.3 * smooth(0, 0.2, t)) * (0.92 + 0.08 * u),
          b: 0.75,
        };
      },
      { orient: outward }
    );
    B.grid(flap, 2, 3, 'cone');
  }

  // Skirt below the waist: flared, with soft vertical folds and a wavy hem.
  const skirt = grid(
    64,
    14,
    KIND.PAPER,
    (u, v) => {
      const phi = u * TAU;
      const fold = Math.sin(phi * 7 + 0.6 * Math.sin(phi * 2 + 0.5));
      const r = skirtR(v) * (1 + 0.13 * fold * smooth(0.05, 0.5, v));
      const y = WAIST_Y - SKIRT_H * v - 0.045 * fold * v * v - 0.02 * Math.sin(phi * 2) * v * v;
      const a = (0.4 + 0.6 * (0.5 + 0.5 * fold)) * (0.5 + 0.5 * smooth(0, 0.22, v));
      return { p: [r * Math.sin(phi), y, r * Math.cos(phi)], c: mul(pal.paper, speck(u + 7, v)), a, b: 0.32 };
    },
    { closedU: true, orient: outward }
  );
  B.grid(skirt, 3, 2, 'skirt');
}

// ---------- stems, leaves, filler ----------
function buildStems(B, heads, sprays, pal, spheres) {
  for (const h of heads) {
    const curve = bezier3(
      h.base,
      sub(h.base, mul(h.axis, 0.28)),
      [h.base[0] * 0.14, WAIST_Y + 0.32, h.base[2] * 0.14],
      [h.base[0] * 0.02, WAIST_Y - 0.22, h.base[2] * 0.02]
    );
    const g = tube(curve, 0.016, 6, 14, KIND.GREEN, (v, p) => ({
      c: mul(pal.stem, 0.9 + 0.12 * Math.sin(v * 9 + h.id)),
      a: insideCone(p) * depthAO(p),
      b: 0.5,
    }));
    occlude(g, spheres, h.id, 0.5);
    B.grid(g, 6, 1, 'stems');
  }
  for (const Q of sprays) {
    const curve = bezier2(Q, [Q[0] * 0.14, WAIST_Y + 0.32, Q[2] * 0.14], [Q[0] * 0.02, WAIST_Y - 0.2, Q[2] * 0.02]);
    const g = tube(curve, 0.007, 4, 10, KIND.GREEN, (v, p) => ({
      c: mul(pal.stem, 1.05),
      a: insideCone(p) * depthAO(p),
      b: 0.5,
    }));
    B.grid(g, 4, 3, 'stems');
  }
}

function buildLeaves(B, rng, pal, spheres) {
  // [angle around the bouquet (0 = front), length]
  const LEAVES = [
    [-2.1, 0.78],
    [2.05, 0.78],
    [-1.3, 0.85],
    [1.35, 0.85],
    [3.0, 0.9],
  ];
  for (const [phi, L] of LEAVES) {
    const d = [Math.sin(phi), 0, Math.cos(phi)];
    // Broad side turned partly towards the viewer so the blade reads clearly.
    const face = norm(add(mul(d, 0.75), [0, 0, 0.5]));
    const curve = bezier2(
      add(mul(d, 0.3), [0, 0.32, 0]),
      add(mul(d, 0.62), [0, 0.95, 0]),
      add(mul(d, 0.9 * L + 0.1), [0, 0.5 + 0.3 * L + rng() * 0.1, 0])
    );
    const frame = (v) => {
      const T = tangent(curve, v);
      const W = norm(cross(T, face));
      return [T, W, norm(cross(W, T))];
    };
    const g = grid(
      4,
      16,
      KIND.GREEN,
      (u, v) => {
        const s = u * 2 - 1;
        const [, W, Nn] = frame(v);
        const w = 0.08 * Math.sin(Math.PI * Math.pow(v, 0.6)) * (0.7 + 0.3 * L) + 0.01 * (1 - v);
        const p = add(add(curve(v), mul(W, s * w)), mul(Nn, Math.abs(s) * w * 0.35));
        const c = mix3(pal.leaf, pal.leafLight, Math.abs(s) * 0.5 + v * 0.2);
        const io = insideCone(p);
        return { p, c, a: io * depthAO(p), b: 0.7 * io };
      },
      { orient: (p, u, v) => frame(v)[2] }
    );
    occlude(g, spheres, -1, 0.45);
    B.grid(g, 2, 3, 'leaves');
  }
}

function placeSprays(rng, heads) {
  const sprays = [];
  for (let tries = 0; sprays.length < 22 && tries < 900; tries++) {
    const d = tiltDir(0.45 + rng() * 0.8, rng() * TAU);
    const Q = add(DOME_C, mul(d, DOME_R + 0.02 + rng() * 0.06));
    if (heads.some((h) => len(sub(h.centre, Q)) < h.S * 0.72)) continue;
    if (sprays.some((s) => len(sub(s, Q)) < 0.12)) continue;
    sprays.push(Q);
  }
  return sprays;
}

function buildFiller(B, rng, sprays, pal, spheres) {
  for (const Q of sprays) {
    B.begin('filler');
    const n = 9 + Math.floor(rng() * 6);
    for (let k = 0; k < n; k++) {
      const o = add(Q, mul(randUnit(rng), 0.065 * Math.cbrt(rng())));
      const r = 0.02 + rng() * 0.012;
      const g = ellipsoid(o, r, r * 0.85, r, 6, 4, KIND.FILLER, (d) => ({
        c: mix3(pal.filler, pal.fillerCenter, (1 - smooth(-0.9, 0.2, d[1])) * 0.8),
        a: depthAO(o),
        b: 0.5,
      }));
      occlude(g, spheres, -2, 0.6);
      B.block(g, 0, g.nu, 0, g.nv);
    }
    B.end();
  }
}

// ---------- ribbon ----------
function buildRibbon(B, pal) {
  const rc = pal.ribbon;
  const band = grid(
    40,
    4,
    KIND.RIBBON,
    (u, v) => {
      const phi = u * TAU;
      const r = BAND_R + 0.01 * Math.sin(Math.PI * v);
      const y = WAIST_Y + 0.01 + (v - 0.5) * 0.08;
      return { p: [r * Math.sin(phi), y, r * Math.cos(phi)], c: rc, a: 0.7 + 0.3 * Math.sin(Math.PI * v), b: 0.4 };
    },
    { closedU: true, orient: (p) => [p[0], 0, p[2]] }
  );
  B.grid(band, 4, 4, 'ribbonBand');

  const K = [0, WAIST_Y + 0.01, BAND_R + 0.035];

  for (const side of [-1, 1]) {
    // Long tail hanging off the skirt, with an angled cut at the end.
    const tail = grid(
      3,
      22,
      KIND.RIBBON,
      (u, v) => {
        const s = u * 2 - 1;
        const t = v * (1 - (0.2 * (s * side + 1)) / 2);
        const y = K[1] - 0.04 - 0.56 * t;
        const x = side * (0.02 + 0.11 * t + 0.025 * Math.sin(t * 5));
        const rs = skirtR((WAIST_Y - y) / SKIRT_H) * 1.17 + 0.05;
        const z = Math.max(K[2] - 0.01, Math.sqrt(Math.max(rs * rs - x * x, 0)));
        const tw = side * 0.35 * Math.sin(t * 3.2);
        const half = 0.05;
        const p = [x + Math.cos(tw) * s * half, y + s * side * 0.006, z - Math.sin(tw) * s * half + 0.008 * (1 - s * s)];
        return { p, c: mix3(rc, pal.ribbonLight, Math.abs(s) * 0.25), a: 0.88, b: 0.55 };
      },
      { orient: () => [0, 0, 1] }
    );
    B.grid(tail, 3, 2, 'ribbonTail');

    // Bow loop: a flat ribbon strip around a teardrop path, so the hole is real.
    const path = (t) =>
      add(K, [
        side * 0.165 * (1 - Math.cos(TAU * t)),
        0.075 * Math.sin(TAU * t) + 0.07 * (1 - Math.cos(TAU * t)),
        0.035 * Math.sin(Math.PI * t),
      ]);
    const loop = grid(
      3,
      28,
      KIND.RIBBON,
      (u, v) => {
        const s = u * 2 - 1;
        const T = tangent(path, v);
        const W = norm(add(norm(cross(T, [0, 0, 1])), [0, 0, 0.35 * Math.sin(TAU * v)]));
        const p = add(path(v), mul(W, s * 0.05));
        const nearKnot = mix(0.6, 1, smooth(0, 0.12, Math.min(v, 1 - v)));
        return { p, c: mix3(rc, pal.ribbonLight, 0.35 * (1 - Math.abs(s))), a: 0.9 * nearKnot, b: 0.5 * nearKnot };
      },
      { orient: () => [0, 0, 1] }
    );
    B.grid(loop, 3, 3, 'ribbonLoop');
  }

  const knot = ellipsoid(add(K, [0, 0, 0.014]), 0.065, 0.058, 0.05, 8, 6, KIND.RIBBON, () => ({ c: rc, a: 0.85, b: 0.5 }));
  B.grid(knot, 8, 6, 'ribbonKnot');
}

// ---------- the whole bouquet ----------
export function buildBouquet(seed = 1224) {
  const rng = mulberry32(seed);
  const pal = palette();
  const B = new Builder();
  const heads = layoutHeads(rng);
  const sprays = placeSprays(rng, heads);
  const spheres = heads.map((h) => ({ c: h.centre, r: 0.42 * h.S, owner: h.id }));
  for (const Q of sprays) spheres.push({ c: Q, r: 0.05, owner: -2 });

  buildPaper(B, rng, pal, spheres);
  buildStems(B, heads, sprays, pal, spheres);
  buildLeaves(B, rng, pal, spheres);
  for (const h of heads) buildTulip(B, rng, h, pal, spheres);
  buildFiller(B, rng, sprays, pal, spheres);
  buildRibbon(B, pal);

  const mesh = B.finalize(rng);
  mesh.palette = pal;
  return mesh;
}
