// Tells doors, windows and doorways apart and finds their sizes: section 7 of docs/quy-tac-tuong.md.
import type { Drawing, Insert, Text } from './dxf.ts';
import { FRAME_ROOM, lookAtElevations, type Placed } from './elevations.ts';
import type { OpeningKind, P2, Given, Note } from './house.ts';
import { layerName } from './layers.ts';
import { openingName, readSchedules, size, writtenName } from './schedule.ts';

const TEXT_LAYER = 'GENERIC-OPENING';
/** a text further than this from an opening does not belong to it */
const BESIDE = 1500;
const MIN_OPENING = 450;
const MAX_DOORWAY = 1200;
const MAX_BLOCK = 3000;
const MAX_WIDE_DOOR = 6500;
const MIN_OVERLAP = 300;
export const DOOR_HEAD = 2100;
export const WINDOW_SILL = 900;
export const WINDOW_HEAD = 2100;

/** more than this between two sizes for one thing is reported */
const DIFFERENT = 50;

/** A length along a wall, by its place along (t) and across (lo to hi) the wall's direction. */
export interface Strip { u: P2; n: P2; t0: number; t1: number; lo: number; hi: number }
/** Where there may be an opening. */
export interface Place extends Strip {
  /** the wall it is in, or the one it starts from */
  wall: number;
  /** gap: no wall there. hidden: one face is still drawn. inside: the wall is drawn right through */
  as: 'gap' | 'hidden' | 'inside';
}
export interface Decided {
  place: Place;
  kind: OpeningKind;
  name: string | null;
  /** the name as it is written on the drawing, such as W07 for W7 */
  shown: string | null;
  sill: number;
  head: number;
  /** a size is a guess, as the drawing does not give it */
  assumed: boolean;
  from: string;
  /** the head as written, when it is over the top of the wall */
  full?: number;
  /** not an opening, says the user: wall goes there */
  filled?: boolean;
}

type Kind = 'door' | 'window';
interface Tag { name: string | null; kind: Kind | null; width: number | null; height: number | null; sill: number | null; at: P2; title: string }
interface Block { kind: Kind; name: string; corners: P2[] }

const dot = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1];
const mm = (v: number) => Math.round(v).toLocaleString('en-AU');
const width = (s: Strip) => s.t1 - s.t0;
const kindOf = (name: string | null): Kind | null => (!name ? null : /^W\d/.test(name) ? 'window' : /^(D|SD|GD)\d/.test(name) ? 'door' : null);

function distance(at: P2, s: Strip): number {
  const [t, c] = [dot(at, s.u), dot(at, s.n)];
  return Math.hypot(Math.max(0, s.t0 - t, t - s.t1), Math.max(0, s.lo - c, c - s.hi));
}

function sizes(text: string) {
  const find = (letter: string) => {
    const m = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(?:MM|M)?\\s*${letter}(?![A-Z\\d])`).exec(text.toUpperCase());
    return m ? size(m[1]) : null;
  };
  return { height: find('H'), width: find('W') };
}

/** A text that is only a number in mm, such as 820, is the width of a door. */
function doorWidth(text: string): number | null {
  const m = /^\s*(\d{3,4})\s*(?:MM)?\s*$/i.exec(text);
  const v = m ? Number(m[1]) : 0;
  return v >= MIN_OPENING && v <= MAX_WIDE_DOOR ? v : null;
}

/** SILL @1000: how high the underside of a window is above the floor. */
function sillOf(text: string): number | null {
  const m = /^\s*SILL(?:\s+(?:HEIGHT|HT|LEVEL))?\s*[@:=]?\s*(\d+(?:\.\d+)?)\s*(?:MM|M)?\s*$/i.exec(text);
  return !m ? null : Number(m[1]) === 0 ? 0 : size(m[1]);
}

/**
 * A mark: the name with the width under it, and the height beside them, turned a quarter:
 *   W07  | 1
 *   ---- | 2
 *   1810 | 00
 * Gives the texts that are part of one, by the text with the name.
 */
function readMarks(texts: Text[]): Map<Text, { width: Text; height: Text | null }> {
  const numbers = texts.filter((t) => /^\s*\d{3,4}\s*$/.test(t.text) && size(t.text));
  const names = texts.filter((t) => kindOf(openingName(t.text)));
  /** where a number is from a name, in heights of its letters, as the name is read */
  const from = (a: Text, b: Text) => {
    const v: P2 = [(b.mid[0] - a.mid[0]) / (a.height || 1), (b.mid[1] - a.mid[1]) / (a.height || 1)];
    return { x: dot(v, a.way), y: dot(v, [-a.way[1], a.way[0]]), turned: Math.abs(dot(a.way, b.way)) };
  };
  const pick = (fits: (p: ReturnType<typeof from>) => boolean, of: Text[], list: Text[]) => pairUp(of.flatMap((a) => list.flatMap((b) => {
    const p = from(a, b);
    return fits(p) ? [{ a, b, score: Math.hypot(p.x, p.y) }] : [];
  })));
  const widths = pick(({ x, y, turned }) => turned > 0.99 && Math.abs(x) <= 2.5 && y <= -0.8 && y >= -3, names, numbers);
  const others = new Set(widths.values());
  // some files have lost the turn of the height: then it is known by its place, to the right
  const heights = pick(({ x, y, turned }) => (turned < 0.1 ? Math.abs(x) >= 0.5 : x >= 1.5) && Math.abs(x) <= 4.5 && y <= 1 && y >= -3.5, [...widths.keys()], numbers.filter((t) => !others.has(t)));
  return new Map([...widths].map(([t, width]) => [t, { width, height: heights.get(t) ?? null }]));
}

/** Names and sizes of openings. The name and the sizes may be one text or a few beside each other. */
function readTags(texts: Text[], local: (p: P2) => P2): Tag[] {
  const marks = readMarks(texts);
  const inMark = new Set([...marks.values()].flatMap((m) => [m.width, m.height]));
  const sills = pairUp(texts.filter((t) => kindOf(openingName(t.text)) === 'window').flatMap((a) => texts.flatMap((b) => {
    const far = Math.hypot(a.mid[0] - b.mid[0], a.mid[1] - b.mid[1]);
    return sillOf(b.text) !== null && far <= 8 * Math.max(a.height, b.height) ? [{ a, b, score: far }] : [];
  })));
  const read = texts.filter((t) => !inMark.has(t) && sillOf(t.text) === null).map((t) => {
    const name = openingName(t.text);
    const word = /\bWINDOW/i.test(t.text) ? 'window' : /\bDOOR|\bSLIDER|\bROLLER/i.test(t.text) ? 'door' : null;
    const mark = marks.get(t);
    const bare = doorWidth(t.text);
    const found = mark ? { width: size(mark.width.text), height: mark.height && size(mark.height.text) } : bare ? { height: null, width: bare } : sizes(t.text);
    return { t, tag: { name, kind: kindOf(name) ?? word ?? (bare ? 'door' : null), ...found, sill: sills.has(t) ? sillOf(sills.get(t)!.text) : null, at: local(t.mid), title: writtenName(t.text) && name ? writtenName(t.text)! : t.text } as Tag };
  }).filter(({ tag }) => tag.name || tag.kind || tag.width || tag.height);
  // a number alone comes last, so a name takes its own 1.2W before the 820 of the door next to it
  const loose = read.filter(({ tag }) => !tag.name).sort((a, b) => Number(!!doorWidth(a.t.text)) - Number(!!doorWidth(b.t.text)));
  const joined = new Set<Tag>();
  for (const { t, tag } of loose) {
    const far = (o: Text) => Math.hypot(o.mid[0] - t.mid[0], o.mid[1] - t.mid[1]);
    const home = read.filter((r) => r.tag.name && far(r.t) <= 6 * Math.max(t.height, r.t.height) && !(tag.width && r.tag.width) && !(tag.height && r.tag.height)).sort((a, b) => far(a.t) - far(b.t))[0];
    if (!home) continue;
    home.tag.width ??= tag.width;
    home.tag.height ??= tag.height;
    home.tag.kind ??= tag.kind;
    joined.add(tag);
  }
  return read.map((r) => r.tag).filter((tag) => !joined.has(tag));
}

/** Nothing but a name, a name with sizes, or a size: W1 / D02 1.0H 1.2W / 1.2W */
const ONLY_TAG = /^(?:(?:W|D|SD|GD)[ -]?\d{1,3}[A-Z]?['\u2019]?)?(?:[\s,x]*\d+(?:\.\d+)?\s*(?:MM|M)?\s*[HW])*$/i;

function blockKind(layer: string): Kind | null {
  const n = layerName(layer);
  if (/TAG|TEXT|DIM|NOTE|IDEN|HATCH|PATT/.test(n)) return null;
  return /WINDOW|GLAZ|\bWIN\b|\bWIND\b/.test(n) ? 'window' : /DOOR/.test(n) ? 'door' : null;
}

function readBlocks(inserts: Insert[], local: (p: P2) => P2): Block[] {
  return inserts.flatMap((b) => {
    if (/\bTAG/i.test(b.name)) return [];
    const inner = [...new Set(b.layers.map(blockKind))];
    const kind = blockKind(b.layer) ?? (inner.length === 1 ? inner[0] : null);
    // a whole plan can be a block too, so only the size of a door or window will do
    const corners = b.corners.map(local);
    const long = Math.hypot(corners[2][0] - corners[0][0], corners[2][1] - corners[0][1]);
    return kind && long >= MIN_OVERLAP && long <= 1.5 * MAX_WIDE_DOOR ? [{ kind, name: b.name, corners }] : [];
  });
}

/** A block's extent along and across a wall. */
function extent(b: Block, s: Strip) {
  const [ts, cs] = [b.corners.map((p) => dot(p, s.u)), b.corners.map((p) => dot(p, s.n))];
  return { t0: Math.min(...ts), t1: Math.max(...ts), c0: Math.min(...cs), c1: Math.max(...cs) };
}

/** Pairs things up, best first, each used once. */
function pairUp<A, B>(pairs: { a: A; b: B; score: number }[]): Map<A, B> {
  const out = new Map<A, B>();
  const used = new Set<B>();
  for (const { a, b } of [...pairs].sort((x, y) => x.score - y.score)) {
    if (out.has(a) || used.has(b)) continue;
    out.set(a, b);
    used.add(b);
  }
  return out;
}

/** Sizes in a block's name, such as 820 x 2400 or 900W 1200H. */
function nameSize(name: string, wide: number): { width: number | null; height: number | null } {
  const m = /(?<!\d)(\d{3,4})\s*[xX]\s*(\d{3,4})(?!\d)/.exec(name);
  if (!m) return sizes(name.replace(/_/g, ' '));
  const [a, b] = [Number(m[1]), Number(m[2])];
  return Math.abs(b - wide) < Math.abs(a - wide) && Math.abs(b - wide) <= 100 ? { width: b, height: a } : { width: a, height: b };
}

const clash = (a: Strip, b: Strip) => {
  const corners = (s: Strip) => [[s.t0, s.lo], [s.t1, s.lo], [s.t1, s.hi], [s.t0, s.hi]].map(([t, c]): P2 => [s.u[0] * t + s.n[0] * c, s.u[1] * t + s.n[1] * c]);
  const [p, q] = [corners(a), corners(b)];
  return [a.u, a.n, b.u, b.n].every((axis) => {
    const [x, y] = [p.map((v) => dot(v, axis)), q.map((v) => dot(v, axis))];
    return Math.min(Math.max(...x), Math.max(...y)) - Math.max(Math.min(...x), Math.min(...y)) > 5;
  });
};

export function findOpenings(d: Drawing, walls: Strip[], places: Place[], facing: (wall: number) => P2 | null, local: (p: P2) => P2, unit: number, wallHeight: number, notes: Note[], given: Given, about: Map<Note, Place[]>, placed: Placed[] = []): Decided[] {
  /** a note about some of the openings */
  const tell = (on: Place[], note: Note) => {
    notes.push(note);
    about.set(note, on);
  };
  const { rows, used } = readSchedules(d.texts);
  const onLayer = (t: Text) => layerName(t.layer) === TEXT_LAYER;
  const tags = readTags(d.texts.filter((t) => !used.has(t) && onLayer(t)), local);
  const blocks = readBlocks(d.inserts, local);

  // the door and window blocks that stand in a gap
  const blockAt = pairUp(places.flatMap((place) => blocks.flatMap((b) => {
    const e = extent(b, place);
    const overlap = Math.min(e.t1, place.t1) - Math.max(e.t0, place.t0);
    const wide = width(place);
    if (wide < MIN_OPENING || e.c0 > place.hi + 50 || e.c1 < place.lo - 50) return [];
    const enough = wide <= MAX_BLOCK ? overlap > 0.3 * wide : wide <= MAX_WIDE_DOOR && b.kind === 'door' && overlap >= 0.9 * wide;
    return enough ? [{ a: place, b, score: Math.abs(e.t1 - e.t0 - wide) }] : [];
  })));
  // and those drawn over a wall that has no gap
  const taken = new Set(blockAt.values());
  for (const b of blocks.filter((x) => !taken.has(x))) {
    const over = walls.flatMap((w, wall) => {
      const e = extent(b, w);
      const [t0, t1] = [Math.max(e.t0, w.t0), Math.min(e.t1, w.t1)];
      const [long, deep] = [e.t1 - e.t0, e.c1 - e.c0];
      if (e.c0 > w.hi + 20 || e.c1 < w.lo - 20 || t1 - t0 < MIN_OVERLAP || (b.kind === 'window' && long < 0.6 * deep)) return [];
      return [{ place: { ...w, t0, t1, wall, as: 'inside' } as Place, score: long - (t1 - t0) }];
    }).sort((x, y) => x.score - y.score)[0];
    if (!over || places.some((p) => clash(p, over.place))) continue;
    places.push(over.place);
    blockAt.set(over.place, b);
  }

  // A text goes to the nearest opening, one of the width it gives if there is one.
  const wanted = (t: Tag) => t.width ?? rows.get(t.name ?? '')?.width ?? null;
  const near = (list: Tag[], spots: Place[]) => pairUp(spots.flatMap((place) => list.flatMap((tag) => {
    const far = distance(tag.at, place);
    const w = wanted(tag);
    return far <= BESIDE ? [{ a: place, b: tag, score: far + (w !== null && Math.abs(w - width(place)) > FRAME_ROOM ? 2 * BESIDE : 0) }] : [];
  })));
  const tagAt = near(tags, places);
  // The same kind of text on another layer makes no opening, but it names and sizes one that has a block.
  const names = readTags(d.texts.filter((t) => !used.has(t) && !onLayer(t) && t.text && ONLY_TAG.test(t.text)), local).filter((t) => t.name);
  const spots = places.filter((p) => blockAt.has(p) && !tagAt.has(p));
  const nameAt = new Map((['door', 'window'] as const).flatMap((k) => [...near(names.filter((t) => t.kind === k), spots.filter((p) => blockAt.get(p)!.kind === k))]));

  interface Draft { place: Place; step: number; kind: OpeningKind; name: string | null; shown: string | null; sillText: boolean; width: number | null; height: number | null; sill: number | null; from: string }
  let drafts: Draft[] = [];
  const differ: string[] = [];
  const differAt: Place[] = [];
  for (const place of places) {
    const [tag, block] = [tagAt.get(place), blockAt.get(place)];
    const named = tag ?? nameAt.get(place);
    const row = rows.get(named?.name ?? '');
    const own = block ? nameSize(block.name, width(place)) : null;
    const height = named?.height ?? row?.height ?? own?.height ?? null;
    if (named && row && [[named.height, row.height], [named.width, row.width]].some(([a, b]) => a && b && Math.abs(a - b) > 1)) {
      differ.push(named.title);
      differAt.push(place);
    }
    const base = { place, name: named?.name ?? null, shown: named?.name ? named.title : null, sillText: typeof named?.sill === 'number', width: named?.width ?? row?.width ?? null, height, sill: named?.sill ?? row?.sill ?? null };
    const from = named?.height ? 'Text' : row?.height ? 'Schedule' : own?.height ? 'Block name' : 'Assumed';
    if (tag) drafts.push({ ...base, from, step: 1, kind: tag.kind ?? block?.kind ?? (height && height < 1900 ? 'window' : 'door') });
    else if (block) drafts.push({ ...base, from, step: 2, kind: block.kind });
    else if (place.as === 'gap') {
      const doorway = width(place) >= MIN_OPENING && width(place) <= MAX_DOORWAY;
      drafts.push({ ...base, from: 'Assumed', step: doorway ? 5 : 6, kind: doorway ? 'doorway' : 'gap' });
    }
  }
  // The same gap can be seen from two walls, and a gap can cross another one: the first in order stays.
  const inLine = (p: Place) => walls.some((w, i) => i !== p.wall && Math.abs(dot(w.u, p.u)) > 0.9999 && Math.abs(w.lo - p.lo) <= 2 && Math.abs(w.hi - p.hi) <= 2 && (Math.abs(w.t0 - p.t1) <= 2 || Math.abs(w.t1 - p.t0) <= 2));
  drafts.sort((a, b) => a.step - b.step || Number(inLine(b.place)) - Number(inLine(a.place)) || width(a.place) - width(b.place) || a.place.hi - a.place.lo - (b.place.hi - b.place.lo));
  drafts = drafts.filter((x, i) => !drafts.slice(0, i).some((y) => clash(x.place, y.place)));

  // windows line up with the doors where those have a height of their own
  const count = new Map<number, number>();
  for (const x of drafts) if (x.kind === 'door' && x.height && x.height >= 1900 && width(x.place) <= MAX_BLOCK) count.set(x.height, (count.get(x.height) ?? 0) + 1);
  const usual = [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? WINDOW_HEAD;

  // a gap with nothing written by it is only taken for a doorway: the user says if it is a door like the others, or none
  const middle = ({ u, n, t0, t1, lo, hi }: Place) => [0, 1].map((k) => Math.round((u[k] * (t0 + t1) + n[k] * (lo + hi)) / 2)).join();
  for (const x of drafts) if (x.kind === 'doorway') {
    const place = middle(x.place);
    tell([x.place], { text: `A gap ${mm(width(x.place))} mm wide has no text or door block. Is it a door? Yes makes it a door like the others. No takes it out and leaves an open gap.`, ask: { key: 'doors', place } });
    const is = given.doors?.[place];
    if (is !== undefined) x.kind = is ? 'door' : 'gap';
  }

  const title = (x: { shown: string | null; kind: OpeningKind }) => x.shown ?? `a ${x.kind} with no name`;
  const out = drafts.map((x): Decided => {
    const { place, kind, name, shown, from, height, sill } = x;
    if (kind === 'gap') return { place, kind, name, shown, sill: 0, head: wallHeight, assumed: false, from };
    if (kind !== 'window') return { place, kind, name, shown, sill: 0, head: height ?? DOOR_HEAD, assumed: !height, from };
    if (sill !== null && height) return { place, kind, name, shown, sill, head: sill + height, assumed: false, from };
    const head = height ? Math.max(usual, height) : usual;
    if (sill !== null) return { place, kind, name, shown, sill, head: Math.max(head, sill + 300), assumed: true, from };
    return { place, kind, name, shown, sill: height ? head - height : WINDOW_SILL, head, assumed: true, from };
  });

  // a gap is wider than the door or window by its frame, so only other differences are told
  drafts.forEach((x, i) => {
    if (!x.width || !(x.width - width(x.place) > DIFFERENT || width(x.place) - x.width > FRAME_ROOM)) return;
    const place = middle(x.place);
    tell([x.place], { text: `${title(x).replace(/^a /, 'A ')} is ${mm(x.width)} mm wide in the text or table, but ${mm(width(x.place))} mm on the plan. Yes builds it as on the plan. No takes it out and builds wall there.`, ask: { key: 'widths', place } });
    if (given.widths?.[place] === false) out[i].filled = true;
  });
  if (differ.length) tell(differAt, { text: `Text and table give different sizes, the text is used: ${differ.join(', ')}.` });
  const lost = tags.filter((t) => ![...tagAt.values()].includes(t)).map((t) => t.title);
  if (lost.length) notes.push({ text: `No opening beside these texts, please check: ${lost.join(', ')}.` });

  const bareAt = [...tagAt].filter(([, t]) => !t.name && doorWidth(t.title)).map(([place]) => place);
  const bare = bareAt.length;
  if (bare) tell(bareAt, { text: `${bare} ${bare === 1 ? 'text' : 'texts'} with only a number, such as 820: read as the width of a door with no name.` });

  if (d.elevations.length) {
    const outer = out.flatMap((o, i) => {
      const face = facing(o.place.wall);
      if (!face || o.kind === 'gap' || o.filled) return [];
      const [t, c] = [(o.place.t0 + o.place.t1) / 2, (o.place.lo + o.place.hi) / 2];
      const at: P2 = [o.place.u[0] * t + o.place.n[0] * c, o.place.u[1] * t + o.place.n[1] * c];
      return [{ i, title: title(o), name: o.name, door: o.kind !== 'window', at, out: face, width: width(o.place) }];
    });
    for (const [k, seen] of lookAtElevations(d, outer, unit, notes, placed)) {
      const o = out[outer[k].i];
      const { height } = drafts[outer[k].i];
      const where = `${title(o)} on elevation ${seen.elevation}`;
      if (seen.off > DIFFERENT) tell([o.place], { text: `${where} is ${mm(seen.off)} mm away from its place on the plan. Please check.` });
      if (height && Math.abs(height - seen.height) > DIFFERENT) tell([o.place], { text: `${where} is ${mm(seen.height)} mm high, but ${mm(height)} mm in its text, table or block. Please check.` });
      if (seen.head === null || seen.head < 300 || seen.head > wallHeight + DIFFERENT) continue;
      if (o.kind !== 'window' && height && Math.abs(height - seen.head) > DIFFERENT) tell([o.place], { text: `${where} has its head at ${mm(seen.head)} mm, not ${mm(height)} mm. The elevation is used.` });
      // a sill and a height written on the plan are not a guess, so they stay
      if (o.kind === 'window' && height && drafts[outer[k].i].sillText) {
        if (Math.abs(o.head - seen.head) > DIFFERENT) tell([o.place], { text: `${where} has its head at ${mm(seen.head)} mm, but ${mm(o.head)} mm by the sill and height in its text. The text is used.` });
        continue;
      }
      const tall = height ?? seen.height;
      o.head = seen.head;
      o.sill = o.kind === 'window' ? Math.max(0, o.head - tall) : 0;
      o.assumed = false;
      if (!height) o.from = 'Elevation';
    }
    const missedOnes = outer.filter((x) => x.name && out[x.i].assumed);
    const missed = missedOnes.map((x) => x.title);
    if (missed.length) tell(missedOnes.map((x) => out[x.i].place), { text: `Head height not found on an elevation, assumed: ${missed.join(', ')}.` });
  }
  for (const o of out) if (o.head > wallHeight && !o.filled) {
    tell([o.place], { text: `${title(o)} would be higher than the wall. It stops at the top of the wall.`, stops: true });
    o.full = o.head;
    o.head = wallHeight;
    o.sill = Math.min(o.sill, wallHeight);
  }
  return out;
}
