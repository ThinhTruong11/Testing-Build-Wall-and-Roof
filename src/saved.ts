// Keeps the roof pitches, doors and windows changed by hand, so they are there when the same drawing is opened
// again. They stay in this browser on this computer, under the name of the file. Nothing is sent anywhere.
import type { House, Opening, OpeningKind, P2, RoofFace } from './house.ts';
import { moveOpening } from './move.ts';

/** A changed face: its corners, its pitch on the drawing, and the new pitch. */
export interface SavedPitch { plan: P2[]; was: number; pitch: number }

type Sizes = Pick<Opening, 'kind' | 'sill' | 'head'>;
/** A changed opening: its two sides and its sizes on the drawing, the new sizes, and how far it was moved. */
export interface SavedOpening extends Sizes { place: P2[]; was: Sizes; assumed: boolean; shift: number }

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** corners (mm) closer than this are the same */
const SAME = 20;
const key = (what: 'pitch' | 'opening', file: string) => `wall-and-roof:${what}:${file}`;

const isPoints = (list: P2[], least: number) => Array.isArray(list) && list.length >= least && list.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite));
const isPitch = (s: SavedPitch) => isPoints(s?.plan, 3) && Number.isFinite(s.was) && Number.isFinite(s.pitch) && s.pitch >= 0 && s.pitch <= 75;
const KINDS: OpeningKind[] = ['window', 'door', 'doorway', 'gap'];
const isSizes = (s: Sizes) => KINDS.includes(s?.kind) && Number.isFinite(s.sill) && Number.isFinite(s.head) && s.sill >= 0 && s.head > s.sill;
const isOpening = (s: SavedOpening) => isSizes(s) && isSizes(s.was) && isPoints(s.place, 2) && Number.isFinite(s.shift);

function load<T>(store: Store, name: string, good: (s: T) => boolean): T[] {
  try {
    const list = JSON.parse(store.getItem(name) ?? '[]');
    return Array.isArray(list) ? list.filter(good) : [];
  } catch {
    return [];
  }
}

/** False when the browser does not let it be kept. */
function save(store: Store, name: string, list: unknown[]): boolean {
  try {
    if (list.length) store.setItem(name, JSON.stringify(list));
    else store.removeItem(name);
    return true;
  } catch {
    return false;
  }
}

export const loadPitches = (store: Store, file: string) => load(store, key('pitch', file), isPitch);
export const savePitches = (store: Store, file: string, list: SavedPitch[]) => save(store, key('pitch', file), list);
export const loadOpenings = (store: Store, file: string) => load(store, key('opening', file), isOpening);
export const saveOpenings = (store: Store, file: string, list: SavedOpening[]) => save(store, key('opening', file), list);

const sameShape = (a: P2[], b: P2[]) => {
  const has = (loop: P2[], [x, y]: P2) => loop.some((p) => Math.hypot(p[0] - x, p[1] - y) < SAME);
  return a.every((p) => has(b, p)) && b.every((p) => has(a, p));
};

/**
 * Finds the face each saved pitch belongs to. A face that has moved, or has another pitch on the drawing now,
 * is left as drawn. Those with no face are given back, as another drawing can have the same file name.
 */
export function matchPitches(faces: RoofFace[], list: SavedPitch[]) {
  const use: { face: RoofFace; pitch: number }[] = [];
  const noFace: SavedPitch[] = [];
  let redrawn = 0;
  for (const s of list) {
    const face = faces.find((f) => sameShape(f.plan, s.plan));
    if (!face) noFace.push(s);
    else if (Math.abs(face.pitch - s.was) > 0.05) redrawn++;
    else use.push({ face, pitch: s.pitch });
  }
  return { use, noFace, redrawn };
}

export const toSave = (f: RoofFace, was: number): SavedPitch => ({ plan: f.plan.map(([x, y]): P2 => [Math.round(x), Math.round(y)]), was, pitch: f.pitch });

/** the two sides of an opening on the drawing, which stay the same when it is moved */
const placeOf = (o: Opening) => o.sides.map(({ face: [x, y] }): P2 => [Math.round(x), Math.round(y)]);

export const openingToSave = (o: Opening, { kind, sill, head }: Sizes): SavedOpening => ({
  place: placeOf(o), was: { kind, sill, head }, kind: o.kind, sill: o.sill, head: o.head, assumed: o.assumed, shift: o.shift,
});

/** Finds the opening each saved change belongs to, in the same way as for the roof. */
export function matchOpenings(h: House, list: SavedOpening[]) {
  const use: { opening: Opening; to: SavedOpening }[] = [];
  const noPlace: SavedOpening[] = [];
  let redrawn = 0;
  const same = (a: number, b: number) => Math.abs(a - b) < 1;
  for (const s of list) {
    const opening = (h.openings ?? []).find((o) => sameShape(placeOf(o), s.place));
    if (!opening) noPlace.push(s);
    else if (opening.kind !== s.was.kind || !same(opening.sill, s.was.sill) || !same(opening.head, s.was.head) || s.head > h.wallHeight + 1) redrawn++;
    else use.push({ opening, to: s });
  }
  return { use, noPlace, redrawn };
}

/** Puts the changes back. Gives the openings that could not go all the way to their saved place. */
export function putBack(h: House, use: { opening: Opening; to: SavedOpening }[]): Opening[] {
  for (const { opening, to } of use) Object.assign(opening, { kind: to.kind, sill: to.sill, head: to.head, assumed: to.assumed, from: 'Changed by you' });
  const away = () => use.filter(({ opening, to }) => Math.abs(opening.shift - to.shift) > 0.5);
  // one can be in the way of the next until it has moved itself, so they go in turns
  for (let turn = 0; turn <= use.length; turn++) {
    for (const { opening, to } of use) moveOpening(h, opening, to.shift);
    if (!away().length) break;
  }
  return away().map(({ opening }) => opening);
}
