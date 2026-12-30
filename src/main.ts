// Starts the app and joins the panels in index.html to the house and the drawing area.
import { Vector3 } from 'three';
import './style.css';
import { commandLine, CommandError, type Command } from './command';
import { DrawingError, readDxf, type Drawing } from './dxf';
import { plansBeside, toDxf } from './export';
import { canPick, download, fileName, pickOpen, pickSave, write, type FileHandle } from './files';
import { sampleHouse, slopeArea, type Ask, type Given, type House, type Note, type Opening, type Slab, type OpeningKind, type P2, type RoofFace, type Wall } from './house';
import { lineLayers, wallLayers, type LayerChoice } from './layers';
import { moveOpening, reach, toCorner } from './move';
import { DOOR_HEAD, WINDOW_HEAD, WINDOW_SILL } from './openings';
import { cornerNear, joinStoreys, nameStoreys, placed, rank, stack, startOf, storeyOf, STOREYS, type Joined, type Storey, type Tall } from './storeys';
import { planPdf } from './pdf';
import { isProject, PROJECT_ENDINGS, PROJECT_FILE, readProject, writeProject } from './project';
import { CLOSE, toResid } from './resid';
import { MAX_PITCH, OFF, roofTop, settle } from './roof';
import { goodChecks, loadChecks, loadOpenings, loadPitches, matchOpenings, matchPitches, openingToSave, putBack, saveChecks, saveOpenings, savePitches, toSave, type Checks, type SavedOpening, type SavedPitch, type Store } from './saved';
import type { Section, SectionPlane } from './section';
import { parapets } from './parapet';
import { HouseView, type Part, type Tab } from './view';
import viewer from './viewer.html?raw';
import { readWalls } from './walls';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const all = <T extends HTMLElement>(selector: string) => [...document.querySelectorAll<T>(selector)];

/** a drawing's text, as it goes into a project, and how it is read */
interface Doc { text: string; source: string; layer: string | null; read?: { drawing: Drawing; choice: LayerChoice } }
/** Answers to notes: checks are in use, draft is on screen until it is saved. */
interface Answers { checks: Checks; draft: Checks }
/** One drawing with everything changed on it. A house can have one for each storey. */
interface Level extends Storey, Answers {
  /** null for the sample house */
  doc: Doc | null;
  /** what was put back from the last time this file was open */
  last: string[];
  /** changed openings, as they were read from the drawing */
  drawn: Map<Opening, Drawn>;
  /** changed roof faces, as they were read from the drawing */
  drawnFaces: Map<RoofFace, DrawnFace>;
  /** changes saved for this file that fit nothing on it */
  noPlace: SavedOpening[];
  noFace: SavedPitch[];
}
const newLevel = (name: string, house: House, doc: Doc | null = null): Level => ({
  name, house, doc, drawing: doc?.read?.drawing ?? null, by: [0, 0], floor: 0, checks: goodChecks(null), draft: goodChecks(null), last: [], drawn: new Map(), drawnFaces: new Map(), noPlace: [], noFace: [],
});

/** the drawings, lowest storey first */
let levels: Level[] = [];
/** the one the picked part is on */
let cur: Level;
/** the openings through more than one storey, and the notes about the storeys together */
let tall: Tall[] = [];
let jointNotes: Note[] = [];
let joint: Answers = { checks: goodChecks(null), draft: goodChecks(null) };
let joined: Joined | null = null;
/** the whole house as shown, with every storey in its place */
let house: House | null = null;
let selected: string | null = null;
const view = new HouseView($('viewport'));

const mm = (v: number) => `${Math.round(v).toLocaleString('en-AU')} mm`;
const capital = (s: string) => s[0].toUpperCase() + s.slice(1);

function rows(list: [string, string][]): HTMLElement[] {
  return list.flatMap(([name, value]) => {
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = name;
    dd.textContent = value;
    return [dt, dd];
  });
}

// ---- changing a door or window by hand
const KINDS: OpeningKind[] = ['window', 'door', 'doorway', 'gap'];
const LEAST_HEIGHT = 100;
type Drawn = Pick<Opening, 'kind' | 'sill' | 'head' | 'assumed' | 'from' | 'shift'>;
/** where changes are kept as they are made: a project keeps them only when it is saved */
let store: Store = localStorage;
const NOT_KEPT = 'This browser does not let the change be saved, so it is lost when the file is closed.';

const asDrawn = (o: Opening): Drawn => ({ kind: o.kind, sill: o.sill, head: o.head, assumed: o.assumed, from: o.from, shift: o.shift });
const openingsNow = (l: Level) => [...l.noPlace, ...[...l.drawn].map(([o, was]) => openingToSave(o, was))];
function keepOpenings(): boolean {
  setChanged(true);
  return levels.map((l) => saveOpenings(store, l.doc?.source ?? '', openingsNow(l))).every(Boolean);
}

/** Puts back the doors and windows changed the last time this file was open, and says so. */
function lastOpenings(l: Level, again: SavedOpening[] | null = null): string[] {
  const h = l.house;
  const found = matchOpenings(h, h.openings && l.doc ? again ?? loadOpenings(store, l.doc.source) : [], !!again);
  const { noPlace } = found;
  l.noPlace = noPlace;
  for (const { opening } of found.use) l.drawn.set(opening, asDrawn(opening));
  const short = putBack(h, found.use);
  const count = (n: number) => `${n} ${n === 1 ? 'opening' : 'openings'}`;
  return [
    ...(found.use.length && !again ? [`${count(found.use.length)} put back as you changed ${found.use.length === 1 ? 'it' : 'them'} last time: ${found.use.map((u) => u.opening.id).join(', ')}.`] : []),
    ...(short.length ? [`Could not be moved all the way to the place you gave: ${short.map((o) => o.id).join(', ')}. Please check.`] : []),
    ...(found.redrawn ? [`The drawing now gives another type or size on ${count(found.redrawn)} you had changed: the drawing is used.`] : []),
    ...(noPlace.length ? [`A change you made before to ${count(noPlace.length)} is not used: this drawing has no opening of that width there.`] : []),
  ];
}

/** An opening with its other parts, when it goes through more than one storey, lowest first. */
function wholeOf(o: Opening): { l: Level; o: Opening }[] {
  const chain = tall.find((t) => t.some((x) => x.opening === o));
  return chain ? chain.map((x) => ({ l: levels[x.storey], o: x.opening })) : [{ l: cur, o }];
}

/** Changes put back on only one part of an opening through more than one storey go to its other parts too. */
function inLine() {
  for (const chain of tall) {
    const parts = chain.map((x) => ({ l: levels[x.storey], o: x.opening }));
    const lead = parts.find((x) => x.l.drawn.has(x.o))?.o;
    if (!lead) continue;
    for (const { l, o } of parts) {
      if (!l.drawn.has(o)) l.drawn.set(o, asDrawn(o));
      Object.assign(o, { kind: lead.kind, from: 'Changed by you' });
    }
    // all of them go as far as the one that can go least
    const go = (shift: number) => parts.map(({ l, o }) => {
      moveOpening(l.house, o, shift * sameWay(lead, o));
      return o.shift * sameWay(lead, o);
    });
    const got = go(lead.shift);
    go(got.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a)));
  }
}

/** Shows the whole house again after a change to one of the storeys. */
function redraw() {
  joined = joinStoreys(levels, tall);
  house = joined.house;
  view.rebuild(house, joined.on);
  renderFound();
}

/** The way along the wall can be the other way on another storey. */
const sameWay = (a: Opening, b: Opening) => Math.sign(a.u[0] * b.u[0] + a.u[1] * b.u[1]) || 1;

/** How far an opening can go, with all of its parts. */
function reachOf(o: Opening): [number, number] {
  const ends = wholeOf(o).map((x) => {
    const way = sameWay(o, x.o);
    return reach(x.l.house, x.o).map((v) => o.shift + (v - x.o.shift) * way).sort((a, b) => a - b);
  });
  return [Math.max(...ends.map((e) => e[0])), Math.min(...ends.map((e) => e[1]))];
}

/** Puts new values on an opening and builds the wall round it again. The sill is of its lowest part and the head of its highest. */
function setOpening(o: Opening, to: Partial<Drawn>, message = '') {
  const parts = wholeOf(o);
  const { shift = o.shift, kind, sill, head, ...rest } = to;
  // all parts stay in line, so none goes further than the others can
  const [min, max] = reachOf(o);
  const by = Math.min(max, Math.max(min, shift)) - o.shift;
  parts.forEach(({ l, o: part }, i) => {
    if (!l.drawn.has(part)) l.drawn.set(part, asDrawn(part));
    Object.assign(part, { from: 'Changed by you', ...rest }, kind ? { kind } : {}, !i && sill !== undefined ? { sill } : {}, i === parts.length - 1 && head !== undefined ? { head } : {});
    // this also builds the wall under and over it again
    moveOpening(l.house, part, part.shift + by * sameWay(o, part));
  });
  const kept = keepOpenings() ? '' : NOT_KEPT;
  redraw();
  renderSelected([message, kept].filter(Boolean).join(' '));
}

/** The corner that distances are given from: 0 behind the opening, 1 ahead. It is picked when the opening is. */
let corner: 0 | 1 = 0;
function nearestCorner(o: Opening): 0 | 1 {
  const [a, b] = [0, 1].map((k) => toCorner(o, k) ?? Infinity);
  return a <= b ? 0 : 1;
}

function setPlace(o: Opening, k: 0 | 1, value: number) {
  if (Number.isNaN(value)) return renderSelected('Type a size in mm.');
  const from = o.sides[k].corner!;
  const wanted = k ? from - value : value - from;
  const [min, max] = reachOf(o);
  const ends = [min, max].map((v) => Math.round(k ? from - v : from + v)).sort((a, b) => a - b);
  const message = wanted < min - 0.5 || wanted > max + 0.5 ? `Between ${mm(ends[0])} and ${mm(ends[1])} fits here: the wall ends or another opening is in the way.` : '';
  setOpening(o, { shift: wanted, assumed: o.assumed }, message);
}

function setKind(o: Opening, kind: OpeningKind) {
  const top = cur.house.wallHeight;
  const parts = wholeOf(o);
  if (parts.length > 1) {
    const last = parts[parts.length - 1];
    return setOpening(o, { kind, sill: kind === 'window' ? o.sill : 0, ...(kind === 'gap' ? { head: last.l.house.wallHeight } : {}) });
  }
  const [sill, head] = { window: [WINDOW_SILL, WINDOW_HEAD], door: [0, DOOR_HEAD], doorway: [0, DOOR_HEAD], gap: [0, top] }[kind];
  // between a door and a doorway, or back again, the size stays
  const same = [o.kind, kind].every((k) => k === 'door' || k === 'doorway');
  setOpening(o, same ? { kind } : { kind, sill, head: Math.min(top, head), assumed: kind !== 'gap' });
}

/** A new height keeps the head; a new sill or head moves the window and keeps its height. */
function setSize(o: Opening, field: 'height' | 'sill' | 'head', value: number) {
  const top = cur.house.wallHeight;
  const now = o.head - o.sill;
  if (Number.isNaN(value)) return renderSelected('Type a size in mm.');
  const parts = wholeOf(o);
  if (parts.length > 1) {
    const most = field === 'sill' ? top - LEAST_HEIGHT : parts[parts.length - 1].l.house.wallHeight;
    const got = Math.min(most, Math.max(field === 'sill' ? 0 : LEAST_HEIGHT, value));
    return setOpening(o, { [field]: got, assumed: false }, got === value ? '' : `${mm(value)} does not fit here, so ${mm(got)} is used.`);
  }
  let [sill, head] = [o.sill, o.head];
  if (o.kind !== 'window') head = Math.min(top, Math.max(LEAST_HEIGHT, value));
  else if (field === 'height') {
    const height = Math.min(top, Math.max(LEAST_HEIGHT, value));
    sill = Math.max(0, o.head - height);
    head = sill + height;
  } else {
    sill = Math.min(top - now, Math.max(0, field === 'sill' ? value : value - now));
    head = sill + now;
  }
  const got = { height: head - sill, sill, head }[field];
  const message = got === value ? '' : `${mm(value)} does not fit. The wall is ${mm(top)} high, so ${mm(got)} is used.`;
  // changing only the height of a window leaves its head as much a guess as before
  setOpening(o, { sill, head, assumed: o.assumed && o.kind === 'window' && field === 'height' && head === o.head }, message);
}

function field(name: string, control: HTMLElement, unit = '') {
  const [dt, dd] = [document.createElement('dt'), document.createElement('dd')];
  const label = document.createElement('label');
  label.htmlFor = control.id;
  label.textContent = name;
  dt.append(label);
  dd.append(control, unit);
  return [dt, dd];
}

// ---- changing the pitch of the roof by hand
type DrawnFace = Pick<RoofFace, 'pitch' | 'from' | 'assumed'>;
/** a new pitch goes on every face of this roof at the same pitch, or on the one picked */
let wholeRoof = true;

const pitchesNow = (l: Level) => [...l.noFace, ...[...l.drawnFaces].map(([f, was]) => toSave(f, was.pitch))];
function keepPitches(): boolean {
  setChanged(true);
  return levels.map((l) => savePitches(store, l.doc?.source ?? '', pitchesNow(l))).every(Boolean);
}

function changePitch(l: Level, f: RoofFace, pitch: number) {
  if (!l.drawnFaces.has(f)) l.drawnFaces.set(f, { pitch: f.pitch, from: f.from, assumed: f.assumed });
  Object.assign(f, { pitch, from: 'Changed by you', assumed: false });
}

/** Puts back the pitches changed the last time this file was open, and says so. */
function lastPitches(l: Level, again: SavedPitch[] | null = null): string[] {
  const h = l.house;
  l.noFace = [];
  if (!h.roof?.joints || !l.doc) return [];
  const found = matchPitches(h.roof.faces, again ?? loadPitches(store, l.doc.source), !!again);
  const { noFace } = found;
  l.noFace = noFace;
  for (const { face, pitch } of found.use) changePitch(l, face, pitch);
  const count = (n: number) => `${n} roof ${n === 1 ? 'face' : 'faces'}`;
  const notes: string[] = [];
  if (found.use.length) {
    const gap = settle(h.roof, h.wallHeight);
    h.top = roofTop(h.roof);
    if (!again) notes.push(`${count(found.use.length)} put back to the pitch you gave last time.`);
    if (gap > OFF) notes.push(`With that pitch some roof faces do not meet along the line between them, by up to ${mm(gap)}.`);
  }
  if (found.redrawn) notes.push(`The drawing now gives another pitch on ${count(found.redrawn)} you had changed: the drawing is used.`);
  if (noFace.length) notes.push(`A pitch you changed before on ${count(noFace.length)} is not used: the roof on this drawing is different there.`);
  return notes;
}

/** The faces a change goes on. */
function facesWith(f: RoofFace): RoofFace[] {
  const { faces, part } = cur.house.roof!;
  return wholeRoof ? faces.filter((g, i) => g === f || (part[i] === part[faces.indexOf(f)] && Math.abs(g.pitch - f.pitch) < 0.05)) : [f];
}

/** Sets the heights of the roof again after a change, and draws it. */
function roofChanged(message = '') {
  const roof = cur.house.roof!;
  const gap = settle(roof, cur.house.wallHeight);
  cur.house.top = roofTop(roof);
  redraw();
  renderSection();
  const kept = keepPitches() ? '' : NOT_KEPT;
  renderSelected([message, kept, gap > OFF ? `Some roof faces no longer meet along the line between them, by up to ${mm(gap)}.` : ''].filter(Boolean).join(' '));
}

function setPitch(f: RoofFace, value: number) {
  if (Number.isNaN(value)) return renderSelected('Type a pitch in degrees.');
  const pitch = Math.min(MAX_PITCH, Math.max(0, value));
  for (const g of facesWith(f)) changePitch(cur, g, pitch);
  roofChanged(pitch === value ? '' : `The pitch can be 0 to ${MAX_PITCH} degrees, so ${pitch} is used.`);
}

/** The side of the house a direction points to. */
function sideOf([x, y]: P2): string {
  const names = [y < -0.38 ? 'front' : y > 0.38 ? 'back' : '', x < -0.38 ? 'left' : x > 0.38 ? 'right' : ''];
  return capital(names.filter(Boolean).join(' '));
}

function roofForm(f: RoofFace): HTMLElement[] {
  const facts = rows([
    ['Falls to', f.pitch ? `${sideOf(f.down)}${f.downAssumed ? ' (assumed)' : ''}` : 'Level'],
    ['Area on the slope', `${slopeArea(f).toFixed(1)} m\u00b2`],
    ['Pitch read from', f.from],
  ]);
  if (!cur.house.roof!.joints) return [...rows([['Pitch', `${f.pitch}\u00b0`]]), ...facts];
  const pitch = document.createElement('input');
  Object.assign(pitch, { id: 'roof-pitch', type: 'number', min: '0', max: String(MAX_PITCH), step: '0.5', value: String(f.pitch) });
  pitch.addEventListener('change', () => setTimeout(() => setPitch(f, pitch.valueAsNumber)));
  const which = document.createElement('select');
  which.id = 'roof-which';
  which.append(new Option('Whole roof', 'all', false, wholeRoof), new Option('This face', 'one', false, !wholeRoof));
  which.title = 'Whole roof: every face joined to this one that has the same pitch';
  which.addEventListener('change', () => (wholeRoof = which.value === 'all'));
  return [...field(`Pitch${f.assumed ? ' (assumed)' : ''}`, pitch, '\u00b0'), ...field('Change', which), ...facts];
}

function openingForm(o: Opening): HTMLElement[] {
  const guess = o.assumed ? ' (assumed)' : '';
  const kind = document.createElement('select');
  kind.id = 'opening-kind';
  kind.append(...KINDS.map((k) => new Option(k === 'gap' ? 'Open gap' : capital(k), k, false, k === o.kind)));
  kind.addEventListener('change', () => setKind(o, kind.value as OpeningKind));
  const number = (name: string, key: 'height' | 'sill' | 'head', value: number) => {
    const box = document.createElement('input');
    Object.assign(box, { id: `opening-${key}`, type: 'number', min: '0', max: String(cur.house.wallHeight), step: '10', value: String(Math.round(value)) });
    // after the Tab key has moved on to the next box, as this makes the boxes again
    box.addEventListener('change', () => setTimeout(() => setSize(o, key, box.valueAsNumber)));
    return field(name, box, 'mm');
  };
  const place = (k: 0 | 1, name: string) => {
    const far = toCorner(o, k);
    if (far === null) return [];
    const box = document.createElement('input');
    Object.assign(box, { id: `opening-corner-${k}`, type: 'number', min: '0', step: '10', value: String(Math.round(far)) });
    box.addEventListener('change', () => setTimeout(() => setPlace(o, k, box.valueAsNumber)));
    return field(name, box, 'mm');
  };
  const parts = wholeOf(o);
  if (parts.length > 1) {
    const top = parts[parts.length - 1];
    const total = joined!.house.openings!.find((x) => x.id === selected)!;
    return [
      ...field('Type', kind),
      ...rows([['Storeys', parts.map((x) => x.l.name).join(', ')], ['Width, from wall lines', mm(o.width)]]),
      ...place(corner, 'From nearest corner'), ...place(corner ? 0 : 1, 'From the other corner'),
      ...(o.kind === 'window' ? number(`Sill above ${cur.name} floor`, 'sill', o.sill) : []),
      ...(o.kind === 'gap' ? [] : number(`Head above ${top.l.name} floor${top.o.assumed ? ' (assumed)' : ''}`, 'head', top.o.head)),
      ...rows([['Height in all', mm(total.head - total.sill)], ['Read from', o.from]]),
    ];
  }
  return [
    ...field('Type', kind),
    ...rows([['Width, from wall lines', mm(o.width)]]),
    ...place(corner, 'From nearest corner'),
    ...place(corner ? 0 : 1, 'From the other corner'),
    ...(o.kind === 'gap' ? rows([['Height', 'Full wall']]) : number(`Height${o.kind === 'window' ? '' : guess}`, 'height', o.head - o.sill)),
    ...(o.kind === 'window' ? [...number(`Sill above floor${guess}`, 'sill', o.sill), ...number(`Head above floor${guess}`, 'head', o.head)] : []),
    ...rows([['Read from', o.from]]),
  ];
}

function slabForm(s: Slab): HTMLElement[] {
  const { above: { name, rl: zero }, step } = s;
  const top = step?.startsWith('house') ? s.floor : s.level;
  /** a box, or only the number for the made-up house, which has no drawing to read again */
  const box = (label: string, id: string, now: string, unit: string, set: Partial<HTMLInputElement>, change: (v: number | undefined) => void) => {
    if (!cur.doc?.read) return rows([[label, now ? `${now} ${unit}` : '-']]);
    const input = document.createElement('input');
    Object.assign(input, { id, type: 'number', value: now, ...set });
    // emptied, it goes back to the drawing
    input.addEventListener('change', () => setTimeout(() => change(Number.isNaN(input.valueAsNumber) ? undefined : Math.min(Number(input.max), Math.max(Number(input.min), input.valueAsNumber)))));
    return field(label, input, unit);
  };
  const limit = step?.startsWith('house') ? 5000 : 2000;
  const made = document.createElement('select');
  made.id = 'slab-material';
  made.append(new Option('Concrete', 'concrete', false, !s.timber), new Option('Timber', 'timber', false, s.timber));
  made.addEventListener('change', () => setTimeout(() => changeSlab('timber', s.place, made.value === 'timber' || undefined)));
  return [
    ...rows([['Type', s.kind === 'house' ? 'House slab' : 'Outdoor slab'], ['Area', m2(slabArea([s]))]]),
    ...(cur.doc?.read ? field('Material', made) : []),
    ...box(`Thickness${s.thicknessAssumed ? ' (assumed)' : ''}`, 'slab-thickness', String(s.thickness), 'mm', { min: '50', max: '1000', step: '10' }, (v) => changeSlab('thick', s.place, v)),
    ...(step ? box(`Top, below ${name}`, 'slab-top', String(-top || 0), 'mm', { min: String(-limit), max: String(limit), step: '5' }, (v) => changeSlab('steps', step, v)) : rows([['Top', 'At the floor']])),
    // the level and the top go together, so one is changed with the other
    ...(step && zero === null ? [] : box('Level, RL', 'slab-rl', s.rl === null ? '' : s.rl.toFixed(3), 'm', step ? { min: String(zero! - limit / 1000), max: String(zero! + limit / 1000), step: '0.005' } : { min: '-500', max: '9000', step: '0.005' },
      (v) => (step ? changeSlab('steps', step, v === undefined ? v : Math.round((zero! - v) * 1000)) : changeSlab('rls', s.place, v)))),
    ...rows([
      ...(s.rebate ? [['Rebate', `${Math.round(s.rebate.width)} wide x ${s.rebate.depth} deep${s.rebate.assumed ? ' (assumed)' : ''}`] as [string, string]] : []),
      ['Top from', s.levelFrom], ['Edge from', s.from],
    ]),
  ];
}

/** Something changed by hand on a slab; undefined goes back to how it was read. It is kept with the answers to the notes, so both show the same. */
function changeSlab<K extends 'thick' | 'steps' | 'rls' | 'timber'>(key: K, place: string, v: (K extends 'timber' ? boolean : number) | undefined) {
  const put = (given: Given) => {
    const { [place]: _, ...others }: Record<string, unknown> = given[key] ?? {};
    Object.assign(given, { [key]: v === undefined ? others : { ...others, [place]: v } });
  };
  const next = structuredClone(cur.checks.given);
  put(next);
  if (!readAgain(levels.map((l) => (l === cur ? next : l.checks.given)))) return;
  // answers not saved yet stay as they are
  put(cur.draft.given);
  setChanged(true);
  renderNotes();
  if (!keepChecks()) notice('The change is used but not kept', NOT_KEPT, 'problem');
}

function renderSelected(message = '') {
  // the boxes are made again after a change, so the one in use gets the keyboard back
  const active = $('selected').contains(document.activeElement) ? document.activeElement!.id : '';
  drawSelected(message);
  if (active) document.getElementById(active)?.focus();
}

function drawSelected(message: string) {
  const title = document.createElement('h2');
  // the part itself, on the storey it was read for; what is shown is a copy in its place
  const own = selected && house ? partOf(selected) : null;
  if (own) cur = own.level;
  const h = own && cur.house;
  const wall = h?.walls.find((w) => w.id === own!.id);
  const opening = h?.openings?.find((o) => o.id === own!.id);
  const face = h?.roof?.faces.find((f) => f.id === own!.id);
  const parapet = house && parapets(house).find((p) => p.id === selected);
  const slab = h?.slabs.find((s) => s.id === own!.id);
  const was = opening && cur.drawn.get(opening);
  const called = was && was.kind !== opening.kind ? `${selected}, now ${opening.kind === 'gap' ? 'an open gap' : `a ${opening.kind}`}` : selected;
  title.textContent = selected ? `Selected: ${called}` : 'Selected';
  const body = document.createElement(selected ? 'dl' : 'p');
  const layersOf = (w: Wall) => w.layers.map((l) => `${capital(l.material)} ${Math.round(l.thickness)}`).join(', ');
  if (wall) {
    body.append(...rows([
      ['Type', wall.kind],
      ['Length', mm(wall.length)],
      ['Thickness', mm(wall.thickness)],
      ['Height', mm(wall.top)],
      ...(wall.layers.length > 1 ? [['Layers, outside in', layersOf(wall)] as [string, string]] : []),
      ...(wall.from ? [['Type read from', wall.from === 'hatch' ? 'Brick hatch' : 'Thickness'] as [string, string]] : []),
    ]));
  } else if (parapet) {
    body.append(...rows([
      ['Type', 'Parapet wall'],
      ['Length', mm(parapet.length)],
      ['Thickness', mm(parapet.wall.thickness)],
      ['Height above the wall', mm(parapet.height)],
      ['Layers, outside in', layersOf(parapet.wall)],
    ]));
  } else if (opening) {
    body.append(...openingForm(opening));
  } else if (face) {
    body.append(...roofForm(face));
  } else if (slab) {
    body.append(...slabForm(slab));
  } else {
    body.className = 'note';
    body.textContent = house ? `Click a wall${house.openings ? ', door, window' : ''}${house.roof ? ', the roof' : ''}${house.slabs.length ? ' or a slab' : ''} to see its properties.` : 'Nothing to select yet.';
  }
  $('selected').replaceChildren(title, body);
  const far = opening ? toCorner(opening, corner) : null;
  if (opening && far !== null) {
    const { u, shift } = opening;
    const [x, y] = opening.sides[corner].face;
    const start = startOf(levels);
    const at = (by: number): [number, number] => [x + u[0] * by + cur.by[0] - start[0], y + u[1] * by + cur.by[1] - start[1]];
    view.measure([at(shift), at(shift + (corner ? far : -far))], cur.floor + (h!.walls.find((w) => w.id === opening.wall)?.floor ?? 0));
  } else if (face?.pitch) view.fall(house!.roof!.faces.find((f) => f.id === selected)!, house!.roof!.thickness);
  else view.measure(null);
  if (!opening && !face) return;
  if (message) {
    const p = document.createElement('p');
    p.className = 'note problem';
    p.textContent = message;
    $('selected').append(p);
  }
  const before = opening && cur.drawn.get(opening);
  const changed = face ? facesWith(face).filter((f) => cur.drawnFaces.has(f)) : [];
  if (!before && !changed.length) return;
  const undo = document.createElement('button');
  undo.className = 'open';
  undo.textContent = 'Back to the drawing';
  undo.addEventListener('click', () => {
    for (const f of changed) {
      Object.assign(f, cur.drawnFaces.get(f));
      cur.drawnFaces.delete(f);
    }
    if (!opening || !before) return roofChanged();
    const parts = wholeOf(opening);
    if (parts.length < 2) setOpening(opening, before);
    else for (const { l, o } of parts) {
      const { shift, ...rest } = l.drawn.get(o) ?? asDrawn(o);
      Object.assign(o, rest);
      moveOpening(l.house, o, shift);
    }
    const back = Math.abs(opening.shift - before.shift) < 0.5;
    if (back) for (const { l, o } of parts) l.drawn.delete(o);
    keepOpenings();
    if (parts.length > 1) redraw();
    corner = nearestCorner(opening);
    drawSelected(back ? '' : 'Another opening is in its old place. Move that one first.');
  });
  $('selected').append(undo);
}

/** The name is changed in the project properties; the bar at the top only shows it. */
const nameBox = $<HTMLInputElement>('project-name');
function setName(name: string) {
  nameBox.value = name;
  nameBox.title = name;
  nameBox.disabled = !house;
  $('name').textContent = name;
  $('name').title = name;
  document.title = `${name} - Wall and Roof`;
}
nameBox.addEventListener('change', () => {
  setName(nameBox.value.trim() || 'Untitled house');
  setChanged(true);
});
nameBox.addEventListener('keydown', (e) => { if (e.key === 'Enter') nameBox.blur(); });

function pitches(faces: RoofFace[]): string {
  const all = [...new Set(faces.map((f) => f.pitch))].sort((a, b) => b - a);
  const shown = all.length > 3 ? `${all.at(-1)}\u00b0 to ${all[0]}\u00b0` : all.map((p) => `${p}\u00b0`).join(', ');
  return shown + (faces.some((f) => f.assumed) ? ' (assumed)' : '');
}

const m2 = (v: number) => `${v.toFixed(1)} m\u00b2`;
const slabArea = (list: Slab[]) => list.reduce((sum, { outline: p }) => sum + Math.abs(p.reduce((s, [x, y], i) => s + x * p[(i + 1) % p.length][1] - p[(i + 1) % p.length][0] * y, 0)) / 2e6, 0);

function renderFound() {
  const h = house;
  $('storey-tools').hidden = levels.length < 2 || !h;
  $('line-up').replaceChildren(...levels.slice(1).map((l, i) => {
    const b = document.createElement('button');
    b.className = 'open';
    b.textContent = `Line up ${l.name} with ${levels[i].name}`;
    b.addEventListener('click', () => lineUpByHand(i + 1));
    return b;
  }));
  const closed = h ? parapets(h).length : 0;
  $('found').replaceChildren(...rows([
    ['Walls', h ? String(h.walls.filter((w) => w.leaves.length).length) : '-'],
    ...(h?.openings ? ([['Windows', 'window'], ['Doors', 'door'], ['Doorways', 'doorway'], ['Open gaps', 'gap']] as const).map(([name, kind]): [string, string] => [name, String(h.openings!.filter((o) => o.kind === kind).length)]) : []),
    ...(closed ? [['Parapet walls', String(closed)] as [string, string]] : []),
    ...(levels.length > 1 && h ? levels.flatMap((l): [string, string][] => [
      [`${l.name} floor level`, l.floor > 0 ? `+${mm(l.floor)}` : mm(l.floor)], [`${l.name} wall height`, mm(l.house.wallHeight) + (l.house.heightAssumed ? ' (assumed)' : '')],
    ]) : [['Wall height', h ? mm(h.wallHeight) + (h.heightAssumed ? ' (assumed)' : '') : '-']] as [string, string][]),
    ['Overall size', h ? `${Math.round(h.length).toLocaleString('en-AU')} x ${mm(h.width)}` : '-'],
    ...(h?.roof ? [['Roof faces', String(h.roof.faces.length)], ['Roof pitch', pitches(h.roof.faces)], ['Top of roof', mm(h.top)]] as [string, string][] : []),
    ...([['House slab', 'house'], ['Outdoor slab', 'outdoor']] as const).flatMap(([name, kind]): [string, string][] => {
      const list = h?.slabs.filter((s) => s.kind === kind) ?? [];
      return list.length ? [[name, m2(slabArea(list))]] : [];
    }),
  ]));
}

// ---- warning notes: what the app had to guess or could not read, for the user to answer
const UNITS: [string, number][] = [['Millimetres', 1], ['Centimetres', 10], ['Metres', 1000], ['Inches', 25.4], ['Feet', 304.8]];

/** Reads one of the drawings. Only the lowest storey is on the ground, with a rebate in its slab. */
function read(doc: Doc, given: Given, lowest: boolean): House | null {
  const { drawing, choice } = doc.read!;
  const h = readWalls(drawing, choice, lowest ? given : { ...given, rebateDepth: 0 });
  if (h && !lowest) h.notes = h.notes.filter((n) => n.ask?.key !== 'rebateDepth');
  return h;
}

/** Puts the storeys over each other. The parts of openings through two storeys are set here, before any change by hand. */
function stackLevels() {
  ({ tall, notes: jointNotes } = stack(levels, joint.checks.given));
}

/** Reads the drawings again with what the user has filled in, and puts the changes made by hand back on. */
function readAgain(givens: Given[], together = joint.checks.given): boolean {
  if (!levels.every((l) => l.doc?.read)) return false;
  const houses = levels.map((l, i) => read(l.doc!, givens[i], !i));
  if (!houses.every((h) => h !== null)) return false;
  const kept = levels.map((l) => ({ openings: openingsNow(l), pitches: pitchesNow(l) }));
  levels.forEach((l, i) => {
    l.house = houses[i];
    l.checks.given = givens[i];
    l.drawn.clear();
    l.drawnFaces.clear();
  });
  joint.checks.given = together;
  stackLevels();
  levels.forEach((l, i) => (l.last = [...lastOpenings(l, kept[i].openings), ...lastPitches(l, kept[i].pitches)]));
  inLine();
  keepOpenings();
  keepPitches();
  redraw();
  const h = house!;
  if (![...h.walls.filter((w) => w.leaves.length), ...(h.openings ?? []), ...(h.roof?.faces ?? []), ...parapets(h), ...h.slabs].some((x) => x.id === selected)) selected = null;
  view.select(selected);
  showStorey();
  renderSection();
  renderSelected();
  return true;
}

/** the name the notes about all storeys together are kept under */
const jointName = () => levels.map((l) => l.doc?.source).join(' + ');
const keepChecks = () => [...levels.map((l) => saveChecks(store, l.doc?.source ?? '', l.checks)), ...(levels.length > 1 ? [saveChecks(store, jointName(), joint.checks)] : [])].every(Boolean);

/** the storey a part of the whole house was read for, and its name there; the lowest one for an opening through two */
function partOf(id: string): { level: Level; id: string } {
  const chain = joined?.tall.get(id);
  if (chain) return { level: levels[chain[0].storey], id: chain[0].opening.id };
  const level = levels[joined?.on.get(id)?.[0] ?? 0];
  return { level, id: levels.length > 1 ? id.replace(` (${level.name})`, '') : id };
}

/** answers on screen that are not saved yet */
let unsaved = false;
/** the note whose parts are lit up */
let lit: string | null = null;

/** A note with the answers it belongs to, and the storey it is about. */
type Told = Note & { of: Answers; tag: string };
/** All notes: about the storeys together first, then those of each drawing. */
function allNotes(): Told[] {
  if (!house) return [];
  if (levels.length < 2) return levels.flatMap((l) => l.house.notes.map((n) => ({ ...n, of: l, tag: '' })));
  const whole = new Map<string, string>([...(joined?.tall ?? [])].flatMap(([id, chain]) => chain.map((t) => [`${t.opening.id} (${levels[t.storey].name})`, id] as const)));
  const shown = (ids: string[] = []) => [...new Set(ids.map((id) => whole.get(id) ?? id))];
  return [
    ...jointNotes.map((n) => ({ ...n, on: shown(n.on), of: joint, tag: '' })),
    ...levels.flatMap((l) => l.house.notes.map((n) => ({ ...n, on: shown(n.on?.map((id) => `${id} (${l.name})`)), of: l, tag: l.name }))),
  ];
}
const lastNotes = () => levels.flatMap((l) => l.last.map((text) => (levels.length > 1 ? `${l.name}: ${text}` : text)));
const litKey = (n: Told) => `${n.tag} ${noteKey(n)}`;

const noteKey = ({ text, ask }: Note) => (!ask ? text : 'place' in ask ? `${ask.key} ${ask.place}` : ask.key);

/** the ones answered with a yes or no that changes the model */
type YesNo = Extract<Ask, { key: 'pieces' | 'doors' | 'widths' | 'frames' | 'tall' }>;
type Value = Exclude<Ask, YesNo>;
const isYesNo = (ask: Ask): ask is YesNo => ['pieces', 'doors', 'widths', 'frames', 'tall'].includes(ask.key);

const valueOf = (ask: Value, { draft }: Answers) => ('place' in ask ? draft.given[ask.key]?.[ask.place] : draft.given[ask.key]);
function setValue(ask: Value, { draft }: Answers, v: number | undefined) {
  if (!('place' in ask)) {
    if (v === undefined) delete draft.given[ask.key];
    else draft.given[ask.key] = v;
    return;
  }
  const { [ask.place]: _, ...others } = draft.given[ask.key] ?? {};
  draft.given[ask.key] = v === undefined ? others : { ...others, [ask.place]: v };
}

/** these can be filled in without a No first */
const isOpenBox = (ask: Value) => ask.key === 'slabThickness' || ask.key === 'rebateDepth';

/** null until the user has answered */
function answerTo(note: Told): boolean | null {
  const { ask, of: { draft } } = note;
  if (ask && isYesNo(ask)) return draft.given[ask.key]?.[ask.place] ?? null;
  if (ask && valueOf(ask, note.of) !== undefined) return false;
  return draft.answers[noteKey(note)] ?? null;
}

/** Nothing is left to do: it is right, or the right number or answer is given. */
const settled = (note: Told) => answerTo(note) === true || (answerTo(note) === false && !!note.ask && (isYesNo(note.ask) || valueOf(note.ask, note.of) !== undefined));

function answer(note: Told, value: boolean | null) {
  const { ask, of: { draft } } = note;
  if (ask && isYesNo(ask)) {
    const places = { ...draft.given[ask.key] };
    if (value === null) delete places[ask.place];
    else places[ask.place] = value;
    draft.given[ask.key] = places;
  } else {
    if (ask) setValue(ask, note.of, undefined);
    if (value === null) delete draft.answers[noteKey(note)];
    else draft.answers[noteKey(note)] = value;
  }
  unsaved = true;
  const active = document.activeElement?.id;
  renderNotes();
  // after No the number is next
  const box = value === false && document.getElementById(`${active?.replace(/-no$/, '')}-value`);
  if (box || active) (box || document.getElementById(active!))?.focus();
}

/** Lights up what a note is about, in the model and on the plan. */
function light(note: Told | null) {
  const key = note && litKey(note);
  if (key === lit) return;
  lit = key;
  if (note && selected) {
    selected = null;
    view.select(null);
    renderSelected();
  }
  // a storey that is not shown is shown now
  const on = new Set((note?.on ?? []).flatMap((id) => joined?.on.get(id) ?? []));
  if (on.size && storey[tab] !== null && !on.has(storey[tab]!)) {
    storey[tab] = [...on][0];
    showStorey();
  }
  view.light(note?.on ?? []);
  renderAnswers();
}

/** Keeps the answers, and builds the model and the plan again with them. */
function saveNotes(): boolean {
  if (!unsaved) return true;
  // a new thickness for all slabs is also for those changed one by one
  for (const { draft, checks } of levels) if (draft.given.slabThickness !== checks.given.slabThickness) delete draft.given.thick;
  const all: Answers[] = [...levels, joint];
  const next = all.map((a) => goodChecks(a.draft));
  const rebuild = all.some((a, i) => JSON.stringify(next[i].given) !== JSON.stringify(goodChecks(a.checks).given));
  if (rebuild && !readAgain(levels.map((_, i) => next[i].given), next[levels.length].given)) {
    notice('That does not work for this drawing', 'No walls can be read with these answers, so nothing is changed.', 'problem');
    return false;
  }
  all.forEach((a, i) => Object.assign(a, { checks: next[i], draft: structuredClone(next[i]) }));
  unsaved = false;
  light(null);
  setChanged(true);
  renderNotes();
  if (keepChecks()) notice('Warning notes saved', rebuild ? 'The 3D model and the floor plan are updated.' : 'Nothing in the model had to change.');
  else notice('The answers are used but not kept', NOT_KEPT, 'problem');
  return true;
}

function tickBox(id: string, name: string, on: boolean, change: (on: boolean) => void) {
  const [label, box] = [document.createElement('label'), document.createElement('input')];
  Object.assign(box, { id, type: 'checkbox', checked: on });
  box.addEventListener('change', () => change(box.checked));
  label.append(box, name);
  return label;
}

/** The box for the right number, or the list of units, shown after No. */
function valueBox(id: string, note: Told, ask: Value): HTMLElement {
  const label = document.createElement('label');
  const { key } = ask;
  const take = (v: number | undefined) => {
    // the number the app assumes is a Yes; emptied, it is still a No
    const same = isOpenBox(ask) && v === ask.value;
    setValue(ask, note.of, same ? undefined : v);
    note.of.draft.answers[noteKey(note)] = same;
    for (const [end, on] of [['yes', same], ['no', !same]] as const) $<HTMLInputElement>(id.replace(/value$/, end)).checked = on;
    unsaved = true;
    renderAnswers();
  };
  const now = valueOf(ask, note.of);
  if (ask.key === 'unit') {
    const pick = document.createElement('select');
    pick.id = id;
    pick.append(new Option('Choose', ''), ...UNITS.filter(([, mm]) => mm !== ask.value).map(([name, mm]) => new Option(name, String(mm), false, mm === now)));
    pick.addEventListener('change', () => take(pick.value ? Number(pick.value) : undefined));
    label.append('Drawing unit', pick);
    return label;
  }
  const { min, max } = ask;
  const box = document.createElement('input');
  Object.assign(box, { id, type: 'number', min: String(min), max: String(max), step: key === 'pitch' ? '0.5' : '10', value: String(now ?? (isOpenBox(ask) && answerTo(note) !== false ? ask.value : '')), placeholder: String(ask.value) });
  const read = () => (Number.isNaN(box.valueAsNumber) ? undefined : Math.min(max, Math.max(min, box.valueAsNumber)));
  box.addEventListener('input', () => take(read()));
  box.addEventListener('change', () => (box.value = String(read() ?? '')));
  label.append(ask.name, box, key === 'pitch' ? '\u00b0' : 'mm');
  return label;
}

function noteRow(note: Told, i: number): HTMLElement {
  const { text, ask, fix, on = [] } = note;
  const now = answerTo(note);
  const li = document.createElement('li');
  const row = document.createElement('div');
  row.className = 'answer';
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', text);
  row.append(tickBox(`note-${i}-yes`, 'Yes', now === true, (yes) => answer(note, yes ? true : null)), tickBox(`note-${i}-no`, 'No', now === false, (no) => answer(note, no ? false : null)));
  if (ask && !isYesNo(ask) && (now === false || isOpenBox(ask))) row.append(valueBox(`note-${i}-value`, note, ask));
  li.append(note.tag ? `${note.tag}: ${text}` : text, row);
  const isDoor = ask?.key === 'doors' && now === true;
  if ((now === false && !ask) || isDoor) {
    const p = document.createElement('p');
    p.className = isDoor ? 'fix good' : 'fix';
    // doors, windows and roof faces can be changed here
    const parts = fix ? [] : on.filter((id) => !id.startsWith('Wall '));
    p.textContent = isDoor ? 'Pick it to change its type, size or place:' : fix ?? (parts.length ? 'Pick one to change it, then tick Yes:' : 'Correct this on the drawing, then open it again.');
    li.append(p);
    if (parts.length) {
      const list = document.createElement('div');
      list.className = 'parts';
      list.append(...parts.map((id) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = id;
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          view.onSelect(id);
          $('selected').scrollIntoView({ block: 'nearest' });
        });
        return b;
      }));
      li.append(list);
    }
  }
  li.addEventListener('focusin', () => light(note));
  li.addEventListener('click', () => light(note));
  return li;
}

function renderNotes() {
  const [told, last] = [allNotes(), lastNotes()];
  const none = !told.length && !last.length;
  $('warnings-open').hidden = none;
  if (none) showNotes(false);
  $('notes').replaceChildren(...last.map((text) => {
    const li = document.createElement('li');
    li.textContent = text;
    return li;
  }), ...told.map(noteRow));
  renderAnswers();
}

/** The colours, the count and the Save button. */
function renderAnswers() {
  const notes = allNotes();
  const rows = [...$('notes').children].slice(lastNotes().length);
  notes.forEach((n, i) => {
    if (rows[i]) rows[i].className = [settled(n) ? 'yes' : answerTo(n) === false ? 'no' : '', litKey(n) === lit ? 'lit' : ''].join(' ').trim();
  });
  const left = notes.filter((n) => !settled(n)).length;
  $('warning-count').textContent = left ? `${left} to check` : 'All checked';
  $('warning-count').className = left ? '' : 'all';
  $<HTMLButtonElement>('notes-save').disabled = !unsaved;
  $('notes-state').textContent = unsaved ? 'Not saved yet' : left ? `${left} to check` : 'All checked';
}

$('notes-save').addEventListener('click', () => saveNotes());
/** The list opens over the view, right above its button, so the model can be seen beside it. */
function showNotes(on: boolean) {
  $('warnings').hidden = !on;
  $('warnings-open').setAttribute('aria-expanded', String(on));
  if (!on) light(null);
}
function closeNotes() {
  showNotes(false);
  $('warnings-open').focus();
}
$('warnings-open').addEventListener('click', () => showNotes(!!$('warnings').hidden));
$('warnings-close').addEventListener('click', closeNotes);
$('warnings').addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  e.stopPropagation();
  closeNotes();
});

/** Shows the house made of the levels, or the start screen with a message when there are none. */
function show(name: string, source: string, title = '', text = '') {
  joined = levels.length ? joinStoreys(levels, tall) : null;
  house = joined?.house ?? null;
  if (levels.length) cur = levels[0];
  selected = null;
  wholeRoof = true;
  distances = {};
  asking = null;
  setName(name);
  view.setHouse(house, joined?.on);
  stopPlacing();
  storey = { '3d': null, plan: levels.length > 1 ? Math.max(0, levels.findIndex((l) => l.floor === 0)) : null };
  showStorey();
  shown = source;
  setChanged(false);
  notice('');
  for (const id of ['save', 'save-as']) $<HTMLButtonElement>(id).disabled = !hasDrawing();
  all<HTMLButtonElement>('[id^=export-]').forEach((b) => (b.disabled = !house));
  $('empty').hidden = !!house;
  $('empty-title').textContent = title;
  $('empty-text').textContent = text;
  $('layer-form').hidden = true;
  renderFound();
  showNotes(false);
  for (const a of [...levels, joint]) a.draft = structuredClone(a.checks);
  unsaved = false;
  lit = null;
  renderNotes();
  renderSelected();
  renderSection();
}

// ---- storeys: which one is shown, and lining them up by hand
/** the storey shown in the model and on the plan; null for all */
let storey: Record<Tab, number | null> = { '3d': null, plan: null };
function showStorey() {
  const pick = $<HTMLSelectElement>('storey');
  const many = levels.length > 1;
  $('storey-label').hidden = !many;
  if (many) {
    // a plan is of one storey
    pick.replaceChildren(...(tab === '3d' ? [new Option('All', '')] : []), ...levels.map((l, i) => new Option(l.name, String(i))).reverse());
    pick.value = storey[tab] === null ? '' : String(storey[tab]);
  }
  view.showStoreys(many && storey[tab] !== null ? [storey[tab]!] : null);
}
$('storey').addEventListener('change', () => {
  const { value } = $<HTMLSelectElement>('storey');
  storey[tab] = value ? Number(value) : null;
  stopPlacing();
  showStorey();
});

let placing = false;
function stopPlacing() {
  if (!placing) return;
  placing = false;
  view.takePlace(null);
  notice('');
  showStorey();
}
/** Takes a corner of the upper storey and the same corner on the lower one, and puts the first over the second. */
function lineUpByHand(high: number) {
  const [a, b] = [levels[high - 1], levels[high]];
  $('project').hidePopover();
  if (!saveNotes()) return;
  view.onSelect(null);
  if (tab !== 'plan') setTab('plan');
  placing = true;
  const start = startOf(levels);
  let first: P2 | null = null;
  const ask = (more = '') => {
    view.showStoreys([first ? high - 1 : high]);
    notice(`Line up ${b.name} with ${a.name}`, `${more}${first ? `Now click the same corner on ${a.name}.` : `Click a corner of the house on ${b.name}.`} Esc stops.`, 'busy');
  };
  ask();
  view.takePlace((p) => {
    const at = cornerNear(first ? a : b, start, p, 800);
    if (!at) return ask('There is no corner there. ');
    if (!first) {
      first = at;
      return ask();
    }
    const by = [0, 1].map((k) => Math.round(b.by[k] - a.by[k] + at[k] - first![k]));
    const pair = `${a.name}-${b.name}`;
    const given: Given = { ...joint.checks.given, moves: { ...joint.checks.given.moves, [`${pair} x`]: by[0], [`${pair} y`]: by[1] } };
    storey.plan = high;
    stopPlacing();
    if (!readAgain(levels.map((l) => l.checks.given), given)) return;
    joint.draft = structuredClone(joint.checks);
    setChanged(true);
    keepChecks();
    renderNotes();
    notice(`${b.name} is lined up with ${a.name}`, 'Check it in the 3D model.');
  });
}
addEventListener('keydown', (e) => { if (e.key === 'Escape') stopPlacing(); });

$('change-storeys').addEventListener('click', () => {
  $('project').hidePopover();
  if (!saveNotes()) return;
  askAbout(levels.map((l) => ({ ...l.doc!, drawing: l.drawing!, storey: l.name })), nameBox.value, shown, 'Pick the storey each drawing is of.', true);
});

// ---- section
const section: Section = { plane: 'horizontal', distance: 1200, swap: false };
/** The distance last used on each plane; upright cuts start in the middle of the house. */
let distances: Partial<Record<SectionPlane, number>> = {};
const SECTION_LABEL: Record<SectionPlane, string> = { horizontal: 'Height above floor', front: 'Distance from front', left: 'Distance from left side' };

/** the lowest floor, for a level cut through a basement */
const lowest = () => Math.min(0, ...levels.map((l) => l.floor));
/** The largest distance (mm) a cut can be at. */
const furthest = (h: House, plane: SectionPlane) => ({ horizontal: Math.floor(h.top), front: Math.floor(h.width), left: Math.floor(h.length) })[plane];

function renderSection() {
  const tick = $<HTMLInputElement>('section');
  tick.disabled = !house || tab !== '3d';
  const on = tick.checked && !!house;
  $('section-row').hidden = !on || tab !== '3d';
  if (!house) return view.setSection(null);
  const most = furthest(house, section.plane);
  const start = section.plane === 'horizontal' ? 1200 : most / 2;
  const least = section.plane === 'horizontal' ? lowest() : 0;
  section.distance = Math.min(most, Math.max(least, distances[section.plane] ?? start));
  const box = $<HTMLInputElement>('section-distance');
  box.max = String(most);
  box.min = String(least);
  box.title = `${least} to ${most}`;
  if (document.activeElement !== box) box.value = String(section.distance);
  $('section-label').textContent = SECTION_LABEL[section.plane];
  $('section-swap').setAttribute('aria-pressed', String(section.swap));
  view.setSection(on ? section : null);
}

let tab: Tab = '3d';
function setTab(next: Tab) {
  tab = next;
  all<HTMLButtonElement>('[data-tab]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tab === tab)));
  $('hint').textContent = tab === '3d' ? 'Click or drag the cube, or right drag, to turn. Wheel drag to move, wheel to zoom' : 'Wheel drag or right drag to move, wheel to zoom';
  all<HTMLInputElement>('[data-only]').forEach((c) => {
    c.disabled = tab !== '3d';
    c.parentElement!.title = c.disabled ? 'For the 3D model only' : '';
  });
  stopPlacing();
  view.setTab(tab);
  showStorey();
  renderSection();
}

// ---- files
const hasDrawing = () => levels.length > 0 && levels.every((l) => l.doc);
/** the project file that is open; its handle is null when the browser cannot write to it */
let project: { handle: FileHandle | null } | null = null;
/** the file name shown at the top */
let shown = '';
let changed = false;

/** Notes whether the project has changes that are not in its file yet. */
function setChanged(on: boolean) {
  changed = on;
  $('source').textContent = shown + (project && changed ? ' (changes not saved)' : '');
}

let noticeTimer = 0;
/** Tells how saving or exporting went, over the drawing area. Good news goes away by itself; a problem stays. */
function notice(title: string, text = '', how: 'busy' | 'done' | 'problem' = 'done') {
  clearTimeout(noticeTimer);
  const box = $('notice');
  box.className = `notice ${how}`;
  if (!title) return box.replaceChildren();
  const [words, head, close] = [document.createElement('div'), document.createElement('b'), document.createElement('button')];
  head.textContent = title;
  words.append(head, text);
  close.textContent = '\u00d7';
  close.setAttribute('aria-label', 'Close this message');
  close.addEventListener('click', () => notice(''));
  box.replaceChildren(words, ...(how === 'busy' ? [] : [close]));
  if (how === 'done') noticeTimer = window.setTimeout(() => notice(''), 10_000);
}

/** A number still being typed counts too: leaving its box takes it in. */
async function finishTyping() {
  if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
  await new Promise((done) => setTimeout(done, 20));
}

/** Runs something from the File menu, one at a time, and tells of anything that goes wrong. */
let busy = false;
async function fileJob(name: string, job: () => Promise<void>) {
  if (busy) return;
  busy = true;
  try {
    await job();
  } catch (e) {
    console.error(e);
    notice(`${name} did not work`, 'The file may be open in another program, or the folder may not allow it.', 'problem');
  } finally {
    busy = false;
  }
}

const file = $<HTMLInputElement>('file');
const open = () => fileJob('Open', async () => {
  if (!canPick()) return file.click();
  const handles = await pickOpen('Drawings or a project', '.dxf', '.dwg', ...PROJECT_ENDINGS);
  if (handles.length) await openPicked(await Promise.all(handles.map((h) => h.getFile())), handles[0]);
});

/** Each storey in its place, for the files that are exported. */
function storeysPlaced() {
  if (levels.length < 2) return [{ name: null, house: house!, floor: 0, plan: 'Floor plan' }];
  const start = startOf(levels);
  return levels.map((l) => ({ name: l.name, house: placed(l, 0, start, ''), floor: l.floor, plan: `${STOREYS[rank(l.name)].full} plan` }));
}
const sources = () => levels.map((l) => l.doc?.source ?? shown).join(', ');

const save = (as: boolean) => fileJob('Save', async () => {
  if (!house || !hasDrawing()) return;
  await finishTyping();
  if (!saveNotes()) return;
  const wanted = fileName(nameBox.value, PROJECT_FILE);
  let handle = as ? null : (project?.handle ?? null);
  if (!handle && canPick()) {
    handle = await pickSave('Wall and Roof project', wanted);
    if (!handle) return;
  }
  let grey: object | null = null;
  try {
    grey = toResid(storeysPlaced(), sources()).model;
  } catch (e) {
    // our own part is still worth saving
    console.error(e);
  }
  const text = writeProject({
    name: nameBox.value, joint: joint.checks,
    drawings: levels.map((l) => ({ storey: l.name, source: l.doc!.source, drawing: l.doc!.text, layer: l.doc!.layer, openings: openingsNow(l), pitches: pitchesNow(l), checks: l.checks })),
  }, grey);
  if (handle) await write(handle, text);
  else download(wanted, text);
  project = { handle };
  shown = handle?.name ?? wanted;
  setChanged(false);
  notice('Project saved', `${handle ? handle.name : `${wanted}, in your Downloads folder`}${grey ? '' : '. HCT-ResiD cannot open this one.'}`);
});

/** Saves an exported file where the user picks. make gives null when it could not be made and has said so. */
async function exportFile(about: string, ending: string, make: () => Promise<Blob | string | null>, also = '') {
  const wanted = fileName(nameBox.value, ending);
  // asked for first, as a browser only shows this window right after a click
  const handle = canPick() ? await pickSave(about, wanted) : null;
  if (canPick() && !handle) return;
  const data = await make();
  if (data === null) {
    // picking a new name has made an empty file
    if (handle && !(await handle.getFile()).size) await handle.remove?.();
    return;
  }
  if (handle) await write(handle, data);
  else download(wanted, data);
  notice(`Export to ${about} finished`, `${handle ? handle.name : `${wanted}, in your Downloads folder`}${also}`);
}

const exportDwg = () => fileJob('Export', async () => {
  if (!house) return;
  await finishTyping();
  const dxf = toDxf(plansBeside(storeysPlaced().map((s) => s.house)));
  const server = await fetch('/api/dwg').then((r) => r.json()).catch(() => null);
  if (!server?.dwg) {
    return exportFile('DXF', '.dxf', async () => dxf, '. AutoCAD 2018 or later was not found on this computer, so this is a DXF. Open it in AutoCAD and save it as DWG.');
  }
  await exportFile('DWG', '.dwg', async () => {
    notice('Exporting to DWG...', 'AutoCAD is writing the file. This takes a few seconds.', 'busy');
    const answer = await fetch('/api/dwg', { method: 'POST', headers: { 'Content-Type': 'application/dxf' }, body: dxf }).catch(() => null);
    if (answer?.ok) return answer.blob();
    notice('Export to DWG did not work', 'AutoCAD did not write the file. Please try again.', 'problem');
    return null;
  });
});

const exportPdf = () => fileJob('Export', async () => {
  if (!house) return;
  await finishTyping();
  await exportFile('PDF', '.pdf', async () => planPdf(storeysPlaced(), nameBox.value));
});

/** One web page with the model in it. It opens in any browser, also with no internet. */
const export3d = () => fileJob('Export', async () => {
  if (!house) return;
  await finishTyping();
  // no "<" is left in it, so a name cannot end the script
  const model = JSON.stringify({ name: nameBox.value, pieces: view.model() }).replace(/</g, '\\u003c');
  await exportFile('3D Model', '.html', async () => viewer.replace('__MODEL__', () => model));
});

/** A model file that HCT-ResiD opens. Its roofs are simpler, so the message tells how far off the roof is. */
const exportResid = () => fileJob('Export', async () => {
  if (!house) return;
  await finishTyping();
  const { model, fit } = toResid(storeysPlaced(), sources());
  const roof = !fit ? '. There is no roof in it.' : fit.most <= CLOSE && fit.bare < 0.005 ? '. The roof matches.'
    : `. The roof is up to ${mm(fit.most)} off; ${Math.floor(fit.share * 100)}% of it is within ${CLOSE} mm.${fit.bare >= 0.005 ? ` ${Math.ceil(fit.bare * 100)}% of it is left out.` : ''}`;
  await exportFile('HCT-ResiD', '.model.json', async () => JSON.stringify(model), roof);
});

for (const id of ['open', 'open-main']) $(id).addEventListener('click', open);
$('save').addEventListener('click', () => save(false));
$('save-as').addEventListener('click', () => save(true));
$('export-dwg').addEventListener('click', exportDwg);
$('export-pdf').addEventListener('click', exportPdf);
$('export-3d').addEventListener('click', export3d);
$('export-resid').addEventListener('click', exportResid);
$('file-menu').addEventListener('click', () => $('file-menu').hidePopover());
addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const key = e.key.toLowerCase();
  if (key !== 's' && (key !== 'o' || e.shiftKey)) return;
  e.preventDefault();
  if (key === 'o') open();
  else save(e.shiftKey);
});
addEventListener('beforeunload', (e) => {
  if ((project && changed) || unsaved) e.preventDefault();
});

/** A drawing on its way in. The storey is null while it is not known. */
interface Pending extends Doc { drawing: Drawing; storey: string | null }
/** the drawings waiting for the user to say which storey they are of, or which layer is the walls */
let asking: { list: Pending[]; name: string; source: string; again: boolean } | null = null;

const choiceFor = (p: Pending): LayerChoice | null => (p.layer ? { layers: [p.layer], unsure: false } : wallLayers(p.drawing));

/** Builds the house from its drawings, or asks for what is missing. */
function build(list: Pending[], name: string, source: string, again = false) {
  list = [...list].sort((a, b) => rank(a.storey!) - rank(b.storey!));
  const made = list.map((p, i) => {
    const doc: Doc = { text: p.text, source: p.source, layer: p.layer, read: { drawing: p.drawing, choice: choiceFor(p)! } };
    const checks = loadChecks(store, p.source);
    const h = read(doc, checks.given, !i);
    return h && { ...newLevel(p.storey!, h, doc), checks };
  });
  const bad = made.findIndex((l) => !l);
  if (bad >= 0) {
    const none = `No walls found on layer ${choiceFor(list[bad])!.layers.join(', ')}${list.length > 1 ? ` in ${list[bad].source}` : ''}. A wall needs 2 lines side by side, 65 to 400 mm apart.`;
    return askAbout(list, name, source, none, again, list[bad]);
  }
  levels = made as Level[];
  joint = { checks: levels.length > 1 ? loadChecks(store, jointName()) : goodChecks(null), draft: goodChecks(null) };
  stackLevels();
  for (const l of levels) l.last = [...lastOpenings(l), ...lastPitches(l)];
  inLine();
  show(name, source);
  if (again) setChanged(true);
}

/** Asks for the storey of each drawing, and for the wall layer where no name tells. */
function askAbout(list: Pending[], name: string, source: string, text: string, again = false, noWalls: Pending | null = null) {
  const many = list.length > 1;
  levels = [];
  tall = [];
  show(name, source, many ? 'Which storey is each drawing?' : 'Which layer has the walls?', text);
  asking = { list, name, source, again };
  const { names } = nameStoreys(list.map((p) => p.storey));
  $('layer-rows').replaceChildren(...list.map((p, i) => {
    const row = document.createElement('div');
    const pick = (what: string, options: HTMLOptionElement[]) => {
      const s = document.createElement('select');
      s.setAttribute('aria-label', `${what} of ${p.source}`);
      s.dataset.pick = what;
      s.append(...options);
      row.append(s);
      return s;
    };
    if (many) {
      const file = document.createElement('span');
      file.textContent = file.title = p.source;
      row.append(file);
      pick('Storey', [...STOREYS].reverse().map((s) => new Option(`${s.name} - ${s.full}`, s.name, false, s.name === names[i])));
    }
    if (!choiceFor(p) || p === noWalls) pick('Wall layer', lineLayers(p.drawing).map(({ layer, lines }) => new Option(`${layer} (${lines.toLocaleString('en-AU')} ${lines === 1 ? 'line' : 'lines'})`, layer, false, layer === p.layer)));
    return row;
  }));
  $('layer-use').textContent = many ? 'Build the house' : 'Use this layer';
  $('layer-form').hidden = false;
}

$('layer-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!asking) return;
  const { list, name, source, again } = asking;
  const rows = [...$('layer-rows').children];
  const value = (i: number, what: string) => rows[i].querySelector<HTMLSelectElement>(`[data-pick="${what}"]`)?.value;
  const next = list.map((p, i): Pending => ({ ...p, storey: value(i, 'Storey') ?? p.storey, layer: value(i, 'Wall layer') ?? p.layer }));
  const twice = next.find((p, i) => next.some((q, k) => k < i && q.storey === p.storey));
  if (twice) return void ($('empty-text').textContent = `Two drawings are set to ${twice.storey}. Each storey takes one drawing.`);
  build(next, name, source, again);
});

/** A name for the house from the names of its drawings: the words they all start with. */
function sharedName(names: string[]): string {
  if (names.length < 2) return names[0];
  const words = names.map((n) => n.split(/[\s_-]+/));
  const same = words[0].findIndex((w, i) => words.some((x) => x[i] !== w));
  return words[0].slice(0, same < 0 ? undefined : same).join(' ') || names[0];
}

const mayLeave = () => {
  const what = project && changed ? 'The changes to this project' : unsaved ? 'The answers in Warning notes' : null;
  return !what || confirm(`${what} are not saved. Leave them and go on?`);
};

/** Opens one drawing, the drawings of all storeys of a house, or a saved project. */
async function openPicked(files: File[], handle: FileHandle | null) {
  if (!mayLeave()) return;
  const plain = (f: File) => f.name.replace(/(\.hctresid)?\.[^.]+$/i, '');
  let name = sharedName(files.map(plain));
  const source = files.map((f) => f.name).join(', ');
  try {
    const own = files.find((f) => isProject(f.name));
    if (own && files.length > 1) throw new DrawingError('Open a project by itself, not together with other files.');
    if (files.some((f) => /\.dwg$/i.test(f.name))) throw new DrawingError('DWG files cannot be read. In AutoCAD, use Save As and pick DXF, then open that file.');
    const parse = (text: string, from: string) => {
      const about = files.length > 1 ? `${from}: ` : '';
      try {
        const drawing = readDxf(text);
        if (!drawing.segments.length) throw new DrawingError('This file has no straight lines in its model space.');
        return drawing;
      } catch (e) {
        throw e instanceof DrawingError ? new DrawingError(about + e.message) : e;
      }
    };
    const saved = own ? readProject(await own.text()) : null;
    let list: Pending[];
    let sure = true;
    if (saved) list = saved.drawings.map((d) => ({ text: d.drawing, source: d.source, layer: d.layer, drawing: parse(d.drawing, d.source), storey: d.storey }));
    else {
      list = (await Promise.all(files.map(async (f) => ({ f, text: await f.text() })))).map(({ f, text }) => {
        const drawing = parse(text, f.name);
        return { text, source: f.name, layer: null, drawing, storey: files.length > 1 ? storeyOf(f.name, drawing) : 'GF' };
      });
      sure = nameStoreys(list.map((p) => p.storey)).sure;
    }
    project = saved && { handle };
    store = localStorage;
    if (saved) {
      name = saved.name;
      const kept = new Map<string, string>();
      store = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v), removeItem: (k) => void kept.delete(k) };
      for (const d of saved.drawings) {
        saveOpenings(store, d.source, d.openings);
        savePitches(store, d.source, d.pitches);
        saveChecks(store, d.source, d.checks);
      }
      if (saved.drawings.length > 1) saveChecks(store, saved.drawings.map((d) => d.source).join(' + '), saved.joint);
    }
    const layers = list.every((p) => choiceFor(p));
    if (sure && layers) build(list, name, source);
    else askAbout(list, name, source, !sure ? 'The file names and the titles on the drawings do not tell all the storeys. Please check them.' : 'No layer name in this drawing says it is the walls. Pick it from the list.');
  } catch (e) {
    if (!(e instanceof DrawingError)) console.error(e);
    project = null;
    levels = [];
    tall = [];
    show(name, source, files.length > 1 ? 'These files could not be read' : 'This file could not be read', e instanceof DrawingError ? e.message : 'Something went wrong while reading it.');
  }
}

file.addEventListener('change', () => {
  const picked = [...(file.files ?? [])];
  // cleared so the same file can be picked again
  file.value = '';
  if (picked.length) openPicked(picked, null);
});
$('sample').addEventListener('click', () => {
  if (!mayLeave()) return;
  project = null;
  store = localStorage;
  levels = [newLevel('GF', sampleHouse())];
  tall = [];
  jointNotes = [];
  joint = { checks: goodChecks(null), draft: goodChecks(null) };
  show('Sample house', 'Made up, not from a drawing');
});

all<HTMLInputElement>('[data-show]').forEach((c) => c.addEventListener('change', () => view.show(c.dataset.show as Part, c.checked)));
all('[data-tab]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab as Tab)));
$<HTMLInputElement>('see-through').addEventListener('change', (e) => view.seeThrough((e.target as HTMLInputElement).checked));
$('section').addEventListener('change', renderSection);
$<HTMLSelectElement>('section-plane').addEventListener('change', (e) => {
  section.plane = (e.target as HTMLSelectElement).value as SectionPlane;
  renderSection();
});
const distance = $<HTMLInputElement>('section-distance');
// the cut follows while a sensible number is typed; anything else is put right on leaving the box
distance.addEventListener('input', () => {
  const v = distance.valueAsNumber;
  if (!(v >= Number(distance.min) && v <= Number(distance.max))) return;
  distances[section.plane] = v;
  renderSection();
});
distance.addEventListener('change', () => {
  const v = distance.valueAsNumber;
  if (!Number.isNaN(v)) distances[section.plane] = Math.min(Number(distance.max), Math.max(Number(distance.min), v));
  renderSection();
  distance.value = String(section.distance);
});
$('section-swap').addEventListener('click', () => {
  section.swap = !section.swap;
  renderSection();
});
$('fit').addEventListener('click', () => view.fit());

// ---- hiding the panel on the right, for a wide view
const WIDE = 'wall-and-roof:wide';
function showSide(on: boolean) {
  document.body.classList.toggle('wide', !on);
  try {
    localStorage.setItem(WIDE, on ? '' : 'yes');
  } catch { /* it opens as usual the next time */ }
}
$('side-close').addEventListener('click', () => { showSide(false); $('side-open').focus(); });
$('side-open').addEventListener('click', () => { showSide(true); $('side-close').focus(); });
try {
  document.body.classList.toggle('wide', localStorage.getItem(WIDE) === 'yes');
} catch { /* no storage: the panel is shown */ }

view.onSelect = (id) => {
  light(null);
  selected = id;
  const own = id && house ? partOf(id) : null;
  if (own) cur = own.level;
  const picked = own?.level.house.openings?.find((o) => o.id === own.id);
  if (picked) corner = nearestCorner(picked);
  view.select(id);
  renderSelected();
};
view.onPointer = (x, y) => ($('coords').textContent = `x ${mm(x)}  y ${mm(y)}`);

// ---- commands
const needHouse = () => {
  if (!house) throw new CommandError('Open a drawing first');
};
const needDrawing = () => {
  needHouse();
  if (!hasDrawing()) throw new CommandError('The sample house cannot be saved');
};
const plain = (name: string, short: string[], about: string, run: () => string): Command => ({
  name, short, about,
  run: (words) => {
    if (words.length) throw new CommandError(`${name} takes nothing after it`);
    return run();
  },
});
/** Turns one of the ticks on or off. */
const tick = (id: string, name: string, short: string[], about: string) => plain(name, short, about, () => {
  needHouse();
  const box = document.querySelector<HTMLInputElement>(id)!;
  if (box.dataset.only && tab !== '3d') setTab('3d');
  box.click();
  return `${name}: ${box.checked ? 'on' : 'off'}`;
});
const from = (name: string, short: string[], x: number, y: number, z: number) => plain(name, short, `Look from the ${name.toLowerCase()}`, () => {
  if (tab !== '3d') setTab('3d');
  view.look(new Vector3(x, y, z));
  return `View: ${name.toLowerCase()}`;
});

const PLANE_WORDS: Record<string, SectionPlane> = { h: 'horizontal', horizontal: 'horizontal', f: 'front', front: 'front', s: 'left', side: 'left' };

/** SECTION alone turns the cut on or off; with a plane, a distance or both it makes that cut. */
function sectionCommand(words: string[]): string {
  needHouse();
  let plane = section.plane;
  let at: number | null = null;
  for (const w of words) {
    const named = PLANE_WORDS[w.toLowerCase()];
    if (named) plane = named;
    else if (/^\d+(\.\d+)?$/.test(w)) at = Number(w);
    else throw new CommandError('Type H, F or S and a distance, e.g. SECTION F 2000');
  }
  const most = furthest(house!, plane);
  if (at !== null && at > most) throw new CommandError(`The most here is ${mm(most)}`);
  if (tab !== '3d') setTab('3d');
  const box = $<HTMLInputElement>('section');
  box.checked = words.length > 0 || !box.checked;
  section.plane = plane;
  $<HTMLSelectElement>('section-plane').value = plane;
  if (at !== null) distances[plane] = at;
  renderSection();
  return box.checked ? `Section: ${mm(section.distance)}` : 'Section: off';
}

commandLine($('viewport'), [
  plain('OPEN', ['o'], 'Open a drawing or project', () => {
    open();
    return 'Pick a file';
  }),
  plain('SAVE', [], 'Save the project', () => {
    needDrawing();
    save(false);
    return 'Save';
  }),
  plain('SAVEAS', [], 'Save as another project', () => {
    needDrawing();
    save(true);
    return 'Save As';
  }),
  ...([['DWG', 'Export the plan to DWG', exportDwg], ['PDF', 'Export the plan to PDF', exportPdf], ['WEB', 'Export the 3D model', export3d], ['RESID', 'Export to HCT-ResiD', exportResid]] as const).map(([name, about, run]) => plain(name, [`export${name.toLowerCase()}`], about, () => {
    needHouse();
    run();
    return about;
  })),
  plain('SAMPLE', ['sa'], 'Show the sample house', () => {
    $('sample').click();
    return 'Sample house';
  }),
  plain('3D', ['3'], '3D model', () => {
    setTab('3d');
    return '3D model';
  }),
  plain('PLAN', ['p', '2d', '2'], 'Floor plan', () => {
    setTab('plan');
    return 'Floor plan';
  }),
  plain('ZOOM', ['z', 'fit'], 'Zoom to the house', () => {
    view.fit();
    return 'Zoomed to the house';
  }),
  plain('HOME', ['h'], 'Back to the starting view', () => {
    if (tab !== '3d') setTab('3d');
    view.home();
    return 'Starting view';
  }),
  from('TOP', ['t'], 0, 0, 1),
  from('BOTTOM', ['bo'], 0, 0, -1),
  from('FRONT', ['f'], 0, -1, 0),
  from('BACK', ['b'], 0, 1, 0),
  from('LEFT', ['l'], -1, 0, 0),
  from('RIGHT', ['ri'], 1, 0, 0),
  tick('[data-show=roof]', 'ROOF', ['r'], 'Show or hide the roof'),
  tick('[data-show=walls]', 'WALLS', ['w'], 'Show or hide the walls'),
  tick('#see-through', 'GLASS', ['g'], 'See-through wall and roof'),
  tick('[data-show=slab]', 'SLAB', ['s'], 'Show or hide the slab'),
  { name: 'SECTION', short: ['se'], about: 'Cut: H, F or S, then mm', run: sectionCommand },
  plain('SWAP', ['sw'], 'Swap the side kept', () => {
    if ($('section-row').hidden) throw new CommandError('Turn SECTION on first');
    $('section-swap').click();
    return 'Side swapped';
  }),
]);

setTab('3d');
show('Untitled house', '', 'Open a drawing to rebuild the house', 'Pick the architect\u2019s DXF file, or a project you saved. For more than one storey, pick all their DXF files together. The files stay on this computer.');
