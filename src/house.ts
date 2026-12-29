// A house as it is shown: walls made of leaves, and a roof when there is one. All sizes are in
// millimetres, X along the length, Y along the width, Z up, with the floor level at 0. No drawing code here.

export type RoofShape = 'gable' | 'hip' | 'skillion' | 'flat';
export type P2 = [number, number];
export type P3 = [number, number, number];
export type Material = 'plain' | 'brick' | 'hebel' | 'timber';

/** A place along a leaf: a point on each of its two faces, and the height of its top there. */
export interface Station { p: P2; q: P2; top: number }

/** One layer of a wall. A wall that is not split has one. */
export interface Leaf {
  material: Material;
  thickness: number;
  /** height of its underside: 0 on the floor, more above a door or window */
  base: number;
  stations: Station[];
}

/** gap: open from the floor to the top of the wall */
export type OpeningKind = 'window' | 'door' | 'doorway' | 'gap';

/** What is beside an opening, along its wall. Distances are from its place on the drawing. */
export interface Side {
  /** to the nearest corner in the room; null when the wall ends without one */
  corner: number | null;
  /** how far the opening could go this way with no other openings there */
  room: number;
  /** where it is measured from: the side of the opening, on the face of the wall */
  face: P2;
  /** other openings on this side, by their place in the house's list */
  others: { opening: number; distance: number }[];
  /** the ends of the wall layers that stop at the opening */
  ends: { wall: number; leaf: number; station: number }[];
}

export interface Opening {
  id: string;
  kind: OpeningKind;
  /** as written on the drawing: W1, D02 */
  name: string | null;
  width: number;
  sill: number;
  head: number;
  /** a height is a guess, as the drawing does not give it */
  assumed: boolean;
  /** what the sizes were read from */
  from: string;
  /** the layers of the wall as they would be with no opening, floor to top */
  solid: Leaf[];
  /** the wall under and over it */
  leaves: Leaf[];
  /** the wall it is in, or starts from */
  wall: string;
  /** cut out of one wall, not between two */
  within: boolean;
  /** the way along the wall, and what is behind and ahead */
  u: P2;
  sides: [Side, Side];
  /** how far it has been moved from its place on the drawing */
  shift: number;
  /** new wall beside it after a move */
  filler: Leaf[];
}

/** The part of a wall's layers between two heights. */
export const between = (solid: Leaf[], base: number, top: number): Leaf[] =>
  solid.map((l) => ({ ...l, base, stations: l.stations.map((s) => ({ ...s, top: Math.min(top, s.top) })) }));

/** The wall left under and over an opening. */
export function wallAround(solid: Leaf[], sill: number, head: number): Leaf[] {
  const top = Math.max(0, ...solid.flatMap((l) => l.stations.map((s) => s.top)));
  return [...(sill > 1 ? between(solid, 0, sill) : []), ...(top - head > 1 ? between(solid, head, top) : [])];
}

export interface Wall {
  id: string;
  kind: string;
  /** what told the kind apart */
  from: 'hatch' | 'thickness' | null;
  length: number;
  thickness: number;
  top: number;
  /** from the outside in, where the outside is known */
  layers: { material: Material; thickness: number }[];
  /** the layers as built: one with a door in it is in two parts */
  leaves: Leaf[];
  /** a short piece standing alone, which may be a stray line */
  check: boolean;
}

export interface Roof {
  shape: RoofShape;
  pitch: number;
  eaves: number;
  /** m2 on the slope */
  area: number;
  /** the underside: flat polygons, anticlockwise seen from above */
  faces: P3[][];
}

export interface House {
  length: number;
  width: number;
  walls: Wall[];
  /** null when they were not looked for */
  openings: Opening[] | null;
  roof: Roof | null;
  /** a plain slab under the whole house */
  slab: boolean;
  wallHeight: number;
  /** the height is a guess, as the drawing does not give it */
  heightAssumed: boolean;
  /** the highest point above the floor */
  top: number;
  /** what the user should know about how the drawing was read */
  notes: string[];
}

export const ROOF_THICKNESS = 200;
export const SLAB_THICKNESS = 100;

interface Sizes { length: number; width: number; wallHeight: number; wallThickness: number; roof: RoofShape; pitch: number; eaves: number }

const slope = (h: Sizes) => (h.roof === 'flat' ? 0 : Math.tan((h.pitch * Math.PI) / 180));

/** Height of the underside of the roof above a point in plan. The ridge runs along the longer side. */
function roofUnderside(h: Sizes, x: number, y: number): number {
  const long = h.length >= h.width;
  const [across, span] = long ? [y, h.width] : [x, h.length];
  const run = {
    flat: 0,
    skillion: across,
    gable: Math.min(across, span - across),
    hip: Math.min(x, h.length - x, y, h.width - y),
  }[h.roof];
  return h.wallHeight + run * slope(h);
}

/** Four walls. The two across the length run right through; the other two fit between them. */
function sampleWalls(h: Sizes): Wall[] {
  const { length: L, width: W, wallThickness: t } = h;
  const make = (id: string, a: P2, b: P2, inward: P2): Wall => {
    const stations = [0, 0.5, 1].map((s): Station => {
      const p: P2 = [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s];
      const q: P2 = [p[0] + inward[0] * t, p[1] + inward[1] * t];
      // the lower of the two faces, so the wall never pokes through the roof
      return { p, q, top: Math.min(roofUnderside(h, ...p), roofUnderside(h, ...q)) };
    });
    return {
      id, kind: 'Sample wall', from: null, length: Math.hypot(b[0] - a[0], b[1] - a[1]), thickness: t,
      top: Math.max(...stations.map((s) => s.top)), layers: [{ material: 'plain', thickness: t }], leaves: [{ material: 'plain', thickness: t, base: 0, stations }], check: false,
    };
  };
  return [
    make('Wall 1', [t, 0], [L - t, 0], [0, 1]),
    make('Wall 2', [L, 0], [L, W], [-1, 0]),
    make('Wall 3', [L - t, W], [t, W], [0, -1]),
    make('Wall 4', [0, W], [0, 0], [1, 0]),
  ];
}

/** The sloping faces of the roof (underside), each a flat polygon, anticlockwise seen from above. */
function roofFaces(h: Sizes): P3[][] {
  const { length: L, width: W, eaves: e } = h;
  const at = (x: number, y: number): P3 => [x, y, roofUnderside(h, x, y)];
  const [x0, x1, y0, y1] = [-e, L + e, -e, W + e];
  const long = L >= W;
  if (h.roof === 'flat' || h.roof === 'skillion') return [[at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)]];
  if (h.roof === 'gable') {
    return long
      ? [[at(x0, y0), at(x1, y0), at(x1, W / 2), at(x0, W / 2)], [at(x0, W / 2), at(x1, W / 2), at(x1, y1), at(x0, y1)]]
      : [[at(x0, y0), at(L / 2, y0), at(L / 2, y1), at(x0, y1)], [at(L / 2, y0), at(x1, y0), at(x1, y1), at(L / 2, y1)]];
  }
  // hip: the ridge stops half the shorter side in from each end
  const half = Math.min(L, W) / 2;
  const r0 = long ? at(half, W / 2) : at(L / 2, half);
  const r1 = long ? at(L - half, W / 2) : at(L / 2, W - half);
  const [c00, c10, c11, c01] = [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
  return long
    ? [[c00, c10, r1, r0], [c10, c11, r1], [c11, c01, r0, r1], [c01, c00, r0]]
    : [[c00, c10, r0], [c10, c11, r1, r0], [c11, c01, r1], [c01, c00, r0, r1]];
}

/** A made-up house, to see what a rebuilt one will look like. */
export function sampleHouse(roof: RoofShape = 'gable'): House {
  const h: Sizes = { length: 12000, width: 8000, wallHeight: 2700, wallThickness: 250, roof, pitch: 22.5, eaves: 450 };
  const faces = roofFaces(h);
  const area = ((h.length + 2 * h.eaves) * (h.width + 2 * h.eaves) * Math.hypot(1, slope(h))) / 1e6;
  return {
    length: h.length, width: h.width, walls: sampleWalls(h), openings: null, slab: true,
    roof: { shape: h.roof, pitch: h.pitch, eaves: h.eaves, area, faces },
    wallHeight: h.wallHeight, heightAssumed: false, notes: [],
    top: Math.max(...faces.flat().map((p) => p[2])) + ROOF_THICKNESS,
  };
}
