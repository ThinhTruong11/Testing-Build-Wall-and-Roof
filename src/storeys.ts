// Puts the drawings of a house together, one for each storey: docs/quy-tac-tang.md.
//
// Each drawing is read on its own first, with its floor at 0. Here they are named, put in order, lined up by
// their outside walls and set at their heights. Changes by hand stay with the drawing they were made on; the
// house that is shown is a copy with every storey in its place.
import type { Drawing } from './dxf.ts';
import { along, footprints, mainWay } from './footprint.ts';
import { between, wallAround, type Given, type House, type Leaf, type Note, type Opening, type P2, type Slab, type Wall } from './house.ts';
import { floorLevel, storeyLevels } from './levels.ts';

/** what is taken for the floor between the top of the walls and the floor above */
export const FLOOR_DEPTH = 300;
export const [LEAST_RISE, MOST_RISE] = [2000, 9000];
/** faces this close (mm) are in line */
const IN_LINE = 15;
/** the sides of an opening on two storeys can be this far apart, for the frame */
const SAME_SIDE = 150;
/** an opening going up into the next storey by less than this stays in its own */
const LEAST_UP = 300;
/** less of the outside walls than this standing over each other is not sure */
const SURE = 0.3;

const dot = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1];
const mm = (v: number) => `${Math.round(v).toLocaleString('en-AU')} mm`;

// ---- names and order

const ORDINAL = ['FIRST', 'SECOND', 'THIRD', 'FOURTH', 'FIFTH', 'SIXTH'];
/** lowest first */
export const STOREYS: { name: string; full: string }[] = [
  ...[3, 2, 1].map((n) => ({ name: `BM${n}`, full: `Basement ${n}` })),
  { name: 'LGF', full: 'Lower ground floor' }, { name: 'GF', full: 'Ground floor' }, { name: 'UGF', full: 'Upper ground floor' },
  ...ORDINAL.map((w, i) => ({ name: `L${i + 1}`, full: `${w[0]}${w.slice(1).toLowerCase()} floor` })),
];
export const rank = (name: string) => STOREYS.findIndex((s) => s.name === name);

/** The storey a text names, such as GF, L1 or FIRST FLOOR; null for none, or for more than one. */
export function storeyIn(text: string): string | null {
  let t = ` ${text.toUpperCase().replace(/[^A-Z0-9]+/g, ' ')} `;
  const found = new Set<string>();
  const take = (what: RegExp, name: (n: string) => string) => {
    t = t.replace(what, (_, n: string) => {
      found.add(name(n));
      return ' ';
    });
  };
  take(/\b(?:LOWER GROUND|LGF)\b/g, () => 'LGF');
  take(/\b(?:UPPER GROUND|UGF)\b/g, () => 'UGF');
  take(/\b(?:BASEMENT|BSMT|BM)(?: LEVEL)? ?0?([1-9])\b/g, (n) => `BM${n}`);
  take(/\b(?:BASEMENT|BSMT|BM)\b/g, () => 'BM1');
  take(/\b(?:GROUND|GF|GFL)\b/g, () => 'GF');
  take(/\b(?:LEVEL|LVL|L) ?0?(\d)\b/g, (n) => (n === '0' ? 'GF' : `L${n}`));
  ORDINAL.forEach((w, i) => take(new RegExp(`\\b(?:${w}|${i + 1}(?:ST|ND|RD|TH)) (?:FLOOR|STOREY|LEVEL)\\b`, 'g'), () => `L${i + 1}`));
  take(/\bUPPER (?:FLOOR|STOREY|LEVEL)\b/g, () => 'L1');
  const [one, ...more] = found;
  return one && !more.length && rank(one) >= 0 ? one : null;
}

/** The storey a drawing is of: by the file name, or else by the title of the plan. */
export function storeyOf(file: string, d: Drawing): string | null {
  const own = storeyIn(file.replace(/\.[^.]+$/, ''));
  if (own) return own;
  const named = d.texts.filter((t) => t.text.length <= 60).flatMap((t) => {
    const name = storeyIn(t.text);
    // a title, not a note such as LINE OF FIRST FLOOR OVER
    const title = /\b(PLAN|LAYOUT)\b/i.test(t.text) ? 2 : /^\W*(?:(?:LOWER|UPPER)\s+)?[\w.]+(?:\s+(?:FLOOR|STOREY|LEVEL))?(?:\s*\d)?\W*$/i.test(t.text) ? 1 : 0;
    return name && title ? [{ name, title, height: t.height }] : [];
  });
  const best = Math.max(0, ...named.map((n) => n.title));
  const titles = named.filter((n) => n.title === best);
  const tall = Math.max(0, ...titles.map((n) => n.height));
  const names = new Set(titles.filter((n) => n.height > 0.95 * tall).map((n) => n.name));
  return names.size === 1 ? [...names][0] : null;
}

/** A storey for every drawing: those with no name get the next free one, from the ground floor up. */
export function nameStoreys(found: (string | null)[]): { names: string[]; sure: boolean } {
  const used = new Set<string>();
  const names = found.map((n) => {
    if (!n || used.has(n)) return null;
    used.add(n);
    return n;
  });
  const sure = names.every((n) => n !== null);
  const free = ['GF', ...ORDINAL.map((_, i) => `L${i + 1}`), 'BM1', 'BM2', 'BM3', 'LGF', 'UGF'];
  return { sure, names: names.map((n) => {
    if (n) return n;
    const next = free.find((f) => !used.has(f)) ?? 'GF';
    used.add(next);
    return next;
  }) };
}

/** The storey whose floor is at 0: the ground floor, or else the lowest one above the ground. */
export function groundOf(names: string[]): number {
  const gf = names.indexOf('GF');
  if (gf >= 0) return gf;
  const above = names.findIndex((n) => rank(n) >= rank('LGF'));
  return above < 0 ? names.length - 1 : above;
}

// ---- lining up

interface Face { out: P2; c: number; t0: number; t1: number }
/** The outside faces of the outside walls, also across their openings. */
function faces(h: House): Face[] {
  const outer = new Map(h.walls.filter((w) => w.out && w.leaves.length).map((w) => [w.id, w.out!]));
  return [...h.walls.map((w) => ({ out: outer.get(w.id), leaves: w.leaves })), ...(h.openings ?? []).map((o) => ({ out: outer.get(o.wall), leaves: o.solid }))].flatMap(({ out, leaves }) => {
    const s = along(leaves);
    if (!out || !s) return [];
    const u: P2 = [-out[1], out[0]];
    const [a, b] = [s.t0, s.t1].map((t) => t * dot(s.u, u));
    return [{ out, c: Math.max(s.lo * dot(s.n, out), s.hi * dot(s.n, out)), t0: Math.min(a, b), t1: Math.max(a, b) }];
  });
}

/** How far to move a storey so that its outside walls stand over those of another one. Share: how much of them then do. */
export function lineUp(below: House, above: House): { by: P2; share: number } {
  const [A, B] = [faces(below), faces(above)];
  // of the smaller of the two
  const whole = Math.min(...[A, B].map((l) => l.reduce((sum, f) => sum + f.t1 - f.t0, 0))) || 1;
  const score = (by: P2) => B.reduce((sum, b) => sum + Math.min(b.t1 - b.t0, A.reduce((s, a) => {
    if (dot(a.out, b.out) < 0.9999 || Math.abs(b.c + dot(by, b.out) - a.c) > IN_LINE) return s;
    const move = dot(by, [-b.out[1], b.out[0]]);
    return s + Math.max(0, Math.min(a.t1, b.t1 + move) - Math.max(a.t0, b.t0 + move));
  }, 0)), 0) / whole;
  // as they are in their files, when both were drawn from the same point
  const drawn: P2 = [(above.origin?.[0] ?? 0) - (below.origin?.[0] ?? 0), (above.origin?.[1] ?? 0) - (below.origin?.[1] ?? 0)];
  const u = mainWay(A.map((f) => ({ u: f.out, long: f.t1 - f.t0 })));
  const moves = ([u, [-u[1], u[0]]] as P2[]).map((n) => {
    const votes: { v: number; long: number }[] = [];
    for (const a of A) for (const b of B) {
      const way = dot(a.out, n);
      if (Math.abs(way) < 0.9999 || dot(a.out, b.out) < 0.9999) continue;
      const v = (a.c - b.c) * Math.sign(way);
      const long = Math.min(a.t1 - a.t0, b.t1 - b.t0);
      const same = votes.find((x) => Math.abs(x.v - v) < 3);
      if (same) same.long += long;
      else votes.push({ v, long });
    }
    return votes.sort((x, y) => y.long - x.long).slice(0, 40).map((x) => x.v);
  });
  let best = { by: drawn, share: score(drawn) };
  // the files are right unless they clearly are not
  if (best.share >= SURE) return best;
  for (const x of moves[0]) for (const y of moves[1]) {
    const by: P2 = [u[0] * x - u[1] * y, u[1] * x + u[0] * y];
    const share = score(by);
    if (share > best.share + 0.02) best = { by, share };
  }
  return best;
}

// ---- openings through more than one storey

/** One drawing in its place. The house is as read, from its own corner and floor. */
export interface Storey {
  name: string;
  drawing: Drawing | null;
  house: House;
  by: P2;
  floor: number;
}
/** Openings over each other that are one, lowest first. */
export type Tall = { storey: number; opening: Opening }[];

export const isSure = (share: number) => share >= SURE;
/** the opening as it was read, before it was made part of one through two storeys */
const boxOf = (o: Opening, by: P2) => {
  const s = along(o.solid);
  return s && { ...s, t0: s.t0 + dot(by, s.u), t1: s.t1 + dot(by, s.u), lo: s.lo + dot(by, s.n), hi: s.hi + dot(by, s.n) };
};

/** Finds the openings that go up from one storey into the next, and sets both parts of them. */
function linkOpenings(a: Storey, b: Storey, given: Given, notes: Note[]): [Opening, Opening][] {
  const rise = b.floor - a.floor;
  const outer = (s: Storey) => (s.house.openings ?? []).flatMap((o) => {
    const box = boxOf(o, s.by);
    return box && s.house.walls.find((w) => w.id === o.wall)?.out ? [{ o, box }] : [];
  });
  const pairs = outer(a).flatMap((x) => outer(b).flatMap((y) => {
    const off = Math.max(Math.abs(x.box.t0 - y.box.t0), Math.abs(x.box.t1 - y.box.t1));
    const across = Math.min(x.box.hi, y.box.hi) - Math.max(x.box.lo, y.box.lo);
    const same = Math.abs(dot(x.box.u, y.box.n)) < 1e-3 && off <= SAME_SIDE && across > 0.5 * Math.min(x.box.hi - x.box.lo, y.box.hi - y.box.lo);
    return same && !(x.o.kind === 'gap' && y.o.kind === 'gap') ? [{ x, y, off }] : [];
  })).sort((p, q) => p.off - q.off);
  const used = new Set<Opening>();
  const out: [Opening, Opening][] = [];
  for (const { x: { o: low, box }, y: { o: up } } of pairs) {
    if (used.has(low) || used.has(up)) continue;
    used.add(low).add(up);
    /** its head above the lower floor, by the height written on either drawing */
    const tall = low.full ?? (up.full ? low.sill + up.full - up.sill : 0);
    const written = tall > rise + LEAST_UP;
    const named = !!low.name && low.name === up.name;
    // two with names of their own are two
    if (!written && !named && low.name && up.name) continue;
    const place = `${a.name} ${[(box.t0 + box.t1) / 2].map((t) => [0, 1].map((k) => Math.round(box.u[k] * t + (box.n[k] * (box.lo + box.hi)) / 2 - a.by[k])).join()).join()}`;
    const one = given.tall?.[place] ?? (written || named);
    notes.push({
      text: written ? `${low.full ? `${low.id} on ${a.name}` : `${up.id} on ${b.name}`} is higher than its storey, so it is built as one opening through ${a.name} and ${b.name}. No makes two.`
        : named ? `${low.id} on ${a.name} has another one with the same name right over it on ${b.name}. They are built as one opening through both storeys. No makes two.`
          : `${low.id} on ${a.name} has ${up.id} right over it on ${b.name}. Is it one opening through both storeys? No, or no answer, leaves two.`,
      ask: { key: 'tall', place }, on: [`${low.id} (${a.name})`, `${up.id} (${b.name})`],
    });
    if (!one) continue;
    const kind = low.kind === 'gap' || (low.kind === 'doorway' && up.kind !== 'gap') ? up.kind : low.kind;
    const head = written ? Math.min(b.house.wallHeight, Math.max(LEAST_UP, tall - rise)) : up.kind === 'gap' ? b.house.wallHeight : up.head;
    if (low.kind === 'gap') low.sill = 0;
    Object.assign(low, { kind, head: a.house.wallHeight, assumed: low.assumed && !written });
    Object.assign(up, { kind, sill: 0, head, assumed: up.assumed && !written, name: up.name ?? low.name });
    for (const o of [low, up]) o.leaves = wallAround(o.solid, o.sill, o.head);
    // it no longer stops at the top of the wall
    for (const h of [a.house, b.house]) h.notes = h.notes.filter((n) => !(n.stops && n.on?.some((id) => id === (h === a.house ? low.id : up.id))));
    out.push([low, up]);
  }
  return out;
}

/**
 * Puts the storeys, lowest first, over each other and at their heights. Sets `by` and `floor` of each, and gives
 * the openings that go through more than one.
 */
export function stack(storeys: Storey[], given: Given): { tall: Tall[]; notes: Note[] } {
  const notes: Note[] = [];
  const ground = groundOf(storeys.map((s) => s.name));
  Object.assign(storeys[ground], { by: [0, 0], floor: 0 });
  if (storeys.length < 2) return { tall: [], notes };
  notes.push({ text: `Storeys, from the lowest: ${storeys.map((s) => s.name).join(', ')}.`, fix: 'Use Change storeys in Project properties.' });

  /** the level of a storey's floor, as written on its own drawing or on any other one */
  const listed = storeys.flatMap((s) => (s.drawing ? [s.drawing.texts, ...s.drawing.elevations.map((e) => e.texts)].flatMap((t) => storeyLevels(t, storeyIn)) : []));
  const rl = (s: Storey) => s.house.slabs.find((x) => x.step === null)?.rl ?? listed.find((l) => l.name === s.name)?.rl ?? (s.drawing && floorLevel(s.drawing.texts));
  for (let i = ground + 1; i < storeys.length; i++) place(i - 1, i);
  for (let i = ground - 1; i >= 0; i--) place(i, i + 1);

  function place(low: number, high: number) {
    const [a, b] = [storeys[low], storeys[high]];
    const up = high > ground;
    const pair = `${a.name}-${b.name}`;
    const auto = lineUp(a.house, b.house);
    const told = given.moves?.[`${pair} x`] !== undefined ? [given.moves[`${pair} x`], given.moves[`${pair} y`] ?? 0] as P2 : null;
    const by = told ?? auto.by;
    if (up) b.by = [a.by[0] + by[0], a.by[1] + by[1]];
    else a.by = [b.by[0] - by[0], b.by[1] - by[1]];
    const fix = 'Use Line up storeys in Project properties, and click the same corner of the house on both.';
    if (told) notes.push({ text: `${b.name} is lined up with ${a.name} by the corner you clicked.`, fix });
    else if (isSure(auto.share)) notes.push({ text: `${b.name} is lined up with ${a.name}: ${Math.round(auto.share * 100)}% of its outside walls stand right over those below.`, fix });
    else notes.push({ text: `${b.name} may not be in the right place over ${a.name}: only ${Math.round(auto.share * 100)}% of its outside walls stand over those below. Please check.`, fix });

    const [ra, rb] = [rl(a), rl(b)];
    const read = ra !== null && rb !== null ? Math.round((rb - ra) * 1000) : 0;
    const good = read >= LEAST_RISE && read <= MOST_RISE;
    const usual = a.house.wallHeight + FLOOR_DEPTH;
    const rise = given.ups?.[pair] ?? (good ? read : usual);
    if (up) b.floor = a.floor + rise;
    else a.floor = b.floor - rise;
    notes.push({
      text: good ? `The floor of ${b.name} is ${mm(read)} above the floor of ${a.name}, from RL ${ra!.toFixed(3)} and RL ${rb!.toFixed(3)}.`
        : `The floor of ${b.name} is assumed ${mm(usual)} above the floor of ${a.name}: walls ${mm(a.house.wallHeight)} high and ${FLOOR_DEPTH} for the floor.`,
      ask: { key: 'ups', place: pair, name: 'Floor to floor', value: good ? read : usual, min: LEAST_RISE, max: MOST_RISE },
    });
    if (rise < a.house.wallHeight) notes.push({ text: `The walls of ${a.name} are ${mm(a.house.wallHeight)} high, more than the ${mm(rise)} up to the floor of ${b.name}. Please check both.` });
  }

  const tall: Tall[] = [];
  for (let i = 1; i < storeys.length; i++) for (const [low, up] of linkOpenings(storeys[i - 1], storeys[i], given, notes)) {
    const chain = tall.find((t) => t[t.length - 1].opening === low);
    if (chain) {
      // the middle part goes from floor to ceiling
      chain.push({ storey: i, opening: up });
      low.head = storeys[i - 1].house.wallHeight;
    } else tall.push([{ storey: i - 1, opening: low }, { storey: i, opening: up }]);
  }
  const voids = storeys.slice(1).filter((s) => s.drawing?.texts.some((t) => /^\s*(?:STAIR\s+)?VOID\b|\bOPEN\s+TO\s+BELOW\b/i.test(t.text)));
  for (const s of voids) notes.push({ text: `VOID is written on ${s.name}. The floor is not cut open there yet.` });
  return { tall, notes };
}

// ---- the whole house

const moveLeaf = (l: Leaf, by: P2, up: number): Leaf => ({ ...l, base: l.base + up, stations: l.stations.map((s) => ({ p: [s.p[0] + by[0], s.p[1] + by[1]], q: [s.q[0] + by[0], s.q[1] + by[1]], top: s.top + up })) });

/** The edge of an upper floor stops at the inside of the outside walls, which run past it. */
function insideWalls(outline: P2[], walls: Wall[]): P2[] {
  const boxes = walls.flatMap((w) => {
    const s = w.out && along(w.leaves);
    return s ? [{ out: w.out!, face: Math.max(s.lo * dot(s.n, w.out!), s.hi * dot(s.n, w.out!)), thick: s.hi - s.lo }] : [];
  });
  const edges = outline.map((a, i) => {
    const b = outline[(i + 1) % outline.length];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const out: P2 = [(b[1] - a[1]) / long, -(b[0] - a[0]) / long];
    const c = dot(a, out);
    return { out, c: c - (boxes.find((x) => dot(x.out, out) > 0.999 && Math.abs(x.face - c) < 5)?.thick ?? 0), a, b };
  });
  return edges.flatMap((e, i): P2[] => {
    const f = edges[(i + 1) % edges.length];
    const cross = e.out[0] * f.out[1] - e.out[1] * f.out[0];
    const on = (x: typeof e, p: P2): P2 => [p[0] + x.out[0] * (x.c - dot(p, x.out)), p[1] + x.out[1] * (x.c - dot(p, x.out))];
    if (Math.abs(cross) < 1e-3) return [on(e, e.b), on(f, e.b)];
    return [[(e.c * f.out[1] - f.c * e.out[1]) / cross, (e.out[0] * f.c - f.out[0] * e.c) / cross]];
  });
}

/** A storey as part of the whole house: in its place, with the storey's name in every id. Skirt: how far its outside walls go down past the floor. */
export function placed(s: Storey, skirt = 0, start: P2 = [0, 0], suffix = ` (${s.name})`): House {
  const { house: h, floor } = s;
  const by: P2 = [s.by[0] - start[0], s.by[1] - start[1]];
  const at = ([x, y]: P2): P2 => [x + by[0], y + by[1]];
  const id = (v: string) => v + suffix;
  const outer = new Set(h.walls.filter((w) => w.out).map((w) => w.id));
  const down = (l: Leaf, wall: string): Leaf => (skirt > 0 && outer.has(wall) && l.base <= 0 ? { ...l, base: Math.min(l.base, -skirt) } : l);
  const leaf = (l: Leaf, wall: string) => moveLeaf(down(l, wall), by, 0);
  const inside = (p: P2[]) => (skirt > 0 ? insideWalls(p, h.walls) : p).map(at);
  return {
    ...h,
    walls: h.walls.map((w) => ({ ...w, id: id(w.id), floor: w.floor + floor, leaves: w.leaves.map((l) => leaf(l, w.id)) })),
    openings: h.openings && h.openings.map((o) => ({
      ...o, id: id(o.id), wall: id(o.wall), solid: o.solid.map((l) => moveLeaf(l, by, 0)), filler: o.filler.map((l) => leaf(l, o.wall)),
      leaves: [...o.leaves.map((l) => leaf(l, o.wall)), ...(skirt > 0 && outer.has(o.wall) && o.sill <= 1 ? between(o.solid.map((l) => moveLeaf(l, by, 0)), -skirt, 0) : [])],
      sides: o.sides.map((x) => ({ ...x, face: at(x.face) })) as Opening['sides'],
    })),
    roof: h.roof && {
      ...h.roof, walls: h.roof.walls.map(at), known: h.roof.known.map((k) => ({ ...k, at: at(k.at) })), joints: h.roof.joints && h.roof.joints.map((j) => ({ ...j, from: at(j.from), to: at(j.to) })),
      faces: h.roof.faces.map((f) => ({ ...f, id: id(f.id), floor: f.floor + floor, plan: f.plan.map(at), under: f.under.map(([x, y, z]) => [x + by[0], y + by[1], z] as typeof f.under[0]) })),
    },
    slabs: h.slabs.map((x): Slab => ({
      ...x, id: id(x.id), floor: x.floor + floor, outline: x.kind === 'house' ? inside(x.outline) : x.outline.map(at),
      parts: x.parts.map((p) => ({ ...p, outline: x.kind === 'house' ? inside(p.outline) : p.outline.map(at), holes: p.holes.map((l) => l.map(at)) })),
    })),
    top: h.top + floor,
  };
}

/** The lowest corner of all storeys, for the whole house to start at 0,0. */
export function startOf(storeys: Storey[]): P2 {
  return [0, 1].map((k) => Math.min(...storeys.map((s) => s.by[k]))) as P2;
}

export interface Joined {
  house: House;
  /** the storeys each part is on, by its id in the whole house */
  on: Map<string, number[]>;
  /** the parts of the openings that go through more than one storey, by the id in the whole house */
  tall: Map<string, Tall>;
}

/** The house with all its storeys. A single drawing is given back as it is. */
export function joinStoreys(storeys: Storey[], tall: Tall[]): Joined {
  if (storeys.length === 1) return { house: storeys[0].house, on: new Map(), tall: new Map() };
  const start = startOf(storeys);
  const parts = storeys.map((s, i) => placed(s, i ? Math.max(0, s.floor - storeys[i - 1].floor - storeys[i - 1].house.wallHeight) : 0, start));
  const on = new Map<string, number[]>();
  parts.forEach((h, i) => [...h.walls, ...(h.openings ?? []), ...(h.roof?.faces ?? []), ...h.slabs].forEach((x) => on.set(x.id, [i])));
  const chains = new Map<string, Tall>();
  const own = (t: Tall[number]) => parts[t.storey].openings!.find((o) => o.id === `${t.opening.id} (${storeys[t.storey].name})`)!;
  const openings = parts.flatMap((h) => h.openings ?? []);
  for (const chain of tall) {
    const [low, top] = [own(chain[0]), own(chain[chain.length - 1])];
    const up = storeys[chain[chain.length - 1].storey].floor - storeys[chain[0].storey].floor;
    const id = `${chain[0].opening.id} (${storeys[chain[0].storey].name}-${storeys[chain[chain.length - 1].storey].name})`;
    const over = chain[chain.length - 1].opening;
    const whole: Opening = {
      ...low, id, head: over.head + up, assumed: low.assumed || top.assumed,
      solid: low.solid.map((l) => ({ ...l, stations: l.stations.map((s) => ({ ...s, top: up + storeys[chain[chain.length - 1].storey].house.wallHeight })) })),
      leaves: [...low.leaves.filter((l) => l.base < chain[0].opening.sill), ...top.leaves.filter((l) => l.base >= over.head - 1).map((l) => moveLeaf(l, [0, 0], up))],
      // each storey has made its own wall beside an opening that was moved
      filler: [...low.filler, ...chain.slice(1).flatMap((t) => own(t).filler.map((l) => moveLeaf(l, [0, 0], storeys[t.storey].floor - storeys[chain[0].storey].floor)))],
    };
    for (const t of chain) openings.splice(openings.indexOf(own(t)), 1);
    openings.push(whole);
    for (const t of chain) on.delete(`${t.opening.id} (${storeys[t.storey].name})`);
    on.set(id, chain.map((t) => t.storey));
    chains.set(id, chain);
  }
  const roofs = parts.flatMap((h) => (h.roof ? [h.roof] : []));
  let before = 0;
  const part = roofs.flatMap((r) => {
    const own = r.part.map((p) => p + before);
    before = Math.max(before, ...own.map((p) => p + 1));
    return own;
  });
  const size = (k: 0 | 1) => Math.max(...storeys.map((s) => s.by[k] - start[k] + (k ? s.house.width : s.house.length)));
  const house: House = {
    length: size(0), width: size(1), walls: parts.flatMap((h) => h.walls), openings,
    roof: roofs.length ? { ...roofs[0], faces: roofs.flatMap((r) => r.faces), joints: roofs.flatMap((r) => r.joints ?? []), part, known: [], walls: roofs.flatMap((r) => r.walls) } : null,
    slabs: parts.flatMap((h) => h.slabs), wallHeight: storeys[groundOf(storeys.map((s) => s.name))].house.wallHeight,
    heightAssumed: storeys.some((s) => s.house.heightAssumed), top: Math.max(...parts.map((h) => h.top)), notes: [],
  };
  return { house, on, tall: chains };
}

/** The nearest corner of a storey's walls to a point in the whole house, for lining up by hand. */
export function cornerNear(s: Storey, start: P2, p: P2, most: number): P2 | null {
  const by: P2 = [s.by[0] - start[0], s.by[1] - start[1]];
  const corners = [...footprints(s.house).flat(), ...s.house.walls.flatMap((w) => w.leaves.flatMap((l) => l.stations.flatMap((x) => [x.p, x.q])))].map(([x, y]): P2 => [x + by[0], y + by[1]]);
  const far = (c: P2) => Math.hypot(c[0] - p[0], c[1] - p[1]);
  // a corner of the outline comes before the layers beside it
  const [outline, all] = [corners.slice(0, footprints(s.house).flat().length), corners].map((l) => l.filter((c) => far(c) <= most).sort((a, b) => far(a) - far(b))[0]);
  return outline ?? all ?? null;
}
