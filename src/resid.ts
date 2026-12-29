// The house as a model file that HCT-ResiD opens (schema hct-resid/grey-model@0.1). It holds less than we do:
// a wall is one straight box with openings cut in it, and a roof is a hip, gable, skillion or flat block over a
// rectangle. So walls in line are joined over their openings, and each roof is made of a few blocks that go
// through each other. How far that is from our own roof is measured, for the user to be told.
import { SLAB_THICKNESS, type House, type Leaf, type P2, type Roof } from './house.ts';

type BlockType = 'hip' | 'gable' | 'skillion' | 'flat';
interface Cut { kind: 'door' | 'window' | 'opening'; offset: number; width: number; sill: number; head: number; tag?: string; source: string }
interface Row { u: P2; n: P2; lo: number; hi: number; spans: [number, number][]; cuts: { t0: number; t1: number; cut: Omit<Cut, 'offset' | 'width'> }[] }

/** mm: faces and ends this close are the same */
const SAME = 2;
/** mm: within this the roof counts as matching */
export const CLOSE = 50;
const MIN_SIDE = 600;
const MOST_BLOCKS = 12;
const MOST_LINES = 14;

const dot = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1];
const round = (v: number) => Math.round(v * 10) / 10 || 0;
const steep = (pitch: number) => Math.tan((pitch * Math.PI) / 180);
const isIn = (p: P2, loop: P2[]) => loop.reduce((odd, a, i) => {
  const b = loop[(i + 1) % loop.length];
  return a[1] > p[1] !== b[1] > p[1] && p[0] < a[0] + ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) ? !odd : odd;
}, false);
const distinct = (values: number[], gap: number) => [...values].sort((a, b) => a - b).filter((v, i, all) => !i || v - all[i - 1] > gap);

// ---- walls

function along(leaves: Leaf[]): { u: P2; n: P2; t0: number; t1: number; lo: number; hi: number } | null {
  if (!leaves.length) return null;
  const { stations } = leaves[0];
  const [a, b] = [stations[0].p, stations[stations.length - 1].p];
  const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (long < 1) return null;
  let u: P2 = [(b[0] - a[0]) / long, (b[1] - a[1]) / long];
  // the same way for walls in line, whichever end they start from
  if (u[0] < -1e-4 || (Math.abs(u[0]) <= 1e-4 && u[1] < 0)) u = [-u[0], -u[1]];
  const n: P2 = [-u[1], u[0]];
  const points = leaves.flatMap((l) => l.stations.flatMap((s) => [s.p, s.q]));
  const [t, c] = [points.map((p) => dot(p, u)), points.map((p) => dot(p, n))];
  return { u, n, t0: Math.min(...t), t1: Math.max(...t), lo: Math.min(...c), hi: Math.max(...c) };
}

function wallRows(h: House): Row[] {
  const rows: Row[] = [];
  const row = (s: NonNullable<ReturnType<typeof along>>) => {
    let r = rows.find((x) => Math.abs(dot(x.u, s.n)) < 1e-3 && Math.abs(x.lo - s.lo) <= SAME && Math.abs(x.hi - s.hi) <= SAME);
    if (!r) rows.push((r = { u: s.u, n: s.n, lo: s.lo, hi: s.hi, spans: [], cuts: [] }));
    return r;
  };
  const openings = h.openings ?? [];
  // the parts of a wall one by one: a door cut out of it is put back as an opening
  for (const w of h.walls) {
    const whole = along(w.leaves);
    if (whole) row(whole).spans.push([whole.t0, whole.t1]);
  }
  for (const o of openings) {
    const s = along(o.solid);
    if (!s) continue;
    const r = row(s);
    const beside = along(o.filler);
    r.spans.push([s.t0, s.t1], ...(beside ? [[beside.t0, beside.t1] as [number, number]] : []));
    // the middle of the opening is its width wide; layers at a corner can run on a little
    r.cuts.push({ t0: s.t0, t1: s.t1, cut: {
      kind: o.kind === 'window' ? 'window' : o.kind === 'door' ? 'door' : 'opening',
      sill: o.kind === 'gap' ? 0 : round(o.sill), head: round(o.kind === 'gap' ? h.wallHeight : Math.min(o.head, h.wallHeight)), source: o.from, ...(o.name ? { tag: o.name } : {}),
    } });
  }
  return rows;
}

function residWalls(h: House) {
  const out: { id: string; a: P2; b: P2; thickness: number; base: number; height: number; openings: Cut[] }[] = [];
  for (const { u, n, lo, hi, spans, cuts } of wallRows(h)) {
    const joined: [number, number][] = [];
    for (const [s, t] of [...spans].sort((a, b) => a[0] - b[0])) {
      const last = joined[joined.length - 1];
      if (last && s <= last[1] + SAME) last[1] = Math.max(last[1], t);
      else joined.push([s, t]);
    }
    for (let [t0, t1] of joined) {
      let mine = cuts.filter((c) => c.t0 >= t0 - SAME && c.t1 <= t1 + SAME).sort((a, b) => a.t0 - b.t0);
      // nothing stands at an open gap, so a wall does not end with one
      const open = (c: (typeof mine)[number]) => c.cut.sill <= 0 && c.cut.head >= h.wallHeight;
      while (mine.length && open(mine[0]) && mine[0].t0 <= t0 + SAME) t0 = mine.shift()!.t1;
      while (mine.length && open(mine[mine.length - 1]) && mine[mine.length - 1].t1 >= t1 - SAME) t1 = mine.pop()!.t0;
      if (t1 - t0 < 1) continue;
      const c = (lo + hi) / 2;
      const at = (t: number): P2 => [round(u[0] * t + n[0] * c), round(u[1] * t + n[1] * c)];
      out.push({ id: '', a: at(t0), b: at(t1), thickness: round(hi - lo), base: 0, height: h.wallHeight, openings: mine.map((m) => ({ ...m.cut, offset: round(m.t0 - t0), width: round(m.t1 - m.t0) })) });
    }
  }
  out.sort((a, b) => Math.min(a.a[1], a.b[1]) - Math.min(b.a[1], b.b[1]) || a.a[0] - b.a[0]);
  out.forEach((w, i) => (w.id = `W${i + 1}`));
  return out;
}

// ---- slab: the ground inside the outside walls

/** The way most of the wall runs, so that it is level with the page. */
function mainWay(ways: { u: P2; long: number }[]): P2 {
  const votes = ways.map(({ u }) => ways.reduce((sum, w) => sum + (Math.min(Math.abs(dot(u, w.u)), Math.abs(u[0] * w.u[1] - u[1] * w.u[0])) < 0.002 ? w.long : 0), 0));
  const u = ways[votes.indexOf(Math.max(...votes))]?.u ?? [1, 0];
  // the turn nearest to the page, so square houses stay as they are
  return Math.abs(u[0]) >= Math.abs(u[1]) ? (u[0] < 0 ? [-u[0], -u[1]] : u) : u[1] < 0 ? [-u[1], u[0]] : [u[1], -u[0]];
}

/** Cells in a grid that hang together, side by side. */
function islands(cells: boolean[][]): [number, number][][] {
  const seen = cells.map((c) => c.map(() => false));
  const out: [number, number][][] = [];
  cells.forEach((col, i) => col.forEach((on, j) => {
    if (!on || seen[i][j]) return;
    const list: [number, number][] = [[i, j]];
    seen[i][j] = true;
    for (let k = 0; k < list.length; k++) for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const [x, y] = [list[k][0] + a, list[k][1] + b];
      if (cells[x]?.[y] && !seen[x][y]) {
        seen[x][y] = true;
        list.push([x, y]);
      }
    }
    out.push(list);
  }));
  return out;
}

/** The outside line round some cells, anticlockwise. */
function around(list: [number, number][], xs: number[], ys: number[]): P2[] {
  const on = new Set(list.map((c) => c.join()));
  const next = new Map<string, [number, number][]>();
  const side = (a: [number, number], b: [number, number]) => next.set(a.join(), [...(next.get(a.join()) ?? []), b]);
  for (const [i, j] of list) {
    if (!on.has(`${i},${j - 1}`)) side([i, j], [i + 1, j]);
    if (!on.has(`${i + 1},${j}`)) side([i + 1, j], [i + 1, j + 1]);
    if (!on.has(`${i},${j + 1}`)) side([i + 1, j + 1], [i, j + 1]);
    if (!on.has(`${i - 1},${j}`)) side([i, j + 1], [i, j]);
  }
  // from the lowest cell on the left, which is on the outside
  const first = [...list].sort((a, b) => a[0] - b[0] || a[1] - b[1])[0];
  const loop: [number, number][] = [];
  let [at, way]: [[number, number], [number, number]] = [[first[0], first[1]], [1, 0]];
  do {
    loop.push(at);
    const turn = (b: [number, number]) => way[0] * (b[1] - at[1]) - way[1] * (b[0] - at[0]);
    const to = next.get(at.join())!.sort((a, b) => turn(b) - turn(a))[0];
    way = [Math.sign(to[0] - at[0]), Math.sign(to[1] - at[1])];
    at = to;
  } while (at.join() !== loop[0].join() && loop.length < 10_000);
  return loop.filter((p, i) => {
    const [a, b] = [loop[(i - 1 + loop.length) % loop.length], loop[(i + 1) % loop.length]];
    return !((a[0] === p[0] && b[0] === p[0]) || (a[1] === p[1] && b[1] === p[1]));
  }).map(([i, j]): P2 => [xs[i], ys[j]]);
}

/** Two outlines as one, joined along the shortest line between them, which is gone over there and back. */
function link(a: P2[], b: P2[]): P2[] {
  let best = { far: Infinity, i: 0, j: 0, p: a[0], q: b[0] };
  const try1 = (from: P2[], to: P2[], swap: boolean) => from.forEach((p, i) => to.forEach((c, j) => {
    const d = to[(j + 1) % to.length];
    const v: P2 = [d[0] - c[0], d[1] - c[1]];
    const t = Math.max(0, Math.min(1, dot([p[0] - c[0], p[1] - c[1]], v) / (dot(v, v) || 1)));
    const q: P2 = [c[0] + v[0] * t, c[1] + v[1] * t];
    const far = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (far < best.far) best = swap ? { far, i: j, j: i, p: q, q: p } : { far, i, j, p, q };
  }));
  try1(a, b, false);
  try1(b, a, true);
  const { i, j, p, q } = best;
  /** all the way round from a point on side k and back to it */
  const round1 = (loop: P2[], k: number, at: P2) => [at, ...loop.map((_, n) => loop[(k + 1 + n) % loop.length]), at].filter((v, n, all) => !n || Math.hypot(v[0] - all[n - 1][0], v[1] - all[n - 1][1]) > 0.01);
  return [...round1(a, i, p), ...round1(b, j, q)];
}

function slabs(h: House) {
  const strips = [...h.walls.map((w) => w.leaves), ...(h.openings ?? []).flatMap((o) => [o.solid, o.filler])].map(along).filter((s) => s !== null);
  const u = mainWay(strips.map((s) => ({ u: s.u, long: s.t1 - s.t0 })));
  const n: P2 = [-u[1], u[0]];
  const boxes = strips.filter((s) => Math.min(Math.abs(dot(s.u, u)), Math.abs(dot(s.u, n))) < 0.02).map((s) => {
    const ends = [[s.t0, s.lo], [s.t1, s.hi]].map(([t, c]): P2 => [s.u[0] * t + s.n[0] * c, s.u[1] * t + s.n[1] * c]);
    const [x, y] = [ends.map((p) => dot(p, u)), ends.map((p) => dot(p, n))];
    return [Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)];
  });
  if (!boxes.length) return [];
  const [xs, ys] = [0, 1].map((k) => {
    const v = distinct(boxes.flatMap((b) => [b[k], b[k + 2]]), SAME);
    // a way round the house
    return [v[0] - 1000, ...v, v[v.length - 1] + 1000];
  });
  const over = (b: number[], i: number, j: number) => {
    const [x, y] = [(xs[i] + xs[i + 1]) / 2, (ys[j] + ys[j + 1]) / 2];
    return x > b[0] && x < b[2] && y > b[1] && y < b[3];
  };
  const grid = (on: (i: number, j: number) => boolean) => xs.slice(1).map((_, i) => ys.slice(1).map((__, j) => on(i, j)));
  const wall = grid((i, j) => boxes.some((b) => over(b, i, j)));
  const outside = new Set(islands(wall.map((c) => c.map((v) => !v))).find((l) => l.some(([i, j]) => !i && !j))!.map((c) => c.join()));
  const room = (i: number, j: number) => i >= 0 && j >= 0 && i < xs.length - 1 && j < ys.length - 1 && !wall[i][j] && !outside.has(`${i},${j}`);
  // walls round a room are on the slab; one that stands off on its own is not
  const bearing = boxes.filter((b) => wall.some((col, i) => col.some((_, j) => over(b, i, j) && (room(i - 1, j) || room(i + 1, j) || room(i, j - 1) || room(i, j + 1)))));
  const area = (p: P2[]) => p.reduce((sum, [x, y], i) => sum + x * p[(i + 1) % p.length][1] - p[(i + 1) % p.length][0] * y, 0) / 2;
  const outlines = islands(grid((i, j) => room(i, j) || bearing.some((b) => over(b, i, j)))).map((l) => around(l, xs, ys)).filter((p) => area(p) > 1e6)
    .sort((a, b) => area(b) - area(a));
  if (!outlines.length) return [];
  // HCT-ResiD tells the outside walls, which it shows in layers, by one slab only: so houses apart share one
  const outline = outlines.reduce(link).map(([x, y]): P2 => [round(u[0] * x + n[0] * y), round(u[1] * x + n[1] * y)]);
  return [{ id: 'S1', level: 'FFL', thickness: SLAB_THICKNESS, outline, note: 'Made from the outline of the walls.' }];
}

// ---- roof

/** Height of a block above its eaves, at a place in from its low left corner. Turn: quarter turns of its long side, or of its low side. */
function rise(type: BlockType, turn: number, x: number, y: number, w: number, d: number, t: number): number {
  if (type === 'flat') return 0;
  if (type === 'hip') return t * Math.min(x, w - x, y, d - y);
  if (type === 'gable') return t * (turn ? Math.min(x, w - x) : Math.min(y, d - y));
  return t * [y, w - x, d - y, x][turn];
}

interface Block { type: BlockType; turn: number; box: [number, number, number, number]; pitch: number; low: number; heights: Float64Array }
/** most: the largest difference in height (mm); share: the part of the roof that matches; bare: the part no block is over */
export interface Fit { most: number; share: number; bare: number; blocks: number }

/** One roof as blocks over rectangles, and how far they are from it. */
function blocksFor(roof: Roof, part: number) {
  const faces = roof.faces.filter((_, i) => roof.part[i] === part);
  // the outside edges only, as hips and valleys run across
  const edges = faces.flatMap((f) => f.plan.map((a, i): [P2, P2] => [a, f.plan[(i + 1) % f.plan.length]]));
  const near = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 10;
  const outer = edges.filter(([a, b]) => !edges.some(([c, d]) => near(a, d) && near(b, c)));
  const u = mainWay(outer.map(([a, b]) => {
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return { u: [(b[0] - a[0]) / long, (b[1] - a[1]) / long] as P2, long };
  }));
  const n: P2 = [-u[1], u[0]];
  const turned = (p: P2): P2 => [dot(p, u), dot(p, n)];
  const parts = faces.map((f) => ({ plan: f.plan.map(turned), down: turned(f.down), t: steep(f.pitch), from: turned([f.under[0][0], f.under[0][1]]), z: f.under[0][2] + roof.thickness }));
  /** the top of the real roof */
  const height = (p: P2) => {
    const f = parts.find((x) => isIn(p, x.plan));
    return f ? f.z - f.t * dot(f.down, [p[0] - f.from[0], p[1] - f.from[1]]) : null;
  };
  const corners = parts.flatMap((f) => f.plan);
  let [xs, ys] = [0, 1].map((k) => distinct(corners.map((p) => p[k]), 10));
  const samples = (many: number) => {
    const out: { p: P2; z: number }[] = [];
    const [w, d] = [xs[xs.length - 1] - xs[0], ys[ys.length - 1] - ys[0]];
    const step = Math.sqrt((w * d) / many);
    for (let x = xs[0] + step * 0.43; x < xs[xs.length - 1]; x += step) for (let y = ys[0] + step * 0.57; y < ys[ys.length - 1]; y += step) {
      const z = height([x, y]);
      if (z !== null) out.push({ p: [x, y], z });
    }
    return out;
  };
  const points = samples(700);
  const floor = Math.min(...faces.flatMap((f) => f.under.map((p) => p[2])));
  // too many corners to try them all: those on the outside come first, then the ones most faces share
  const rim = outer.flat().map(turned);
  const pickSome = (v: number[], k: number) => {
    const votes = v.map((x) => rim.filter((p) => Math.abs(p[k] - x) <= 10).length * 100 + corners.filter((p) => Math.abs(p[k] - x) <= 10).length);
    const least = [...votes].sort((a, b) => b - a)[MOST_LINES - 1] ?? 0;
    return v.filter((_, i) => votes[i] >= least).slice(0, MOST_LINES + 4);
  };
  [xs, ys] = [pickSome(xs, 0), pickSome(ys, 1)];
  const covered = xs.slice(1).map((x, i) => ys.slice(1).map((y, j) => height([x * 0.49 + xs[i] * 0.51, y * 0.49 + ys[j] * 0.51]) !== null));
  // the main pitches
  const pitches = [...new Set(faces.map((f) => f.pitch))].slice(0, 4);
  const shapes = pitches.flatMap((pitch): { type: BlockType; turn: number; pitch: number }[] => (pitch < 0.5 ? [{ type: 'flat', turn: 0, pitch: 0 }]
    : [{ type: 'hip', turn: 0, pitch }, ...[0, 1].map((turn) => ({ type: 'gable' as const, turn, pitch })), ...[0, 1, 2, 3].map((turn) => ({ type: 'skillion' as const, turn, pitch }))]));
  const options: Block[] = [];
  for (let a = 0; a < xs.length; a++) for (let b = a + 1; b < xs.length; b++) for (let c = 0; c < ys.length; c++) for (let e = c + 1; e < ys.length; e++) {
    const box: Block['box'] = [xs[a], ys[c], xs[b], ys[e]];
    const [w, d] = [box[2] - box[0], box[3] - box[1]];
    if (Math.min(w, d) < MIN_SIDE) continue;
    let whole = true;
    for (let i = a; whole && i < b; i++) for (let j = c; whole && j < e; j++) whole = covered[i][j];
    const mine = whole ? points.flatMap(({ p }, i) => (p[0] > box[0] && p[0] < box[2] && p[1] > box[1] && p[1] < box[3] ? [i] : [])) : [];
    if (!mine.length) continue;
    for (const s of shapes) {
      const up = mine.map((i) => rise(s.type, s.turn, points[i].p[0] - box[0], points[i].p[1] - box[1], w, d, steep(s.pitch)));
      // as high as it can be without coming through the real roof, or level with most of it
      const lows = mine.map((i, k) => points[i].z - up[k]).sort((a, b) => a - b);
      for (const low of new Set([lows[0], lows[lows.length >> 1]])) {
        const heights = new Float64Array(points.length).fill(-Infinity);
        mine.forEach((i, k) => (heights[i] = low + up[k]));
        options.push({ ...s, box, low, heights });
      }
    }
  }
  // the block that helps most, then the next, until none helps
  const off = (z: number, v: number) => (v === -Infinity ? z - floor + 3000 : Math.abs(z - v));
  const total = (list: Block[]) => points.reduce((sum, { z }, i) => sum + off(z, list.reduce((v, b) => Math.max(v, b.heights[i]), -Infinity)), 0) / points.length;
  let used: Block[] = [];
  const now = new Float64Array(points.length).fill(-Infinity);
  for (let left = total([]); used.length < MOST_BLOCKS;) {
    let [best, least] = [null as Block | null, left - 5];
    for (const b of options) {
      let sum = 0;
      for (let i = 0; i < points.length; i++) sum += off(points[i].z, Math.max(now[i], b.heights[i]));
      if (sum / points.length < least) [best, least] = [b, sum / points.length];
    }
    if (!best) break;
    used.push(best);
    best.heights.forEach((v, i) => (now[i] = Math.max(now[i], v)));
    left = least;
  }
  // later ones can make an earlier one needless
  for (const b of [...used]) {
    const rest = used.filter((x) => x !== b);
    if (rest.length && total(rest) < total(used) + 1) used = rest;
  }

  const seen = samples(8000).map(({ p, z }) => Math.abs(z - used.reduce((v, { box, type, turn, pitch, low }) => (p[0] < box[0] || p[0] > box[2] || p[1] < box[1] || p[1] > box[3] ? v
    : Math.max(v, low + rise(type, turn, p[0] - box[0], p[1] - box[1], box[2] - box[0], box[3] - box[1], steep(pitch)))), -Infinity)));
  const walls = roof.walls.map(turned);
  const angle = (Math.atan2(u[1], u[0]) * 180) / Math.PI;
  const blocks = used.map(({ type, turn, box, pitch, low }) => {
    const [w, d] = [box[2] - box[0], box[3] - box[1]];
    // the length is along the ridge, and square to the way a skillion falls
    const quarter = type === 'hip' || type === 'flat' ? Number(d > w) : turn;
    const [length, width] = quarter % 2 ? [d, w] : [w, d];
    // HCT-ResiD closes a gable at the wall, so the part past the wall is given as the overhang
    const over = walls.filter((p) => p[0] > box[0] && p[0] < box[2] && p[1] > box[1] && p[1] < box[3]).map((p) => (quarter % 2 ? Math.min(p[1] - box[1], box[3] - p[1]) : Math.min(p[0] - box[0], box[2] - p[0])));
    const eave = type === 'gable' && over.length ? Math.floor(Math.max(0, Math.min(1200, width / 4, ...over))) : 0;
    const centre: P2 = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
    return {
      type, pitch, eave_overhang: eave,
      // it draws a flat roof 150 above this
      base_elevation: round(type === 'flat' ? low - 150 : low + eave * steep(pitch)),
      rect: { center: [round(u[0] * centre[0] + n[0] * centre[1]), round(u[1] * centre[0] + n[1] * centre[1])] as P2, angle_deg: Math.round((angle + quarter * 90) * 1000) / 1000, length: round(length - 2 * eave), width: round(width - 2 * eave) },
    };
  });
  const area = faces.reduce((sum, f) => sum + Math.abs(f.plan.reduce((s, [x, y], i) => s + x * f.plan[(i + 1) % f.plan.length][1] - f.plan[(i + 1) % f.plan.length][0] * y, 0)) / 2, 0);
  const over = seen.filter((v) => v < Infinity);
  return { blocks, area, most: Math.max(0, ...over), share: over.filter((v) => v <= CLOSE).length / (seen.length || 1), bare: 1 - over.length / (seen.length || 1) };
}

export function toResid(h: House, source: string): { model: object; fit: Fit | null } {
  const walls = residWalls(h);
  const cuts = walls.flatMap((w) => w.openings);
  const roofs = h.roof ? [...new Set(h.roof.part)].map((p) => blocksFor(h.roof!, p)) : [];
  const area = roofs.reduce((sum, r) => sum + r.area, 0) || 1;
  const mean = (of: 'share' | 'bare') => roofs.reduce((sum, r) => sum + r[of] * r.area, 0) / area;
  const fit = roofs.length ? { most: Math.round(Math.max(...roofs.map((r) => r.most))), share: mean('share'), bare: mean('bare'), blocks: roofs.reduce((sum, r) => sum + r.blocks.length, 0) } : null;
  const mm = (v: number) => Math.round(v).toLocaleString('en-AU');
  const model = {
    schema: 'hct-resid/grey-model@0.1', generator: 'Wall and Roof', units: 'mm', source: { plan: source, elevations: [] },
    levels: [{ name: 'FFL', rl: 0, elevation: 0 }, { name: 'Ceiling', rl: h.wallHeight / 1000, elevation: h.wallHeight }],
    walls, columns: [], slabs: slabs(h), roofs: roofs.flatMap((r) => r.blocks).map((b, i) => ({ id: `R${i + 1}`, ...b })), labels: [],
    import_report: {
      counts: { walls: walls.length, openings: cuts.length, doors: cuts.filter((c) => c.kind === 'door').length, windows: cuts.filter((c) => c.kind === 'window').length, columns: 0 },
      stripped: { blocks: 0, entities_on_ignored_layers: 0, top_blocks: [] }, views: [],
      level_notes: [`Exported from Wall and Roof. Levels are above the floor (0), not from the site. Wall height ${mm(h.wallHeight)} mm${h.heightAssumed ? ' is assumed' : ''}.`],
      warnings: fit ? [`The roof is made of ${fit.blocks} ${fit.blocks === 1 ? 'block' : 'blocks'} and is up to ${mm(fit.most)} mm off the roof in Wall and Roof.`] : [],
    },
  };
  return { model, fit };
}
