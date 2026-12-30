// Keeps the roof pitches, doors and windows changed by hand, so they are there when the same drawing is opened
// again. They stay in this browser on this computer, under the name of the file. Nothing is sent anywhere.
import type { Given, House, Opening, OpeningKind, P2, RoofFace } from './house.ts';
import { moveOpening } from './move.ts';

/** A changed face: its corners, its pitch on the drawing, and the new pitch. */
export interface SavedPitch { plan: P2[]; was: number; pitch: number }

type Sizes = Pick<Opening, 'kind' | 'sill' | 'head'>;
/** A changed opening: its two sides and its sizes on the drawing, the new sizes, and how far it was moved. */
export interface SavedOpening extends Sizes { place: P2[]; was: Sizes; assumed: boolean; shift: number }

export type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** corners (mm) closer than this are the same */
const SAME = 20;
const key = (what: 'pitch' | 'opening' | 'check', file: string) => `wall-and-roof:${what}:${file}`;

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

/** The answers to the notes: numbers and pieces filled in, and yes or no by the words of the note. */
export interface Checks { given: Given; answers: Record<string, boolean> }

const LIMITS: [Exclude<keyof Given, 'pieces' | 'doors' | 'widths' | 'frames' | 'steps' | 'thick' | 'rls' | 'timber' | 'ups' | 'moves' | 'tall'>, number, number][] = [['unit', 0.001, 100_000], ['wallHeight', 1500, 9000], ['pitch', 0, 75], ['roofAbove', 0, 3000], ['slabThickness', 50, 1000], ['rebateDepth', 0, 500]];
const yesOrNo = (v: unknown): Record<string, boolean> => Object.fromEntries(Object.entries(v && typeof v === 'object' ? v : {}).filter(([, x]) => typeof x === 'boolean'));

const numbers = (v: unknown, min: number, max: number): Record<string, number> => Object.fromEntries(Object.entries(v && typeof v === 'object' ? v : {}).filter(([, x]) => typeof x === 'number' && x >= min && x <= max));

/** Takes only what makes sense from a file or the browser. */
export function goodChecks(v: Partial<Checks> | null | undefined): Checks {
  const given: Given = { pieces: yesOrNo(v?.given?.pieces), doors: yesOrNo(v?.given?.doors), widths: yesOrNo(v?.given?.widths), frames: yesOrNo(v?.given?.frames),
    steps: numbers(v?.given?.steps, -5000, 5000), thick: numbers(v?.given?.thick, 50, 1000), rls: numbers(v?.given?.rls, -500, 9000), timber: yesOrNo(v?.given?.timber),
    ups: numbers(v?.given?.ups, 2000, 9000), moves: numbers(v?.given?.moves, -1e6, 1e6), tall: yesOrNo(v?.given?.tall) };
  for (const [name, min, max] of LIMITS) {
    const n = v?.given?.[name];
    if (typeof n === 'number' && n >= min && n <= max) given[name] = n;
  }
  return { given, answers: yesOrNo(v?.answers) };
}

export const loadChecks = (store: Store, file: string) => goodChecks(load<Checks>(store, key('check', file), () => true)[0]);
export function saveChecks(store: Store, file: string, c: Checks): boolean {
  const some = Object.keys(c.answers).length || Object.values(c.given).some((v) => typeof v === 'number' || Object.keys(v ?? {}).length);
  return save(store, key('check', file), some ? [c] : []);
}

/**
 * Finds the face each saved pitch belongs to. A face that has moved, or has another pitch on the drawing now,
 * is left as drawn, but not when again is set: then only the numbers filled in by the user are new. Those with no face are given back, as another drawing can have the same file name.
 */
export function matchPitches(faces: RoofFace[], list: SavedPitch[], again = false) {
  const use: { face: RoofFace; pitch: number }[] = [];
  const noFace: SavedPitch[] = [];
  let redrawn = 0;
  for (const s of list) {
    const face = faces.find((f) => sameShape(f.plan, s.plan));
    if (!face) noFace.push(s);
    else if (!again && Math.abs(face.pitch - s.was) > 0.05) redrawn++;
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
export function matchOpenings(h: House, list: SavedOpening[], again = false) {
  const use: { opening: Opening; to: SavedOpening }[] = [];
  const noPlace: SavedOpening[] = [];
  let redrawn = 0;
  const same = (a: number, b: number) => Math.abs(a - b) < 1;
  const alike = (a: Sizes, b: Sizes) => a.kind === b.kind && same(a.sill, b.sill) && same(a.head, b.head);
  for (let s of list) {
    const opening = (h.openings ?? []).find((o) => sameShape(placeOf(o), s.place));
    if (!opening) noPlace.push(s);
    else {
      if (again) {
        // one that was only moved takes the new sizes, and a gap goes to the top of the wall
        if (alike(s, s.was)) s = { ...s, kind: opening.kind, sill: opening.sill, head: opening.head, assumed: opening.assumed };
        else {
          // changed in size only, it is still what the answers now make it
          if (s.kind === s.was.kind) s = { ...s, kind: opening.kind };
          if (s.kind === 'gap') s = { ...s, sill: 0, head: h.wallHeight };
        }
      }
      if ((!again && !alike(opening, s.was)) || s.head > h.wallHeight + 1) redrawn++;
      else use.push({ opening, to: s });
    }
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
