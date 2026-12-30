// A house as it is shown: walls made of leaves, and a roof when there is one. All sizes are in
// millimetres, X along the length, Y along the width, Z up, with the floor level at 0. A drawing can have more
// than one house, each with a floor of its own: heights are from that floor, and `floor` tells how high it is
// from the first house's. No drawing code here.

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
  /** an outdoor slab runs in under it, so a door here has none of it below */
  overStep?: boolean;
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
  /** its head as written on the drawing, when that is over the top of the wall */
  full?: number;
  /** how far it has been moved from its place on the drawing */
  shift: number;
  /** new wall beside it after a move */
  filler: Leaf[];
}

/** The part of a wall's layers between two heights. */
export const between = (solid: Leaf[], base: number, top: number): Leaf[] =>
  solid.map((l) => ({ ...l, base, stations: l.stations.map((s) => ({ ...s, top: Math.min(top, s.top) })) }));

/** One solid from the first layer to the last, with the cavity between them filled. */
export function acrossWall(solid: Leaf[]): Leaf {
  const [a, b] = [solid[0], solid[solid.length - 1]];
  const wide = (l: Leaf, m: Leaf) => Math.hypot(l.stations[0].p[0] - m.stations[0].q[0], l.stations[0].p[1] - m.stations[0].q[1]);
  const [low, high] = wide(a, b) >= wide(b, a) ? [a, b] : [b, a];
  return { ...a, stations: low.stations.map((s, i) => ({ ...s, q: high.stations[i].q })) };
}

/** The wall left under and over an opening. */
export function wallAround(solid: Leaf[], sill: number, head: number): Leaf[] {
  const top = Math.max(0, ...solid.flatMap((l) => l.stations.map((s) => s.top)));
  // brick in a slab rebate starts below the floor, also under a door
  return [...solid.filter((l) => sill - l.base > 1 && (sill > 1 || !l.overStep)).flatMap((l) => between([l], l.base, sill)), ...(top - head > 1 ? between(solid, head, top) : [])];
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
  /** the way outdoors from an outside wall; null for other walls */
  out: P2 | null;
  /** a short piece standing alone, which may be a stray line */
  check: boolean;
  /** the floor of its house */
  floor: number;
}

/** One flat sloping part of a roof. */
export interface RoofFace {
  id: string;
  /** seen from above, anticlockwise */
  plan: P2[];
  /** degrees */
  pitch: number;
  /** what the pitch was read from; assumed when the drawing does not give it */
  from: string;
  assumed: boolean;
  /** the way water runs off it */
  down: P2;
  /** no arrow on the drawing: taken to fall to the outside */
  downAssumed: boolean;
  /** the underside, corner by corner as in plan */
  under: P3[];
  /** the floor of its house */
  floor: number;
}

/** A line where two faces meet, by their places in the list. */
export interface Joint { a: number; b: number; from: P2; to: P2 }

export interface Roof {
  thickness: number;
  /** the surface above the top of the walls, at its lowest place over them, when no elevation gives its height */
  above: number;
  faces: RoofFace[];
  /** null for the sample house, whose roof cannot be changed */
  joints: Joint[] | null;
  /** faces joined to each other are one roof: the roof each face is part of */
  part: number[];
  /** points of the roof surface whose height an elevation gives */
  known: { face: number; at: P2; z: number }[];
  /** points on the walls that the roof must clear */
  walls: P2[];
}

/** Area on the slope, m2. */
export const slopeArea = (f: RoofFace) => Math.abs(f.plan.reduce((sum, [x, y], i) => {
  const [p, q] = f.plan[(i + 1) % f.plan.length];
  return sum + x * q - p * y;
}, 0)) / 2e6 / Math.cos((f.pitch * Math.PI) / 180);

/** What the user has filled in where the drawing does not say. */
export interface Given {
  /** mm in one drawing unit */
  unit?: number;
  wallHeight?: number;
  pitch?: number;
  /** the roof surface above the top of the walls */
  roofAbove?: number;
  slabThickness?: number;
  /** slabs with a thickness of their own, by their place */
  thick?: Record<string, number>;
  /** the level of the first house's slab, in metres, by its place */
  rls?: Record<string, number>;
  /** slabs that are a timber floor, by their place */
  timber?: Record<string, boolean>;
  rebateDepth?: number;
  /** how far a slab is below the floor, or a whole house below the first one, by its place */
  steps?: Record<string, number>;
  /** short pieces that are a wall, or are not, by their place */
  pieces?: Record<string, boolean>;
  /** outside walls with only brick on the drawing that have a frame behind it, or not, by their place */
  frames?: Record<string, boolean>;
  /** gaps with nothing written by them that are a door, or are not, by their place */
  doors?: Record<string, boolean>;
  /** openings of another width than their text that are one, or are wall, by their place */
  widths?: Record<string, boolean>;
  // for a house with a drawing for each storey
  /** from floor to floor, by the names of the two storeys: GF-L1 */
  ups?: Record<string, number>;
  /** how far the upper one of two storeys is moved to stand over the lower one: GF-L1 x and GF-L1 y */
  moves?: Record<string, number>;
  /** openings over each other that are one, or are two, by the place of the lower one */
  tall?: Record<string, boolean>;
}
/** What is asked, when it is more than yes or no: value is what the app assumes, and the user fills in another after No. */
export type Ask =
  | { key: 'wallHeight' | 'pitch' | 'roofAbove' | 'slabThickness' | 'rebateDepth'; name: string; value: number; min: number; max: number }
  | { key: 'steps' | 'ups'; place: string; name: string; value: number; min: number; max: number }
  | { key: 'unit'; value: number }
  | { key: 'pieces' | 'doors' | 'widths' | 'frames' | 'tall'; place: string };
/** Something to check, answered yes or no. Fix tells what to do when it is wrong. */
export interface Note {
  text: string;
  ask?: Ask;
  fix?: string;
  /** the parts it is about, by id, to light up */
  on?: string[];
  /** an opening is higher than the wall, and stops at its top */
  stops?: boolean;
}

export interface Slab {
  id: string;
  /** outdoor: a porch, alfresco or patio, outside the walls */
  kind: 'house' | 'outdoor';
  /** the whole of it from above, anticlockwise */
  outline: P2[];
  /** as built: a rebate is a part of its own, lower than the rest */
  parts: { outline: P2[]; holes: P2[][]; top: number }[];
  /** its top: 0 is the floor, less is lower */
  level: number;
  /** the floor of its house */
  floor: number;
  /** what the level was read from */
  levelFrom: string;
  /** the level written on the drawing, in metres */
  rl: number | null;
  thickness: number;
  thicknessAssumed: boolean;
  /** picked by hand: a timber floor is built the same, in another colour */
  timber: boolean;
  /** lower along the edge, for the brick or Hebel to stand in */
  rebate: { width: number; depth: number; assumed: boolean } | null;
  /** the layer its edge is on, or the walls */
  from: string;
  /** where changes by hand are kept in Given: step is null for the slab all others are measured from */
  place: string;
  step: string | null;
  /** what its top is measured from, and the level of that in metres */
  above: { name: string; rl: number | null };
}

export interface House {
  length: number;
  width: number;
  walls: Wall[];
  /** null when they were not looked for */
  openings: Opening[] | null;
  roof: Roof | null;
  slabs: Slab[];
  wallHeight: number;
  /** the height is a guess, as the drawing does not give it */
  heightAssumed: boolean;
  /** the highest point above the floor */
  top: number;
  /** where its corner is in the drawing file, in mm */
  origin?: P2;
  /** what the user should know about how the drawing was read */
  notes: Note[];
}

/** a roof is a thin sheet: the roof surface itself, with no depth */
export const ROOF_THICKNESS = 0;
/** a wall that goes up to the roof stops this far under it, so its edges do not show through the sheet */
export const UNDER_ROOF = 20;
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
      return { p, q, top: Math.min(roofUnderside(h, ...p), roofUnderside(h, ...q)) - UNDER_ROOF };
    });
    return {
      id, kind: 'Sample wall', from: null, length: Math.hypot(b[0] - a[0], b[1] - a[1]), thickness: t,
      top: Math.max(...stations.map((s) => s.top)), layers: [{ material: 'plain', thickness: t }], leaves: [{ material: 'plain', thickness: t, base: 0, stations }], out: null, check: false, floor: 0,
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
  const floor: P2[] = [[0, 0], [h.length, 0], [h.length, h.width], [0, h.width]];
  return {
    length: h.length, width: h.width, walls: sampleWalls(h), openings: null,
    slabs: [{ id: 'Slab 1', kind: 'house', outline: floor, parts: [{ outline: floor, holes: [], top: 0 }], level: 0, floor: 0, levelFrom: 'Made up', rl: null, thickness: SLAB_THICKNESS, thicknessAssumed: false, timber: false, rebate: null, from: 'Made up', place: '', step: null, above: { name: 'the floor', rl: null } }],
    roof: {
      thickness: ROOF_THICKNESS, above: ROOF_THICKNESS, joints: null, part: faces.map(() => 0), known: [], walls: [],
      faces: faces.map((under, i): RoofFace => {
        // the way down, from the heights of three corners
        const [a, b, c] = under;
        const [u, v] = [[b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]];
        const fall = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2]];
        const long = Math.hypot(fall[0], fall[1]) || 1;
        return { id: `Roof ${i + 1}`, plan: under.map(([x, y]): P2 => [x, y]), pitch: h.roof === 'flat' ? 0 : h.pitch, from: 'Made up', assumed: false, down: [fall[0] / long, fall[1] / long], downAssumed: false, under, floor: 0 };
      }),
    },
    wallHeight: h.wallHeight, heightAssumed: false, notes: [],
    top: Math.max(...faces.flat().map((p) => p[2])) + ROOF_THICKNESS,
  };
}
