// Keeps the roof pitches changed by hand, so they are there when the same drawing is opened again.
// They stay in this browser on this computer, under the name of the file. Nothing is sent anywhere.
import type { P2, RoofFace } from './house.ts';

/** A changed face: its corners, its pitch on the drawing, and the new pitch. */
export interface SavedPitch { plan: P2[]; was: number; pitch: number }

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** corners (mm) closer than this are the same */
const SAME = 20;
const key = (file: string) => `wall-and-roof:pitch:${file}`;

const isPitch = (s: SavedPitch) => Array.isArray(s?.plan) && s.plan.length > 2 && s.plan.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))
  && Number.isFinite(s.was) && Number.isFinite(s.pitch) && s.pitch >= 0 && s.pitch <= 75;

export function loadPitches(store: Store, file: string): SavedPitch[] {
  try {
    const list = JSON.parse(store.getItem(key(file)) ?? '[]');
    return Array.isArray(list) ? list.filter(isPitch) : [];
  } catch {
    return [];
  }
}

/** False when the browser does not let it be kept. */
export function savePitches(store: Store, file: string, list: SavedPitch[]): boolean {
  try {
    if (list.length) store.setItem(key(file), JSON.stringify(list));
    else store.removeItem(key(file));
    return true;
  } catch {
    return false;
  }
}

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
