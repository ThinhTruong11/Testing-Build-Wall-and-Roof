// Moves a door or window along its wall. The wall on one side gets longer and on the other side shorter.
import { wallAround, type House, type Leaf, type Opening, type P2, type Station } from './house.ts';

const along = (p: P2, u: P2, by: number): P2 => [p[0] + u[0] * by, p[1] + u[1] * by];
const slide = (s: Station, u: P2, by: number): Station => ({ ...s, p: along(s.p, u, by), q: along(s.q, u, by) });

/** How far an opening can be from its place on the drawing, back and forward along the wall. */
export function reach(h: House, o: Opening): [number, number] {
  const [back, forward] = o.sides.map((side, k) => {
    const s = k ? 1 : -1;
    // other openings may have been moved too
    return Math.min(side.room, ...side.others.map((n) => n.distance + s * h.openings![n.opening].shift));
  });
  // one that has moved over this one's old place keeps it from going all the way back
  return [-back, forward];
}

/** Distance from the side of the opening to the corner on that side (0 back, 1 forward), or null with no corner. */
export const toCorner = (o: Opening, k: number): number | null => (o.sides[k].corner === null ? null : o.sides[k].corner! + (k ? -o.shift : o.shift));

/** Puts an opening this far along the wall from its place on the drawing, or as near as it can go. */
export function moveOpening(h: House, o: Opening, wanted: number) {
  const [min, max] = reach(h, o);
  const shift = Math.min(max, Math.max(min, wanted));
  const by = shift - o.shift;
  o.shift = shift;
  o.solid = o.solid.map((l) => ({ ...l, stations: l.stations.map((s) => slide(s, o.u, by)) }));
  o.leaves = wallAround(o.solid, o.sill, o.head);
  o.sides.forEach((side, k) => {
    for (const e of side.ends) {
      const { stations } = h.walls[e.wall].leaves[e.leaf];
      stations[e.station] = slide(stations[e.station], o.u, by);
    }
    // an opening inside one wall leaves the length of that wall as it was
    if (!o.within) for (const w of new Set(side.ends.map((e) => e.wall))) h.walls[w].length += k ? -by : by;
  });
  // where the opening stood against another wall there is no wall to make longer, so a new piece fills in
  o.filler = o.sides.flatMap((side, k): Leaf[] => {
    if (side.ends.length || (k ? -shift : shift) < 1) return [];
    return o.solid.map((l) => {
      const now = l.stations[k];
      const was = slide(now, o.u, -shift);
      return { ...l, stations: k ? [now, was] : [was, now] };
    });
  });
}
