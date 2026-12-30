// The floor plan as lines for AutoCAD, each on the layer of the part of the model it belongs to, and the DXF
// text that holds them. In mm, with 0,0 at the front left corner of the house.
import { acrossWall, type House, type Leaf, type P2 } from './house.ts';

export const LAYERS = { wall: 'GENERIC-WALL', opening: 'GENERIC-OPENING', roof: 'GENERIC-ROOF', slab: 'GENERIC-Slab' } as const;
type Layer = (typeof LAYERS)[keyof typeof LAYERS];
export interface PlanLine { layer: Layer; a: P2; b: P2 }

/** AutoCAD colour numbers */
const COLORS: Record<Layer, number> = { 'GENERIC-WALL': 7, 'GENERIC-OPENING': 4, 'GENERIC-ROOF': 11, 'GENERIC-Slab': 252 };
/** lines closer than this (mm) are one */
const SAME = 0.5;

const loop = (points: P2[]) => points.map((a, i): [P2, P2] => [a, points[(i + 1) % points.length]]);
export const outline = ({ stations }: Leaf) => loop([...stations.map((s) => s.p), ...stations.map((s) => s.q).reverse()]);

/** Lines on top of each other, or carrying on from each other, become one. */
function tidy(lines: [P2, P2][]): [P2, P2][] {
  const rows: { u: P2; at: number; spans: [number, number][] }[] = [];
  for (const [a, b] of lines) {
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (long < SAME) continue;
    let u: P2 = [(b[0] - a[0]) / long, (b[1] - a[1]) / long];
    if (u[0] < -1e-6 || (Math.abs(u[0]) <= 1e-6 && u[1] < 0)) u = [-u[0], -u[1]];
    const off = (p: P2, v: P2) => p[1] * v[0] - p[0] * v[1];
    let row = rows.find((r) => Math.abs(r.u[0] * u[1] - r.u[1] * u[0]) < 1e-5 && Math.abs(off(a, r.u) - r.at) < SAME && Math.abs(off(b, r.u) - r.at) < SAME);
    if (!row) rows.push((row = { u, at: off(a, u), spans: [] }));
    const [s, t] = [a, b].map((p) => p[0] * row.u[0] + p[1] * row.u[1]);
    row.spans.push([Math.min(s, t), Math.max(s, t)]);
  }
  return rows.flatMap(({ u, at, spans }) => {
    const joined: [number, number][] = [];
    for (const [s, t] of spans.sort((x, y) => x[0] - y[0])) {
      const last = joined.at(-1);
      if (last && s <= last[1] + SAME) last[1] = Math.max(last[1], t);
      else joined.push([s, t]);
    }
    const point = (s: number): P2 => [u[0] * s - u[1] * at, u[1] * s + u[0] * at];
    return joined.map(([s, t]): [P2, P2] => [point(s), point(t)]);
  });
}

export function planLines(h: House): PlanLine[] {
  const openings = h.openings ?? [];
  const parts: [Layer, [P2, P2][]][] = [
    [LAYERS.wall, [...h.walls.flatMap((w) => w.leaves), ...openings.flatMap((o) => o.filler)].flatMap(outline)],
    // an open gap has nothing in it; the layers of the wall run on under a window
    [LAYERS.opening, openings.filter((o) => o.kind !== 'gap').flatMap((o) => [...outline(acrossWall(o.solid)), ...(o.kind === 'window' ? o.solid.flatMap(outline) : [])])],
    [LAYERS.roof, (h.roof?.faces ?? []).flatMap((f) => loop(f.plan))],
    // the edge, and the edge of the rebate inside it
    [LAYERS.slab, h.slabs.flatMap((s) => [loop(s.outline), ...s.parts.flatMap((p) => [loop(p.outline), ...p.holes.map(loop)])].flat())],
  ];
  return parts.flatMap(([layer, lines]) => tidy(lines).map(([a, b]) => ({ layer, a, b })));
}

/** mm between the plans of two storeys, side by side */
const APART = 5000;
/** The plans of all storeys beside each other, in the order given. */
export function plansBeside(houses: House[]): PlanLine[] {
  let next = 0;
  return houses.flatMap((h, i) => {
    const lines = planLines(h);
    if (houses.length < 2 || !lines.length) return lines;
    const xs = lines.flatMap((l) => [l.a[0], l.b[0]]);
    const [least, most] = [xs.reduce((a, b) => Math.min(a, b)), xs.reduce((a, b) => Math.max(a, b))];
    const by = i ? next - least : 0;
    next = most + by + APART;
    return lines.map((l): PlanLine => ({ ...l, a: [l.a[0] + by, l.a[1]], b: [l.b[0] + by, l.b[1]] }));
  });
}

/** A plain DXF (release 12) that any CAD program opens. */
export function toDxf(lines: PlanLine[]): string {
  const n = (v: number) => String(Number(v.toFixed(4)) || 0);
  const used = Object.values(LAYERS).filter((l) => lines.some((x) => x.layer === l));
  return [
    0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1009', 0, 'ENDSEC',
    0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 70, used.length,
    ...used.flatMap((l) => [0, 'LAYER', 2, l, 70, 0, 62, COLORS[l], 6, 'CONTINUOUS']),
    0, 'ENDTAB', 0, 'ENDSEC',
    0, 'SECTION', 2, 'ENTITIES',
    ...lines.flatMap(({ layer, a, b }) => [0, 'LINE', 8, layer, 10, n(a[0]), 20, n(a[1]), 30, 0, 11, n(b[0]), 21, n(b[1]), 31, 0]),
    0, 'ENDSEC', 0, 'EOF', '',
  ].join('\r\n');
}
