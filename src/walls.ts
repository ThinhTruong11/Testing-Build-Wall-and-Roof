// Finds the walls in a drawing and builds the house from them. The rules and their numbers are in
// docs/quy-tac-tuong.md. Two pieces of wall are never joined over a gap in the lines.
//
// 1. Lines in the same direction are swept from end to end. Wherever 2 or more run side by side, a
//    wall thickness apart, there is a wall.
// 2. Wall corners are closed: the lines round a corner show it, though no two of them run side by side there.
// 3. The space outside the house is found, to tell external walls from internal ones.
// 4. Each wall is split into its layers, from the brick hatch or else from its thickness.
// 5. The gaps are told apart (openings.ts), and the wall under and over each door and window is built.
import type { Drawing, Hatch, Segment } from './dxf.ts';
import { wallAround, type House, type Leaf, type Material, type Opening, type P2, type Side, type Station, type Wall, type Given, type Note } from './house.ts';
import type { Placed } from './elevations.ts';
import { bareBrick, framesFromHatch } from './frame.ts';
import { isWallLayer, layerName, type LayerChoice } from './layers.ts';
import { wallHeight } from './levels.ts';
import { findOpenings, type Place, type Strip } from './openings.ts';
import { readRoof, roofTop } from './roof.ts';
import { readSlabs, setRoofFloors } from './slab.ts';

const MIN_WALL = 65;
const MAX_WALL = 400;
/** lines up to this far apart can be layers of one wall (110 brick, and some tolerance) */
const LAYER = 130;
/** shorter lines standing out from a wall face are a box on the wall, not a layer of it */
const STICKS_OUT = 600;
const SHORT = 250;
/** the layers of one wall end may stop this far apart */
const REVEAL = 50;
const DEFAULT_HEIGHT = 2700;
/** a wider gap is not counted as an opening */
const MAX_OPENING = 6500;
const TIMBER = 90;
/** an internal wall up to this thick is a timber frame */
const FRAME = 100;
/** drawing inaccuracy that is ignored */
const TOL = 2;

const dot = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1];

/** Lines of one direction, by their place across it (c) and their ends along it (t). */
export interface Line { c: number; t0: number; t1: number; layer: string }
export interface Direction { u: P2; n: P2; lines: Line[] }
/** A length of wall: the place of every line in it, lowest first. */
interface Piece {
  dir: Direction;
  t0: number;
  t1: number;
  cs: number[];
  /** where only one face is drawn */
  hidden: [number, number][];
}
/** Where a leaf stops: at the line n . p = c */
interface Cut { n: P2; c: number }
interface Skin { material: Material; lo: number; hi: number; cuts: [Cut | null, Cut | null] }
export interface Found extends Piece {
  lo: number;
  hi: number;
  layers: string[];
  /** wall ends that meet another wall */
  joined: [boolean, boolean];
  /** how far each end runs on to close a corner */
  reach: [number, number];
  skins: Skin[];
}

const spot = (d: Direction, t: number, c: number): P2 => [d.u[0] * t + d.n[0] * c, d.u[1] * t + d.n[1] * c];

function directions(segments: Segment[]): Direction[] {
  const TURN = Math.PI / 180;
  const all = segments.map((s) => {
    const angle = Math.atan2(s.b[1] - s.a[1], s.b[0] - s.a[0]);
    const half = ((angle % Math.PI) + Math.PI) % Math.PI;
    return { s, length: Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]), angle: half > Math.PI - TURN ? half - Math.PI : half };
  }).filter((x) => x.length > 0.5).sort((a, b) => b.length - a.length);
  const out: (Direction & { angle: number })[] = [];
  for (const { s, angle, length } of all) {
    // the longest line of a direction sets it; a very short one is no guide to its angle
    let d = out.find((o) => Math.abs(o.angle - angle) <= TURN || Math.abs(o.angle - angle) >= Math.PI - TURN);
    if (!d) {
      if (length < 20) continue;
      const u: P2 = [Math.cos(angle), Math.sin(angle)];
      out.push((d = { angle, u, n: [-u[1], u[0]], lines: [] }));
    }
    const [ta, tb] = [dot(s.a, d.u), dot(s.b, d.u)];
    d.lines.push({ c: (dot(s.a, d.n) + dot(s.b, d.n)) / 2, t0: Math.min(ta, tb), t1: Math.max(ta, tb), layer: s.layer });
  }
  for (const d of out) d.lines = joinLines(d.lines);
  return out;
}

/** Lines drawn on top of each other or end to end become one. */
function joinLines(lines: Line[]): Line[] {
  const out: Line[] = [];
  const byC = [...lines].sort((a, b) => a.c - b.c);
  for (let i = 0; i < byC.length;) {
    let j = i + 1;
    while (j < byC.length && byC[j].c - byC[i].c <= 1) j++;
    const row = byC.slice(i, j);
    const c = row.reduce((sum, l) => sum + l.c, 0) / row.length;
    let last: Line | null = null;
    for (const l of row.sort((a, b) => a.t0 - b.t0)) {
      if (last && l.t0 <= last.t1 + 0.5) last.t1 = Math.max(last.t1, l.t1);
      else out.push((last = { ...l, c }));
    }
    i = j;
  }
  return out;
}

/** Sorts the lines met at one place along a direction into walls. */
function group(cs: number[]): number[][] {
  const walls: number[][] = [];
  let loose: number[][] = [];
  const width = (g: number[]) => g[g.length - 1] - g[0];
  const pairUp = () => {
    // two-line walls with their faces further apart than one layer
    if (loose.length % 2) {
      while (loose.length > 1) {
        let best = 0;
        for (let i = 1; i < loose.length - 1; i++) if (loose[i + 1][0] - loose[i][0] < loose[best + 1][0] - loose[best][0]) best = i;
        const pair = loose.splice(best, 2).flat();
        if (width(pair) >= MIN_WALL && width(pair) <= MAX_WALL) walls.push(pair);
      }
    } else for (let i = 0; i < loose.length; i += 2) {
      const pair = [...loose[i], ...loose[i + 1]];
      if (width(pair) >= MIN_WALL && width(pair) <= MAX_WALL) walls.push(pair);
    }
    loose = [];
  };
  const chain = (g: number[]) => {
    if (width(g) > MAX_WALL) {
      let at = 1;
      for (let i = 2; i < g.length; i++) if (g[i] - g[i - 1] > g[at] - g[at - 1]) at = i;
      chain(g.slice(0, at));
      chain(g.slice(at));
    } else if (width(g) >= MIN_WALL - 0.5) {
      pairUp();
      walls.push(g);
    } else {
      if (loose.length && g[0] - loose[loose.length - 1][0] > MAX_WALL) pairUp();
      loose.push(g);
    }
  };
  let start = 0;
  for (let i = 1; i <= cs.length; i++) {
    if (i < cs.length && cs[i] - cs[i - 1] <= LAYER) continue;
    chain(cs.slice(start, i));
    start = i;
  }
  pairUp();
  return walls;
}

const near = (a: number, b: number, by = 1) => Math.abs(a - b) <= by;
const lo = (p: Piece) => p.cs[0];
const hi = (p: Piece) => p.cs[p.cs.length - 1];
const sameFaces = (p: Piece, q: Piece, by = 1) => near(lo(p), lo(q), by) && near(hi(p), hi(q), by);
const partOf = (p: Piece, q: Piece) => p.cs.every((c) => q.cs.some((k) => near(c, k)));

/** Every place where lines run side by side a wall thickness apart. */
function pieces(dir: Direction): Piece[] {
  const lines = [...dir.lines].sort((a, b) => a.t0 - b.t0);
  const stops = [...new Set(lines.flatMap((l) => [l.t0, l.t1]))].sort((a, b) => a - b);
  let out: Piece[] = [];
  let open: Piece[] = [];
  let active: Line[] = [];
  let next = 0;
  let from = stops[0];
  for (const to of stops) {
    if (to - from < 0.5) continue;
    const mid = (from + to) / 2;
    while (next < lines.length && lines[next].t0 < mid) active.push(lines[next++]);
    active = active.filter((l) => l.t1 > mid);
    const cs = active.map((l) => l.c).sort((a, b) => a - b).filter((c, i, all) => !i || c - all[i - 1] > 0.5);
    const now = group(cs).map((g): Piece => ({ dir, t0: from, t1: to, cs: g, hidden: [] }));
    open = now.map((p) => {
      const before = open.find((o) => sameFaces(o, p) && near(o.t1, p.t0));
      if (!before) {
        out.push(p);
        return p;
      }
      before.t1 = p.t1;
      before.cs = [...before.cs, ...p.cs.filter((c) => !before.cs.some((k) => near(c, k)))].sort((a, b) => a - b);
      return before;
    });
    from = to;
  }

  // One face drawn right past a break in the other: the wall goes on behind whatever hides it.
  const drawn = (c: number, t0: number, t1: number) => dir.lines.some((l) => near(l.c, c) && l.t0 <= t0 + 1 && l.t1 >= t1 - 1);
  for (let changed = true; changed;) {
    changed = false;
    out.sort((a, b) => a.t0 - b.t0);
    for (const p of out) {
      const q = out.find((o) => o !== p && o.t0 >= p.t1 - 1 && sameFaces(o, p));
      if (!q || !(drawn(lo(p), p.t1, q.t0) || drawn(hi(p), p.t1, q.t0))) continue;
      const between = out.filter((r) => r !== p && r !== q && r.t0 >= p.t1 - 1 && r.t1 <= q.t0 + 1 && lo(r) <= hi(p) && hi(r) >= lo(p));
      if (between.some((r) => !partOf(r, p) && r.t1 - r.t0 >= STICKS_OUT)) continue;
      p.hidden = [...p.hidden, [p.t1, q.t0], ...q.hidden];
      p.t1 = q.t1;
      p.cs = [...p.cs, ...q.cs.filter((c) => !p.cs.some((k) => near(c, k)))].sort((a, b) => a - b);
      out = out.filter((r) => r !== q && !between.includes(r));
      changed = true;
      break;
    }
  }

  // The layers may stop a little apart at the side of an opening.
  for (let changed = true; changed;) {
    changed = false;
    for (const r of out) {
      if (r.t1 - r.t0 > REVEAL) continue;
      const p = out.find((o) => o !== r && (near(o.t0, r.t1) || near(o.t1, r.t0)) && r.cs.length < o.cs.length && partOf(r, o));
      if (!p) continue;
      p.t0 = Math.min(p.t0, r.t0);
      p.t1 = Math.max(p.t1, r.t1);
      out = out.filter((o) => o !== r);
      changed = true;
      break;
    }
  }
  return out;
}

/**
 * At a corner of two layered walls the layers stop one after the other, which leaves short thinner
 * pieces in the square where the walls cross. They are taken out here; the corner is closed later.
 * What is outside the square stays, such as an internal wall running into the frame of the corner.
 */
function clearCorners(all: Piece[]): Piece[] {
  let out = all;
  for (const p of all) for (const q of all) {
    if (p.dir === q.dir || p.cs.length < 3 || Math.abs(dot(p.dir.u, q.dir.n)) < 0.17) continue;
    // both must stop at the corner of the square: each wall's end lies on a face of the other
    const touch = ([0, 1] as const).flatMap((ep) => ([0, 1] as const).map((eq) => ({ ep, eq }))).find(({ ep, eq }) => {
      const at = [lo(p), hi(p)].map((c) => spot(p.dir, ep ? p.t1 : p.t0, c));
      const t = eq ? q.t1 : q.t0;
      return at.some((x) => near(dot(x, q.dir.u), t, 3) && (near(dot(x, q.dir.n), lo(q), 3) || near(dot(x, q.dir.n), hi(q), 3)));
    });
    if (!touch) continue;
    const across = (hi(q) - lo(q)) / Math.abs(dot(p.dir.u, q.dir.n));
    const [from, to] = touch.ep ? [p.t1, p.t1 + across] : [p.t0 - across, p.t0];
    out = out.flatMap((x) => {
      if (x === p || x.dir !== p.dir || x.cs.length >= p.cs.length || !partOf(x, p) || x.t1 <= from + 1 || x.t0 >= to - 1) return [x];
      return [{ ...x, t1: Math.min(x.t1, from) }, { ...x, t0: Math.max(x.t0, to) }].filter((part) => part.t1 - part.t0 > 1);
    });
  }
  return out;
}

const length = (p: Piece) => p.t1 - p.t0;
const middle = (p: Piece) => spot(p.dir, (p.t0 + p.t1) / 2, (lo(p) + hi(p)) / 2);
const within = (at: P2, p: Piece, by = 0) => {
  const [t, c] = [dot(at, p.dir.u), dot(at, p.dir.n)];
  return t > p.t0 - by && t < p.t1 + by && c > lo(p) - by && c < hi(p) + by;
};

/** True where one side of a piece is only the line closing the end of a wall found before. */
function onWallEnd(p: Piece, walls: Piece[]): boolean {
  return [lo(p), hi(p)].some((c) => walls.some((w) => {
    if (w.dir === p.dir) return false;
    const ends = [spot(p.dir, p.t0, c), spot(p.dir, p.t1, c)].map((at) => [dot(at, w.dir.u), dot(at, w.dir.n)]);
    return [w.t0, w.t1].some((t) => ends.every((e) => near(e[0], t, 50))) && ends.every((e) => e[1] >= lo(w) - TOL && e[1] <= hi(w) + TOL);
  }));
}

/**
 * Picks the real walls. Up to 400 long, two lines can also be the closed ends of walls each side of a
 * narrow gap, or a pier read crosswise, so those wait for the longer walls and follow the ones in line.
 */
function choose(all: Piece[]): Piece[] {
  const walls = all.filter((p) => length(p) > MAX_WALL);
  let rest = all.filter((p) => length(p) <= MAX_WALL).sort((a, b) => length(b) - length(a));
  const taken = (p: Piece) => walls.some((w) => within(middle(p), w) || within(middle(w), p));
  for (let changed = true; changed;) {
    changed = false;
    for (const p of rest) {
      const inLine = walls.some((w) => w.dir === p.dir && sameFaces(w, p, TOL) && Math.max(w.t0 - p.t1, p.t0 - w.t1) <= MAX_OPENING);
      if (!inLine || taken(p)) continue;
      walls.push(p);
      rest = rest.filter((r) => r !== p);
      changed = true;
      break;
    }
  }
  for (const p of rest) if (!taken(p) && !onWallEnd(p, walls)) walls.push(p);
  return walls;
}

type Meeting = { at: 'side' | 'end'; end?: 0 | 1; near: number; far: number; nearFace: Cut; farFace: Cut };

/** How the end of one wall meets another wall: at its side, at its end (a corner), or not at all. */
function meet(a: Found, end: 0 | 1, b: Found): Meeting | null {
  const [cross, along] = [dot(a.dir.u, b.dir.n), dot(a.dir.n, b.dir.n)];
  if (Math.abs(cross) < 0.17) return null;
  const s = end ? 1 : -1;
  const tEnd = end ? a.t1 : a.t0;
  const tAt = (cb: number, ca: number) => (cb - ca * along) / cross;
  const mid = (a.lo + a.hi) / 2;
  const d = [b.lo, b.hi].map((c) => ({ c, d: (tAt(c, mid) - tEnd) * s })).sort((x, y) => x.d - y.d);
  // walls meeting at a slant touch at one corner before the other
  const slant = Math.abs(along / cross);
  const slackA = TOL + (slant * (a.hi - a.lo)) / 2;
  const slackB = TOL + (slant * (b.hi - b.lo)) / 2;
  if (d[0].d > slackA || d[1].d < -slackA) return null;
  const midB = (b.lo + b.hi) / 2;
  const m = [a.lo, a.hi].map((ca) => tAt(midB, ca) * dot(a.dir.u, b.dir.u) + ca * dot(a.dir.n, b.dir.u)).sort((x, y) => x - y);
  const found = { near: d[0].d, far: d[1].d, nearFace: { n: b.dir.n, c: d[0].c }, farFace: { n: b.dir.n, c: d[1].c } };
  if (m[0] >= b.t0 - slackB && m[1] <= b.t1 + slackB) return { at: 'side', ...found };
  if (b.t1 >= m[0] - slackB && b.t1 < m[1]) return { at: 'end', end: 1, ...found };
  if (b.t0 <= m[1] + slackB && b.t0 > m[0]) return { at: 'end', end: 0, ...found };
  return null;
}

interface End { wall: Found; end: 0 | 1 }
interface Corner { owner: End; others: { end: End; toOwner: Meeting; fromOwner: Meeting | null }[]; rest: End[] }

/** The ends that butt against a wall's side, and the groups of ends that share a corner. */
function junctions(walls: Found[]) {
  const butts: { end: End; face: Cut }[] = [];
  const ends = walls.flatMap((wall): End[] => [{ wall, end: 0 }, { wall, end: 1 }]);
  const corner = new Map<string, Meeting>();
  const key = (a: End, b: End) => `${walls.indexOf(a.wall)}.${a.end}|${walls.indexOf(b.wall)}.${b.end}`;
  const links = new Map<End, End[]>();
  for (const e of ends) {
    const met = walls.filter((w) => w !== e.wall).map((w) => ({ w, m: meet(e.wall, e.end, w) })).filter((x) => x.m);
    const side = met.filter((x) => x.m!.at === 'side').sort((a, b) => a.m!.near - b.m!.near)[0];
    if (side) {
      butts.push({ end: e, face: side.m!.nearFace });
      e.wall.joined[e.end] = true;
      continue;
    }
    for (const { w, m } of met) corner.set(key(e, ends.find((o) => o.wall === w && o.end === m!.end)!), m!);
  }
  for (const a of ends) for (const b of ends) if (corner.has(key(a, b)) && corner.has(key(b, a))) links.set(a, [...(links.get(a) ?? []), b]);
  const corners: Corner[] = [];
  const done = new Set<End>();
  for (const start of links.keys()) {
    if (done.has(start)) continue;
    const members = [start];
    done.add(start);
    for (let i = 0; i < members.length; i++) for (const b of links.get(members[i])!) if (!done.has(b)) {
      done.add(b);
      members.push(b);
    }
    members.forEach((m) => (m.wall.joined[m.end] = true));
    // the thickest wall runs through the corner
    members.sort((a, b) => b.wall.hi - b.wall.lo - (a.wall.hi - a.wall.lo) || length(b.wall) - length(a.wall));
    const [owner, ...rest] = members;
    const others = rest.filter((o) => corner.has(key(o, owner))).map((o) => ({ end: o, toOwner: corner.get(key(o, owner))!, fromOwner: corner.get(key(owner, o)) ?? null }));
    owner.wall.reach[owner.end] = Math.max(0, ...others.map((o) => o.fromOwner?.far ?? 0));
    corners.push({ owner, others, rest: rest.filter((o) => !others.some((x) => x.end === o)) });
  }
  return { butts, corners };
}

/**
 * Where walls cross, the longer one runs through as a single wall and the shorter one stops at its faces.
 * Lengths are taken right along each line of wall, over all the crossings on it.
 */
function runThrough(walls: Found[]): Found[] {
  const straight = (a: End, b: End) => a.wall.dir === b.wall.dir && a.end !== b.end && near(a.wall.lo, b.wall.lo, TOL) && near(a.wall.hi, b.wall.hi, TOL);
  const crossings = junctions(walls).corners.map(({ owner, others, rest }) => {
    const ends = [owner, ...others.map((o) => o.end), ...rest];
    return ends.flatMap((a, i) => ends.slice(i + 1).filter((b) => straight(a, b)).map((b) => (a.end ? [a.wall, b.wall] : [b.wall, a.wall])));
  });
  // every wall points to the one it ends up part of
  const group = (links: Found[][]) => {
    const into = new Map(walls.map((w) => [w, w]));
    const root = (w: Found): Found => (into.get(w) === w ? w : root(into.get(w)!));
    for (const [a, b] of links) into.set(root(b), root(a));
    return root;
  };
  const line = group(crossings.flat());
  const span = (w: Found) => {
    const all = walls.filter((x) => line(x) === line(w));
    return Math.max(...all.map((x) => x.t1)) - Math.min(...all.map((x) => x.t0));
  };
  const one = group(crossings.flatMap((pairs) => [...pairs].sort((a, b) => span(b[0]) - span(a[0])).slice(0, 1)));
  return walls.filter((w) => one(w) === w).map((w) => {
    const all = walls.filter((x) => one(x) === w);
    return {
      ...w, t0: Math.min(...all.map((x) => x.t0)), t1: Math.max(...all.map((x) => x.t1)),
      hidden: all.flatMap((x) => x.hidden), layers: [...new Set(all.flatMap((x) => x.layers))], joined: [false, false], reach: [0, 0],
    };
  });
}

interface Gap { wall: Found; end: 0 | 1; a: P2; b: P2; width: number; /** the face it runs up to */ far: Cut }

/** From every free wall end straight on to the next wall. */
function gaps(walls: Found[]): Gap[] {
  const out: Gap[] = [];
  for (const w of walls) for (const end of [0, 1] as const) {
    if (w.joined[end]) continue;
    const s = end ? 1 : -1;
    const from = spot(w.dir, end ? w.t1 : w.t0, (w.lo + w.hi) / 2);
    let width = Infinity;
    let far: Cut | null = null;
    let touching = false;
    for (const v of walls) {
      if (v === w) continue;
      // where the ray enters the wall's rectangle
      let [enter, leave] = [-Infinity, Infinity];
      let face: Cut | null = null;
      for (const [axis, min, max] of [[v.dir.u, v.t0 - v.reach[0], v.t1 + v.reach[1]], [v.dir.n, v.lo, v.hi]] as const) {
        const [p, step] = [dot(from, axis), dot(w.dir.u, axis) * s];
        if (Math.abs(step) < 1e-9) {
          if (p < min || p > max) leave = -Infinity;
        } else {
          const [d0, d1] = [(min - p) / step, (max - p) / step];
          if (Math.min(d0, d1) > enter) {
            enter = Math.min(d0, d1);
            face = { n: axis, c: d0 < d1 ? min : max };
          }
          leave = Math.min(leave, Math.max(d0, d1));
        }
      }
      if (enter <= TOL && leave > TOL) touching = true;
      else if (enter > 0 && enter <= leave && enter < width) [width, far] = [enter, face];
    }
    if (touching) w.joined[end] = true;
    if (touching || !far || width > MAX_OPENING) continue;
    const to: P2 = [from[0] + w.dir.u[0] * s * width, from[1] + w.dir.u[1] * s * width];
    const same = (g: Gap) => Math.hypot(g.a[0] - to[0], g.a[1] - to[1]) < 50 && Math.hypot(g.b[0] - from[0], g.b[1] - from[1]) < 50;
    if (!out.some(same)) out.push({ wall: w, end, a: from, b: to, width, far });
  }
  return out;
}

/** Fills the open space from the edge of the drawing inwards, with walls and openings in the way. */
function outside(walls: Found[], openings: Gap[], size: P2): (at: P2) => boolean {
  const cell = Math.max(50, Math.max(...size) / 1200);
  const edge = 6;
  const [nx, ny] = size.map((v) => Math.ceil(v / cell) + 2 * edge);
  const state = new Uint8Array(nx * ny); // 1 blocked, 2 outside
  const index = (at: P2) => {
    const [i, j] = [Math.floor(at[0] / cell) + edge, Math.floor(at[1] / cell) + edge];
    return i < 0 || j < 0 || i >= nx || j >= ny ? -1 : j * nx + i;
  };
  const block = (from: P2, u: P2, long: number, n: P2, c0: number, c1: number) => {
    const step = cell / 3;
    for (let t = 0; t <= long + step; t += step) for (let c = c0; c <= c1 + step; c += step) {
      const [tt, cc] = [Math.min(t, long), Math.min(c, c1)];
      const i = index([from[0] + u[0] * tt + n[0] * cc, from[1] + u[1] * tt + n[1] * cc]);
      if (i >= 0) state[i] = 1;
    }
  };
  for (const w of walls) block(spot(w.dir, w.t0 - w.reach[0], w.lo), w.dir.u, w.t1 - w.t0 + w.reach[0] + w.reach[1], w.dir.n, 0, w.hi - w.lo);
  for (const g of openings) {
    const u: P2 = [(g.b[0] - g.a[0]) / g.width, (g.b[1] - g.a[1]) / g.width];
    block(g.a, u, g.width, [-u[1], u[0]], -cell / 2, cell / 2);
  }
  const queue = [0];
  state[0] = 2;
  while (queue.length) {
    const k = queue.pop()!;
    const i = k % nx;
    for (const next of [i ? k - 1 : -1, i < nx - 1 ? k + 1 : -1, k - nx, k + nx]) {
      if (next < 0 || next >= state.length || state[next]) continue;
      state[next] = 2;
      queue.push(next);
    }
  }
  return (at) => {
    const i = index(at);
    return i < 0 || state[i] === 2;
  };
}

/** Which side of a wall is outdoors: 1 the high side, -1 the low side, 0 neither or both. */
function outdoorSide(w: Found, isOutside: (at: P2) => boolean, cell: number): number {
  let votes = 0;
  for (let i = 1; i <= 9; i++) {
    const t = w.t0 + (length(w) * i) / 10;
    votes += Number(isOutside(spot(w.dir, t, w.hi + 2.5 * cell))) - Number(isOutside(spot(w.dir, t, w.lo - 2.5 * cell)));
  }
  return Math.abs(votes) > 4 ? Math.sign(votes) : 0;
}

type Layer = [Material | null, number];

/** The wall types, by overall thickness: section 1 of the rules. From the outside in, null is the cavity. */
function wallType(thickness: number, external: boolean): { kind: string; layers: Layer[] } {
  const t = Math.round(thickness);
  if (t >= 225 && t <= 234) return { kind: 'Full brick', layers: [['brick', t]] };
  if (t >= 265 && t <= 275) return { kind: 'Double brick', layers: [['brick', 110], [null, t - 220], ['brick', 110]] };
  if (!external) return t <= FRAME ? { kind: 'Timber frame, internal', layers: [['timber', t]] } : { kind: 'Internal wall', layers: [['plain', t]] };
  if (t >= 195 && t <= 220) return { kind: 'Hebel, timber frame', layers: [['hebel', 75], [null, t - 75 - TIMBER], ['timber', TIMBER]] };
  if (t >= 235 && t <= 255) return { kind: 'Brick, timber frame', layers: [['brick', 110], [null, t - 110 - TIMBER], ['timber', TIMBER]] };
  if (t > 100) return { kind: 'External wall', layers: [['plain', t - TIMBER], ['timber', TIMBER]] };
  return { kind: 'External wall', layers: [['plain', t]] };
}

const insideLoop = (p: P2, loop: P2[]) => {
  let odd = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const [a, b] = [loop[i], loop[j]];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < a[0] + ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1])) odd = !odd;
  }
  return odd;
};

interface Bricks { loops: P2[][]; box: [number, number, number, number] }

/** The parts of a wall's thickness that are hatched as brick, lowest first. */
function brickIn(w: Found, bricks: Bricks[]): [number, number][] {
  const STEP = 5;
  const count = Math.ceil((w.hi - w.lo) / STEP);
  const places = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => w.t0 + (length(w) * i) / 10);
  const on = Array.from({ length: count }, (_, k) => {
    const c = w.lo + ((k + 0.5) * (w.hi - w.lo)) / count;
    const hits = places.filter((t) => {
      const p = spot(w.dir, t, c);
      return bricks.some((b) => p[0] > b.box[0] && p[0] < b.box[2] && p[1] > b.box[1] && p[1] < b.box[3] && b.loops.reduce((odd, l) => odd !== insideLoop(p, l), false));
    });
    return hits.length > places.length / 2;
  });
  // the edge of the hatch is a line of the wall when there is one close by
  const place = (k: number) => {
    const c = w.lo + (k * (w.hi - w.lo)) / count;
    const line = [...w.cs].sort((a, b) => Math.abs(a - c) - Math.abs(b - c))[0];
    return Math.abs(line - c) <= 8 ? line : Math.round(c);
  };
  const out: [number, number][] = [];
  for (let k = 0; k < count; k++) {
    if (!on[k]) continue;
    let e = k;
    while (e < count && on[e]) e++;
    if ((e - k) * STEP >= 40) out.push([place(k), place(e)]);
    k = e;
  }
  return out;
}

/** The layers of a wall and the name of its type. */
function build(w: Found, side: number, bricks: Bricks[]): { kind: string; from: Wall['from']; skins: Skin[] } {
  const skin = (material: Material, c0: number, c1: number): Skin => ({ material, lo: Math.min(c0, c1), hi: Math.max(c0, c1), cuts: [null, null] });
  const thickness = w.hi - w.lo;
  const brick = brickIn(w, bricks);
  if (brick.length > 1) {
    const skins = brick.map(([a, b]) => skin('brick', a, b));
    return { kind: 'Double brick', from: 'hatch', skins: side > 0 ? skins.reverse() : skins };
  }
  if (brick.length === 1) {
    const [a, b] = brick[0];
    if (b - a >= thickness - 20) return { kind: thickness >= 225 ? 'Full brick' : 'Single brick', from: 'hatch', skins: [skin('brick', w.lo, w.hi)] };
    // brick is on the outside of the frame
    const low = a - w.lo <= w.hi - b;
    const [face, inner, back] = low ? [w.lo, b, w.hi] : [w.hi, a, w.lo];
    const rest = Math.abs(back - inner);
    const frame = rest >= TIMBER ? skin('timber', back, back + (low ? -TIMBER : TIMBER)) : skin('plain', inner, back);
    return { kind: rest >= TIMBER ? 'Brick, timber frame' : 'Brick and another layer', from: 'hatch', skins: [skin('brick', face, inner), frame] };
  }
  const names = w.layers.map(layerName);
  const external = names.some((n) => n.includes('EXTERNAL WALL')) || (side !== 0 && !names.some((n) => n.includes('INTERNAL WALL')));
  const { kind, layers } = wallType(thickness, external);
  // from the outside face in; an external wall whose outside is not known starts at its low face
  let c = side > 0 ? w.hi : w.lo;
  const inwards = side > 0 ? -1 : 1;
  const skins: Skin[] = [];
  for (const [material, t] of layers) {
    if (material) skins.push(skin(material, c, c + inwards * t));
    c += inwards * t;
  }
  return { kind, from: 'thickness', skins };
}

/** Sets where every layer of every wall stops, so corners are closed and nothing overlaps. */
function trim({ butts, corners }: ReturnType<typeof junctions>) {
  for (const { end, face } of butts) for (const s of end.wall.skins) s.cuts[end.end] = face;
  /** a wall's layers in order across it, starting on the outside of the corner */
  const fromCorner = (w: Found, other: End) => {
    const away: P2 = other.end ? [-other.wall.dir.u[0], -other.wall.dir.u[1]] : other.wall.dir.u;
    const s = Math.sign(dot(w.dir.n, away)) || 1;
    return [...w.skins].sort((a, b) => (a.lo - b.lo) * s);
  };
  /** the face of a layer that is met first, or last, coming along a wall towards its end */
  const face = (coming: End, w: Found, s: Skin, first: boolean): Cut => {
    const rising = dot(coming.wall.dir.u, w.dir.n) * (coming.end ? 1 : -1) > 0;
    return { n: w.dir.n, c: rising === first ? s.lo : s.hi };
  };
  for (const { owner, others } of corners) {
    const partner = others.filter((o) => o.fromOwner).sort((a, b) => b.fromOwner!.far - a.fromOwner!.far)[0];
    if (!partner) continue;
    const o = partner.end;
    if (others.length === 1 && o.wall.skins.length === owner.wall.skins.length) {
      // the same number of layers: brick meets brick and frame meets frame
      const [mine, theirs] = [fromCorner(owner.wall, o), fromCorner(o.wall, owner)];
      mine.forEach((s, i) => {
        s.cuts[owner.end] = face(owner, o.wall, theirs[i], false);
        theirs[i].cuts[o.end] = face(o, owner.wall, s, true);
      });
      continue;
    }
    for (const s of owner.wall.skins) s.cuts[owner.end] = partner.fromOwner!.farFace;
    for (const x of others) for (const s of x.end.wall.skins) s.cuts[x.end.end] = x.toOwner.nearFace;
  }
}

/** A place along a wall for each place across it: the closed end of a layer, a face to stop at, or a plain length. */
type Stop = (c: number) => number;
const stopAt = (w: Found, cut: Cut): Stop => (c) => (cut.c - c * dot(w.dir.n, cut.n)) / dot(w.dir.u, cut.n);
const endOf = (w: Found, s: Skin, end: 0 | 1): Stop => (s.cuts[end] ? stopAt(w, s.cuts[end]!) : () => (end ? w.t1 : w.t0));

function toLeaf(w: Found, s: Skin, from: Stop, to: Stop, base: number, top: number): Leaf {
  return { material: s.material, thickness: s.hi - s.lo, base, stations: [from, to].map((stop): Station => ({ p: spot(w.dir, stop(s.lo), s.lo), q: spot(w.dir, stop(s.hi), s.hi), top })) };
}

/** One layer of a wall, in parts where there are openings in it. */
function layerParts(w: Found, s: Skin, cuts: Strip[], top: number): Leaf[] {
  const out: Leaf[] = [];
  let from = endOf(w, s, 0);
  const mid = (s.lo + s.hi) / 2;
  for (const c of [...cuts].sort((a, b) => a.t0 - b.t0)) {
    if (c.t0 - from(mid) > 1) out.push(toLeaf(w, s, from, () => c.t0, 0, top));
    from = () => c.t1;
  }
  const end = endOf(w, s, 1);
  if (end(mid) - from(mid) > 1) out.push(toLeaf(w, s, from, end, 0, top));
  return out;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-AU')} ${n === 1 ? one : many}`;

/** The drawing's unit in mm. Files are often marked wrongly, so the size of the plan has the last word. */
function unitOf(d: Drawing, across: number, notes: Note[], given?: number): number {
  const sensible = (u: number) => across * u >= 3000 && across * u <= 150000;
  const marked = d.unit ?? 1;
  if (sensible(marked)) return marked;
  const other = [1, 1000, 25.4, 10].find(sensible);
  if (!other) return marked;
  notes.push({ text: `The drawing is read in ${{ 1: 'millimetres', 1000: 'metres', 25.4: 'inches', 10: 'centimetres' }[other]}, going by the size of the plan, as the unit in the file does not fit.`, ask: { key: 'unit', value: other } });
  return given ?? other;
}

/** Builds the house from the lines on the wall layers; null when no wall is found. */
export function readWalls(d: Drawing, choice: LayerChoice, given: Given = {}): House | null {
  const notes: Note[] = [];
  const raw = d.segments.filter((s) => choice.layers.includes(s.layer));
  if (!raw.length) return null;
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const s of raw) for (const [x, y] of [s.a, s.b]) [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
  const unit = unitOf(d, Math.max(x1 - x0, y1 - y0), notes, given.unit);
  const local = ([x, y]: P2): P2 => [(x - x0) * unit, (y - y0) * unit];
  const size: P2 = [(x1 - x0) * unit, (y1 - y0) * unit];

  notes.unshift({ text: `Walls read from layer ${choice.layers.join(', ')} (${plural(raw.length, 'line')}).${choice.unsure ? ' Please check.' : ''}` });
  const curves = choice.layers.reduce((sum, l) => sum + (d.skipped.get(l) ?? 0), 0);
  if (curves) notes.push({ text: `${plural(curves, 'curve or other shape', 'curves or other shapes')} on the wall layer not read. Curved walls are left out.` });

  const dirs = directions(raw.map((s) => ({ layer: s.layer, a: local(s.a), b: local(s.b) })));
  const addLines = (dir: Direction, lines: Line[]) => {
    if (lines.length) dir.lines = joinLines([...dir.lines, ...lines]);
  };
  for (const [dir, lines] of framesFromHatch(dirs, d.hatches, local)) addLines(dir, lines);
  const find = () => runThrough(choose(clearCorners(dirs.flatMap((dir) => (dir.lines.length > 1 ? pieces(dir) : [])))).map((p): Found => ({
    ...p, lo: lo(p), hi: hi(p), joined: [false, false], reach: [0, 0], skins: [],
    layers: [...new Set(p.dir.lines.filter((l) => l.c >= lo(p) - 1 && l.c <= hi(p) + 1 && l.t0 < p.t1 && l.t1 > p.t0).map((l) => l.layer))],
  })));
  const cell = Math.max(50, Math.max(...size) / 1200);
  const lookRound = (found: Found[]) => {
    const joints = junctions(found);
    const open = gaps(found);
    return { found, joints, open, isOutside: outside(found, open, size) };
  };
  let plan = lookRound(find());
  if (!plan.found.length) return null;
  // Brick and a cavity with nothing behind them: the frame is not drawn, so it is put there unless the user says no.
  const bare = bareBrick(plan.found, (w) => outdoorSide(w, plan.isOutside, cell));
  const frameNotes = bare.map(({ wall, line, place }) => {
    if (given.frames?.[place] !== false) addLines(wall.dir, [line]);
    const note: Note = { text: `An outside wall ${plural(Math.round(length(wall)), 'mm', 'mm')} long has only 110 brick and a 50 cavity on the drawing. Is there a 90 timber frame behind it? No builds it as drawn, 160 thick.`, ask: { key: 'frames', place } };
    notes.push(note);
    return { note, wall };
  });
  if (bare.length) plan = lookRound(find());
  const { found, joints, open, isOutside } = plan;
  const bricks = d.hatches.filter((h: Hatch) => h.pattern === 'ANSI32' && isWallLayer(h.layer)).map((h): Bricks => {
    const loops = h.loops.map((l) => l.map(local));
    const [xs, ys] = [0, 1].map((k) => loops.flat().map((p) => p[k]));
    const least = (v: number[]) => v.reduce((a, b) => Math.min(a, b), Infinity);
    const most = (v: number[]) => v.reduce((a, b) => Math.max(a, b), -Infinity);
    return { loops, box: [least(xs), least(ys), most(xs), most(ys)] };
  });

  const read = [d.texts, ...d.elevations.map((e) => e.texts)].map((texts) => wallHeight(texts, unit)).find((v) => v !== null) ?? null;
  const height = read ?? given.wallHeight ?? DEFAULT_HEIGHT;
  notes.push(read ? { text: `Wall height ${read.toLocaleString('en-AU')} mm, from the floor and ceiling levels.` } : {
    text: `Wall height ${DEFAULT_HEIGHT.toLocaleString('en-AU')} mm is assumed, as no floor and ceiling levels are on the drawing.`,
    ask: { key: 'wallHeight', name: 'Wall height', value: DEFAULT_HEIGHT, min: 1500, max: 9000 },
  });

  const built = found.map((w) => {
    const side = outdoorSide(w, isOutside, cell);
    const { skins, ...type } = build(w, side, bricks);
    w.skins = skins;
    return { w, side, ...type };
  });
  trim(joints);

  // numbered from the front, left to right
  const place = (w: Found) => middle(w);
  built.sort((a, b) => Math.round((place(a.w)[1] - place(b.w)[1]) / 100) || place(a.w)[0] - place(b.w)[0]);

  const strip = (w: Found, t0 = w.t0, t1 = w.t1): Strip => ({ u: w.dir.u, n: w.dir.n, t0, t1, lo: w.lo, hi: w.hi });
  const order = built.map((b) => b.w);
  const gapAt = new Map<Place, Gap>();
  const places = order.flatMap((w, wall) => w.hidden.map(([t0, t1]): Place => ({ ...strip(w, t0, t1), wall, as: 'hidden' })));
  for (const g of open) {
    const w = g.wall;
    const place: Place = { ...(g.end ? strip(w, w.t1, w.t1 + g.width) : strip(w, w.t0 - g.width, w.t0)), wall: order.indexOf(w), as: 'gap' };
    gapAt.set(place, g);
    places.push(place);
  }
  const facing = (i: number): P2 | null => (built[i].side ? [built[i].w.dir.n[0] * built[i].side, built[i].w.dir.n[1] * built[i].side] : null);
  const views: Placed[] = [];
  // all told so far is about the walls
  const aboutWalls = [...notes];
  const aboutOpenings = new Map<Note, Place[]>();
  const all = findOpenings(d, order.map((w) => strip(w)), places, facing, local, unit, height, notes, given, aboutOpenings, views);
  const at = ({ place: p }: { place: Place }) => spot(order[p.wall].dir, (p.t0 + p.t1) / 2, (p.lo + p.hi) / 2);
  // those that are wall, says the user, are part of the wall from here on
  const filled = all.filter((o) => o.filled).map((o) => o.place);
  const decided = all.filter((o) => !o.filled);
  decided.sort((a, b) => Math.round((at(a)[1] - at(b)[1]) / 100) || at(a)[0] - at(b)[0]);
  /** What is next to an opening on one side of it. The wall ends are added once the walls are built. */
  const beside = (p: Place, k: 0 | 1): Side => {
    const s = k ? 1 : -1;
    const start = k ? p.t1 : p.t0;
    const me = order[p.wall];
    // to the end of the line of wall, over the openings in it, but not on into another kind of wall
    const line = [
      ...found.filter((w) => w.dir === me.dir && w.lo < p.hi && w.hi > p.lo).map((w) => ({ t0: w.t0 - w.reach[0], t1: w.t1 + w.reach[1], lo: w.lo, hi: w.hi, stopped: w.joined[k] })),
      ...[...decided.map((o) => o.place), ...filled].filter((o) => order[o.wall].dir === me.dir && o.lo < p.hi && o.hi > p.lo).map((o) => ({ ...o, stopped: false })),
    ];
    let [end, stopped, faceLo, faceHi] = [start, true, NaN, NaN];
    for (;;) {
      const on = line.filter((x) => (k ? x.t0 <= end + TOL && x.t1 > end + TOL : x.t1 >= end - TOL && x.t0 < end - TOL)
        && (Number.isNaN(faceLo) || (near(x.lo, faceLo, TOL) && near(x.hi, faceHi, TOL)))).sort((a, b) => (k ? b.t1 - a.t1 : a.t0 - b.t0))[0];
      if (!on) break;
      ({ stopped, lo: faceLo, hi: faceHi } = on);
      end = k ? on.t1 : on.t0;
    }
    const wallEnd = (end - start) * s;
    // walls standing out from a face of the wall make the corners
    const cornerAt = (c: number) => {
      const from = spot(me.dir, start, c);
      const hits = found.filter((v) => Math.abs(dot(v.dir.n, me.dir.u)) >= 0.17).flatMap((v) => {
        const [t, across] = [dot(from, v.dir.u), dot(from, v.dir.n)];
        const [du, dn] = [dot(me.dir.u, v.dir.u) * s, dot(me.dir.u, v.dir.n) * s];
        const d = Math.min((v.lo - across) / dn, (v.hi - across) / dn);
        const at = t + du * d;
        return d >= -TOL && at >= v.t0 - v.reach[0] - TOL && at <= v.t1 + v.reach[1] + TOL ? [Math.max(0, d)] : [];
      });
      return Math.min(Infinity, ...hits);
    };
    const OUT = 10;
    const faces = [{ c: p.lo, d: cornerAt(p.lo - OUT) }, { c: p.hi, d: cornerAt(p.hi + OUT) }];
    // measured in the room, not outdoors
    const side = built[p.wall].side;
    const face = side ? faces[side > 0 ? 0 : 1] : [...faces].sort((a, b) => a.d - b.d)[0];
    const others = decided.flatMap(({ place: o }, opening) => {
      if (o === p || order[o.wall].dir !== me.dir || o.lo >= p.hi || o.hi <= p.lo) return [];
      const distance = k ? o.t0 - p.t1 : p.t0 - o.t1;
      return distance >= -TOL ? [{ opening, distance: Math.max(0, distance) }] : [];
    });
    // the layers of a corner stop one after the other, so the corner in the room can be a little past the wall's end
    const corner = face.d <= wallEnd + (stopped ? MAX_WALL : TOL) ? face.d : stopped ? wallEnd : null;
    return { corner, room: Math.min(wallEnd, ...faces.map((f) => f.d)), face: spot(me.dir, start, face.c), others, ends: [] };
  };
  const unnamed: Record<string, number> = {};
  /** the wall that would stand in an opening */
  const solidIn = (place: Place) => {
    const w = order[place.wall];
    const g = gapAt.get(place);
    return w.skins.map((s) => {
      const near: Stop = g && !g.end ? stopAt(w, g.far) : (c) => (g ? place.t0 : Math.max(place.t0, endOf(w, s, 0)(c)));
      const far: Stop = g?.end ? stopAt(w, g.far) : (c) => (g ? place.t1 : Math.min(place.t1, endOf(w, s, 1)(c)));
      return toLeaf(w, s, near, far, 0, height);
    });
  };
  const openings = decided.map(({ place, kind, shown: name, sill, head, assumed, from, full }, i): Opening => {
    const w = order[place.wall];
    const solid = solidIn(place);
    const label = { window: 'Window', door: 'Door', doorway: 'Doorway', gap: 'Gap' }[kind];
    const id = `${label} ${name ?? (unnamed[kind] = (unnamed[kind] ?? 0) + 1)}`;
    return { id: decided.slice(0, i).some((o) => name && o.shown === name) ? `${id} (${i + 1})` : id, kind, name, width: place.t1 - place.t0, sill, head, assumed, from, full, solid, leaves: wallAround(solid, sill, head),
      wall: `Wall ${place.wall + 1}`, within: place.as !== 'gap', u: w.dir.u, sides: [beside(place, 0), beside(place, 1)], shift: 0, filler: [] };
  });
  const cutsIn = (w: Found) => decided.filter((o) => o.place.as !== 'gap' && order[o.place.wall] === w).map((o) => o.place);

  const inLine = (w: Found) => found.some((v) => v !== w && v.dir === w.dir && near(v.lo, w.lo, TOL) && near(v.hi, w.hi, TOL));
  /** the longest side of any layer, corners included */
  const longest = (leaves: Leaf[]) => Math.max(...leaves.flatMap(({ stations: [a, b] }) => [Math.hypot(b.p[0] - a.p[0], b.p[1] - a.p[1]), Math.hypot(b.q[0] - a.q[0], b.q[1] - a.q[1])]));
  const walls = built.map(({ w, kind, from }, i): Wall => ({
    id: `Wall ${i + 1}`, kind, from, thickness: w.hi - w.lo, top: height,
    length: longest(w.skins.map((s) => toLeaf(w, s, endOf(w, s, 0), endOf(w, s, 1), 0, height))),
    layers: w.skins.map((s) => ({ material: s.material, thickness: s.hi - s.lo })),
    out: facing(i), floor: 0,
    leaves: w.skins.flatMap((s) => layerParts(w, s, cutsIn(w), height)),
    check: length(w) < SHORT && !w.joined[0] && !w.joined[1] && !inLine(w),
  }));

  // An opening inside a wall is only not cut out. One between walls is filled: the wall beside it runs on.
  const meets = (a: Leaf['stations'][number], b: Leaf['stations'][number]) => ([['p', 'p'], ['q', 'q']] as const).every(([m, n]) => Math.hypot(a[m][0] - b[n][0], a[m][1] - b[n][1]) < TOL);
  for (const place of filled) {
    if (place.as !== 'gap') continue;
    const wall = walls[place.wall];
    for (const leaf of solidIn(place)) {
      const same = wall.leaves.filter((l) => l.material === leaf.material && l.base === leaf.base);
      const [before, after] = [same.find((l) => meets(l.stations[l.stations.length - 1], leaf.stations[0])), same.find((l) => meets(l.stations[0], leaf.stations[leaf.stations.length - 1]))];
      if (before) before.stations[before.stations.length - 1] = leaf.stations[leaf.stations.length - 1];
      else if (after) after.stations[0] = leaf.stations[0];
      else wall.leaves.push(leaf);
    }
    wall.length += place.t1 - place.t0;
  }

  decided.forEach(({ place: p }, i) => openings[i].sides.forEach((side, k) => {
    const { dir } = order[p.wall];
    walls.forEach((w, wall) => {
      if (order[wall].dir !== dir) return;
      w.leaves.forEach((l, leaf) => {
        const station = k ? 0 : 1;
        const { p: a, q: b } = l.stations[station];
        const c = (dot(a, dir.n) + dot(b, dir.n)) / 2;
        if (c > p.lo && c < p.hi && near(dot(a, dir.u), k ? p.t1 : p.t0, TOL)) side.ends.push({ wall, leaf, station });
      });
    });
  }));

  for (const n of aboutWalls) n.on = walls.map((w) => w.id);
  for (const { note, wall } of frameNotes) note.on = order.flatMap((w, i) => (w.dir === wall.dir && w.t0 < wall.t1 && w.t1 > wall.t0 && w.lo <= wall.lo + TOL && w.hi >= wall.hi - TOL ? [walls[i].id] : []));
  for (const [n, on] of aboutOpenings) n.on = [...openings.filter((_, i) => on.includes(decided[i].place)).map((o) => o.id), ...filled.filter((p) => on.includes(p)).map((p) => walls[p.wall].id)];
  const checks = walls.filter((w) => w.check && w.leaves.length);
  for (const w of checks) {
    const { stations: [a, b] } = w.leaves[0];
    const place = [0, 1].map((k) => Math.round((a.p[k] + b.q[k]) / 2)).join();
    notes.push({ text: `${w.id} is a short piece standing alone. Is it a wall? No leaves it out.`, ask: { key: 'pieces', place }, on: [w.id] });
    // it keeps its number, so the other walls keep theirs
    if (given.pieces?.[place] === false) w.leaves = [];
  }
  const alone = dirs.flatMap((dir) => dir.lines.filter((l) => l.t1 - l.t0 > STICKS_OUT && !found.some((w) => w.dir === dir && l.c >= w.lo - TOL && l.c <= w.hi + TOL && l.t0 < w.t1 && l.t1 > w.t0))).length;
  if (alone) notes.push({ text: `${plural(alone, 'long line has', 'long lines have')} no second line beside ${alone === 1 ? 'it' : 'them'}, so no wall is built there.` });

  // points along both faces of every wall and opening, for the roof to clear
  const under = [...walls.flatMap((w) => w.leaves), ...openings.flatMap((o) => o.solid)].flatMap(({ stations: [a, b] }) => [[a.p, b.p], [a.q, b.q]].flatMap(([m, n]) => {
    const steps = Math.max(1, Math.ceil(Math.hypot(n[0] - m[0], n[1] - m[1]) / 500));
    return Array.from({ length: steps + 1 }, (_, i): P2 => [m[0] + ((n[0] - m[0]) * i) / steps, m[1] + ((n[1] - m[1]) * i) / steps]);
  }));
  const { slabs, floorAt } = readSlabs(d, local, walls, openings, notes, given);
  const roof = readRoof(d, local, unit, under, height, views, notes, given);
  if (roof) setRoofFloors(roof, floorAt, notes);

  return {
    length: size[0], width: size[1], walls, openings, roof, slabs, origin: [x0 * unit, y0 * unit],
    wallHeight: height, heightAssumed: read === null && given.wallHeight === undefined, top: roof ? roofTop(roof) : height + Math.max(0, ...walls.map((w) => w.floor)), notes,
  };
}
