// Checks the openings against the elevations: their place along the wall and the height of their heads.
import type { Drawing, Segment, Text } from './dxf.ts';
import type { P2, Note } from './house.ts';
import { label } from './levels.ts';
import { openingName } from './schedule.ts';

/** More than this apart (mm) is reported. */
const OFF = 50;
/** the gap in the wall can be this much wider than the door or window, for its frame */
export const FRAME_ROOM = 100;

/** An opening on the outside of the house, as the elevations are asked about it. */
export interface Outer {
  title: string;
  name: string | null;
  door: boolean;
  /** middle of the opening in plan, and the way its wall faces */
  at: P2;
  out: P2;
  width: number;
}
export interface Seen { elevation: string; head: number | null; height: number; off: number }
/** An elevation matched to a side of the house: how far right it has a point = the point's place along the side + shift. */
export interface Placed { name: string; out: P2; shift: number; floor: number; segments: Segment[] }
interface Box { x: number; width: number; top: number; bottom: number; names: string[] }

/** Upright rectangles: a level line with a line down from each end. A door may have no line at the floor. */
function boxes(segments: Segment[], texts: Text[], unit: number): Box[] {
  const level: { y: number; x0: number; x1: number }[] = [];
  const upright = new Map<number, { x: number; y0: number; y1: number }[]>();
  const GRID = 20;
  for (const s of segments) {
    const [ax, ay, bx, by] = [s.a[0], s.a[1], s.b[0], s.b[1]].map((v) => v * unit);
    if (Math.abs(ay - by) <= 1 && Math.abs(ax - bx) >= 300 && Math.abs(ax - bx) <= 6600) level.push({ y: (ay + by) / 2, x0: Math.min(ax, bx), x1: Math.max(ax, bx) });
    if (Math.abs(ax - bx) <= 1 && Math.abs(ay - by) >= 300 && Math.abs(ay - by) <= 3600) {
      const x = (ax + bx) / 2;
      const k = Math.floor(x / GRID);
      upright.set(k, [...(upright.get(k) ?? []), { x, y0: Math.min(ay, by), y1: Math.max(ay, by) }]);
    }
  }
  const down = (x: number, y: number) => {
    const k = Math.floor(x / GRID);
    const hits = [k - 1, k, k + 1].flatMap((i) => upright.get(i) ?? []).filter((v) => Math.abs(v.x - x) <= 5 && Math.abs(v.y1 - y) <= 5);
    return hits.length ? Math.min(...hits.map((v) => v.y0)) : null;
  };
  const out: Box[] = [];
  for (const { y, x0, x1 } of level) {
    const [l, r] = [down(x0, y), down(x1, y)];
    if (l === null || r === null || Math.abs(l - r) > 5) continue;
    out.push({ x: (x0 + x1) / 2, width: x1 - x0, top: y, bottom: Math.min(l, r), names: [] });
  }
  // a name belongs to the box it is written in, or else the nearest one
  for (const t of texts) {
    const name = t.text.length <= 40 ? openingName(t.text) : null;
    if (!name) continue;
    const [x, y] = [t.mid[0] * unit, t.mid[1] * unit];
    const far = (b: Box) => Math.hypot(Math.max(0, Math.abs(x - b.x) - b.width / 2), Math.max(0, b.bottom - y, y - b.top));
    const near = Math.min(...out.map(far));
    if (near <= 1500) for (const b of out) if (far(b) <= near + 1) b.names.push(name);
  }
  return out;
}

/** The height on the paper of the floor line: the level line beside a floor level mark. */
function floorLine(segments: Segment[], texts: Text[], unit: number): number | null {
  const found: number[] = [];
  for (const t of texts) {
    if (t.text.length > 40 || label(t.text) !== 'floor') continue;
    const reach = 4 * Math.max(t.height, 50 / unit);
    const lines = segments.filter((s) => Math.abs(s.a[1] - s.b[1]) * unit <= 1 && Math.abs(s.a[1] - t.at[1]) <= reach);
    const [x, long] = [t.mid[0], (s: Segment) => Math.abs(s.a[0] - s.b[0])];
    // the line of the mark itself, or else the longest line at that height: not a door frame
    const own = lines.filter((s) => Math.min(s.a[0], s.b[0]) <= x + reach && Math.max(s.a[0], s.b[0]) >= x - reach);
    const line = (own.length ? own : lines).sort((a, b) => long(b) - long(a))[0];
    if (line) found.push(line.a[1] * unit);
  }
  return found.length ? Math.min(...found) : null;
}

/** True when a box can be the door or window in an opening, give or take a little more. */
const fitsIn = (b: Box, o: Outer, more = 0) => b.width - o.width <= OFF + more && o.width - b.width <= FRAME_ROOM + more;

/** What the elevations show of each opening, by its place in the list. */
export function lookAtElevations(d: Drawing, outer: Outer[], unit: number, notes: Note[], placed: Placed[] = []): Map<number, Seen> {
  const seen = new Map<number, Seen>();
  const notPlaced: string[] = [];
  const noFloor: string[] = [];
  for (const e of d.elevations) {
    const list = boxes(e.segments, e.texts, unit);
    // Try the elevation against every side of the house, sliding it along to where most openings fit.
    const sides = new Map<string, number[]>();
    outer.forEach((o, i) => {
      const k = o.out.map((v) => Math.round(v * 20)).join();
      sides.set(k, [...(sides.get(k) ?? []), i]);
    });
    const fits: { side: number[]; shift: number; score: number }[] = [];
    // seen from outside, this is the way to the right
    const across = (o: Outer) => o.at[0] * -o.out[1] + o.at[1] * o.out[0];
    const same = (o: Outer, b: Box) => !!o.name && b.names.includes(o.name);
    for (const side of sides.values()) {
      const pairs = side.flatMap((i) => list.filter((b) => fitsIn(b, outer[i])).map((b) => ({ i, shift: b.x - across(outer[i]), named: same(outer[i], b) })));
      for (const p of pairs) {
        const agree = pairs.filter((q) => Math.abs(q.shift - p.shift) <= OFF);
        fits.push({ side, shift: p.shift, score: new Set(agree.map((q) => q.i)).size + new Set(agree.filter((q) => q.named).map((q) => q.i)).size });
      }
    }
    fits.sort((a, b) => b.score - a.score);
    const best = fits[0];
    if (!best || best.score < 2 || fits.some((f) => f.score === best.score && (f.side !== best.side || Math.abs(f.shift - best.shift) > 2 * OFF))) {
      notPlaced.push(e.name);
      continue;
    }
    const matched: { i: number; box: Box; off: number }[] = [];
    for (const i of best.side) {
      const o = outer[i];
      const off = (b: Box) => Math.abs(b.x - across(o) - best.shift);
      const byPlace = list.filter((b) => off(b) <= OFF && fitsIn(b, o));
      const byName = list.filter((b) => same(o, b) && fitsIn(b, o, OFF));
      // the outermost line of the frame
      const box = (byPlace.length ? byPlace : byName).sort((a, b) => b.top - b.bottom - (a.top - a.bottom))[0];
      if (box) matched.push({ i, box, off: off(box) });
    }
    // with no floor level mark, the bottom of the doors is the floor
    const doors = matched.filter((m) => outer[m.i].door).map((m) => m.box.bottom);
    const floor = floorLine(e.segments, e.texts, unit) ?? (doors.length ? Math.min(...doors) : null);
    if (floor === null) noFloor.push(e.name);
    else placed.push({ name: e.name, out: outer[best.side[0]].out, shift: best.shift, floor, segments: e.segments });
    for (const { i, box, off } of matched) {
      if (!seen.has(i)) seen.set(i, { elevation: e.name, head: floor === null ? null : Math.round(box.top - floor), height: Math.round(box.top - box.bottom), off: Math.round(off) });
    }
  }
  if (notPlaced.length) notes.push({ text: `Could not tell which side of the house these elevations show, so they are not used: ${notPlaced.join(', ')}.` });
  if (noFloor.length) notes.push({ text: `No floor level found, so no opening heights are read from: ${noFloor.join(', ')}.` });
  return seen;
}
