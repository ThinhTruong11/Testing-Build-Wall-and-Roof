// The outside line round the walls of each house on the plan.
import type { House, Leaf, P2 } from './house.ts';

/** mm: faces and ends this close are the same */
const SAME = 2;
const dot = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1];
export const distinct = (values: number[], gap: number) => [...values].sort((a, b) => a - b).filter((v, i, all) => !i || v - all[i - 1] > gap);

/** The straight box round some layers of wall. */
export function along(leaves: Leaf[]): { u: P2; n: P2; t0: number; t1: number; lo: number; hi: number } | null {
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

/** The way most of the wall runs, so that it is level with the page. */
export function mainWay(ways: { u: P2; long: number }[]): P2 {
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

/** The outside line round the walls of each house, anticlockwise, the biggest first. */
export function footprints(h: Pick<House, 'walls' | 'openings'>): P2[][] {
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
  return outlines.map((l) => l.map(([x, y]): P2 => [u[0] * x + n[0] * y, u[1] * x + n[1] * y]));
}
