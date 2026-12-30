// Parapet walls: what closes the space between the top of an outside wall and the roof, such as the triangle
// at a gable end. The wall itself stays at its own height. Worked out again on every change.
import { UNDER_ROOF } from './house.ts';
import type { House, Leaf, P2, RoofFace, Station, Wall } from './house.ts';

/** an eave less than this above the wall is closed by its soffit */
const EAVE_GAP = 200;
/** a wall further than this from the edge of the roof is under a porch, which has a ceiling */
const MAX_EAVE = 1200;
/** smaller pieces are not built */
const MIN_GAP = 20;
/** a corner of two walls is no wider than this */
const CORNER = 420;

const dot = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1];
const mix = (a: P2, b: P2, s: number): P2 => [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s];
const isIn = (p: P2, loop: P2[]) => loop.reduce((odd, a, i) => {
  const b = loop[(i + 1) % loop.length];
  return a[1] > p[1] !== b[1] > p[1] && p[0] < a[0] + ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) ? !odd : odd;
}, false);

/** Height of the underside of a face at a point, on its plane even beyond its edges. */
function underside(f: RoofFace, p: P2): number {
  const [x, y, z] = f.under[0];
  return z - Math.tan((f.pitch * Math.PI) / 180) * dot(f.down, [p[0] - x, p[1] - y]);
}

/** How far along a line (0 to 1) it crosses the edges of the roof faces. */
function crossings(a: P2, b: P2, faces: RoofFace[]): number[] {
  const [ux, uy] = [b[0] - a[0], b[1] - a[1]];
  return faces.flatMap((f) => f.plan.flatMap((c, i) => {
    const d = f.plan[(i + 1) % f.plan.length];
    const [vx, vy] = [d[0] - c[0], d[1] - c[1]];
    const cross = ux * vy - uy * vx;
    if (Math.abs(cross) < 1) return [];
    const [wx, wy] = [c[0] - a[0], c[1] - a[1]];
    const [s, t] = [(wx * vy - wy * vx) / cross, (wx * uy - wy * ux) / cross];
    return s > 0 && s < 1 && t >= 0 && t <= 1 ? [s] : [];
  }));
}

/** What closes the space from the top of a wall layer up to the roof, in as many parts as it needs. */
function upToRoof(leaf: Leaf, out: P2, faces: RoofFace[]): Leaf[] {
  const [a, b] = [leaf.stations[0], leaf.stations[leaf.stations.length - 1]];
  const base = a.top;
  // the edge of the roof outside the wall can change at any corner of a face
  const [run, long] = [[b.p[0] - a.p[0], b.p[1] - a.p[1]] as P2, Math.hypot(b.p[0] - a.p[0], b.p[1] - a.p[1]) || 1];
  const corners = faces.flatMap((f) => f.plan.map((c) => dot([c[0] - a.p[0], c[1] - a.p[1]], run) / long ** 2)).filter((s) => s > 0 && s < 1);
  const stops = [...new Set([0, 1, ...corners, ...crossings(a.p, b.p, faces), ...crossings(a.q, b.q, faces)])].sort((x, y) => x - y);
  const over = (p: P2) => faces.filter((f) => isIn(p, f.plan)).sort((f, g) => underside(f, p) - underside(g, p))[0];
  const parts: Station[][] = [];
  for (let i = 1; i < stops.length; i++) {
    const [s0, s1] = [stops[i - 1], stops[i]];
    if (s1 - s0 < 1e-6) continue;
    const mid = (s0 + s1) / 2;
    const [f, g] = [over(mix(a.p, b.p, mid)), over(mix(a.q, b.q, mid))];
    if (!f || !g) continue;
    // straight out from the wall to the edge of the roof
    let [edge, face] = [mix(a.p, b.p, mid), f];
    let porch = true;
    for (let d = 25; d <= MAX_EAVE; d += 25) {
      const at: P2 = [mix(a.p, b.p, mid)[0] + out[0] * d, mix(a.p, b.p, mid)[1] + out[1] * d];
      const next = over(at);
      if (!next) {
        porch = false;
        break;
      }
      [edge, face] = [at, next];
    }
    // an edge the roof falls to is an eave; any other is a gable end or the high side
    const eave = face.pitch > 0 && dot(face.down, out) > 0.1;
    if (porch || (eave && underside(face, edge) - base < EAVE_GAP)) continue;
    const top = (s: number) => Math.min(underside(f, mix(a.p, b.p, s)), underside(g, mix(a.q, b.q, s))) - UNDER_ROOF;
    let [from, to, z0, z1] = [s0, s1, top(s0), top(s1)];
    if (z0 <= base && z1 <= base) continue;
    // cut off what would be under the top of the wall
    const zero = s0 + ((base - z0) / (z1 - z0)) * (s1 - s0);
    if (z0 < base) [from, z0] = [zero, base];
    if (z1 < base) [to, z1] = [zero, base];
    const at = (s: number, z: number): Station => ({ p: mix(a.p, b.p, s), q: mix(a.q, b.q, s), top: z });
    const last = parts[parts.length - 1];
    const end = last?.[last.length - 1];
    const joins = end && Math.hypot(end.p[0] - at(from, z0).p[0], end.p[1] - at(from, z0).p[1]) < 1 && Math.abs(end.top - z0) < 1;
    if (joins) last.push(at(to, z1));
    else parts.push([at(from, z0), at(to, z1)]);
  }
  return parts.filter((p) => Math.max(...p.map((s) => s.top)) - base >= MIN_GAP).map((stations) => ({ ...leaf, base, stations }));
}

/** The outside layer runs on over the end of the wall it meets at a corner, up to that wall's outside face. */
function overCorner(leaf: Leaf, others: { u: P2; loop: P2[] }[]): Leaf {
  const [a, b] = [leaf.stations[0], leaf.stations[leaf.stations.length - 1]];
  const long = Math.hypot(b.p[0] - a.p[0], b.p[1] - a.p[1]) || 1;
  const u: P2 = [(b.p[0] - a.p[0]) / long, (b.p[1] - a.p[1]) / long];
  const across = others.filter((o) => Math.abs(dot(o.u, u)) < 0.5);
  const grown = ([a, b] as const).map((s, k): Station => {
    const way = k ? 1 : -1;
    const middle = mix(s.p, s.q, 0.5);
    let by = 0;
    for (let d = 5; d <= CORNER; d += 5) if (across.some((o) => isIn([middle[0] + u[0] * way * d, middle[1] + u[1] * way * d], o.loop))) by = d;
    const move = ([x, y]: P2): P2 => [x + u[0] * way * by, y + u[1] * way * by];
    return by ? { ...s, p: move(s.p), q: move(s.q) } : s;
  });
  return { ...leaf, stations: grown };
}

/** Made of the same layers as the wall under it. */
export interface Parapet { id: string; wall: Wall; leaves: Leaf[]; length: number; height: number }

/** A layer of a parapet wall, with the wall it stands on. */
interface Part extends Leaf { wall: Wall; outside: boolean }

/** Parts that carry on from each other are one, also over doors, windows and gaps. */
function join(parts: Part[]): Part[] {
  const near = (s: Station, t: Station) => Math.hypot(s.p[0] - t.p[0], s.p[1] - t.p[1]) < 5 && Math.hypot(s.q[0] - t.q[0], s.q[1] - t.q[1]) < 5 && Math.abs(s.top - t.top) < 5;
  const flip = (l: Part): Part => ({ ...l, stations: l.stations.map((s) => ({ p: s.q, q: s.p, top: s.top })).reverse() });
  const done: Part[] = [];
  const left = [...parts];
  while (left.length) {
    let one = left.shift()!;
    for (let i = 0; i < left.length; i++) {
      const next = [left[i], flip(left[i])].map((l) => {
        if (near(one.stations.at(-1)!, l.stations[0])) return [...one.stations, ...l.stations.slice(1)];
        return near(l.stations.at(-1)!, one.stations[0]) ? [...l.stations, ...one.stations.slice(1)] : null;
      }).find((s) => s);
      if (!next) continue;
      one = { ...one, stations: next };
      left.splice(i, 1);
      i = -1;
    }
    done.push(one);
  }
  return done;
}

export function parapets(h: House): Parapet[] {
  // the sample house is made with its walls up to the roof
  if (!h.roof?.joints) return [];
  const { faces } = h.roof;
  const outer = new Map(h.walls.filter((w) => w.out).map((w): [string, Wall] => [w.id, w]));
  const whole = (l: Leaf) => l.base <= 0;
  const loops = [...outer.values()].flatMap((w) => w.leaves.filter(whole).map((l) => {
    const [a, b] = [l.stations[0], l.stations[l.stations.length - 1]];
    return { floor: w.floor, u: [w.out![1], -w.out![0]] as P2, loop: [a.p, b.p, b.q, a.q] };
  }));
  const all = [
    ...[...outer.values()].map((w) => ({ wall: w, leaves: w.leaves.filter(whole) })),
    // it runs on over a door, a window or a gap
    ...(h.openings ?? []).filter((o) => outer.has(o.wall)).map((o) => ({ wall: outer.get(o.wall)!, leaves: [...o.solid, ...o.filler] })),
  ];
  const parts = all.flatMap(({ wall, leaves }) => {
    const out = wall.out!;
    const place = (l: Leaf) => dot(l.stations[0].p, out) + dot(l.stations[0].q, out);
    const outside = Math.max(...leaves.map(place));
    return leaves.flatMap((l) => {
      const isOutside = place(l) > outside - 10;
      return upToRoof(isOutside ? overCorner(l, loops.filter((o) => o.floor === wall.floor)) : l, out, faces.filter((f) => f.floor === wall.floor)).map((leaf): Part => ({ ...leaf, wall, outside: isOutside }));
    });
  });
  // each inner layer goes with the outside layer it stands behind
  const groups: Part[][] = [];
  for (const part of join(parts).sort((a, b) => Number(b.outside) - Number(a.outside))) {
    const out = part.wall.out!;
    const [s, t] = [part.stations[0].p, part.stations.at(-1)!.p];
    const middle = mix(s, t, 0.5);
    const group = part.outside ? undefined : groups.find(([front]) => {
      const [a, b] = [front.stations[0].p, front.stations.at(-1)!.p];
      const along: P2 = [out[1], -out[0]];
      const ends = [dot(a, along), dot(b, along)];
      return dot(front.wall.out!, out) > 0.99 && Math.abs(dot(a, out) - dot(middle, out)) < part.wall.thickness + 50
        && dot(middle, along) > Math.min(...ends) && dot(middle, along) < Math.max(...ends);
    });
    if (group) group.push(part);
    else groups.push([part]);
  }
  return groups.map((leaves, i) => {
    const [a, b] = [leaves[0].stations[0].p, leaves[0].stations.at(-1)!.p];
    return {
      id: `Parapet wall ${i + 1}`,
      wall: leaves[0].wall,
      leaves,
      length: Math.hypot(b[0] - a[0], b[1] - a[1]),
      height: Math.max(...leaves.flatMap((l) => l.stations.map((s) => s.top))) - leaves[0].base,
    };
  });
}
