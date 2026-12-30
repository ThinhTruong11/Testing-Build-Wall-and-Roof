// A brick wall can have the inner face of its timber frame missing or in bits on the drawing: section 2 of
// docs/quy-tac-tuong.md. Its lines are put back, from the hatch of the frame or else from 110 brick and a 50 cavity.
import type { Hatch } from './dxf.ts';
import type { P2 } from './house.ts';
import { isFrameHatch } from './layers.ts';
import type { Direction, Found, Line } from './walls.ts';

const BRICK = 110;
const CAVITY = 50;
const TIMBER = 90;
/** how far a size may be off */
const OFF = 5;

const dot = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1];
const near = (a: number, b: number, by = OFF) => Math.abs(a - b) <= by;

function inside(p: P2, loops: P2[][]): boolean {
  let odd = false;
  for (const loop of loops) for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const [a, b] = [loop[i], loop[j]];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < a[0] + ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1])) odd = !odd;
  }
  return odd;
}

/** A side of a hatch, with the way to its middle: 1 up, -1 down. */
interface Edge { c: number; t0: number; t1: number; way: number }

function edgesAlong(dir: Direction, hatches: P2[][][]): Edge[] {
  return hatches.flatMap((loops) => loops.flatMap((loop) => loop.flatMap((a, i): Edge[] => {
    const b = loop[(i + 1) % loop.length];
    const [ca, cb, ta, tb] = [dot(a, dir.n), dot(b, dir.n), dot(a, dir.u), dot(b, dir.u)];
    if (Math.abs(ca - cb) > 1 || Math.abs(ta - tb) < 20) return [];
    const [c, t] = [(ca + cb) / 2, (ta + tb) / 2];
    const at = (k: number): P2 => [dir.u[0] * t + dir.n[0] * (c + k), dir.u[1] * t + dir.n[1] * (c + k)];
    const [up, down] = [inside(at(TIMBER / 2), loops), inside(at(-TIMBER / 2), loops)];
    return up === down ? [] : [{ c, t0: Math.min(ta, tb), t1: Math.max(ta, tb), way: up ? 1 : -1 }];
  })));
}

/** The inner faces to put back where the frame beside brick and its cavity is hatched. */
export function framesFromHatch(dirs: Direction[], hatches: Hatch[], local: (p: P2) => P2): Map<Direction, Line[]> {
  const frames = hatches.filter((h) => isFrameHatch(h.layer, h.pattern)).map((h) => h.loops.map((l) => l.map(local)));
  const edges = new Map(dirs.map((d) => [d, frames.length ? edgesAlong(d, frames) : []]));
  return new Map(dirs.map((dir) => {
    const out: Line[] = [];
    for (const e of edges.get(dir)!) {
      const lines = (c: number, by = OFF) => dir.lines.filter((l) => near(l.c, c, by) && l.t0 < e.t1 && l.t1 > e.t0);
      // from the inner face out: the frame's other face, the inside of the brick and its outside
      for (const f of lines(e.c + e.way * TIMBER)) for (const b of lines(f.c + e.way * CAVITY, 15)) for (const a of lines(b.c + e.way * BRICK)) {
        let [t0, t1] = [Math.max(e.t0, f.t0, b.t0, a.t0), Math.min(e.t1, f.t1, b.t1, a.t1)];
        // the hatch fills the corner, but the face stops at the face of the frame round it
        for (const other of dirs) {
          const across = dot(dir.u, other.n);
          if (Math.abs(across) < 0.99) continue;
          for (const x of edges.get(other)!) {
            const [t, c] = [x.c / across, e.c * dot(dir.n, other.u)];
            if (c < x.t0 - TIMBER - OFF || c > x.t1 + TIMBER + OFF) continue;
            // the middle of that frame is away from the room
            if (x.way * across < 0 && near(t - t0, TIMBER)) t0 = t;
            if (x.way * across > 0 && near(t1 - t, TIMBER)) t1 = t;
          }
        }
        // a line that is there already sets the place
        const drawn = dir.lines.find((l) => near(l.c, e.c));
        if (t1 - t0 > 1) out.push({ c: drawn?.c ?? e.c, t0, t1, layer: f.layer });
      }
    }
    return [dir, out];
  }));
}

/** A wall of only brick and its cavity, whose frame is missing on the side of the house. */
export interface Bare { wall: Found; line: Line; place: string }

/** side: 1 when outdoors is on the high side of the wall, -1 on the low side, 0 neither. */
export function bareBrick(walls: Found[], side: (w: Found) => number): Bare[] {
  const found = walls.flatMap((wall) => {
    const out = side(wall);
    const [face, back] = out > 0 ? [wall.hi, wall.lo] : [wall.lo, wall.hi];
    const isBare = out && near(wall.hi - wall.lo, BRICK + CAVITY) && wall.cs.some((c) => near(Math.abs(c - face), BRICK));
    return isBare ? [{ wall, out, inner: back - out * TIMBER }] : [];
  });
  const inner = new Map(found.map((f) => [f.wall, f]));
  return found.map(({ wall, inner: c }) => {
    let { t0, t1 } = wall;
    // it stops at the inner face of a wall it makes a corner with, which can be missing too
    for (const v of walls) {
      const across = dot(wall.dir.u, v.dir.n);
      if (v === wall || Math.abs(across) < 0.99) continue;
      const mended = inner.get(v);
      const faces = [Math.min(v.lo, mended?.inner ?? v.lo), Math.max(v.hi, mended?.inner ?? v.hi)].map((k) => k / across).sort((a, b) => a - b);
      const at = c * dot(wall.dir.n, v.dir.u);
      if (at < v.t0 - 400 || at > v.t1 + 400) continue;
      if (wall.t0 >= faces[0] - OFF && wall.t0 < faces[1]) t0 = Math.max(t0, faces[1]);
      if (wall.t1 <= faces[1] + OFF && wall.t1 > faces[0]) t1 = Math.min(t1, faces[0]);
    }
    const [t, k] = [(wall.t0 + wall.t1) / 2, (wall.lo + wall.hi) / 2];
    const { u, n } = wall.dir;
    return { wall, line: { c, t0, t1, layer: wall.layers[0] }, place: [0, 1].map((i) => Math.round(u[i] * t + n[i] * k)).join() };
  }).filter(({ line }) => line.t1 - line.t0 > 1);
}
