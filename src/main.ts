// Starts the app and joins the panels in index.html to the house and the drawing area.
import { Vector3 } from 'three';
import './style.css';
import { commandLine, CommandError, type Command } from './command';
import { DrawingError, readDxf, type Drawing } from './dxf';
import { planLines, toDxf } from './export';
import { canPick, download, fileName, pickOpen, pickSave, write, type FileHandle } from './files';
import { sampleHouse, slopeArea, type Ask, type Given, type House, type Note, type Opening, type Slab, type OpeningKind, type P2, type RoofFace, type Wall } from './house';
import { lineLayers, wallLayers, type LayerChoice } from './layers';
import { moveOpening, reach, toCorner } from './move';
import { DOOR_HEAD, WINDOW_HEAD, WINDOW_SILL } from './openings';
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
/** changed openings, as they were read from the drawing */
const drawn = new Map<Opening, Drawn>();

/** the drawing that is open, and the changes saved for it that fit nothing on it */
let openFile = '';
/** where changes are kept as they are made: a project keeps them only when it is saved */
let store: Store = localStorage;
let noPlace: SavedOpening[] = [];
let noFace: SavedPitch[] = [];
const NOT_KEPT = 'This browser does not let the change be saved, so it is lost when the file is closed.';

const asDrawn = (o: Opening): Drawn => ({ kind: o.kind, sill: o.sill, head: o.head, assumed: o.assumed, from: o.from, shift: o.shift });
const openingsNow = () => [...noPlace, ...[...drawn].map(([o, was]) => openingToSave(o, was))];
function keepOpenings(): boolean {
  setChanged(true);
  return saveOpenings(store, openFile, openingsNow());
}

/** Puts back the doors and windows changed the last time this file was open, and says so. */
function lastOpenings(h: House, again: SavedOpening[] | null = null): string[] {
  const found = matchOpenings(h, h.openings ? again ?? loadOpenings(store, openFile) : [], !!again);
  noPlace = found.noPlace;
  for (const { opening } of found.use) drawn.set(opening, asDrawn(opening));
  const short = putBack(h, found.use);
  const count = (n: number) => `${n} ${n === 1 ? 'opening' : 'openings'}`;
  return [
    ...(found.use.length && !again ? [`${count(found.use.length)} put back as you changed ${found.use.length === 1 ? 'it' : 'them'} last time: ${found.use.map((u) => u.opening.id).join(', ')}.`] : []),
    ...(short.length ? [`Could not be moved all the way to the place you gave: ${short.map((o) => o.id).join(', ')}. Please check.`] : []),
    ...(found.redrawn ? [`The drawing now gives another type or size on ${count(found.redrawn)} you had changed: the drawing is used.`] : []),
    ...(noPlace.length ? [`A change you made before to ${count(noPlace.length)} is not used: this drawing has no opening of that width there.`] : []),
  ];
}

/** Puts new values on an opening and builds the wall round it again. */
function setOpening(o: Opening, to: Partial<Drawn>, message = '') {
  if (!drawn.has(o)) drawn.set(o, asDrawn(o));
  const { shift = o.shift, ...rest } = to;
  Object.assign(o, { from: 'Changed by you', ...rest });
  // this also builds the wall under and over it again
  moveOpening(house!, o, shift);
  const kept = keepOpenings() ? '' : NOT_KEPT;
  view.rebuild(house);
  renderFound();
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
  const [min, max] = reach(house!, o);
  const ends = [min, max].map((v) => Math.round(k ? from - v : from + v)).sort((a, b) => a - b);
  const message = wanted < min - 0.5 || wanted > max + 0.5 ? `Between ${mm(ends[0])} and ${mm(ends[1])} fits here: the wall ends or another opening is in the way.` : '';
  setOpening(o, { shift: wanted, assumed: o.assumed }, message);
}

function setKind(o: Opening, kind: OpeningKind) {
  const top = house!.wallHeight;
  const [sill, head] = { window: [WINDOW_SILL, WINDOW_HEAD], door: [0, DOOR_HEAD], doorway: [0, DOOR_HEAD], gap: [0, top] }[kind];
  // between a door and a doorway, or back again, the size stays
  const same = [o.kind, kind].every((k) => k === 'door' || k === 'doorway');
  setOpening(o, same ? { kind } : { kind, sill, head: Math.min(top, head), assumed: kind !== 'gap' });
}

/** A new height keeps the head; a new sill or head moves the window and keeps its height. */
function setSize(o: Opening, field: 'height' | 'sill' | 'head', value: number) {
  const top = house!.wallHeight;
  const now = o.head - o.sill;
  if (Number.isNaN(value)) return renderSelected('Type a size in mm.');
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
/** changed roof faces, as they were read from the drawing */
const drawnFaces = new Map<RoofFace, DrawnFace>();
/** a new pitch goes on every face of this roof at the same pitch, or on the one picked */
let wholeRoof = true;

const pitchesNow = () => [...noFace, ...[...drawnFaces].map(([f, was]) => toSave(f, was.pitch))];
function keepPitches(): boolean {
  setChanged(true);
  return savePitches(store, openFile, pitchesNow());
}

function changePitch(f: RoofFace, pitch: number) {
  if (!drawnFaces.has(f)) drawnFaces.set(f, { pitch: f.pitch, from: f.from, assumed: f.assumed });
  Object.assign(f, { pitch, from: 'Changed by you', assumed: false });
}

/** Puts back the pitches changed the last time this file was open, and says so. */
function lastPitches(h: House, again: SavedPitch[] | null = null): string[] {
  noFace = [];
  if (!h.roof?.joints) return [];
  const found = matchPitches(h.roof.faces, again ?? loadPitches(store, openFile), !!again);
  noFace = found.noFace;
  for (const { face, pitch } of found.use) changePitch(face, pitch);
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
  const { faces, part } = house!.roof!;
  return wholeRoof ? faces.filter((g, i) => g === f || (part[i] === part[faces.indexOf(f)] && Math.abs(g.pitch - f.pitch) < 0.05)) : [f];
}

/** Sets the heights of the roof again after a change, and draws it. */
function roofChanged(message = '') {
  const roof = house!.roof!;
  const gap = settle(roof, house!.wallHeight);
  house!.top = roofTop(roof);
  view.rebuild(house);
  renderFound();
  renderSection();
  const kept = keepPitches() ? '' : NOT_KEPT;
  renderSelected([message, kept, gap > OFF ? `Some roof faces no longer meet along the line between them, by up to ${mm(gap)}.` : ''].filter(Boolean).join(' '));
}

function setPitch(f: RoofFace, value: number) {
  if (Number.isNaN(value)) return renderSelected('Type a pitch in degrees.');
  const pitch = Math.min(MAX_PITCH, Math.max(0, value));
  for (const g of facesWith(f)) changePitch(g, pitch);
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
  if (!house!.roof!.joints) return [...rows([['Pitch', `${f.pitch}\u00b0`]]), ...facts];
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
    Object.assign(box, { id: `opening-${key}`, type: 'number', min: '0', max: String(house!.wallHeight), step: '10', value: String(Math.round(value)) });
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
    if (!doc?.read) return rows([[label, now ? `${now} ${unit}` : '-']]);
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
    ...(doc?.read ? field('Material', made) : []),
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
  const next = structuredClone(checks.given);
  put(next);
  if (!readAgain(next)) return;
  // answers not saved yet stay as they are
  put(draft.given);
  setChanged(true);
  renderNotes();
  if (!saveChecks(store, openFile, checks)) notice('The change is used but not kept', NOT_KEPT, 'problem');
}

function renderSelected(message = '') {
  // the boxes are made again after a change, so the one in use gets the keyboard back
  const active = $('selected').contains(document.activeElement) ? document.activeElement!.id : '';
  drawSelected(message);
  if (active) document.getElementById(active)?.focus();
}

function drawSelected(message: string) {
  const title = document.createElement('h2');
  const wall = house?.walls.find((w) => w.id === selected);
  const opening = house?.openings?.find((o) => o.id === selected);
  const face = house?.roof?.faces.find((f) => f.id === selected);
  const parapet = house && parapets(house).find((p) => p.id === selected);
  const slab = house?.slabs.find((s) => s.id === selected);
  const was = opening && drawn.get(opening);
  const called = was && was.kind !== opening.kind ? `${opening.id}, now ${opening.kind === 'gap' ? 'an open gap' : `a ${opening.kind}`}` : selected;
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
    const at = (by: number): [number, number] => [x + u[0] * by, y + u[1] * by];
    view.measure([at(shift), at(shift + (corner ? far : -far))], house!.walls.find((w) => w.id === opening.wall)?.floor);
  } else if (face?.pitch) view.fall(face, house!.roof!.thickness);
  else view.measure(null);
  if (!opening && !face) return;
  if (message) {
    const p = document.createElement('p');
    p.className = 'note problem';
    p.textContent = message;
    $('selected').append(p);
  }
  const before = opening && drawn.get(opening);
  const changed = face ? facesWith(face).filter((f) => drawnFaces.has(f)) : [];
  if (!before && !changed.length) return;
  const undo = document.createElement('button');
  undo.className = 'open';
  undo.textContent = 'Back to the drawing';
  undo.addEventListener('click', () => {
    for (const f of changed) {
      Object.assign(f, drawnFaces.get(f));
      drawnFaces.delete(f);
    }
    if (!opening || !before) return roofChanged();
    setOpening(opening, before);
    const back = Math.abs(opening.shift - before.shift) < 0.5;
    if (back) {
      drawn.delete(opening);
      keepOpenings();
    }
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
  const closed = h ? parapets(h).length : 0;
  $('found').replaceChildren(...rows([
    ['Walls', h ? String(h.walls.filter((w) => w.leaves.length).length) : '-'],
    ...(h?.openings ? ([['Windows', 'window'], ['Doors', 'door'], ['Doorways', 'doorway'], ['Open gaps', 'gap']] as const).map(([name, kind]): [string, string] => [name, String(h.openings!.filter((o) => o.kind === kind).length)]) : []),
    ...(closed ? [['Parapet walls', String(closed)] as [string, string]] : []),
    ['Wall height', h ? mm(h.wallHeight) + (h.heightAssumed ? ' (assumed)' : '') : '-'],
    ['Overall size', h ? `${Math.round(h.length).toLocaleString('en-AU')} x ${mm(h.width)}` : '-'],
    ...(h?.roof ? [['Roof faces', String(h.roof.faces.length)], ['Roof pitch', pitches(h.roof.faces)], ['Top of roof', mm(h.top)]] as [string, string][] : []),
    ...([['House slab', 'house'], ['Outdoor slab', 'outdoor']] as const).flatMap(([name, kind]): [string, string][] => {
      const list = h?.slabs.filter((s) => s.kind === kind) ?? [];
      return list.length ? [[name, m2(slabArea(list))]] : [];
    }),
  ]));
}

// ---- warning notes: what the app had to guess or could not read, for the user to answer
/** what was put back from the last time this file was open */
let last: string[] = [];
let checks: Checks = goodChecks(null);
const UNITS: [string, number][] = [['Millimetres', 1], ['Centimetres', 10], ['Metres', 1000], ['Inches', 25.4], ['Feet', 304.8]];

/** Reads the drawing again with what the user has filled in, and puts the changes made by hand back on. */
function readAgain(given: Given): boolean {
  if (!doc?.read) return false;
  const h = readWalls(doc.read.drawing, doc.read.choice, given);
  if (!h) return false;
  const [openings, faces] = [openingsNow(), pitchesNow()];
  house = h;
  checks.given = given;
  drawn.clear();
  drawnFaces.clear();
  last = [...lastOpenings(h, openings), ...lastPitches(h, faces)];
  keepOpenings();
  keepPitches();
  if (![...h.walls.filter((w) => w.leaves.length), ...(h.openings ?? []), ...(h.roof?.faces ?? []), ...parapets(h), ...h.slabs].some((x) => x.id === selected)) selected = null;
  view.select(selected);
  view.rebuild(h);
  renderFound();
  renderSection();
  renderSelected();
  return true;
}

/** the answers on screen; they are used once saved */
let draft: Checks = goodChecks(null);
let unsaved = false;
/** the note whose parts are lit up */
let lit: string | null = null;

const noteKey = ({ text, ask }: Note) => (!ask ? text : 'place' in ask ? `${ask.key} ${ask.place}` : ask.key);

/** the ones answered with a yes or no that changes the model */
type YesNo = Extract<Ask, { key: 'pieces' | 'doors' | 'widths' | 'frames' }>;
type Value = Exclude<Ask, YesNo>;
const isYesNo = (ask: Ask): ask is YesNo => ask.key === 'pieces' || ask.key === 'doors' || ask.key === 'widths' || ask.key === 'frames';

const valueOf = (ask: Value) => (ask.key === 'steps' ? draft.given.steps?.[ask.place] : draft.given[ask.key]);
function setValue(ask: Value, v: number | undefined) {
  if (ask.key !== 'steps') {
    if (v === undefined) delete draft.given[ask.key];
    else draft.given[ask.key] = v;
    return;
  }
  const { [ask.place]: _, ...others } = draft.given.steps ?? {};
  draft.given.steps = v === undefined ? others : { ...others, [ask.place]: v };
}

/** these can be filled in without a No first */
const isOpenBox = (ask: Value) => ask.key === 'slabThickness' || ask.key === 'rebateDepth';

/** null until the user has answered */
function answerTo(note: Note): boolean | null {
  const { ask } = note;
  if (ask && isYesNo(ask)) return draft.given[ask.key]?.[ask.place] ?? null;
  if (ask && valueOf(ask) !== undefined) return false;
  return draft.answers[noteKey(note)] ?? null;
}

/** Nothing is left to do: it is right, or the right number or answer is given. */
const settled = (note: Note) => answerTo(note) === true || (answerTo(note) === false && !!note.ask && (isYesNo(note.ask) || valueOf(note.ask) !== undefined));

function answer(note: Note, value: boolean | null) {
  const { ask } = note;
  if (ask && isYesNo(ask)) {
    const places = { ...draft.given[ask.key] };
    if (value === null) delete places[ask.place];
    else places[ask.place] = value;
    draft.given[ask.key] = places;
  } else {
    if (ask) setValue(ask, undefined);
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
function light(note: Note | null) {
  const key = note && noteKey(note);
  if (key === lit) return;
  lit = key;
  if (note && selected) {
    selected = null;
    view.select(null);
    renderSelected();
  }
  view.light(note?.on ?? []);
  renderAnswers();
}

/** Keeps the answers, and builds the model and the plan again with them. */
function saveNotes(): boolean {
  if (!unsaved) return true;
  // a new thickness for all slabs is also for those changed one by one
  if (draft.given.slabThickness !== checks.given.slabThickness) delete draft.given.thick;
  const next = goodChecks(draft);
  const rebuild = JSON.stringify(next.given) !== JSON.stringify(goodChecks(checks).given);
  if (rebuild && !readAgain(next.given)) {
    notice('That does not work for this drawing', 'No walls can be read with these answers, so nothing is changed.', 'problem');
    return false;
  }
  checks = next;
  draft = structuredClone(next);
  unsaved = false;
  light(null);
  setChanged(true);
  renderNotes();
  if (saveChecks(store, openFile, checks)) notice('Warning notes saved', rebuild ? 'The 3D model and the floor plan are updated.' : 'Nothing in the model had to change.');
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
function valueBox(id: string, note: Note, ask: Value): HTMLElement {
  const label = document.createElement('label');
  const { key } = ask;
  const take = (v: number | undefined) => {
    // the number the app assumes is a Yes; emptied, it is still a No
    const same = isOpenBox(ask) && v === ask.value;
    setValue(ask, same ? undefined : v);
    draft.answers[noteKey(note)] = same;
    for (const [end, on] of [['yes', same], ['no', !same]] as const) $<HTMLInputElement>(id.replace(/value$/, end)).checked = on;
    unsaved = true;
    renderAnswers();
  };
  const now = valueOf(ask);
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

function noteRow(note: Note, i: number): HTMLElement {
  const { text, ask, fix, on = [] } = note;
  const now = answerTo(note);
  const li = document.createElement('li');
  const row = document.createElement('div');
  row.className = 'answer';
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', text);
  row.append(tickBox(`note-${i}-yes`, 'Yes', now === true, (yes) => answer(note, yes ? true : null)), tickBox(`note-${i}-no`, 'No', now === false, (no) => answer(note, no ? false : null)));
  if (ask && !isYesNo(ask) && (now === false || isOpenBox(ask))) row.append(valueBox(`note-${i}-value`, note, ask));
  li.append(text, row);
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
  const none = !house?.notes.length && !last.length;
  $('warnings-open').hidden = none;
  if (none) showNotes(false);
  $('notes').replaceChildren(...last.map((text) => {
    const li = document.createElement('li');
    li.textContent = text;
    return li;
  }), ...(house?.notes ?? []).map(noteRow));
  renderAnswers();
}

/** The colours, the count and the Save button. */
function renderAnswers() {
  const notes = house?.notes ?? [];
  const rows = [...$('notes').children].slice(last.length);
  notes.forEach((n, i) => {
    if (rows[i]) rows[i].className = [settled(n) ? 'yes' : answerTo(n) === false ? 'no' : '', noteKey(n) === lit ? 'lit' : ''].join(' ').trim();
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
/** The project properties and the notes share the left side: where there is no room for both, the one just opened stays. */
function overlap() {
  const [project, notes] = [$('project'), $('warnings')].map((e) => e.getBoundingClientRect());
  return !!notes.height && project.bottom > notes.top && project.top < notes.bottom;
}
$('project').addEventListener('toggle', () => {
  if ($<HTMLDetailsElement>('project').open && overlap()) showNotes(false);
});
function closeNotes() {
  showNotes(false);
  $('warnings-open').focus();
}
$('warnings-open').addEventListener('click', () => {
  showNotes(!!$('warnings').hidden);
  if (overlap()) $<HTMLDetailsElement>('project').open = false;
});
$('warnings-close').addEventListener('click', closeNotes);
$('warnings').addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  e.stopPropagation();
  closeNotes();
});

/** Show a house, or the start screen with a message. */
function show(h: House | null, name: string, source: string, title = '', text = '') {
  house = h;
  selected = null;
  drawn.clear();
  drawnFaces.clear();
  wholeRoof = true;
  distances = {};
  asking = null;
  openFile = doc?.source ?? source;
  last = h ? [...lastOpenings(h), ...lastPitches(h)] : [];
  setName(name);
  view.setHouse(h);
  shown = source;
  setChanged(false);
  notice('');
  for (const id of ['save', 'save-as']) $<HTMLButtonElement>(id).disabled = !h || !doc;
  all<HTMLButtonElement>('[id^=export-]').forEach((b) => (b.disabled = !h));
  $('empty').hidden = !!h;
  $('project').hidden = !h;
  $('empty-title').textContent = title;
  $('empty-text').textContent = text;
  $('layer-form').hidden = true;
  renderFound();
  showNotes(false);
  draft = structuredClone(checks);
  unsaved = false;
  lit = null;
  renderNotes();
  renderSelected();
  renderSection();
}

// ---- section
const section: Section = { plane: 'horizontal', distance: 1200, swap: false };
/** The distance last used on each plane; upright cuts start in the middle of the house. */
let distances: Partial<Record<SectionPlane, number>> = {};
const SECTION_LABEL: Record<SectionPlane, string> = { horizontal: 'Height above floor', front: 'Distance from front', left: 'Distance from left side' };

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
  section.distance = Math.min(most, Math.max(0, distances[section.plane] ?? start));
  const box = $<HTMLInputElement>('section-distance');
  box.max = String(most);
  box.title = `0 to ${most}`;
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
  view.setTab(tab);
  renderSection();
}

// ---- files
/** the drawing the house was read from, as it goes into a project; null for the sample house */
let doc: { text: string; source: string; layer: string | null; read?: { drawing: Drawing; choice: LayerChoice } } | null = null;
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
  const handle = await pickOpen('Drawing or project', '.dxf', '.dwg', ...PROJECT_ENDINGS);
  if (handle) await openPicked(await handle.getFile(), handle);
});

const save = (as: boolean) => fileJob('Save', async () => {
  if (!house || !doc) return;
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
    grey = toResid(house, doc.source).model;
  } catch (e) {
    // our own part is still worth saving
    console.error(e);
  }
  const text = writeProject({ name: nameBox.value, source: doc.source, drawing: doc.text, layer: doc.layer, openings: openingsNow(), pitches: pitchesNow(), checks }, grey);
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
  const dxf = toDxf(planLines(house));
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
  await exportFile('PDF', '.pdf', async () => planPdf(house!, nameBox.value));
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
  const { model, fit } = toResid(house, shown);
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

/** The drawing waiting for the user to say which layer is the walls. */
let asking: { drawing: Drawing; name: string; source: string } | null = null;

function build(drawing: Drawing, choice: LayerChoice, name: string, source: string) {
  checks = loadChecks(store, doc!.source);
  doc!.read = { drawing, choice };
  const h = readWalls(drawing, choice, checks.given);
  if (h) return show(h, name, source);
  askLayer(drawing, name, source, `No walls found on layer ${choice.layers.join(', ')}. A wall needs 2 lines side by side, 65 to 400 mm apart.`);
}

function askLayer(drawing: Drawing, name: string, source: string, text: string) {
  show(null, name, source, 'Which layer has the walls?', text);
  asking = { drawing, name, source };
  $<HTMLSelectElement>('layer').replaceChildren(...lineLayers(drawing).map(({ layer, lines }) => new Option(`${layer} (${lines.toLocaleString('en-AU')} ${lines === 1 ? 'line' : 'lines'})`, layer)));
  $('layer-form').hidden = false;
}

$('layer-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!asking || !doc) return;
  doc.layer = $<HTMLSelectElement>('layer').value;
  build(asking.drawing, { layers: [doc.layer], unsure: false }, asking.name, asking.source);
});

const mayLeave = () => {
  const what = project && changed ? 'The changes to this project' : unsaved ? 'The answers in Warning notes' : null;
  return !what || confirm(`${what} are not saved. Leave them and go on?`);
};

/** Opens a drawing or a saved project. */
async function openPicked(f: File, handle: FileHandle | null) {
  if (!mayLeave()) return;
  let name = f.name.replace(/(\.hctresid)?\.[^.]+$/i, '');
  try {
    if (/\.dwg$/i.test(f.name)) throw new DrawingError('DWG files cannot be read. In AutoCAD, use Save As and pick DXF, then open that file.');
    const text = await f.text();
    const saved = isProject(f.name) ? readProject(text) : null;
    const drawing = readDxf(saved?.drawing ?? text);
    if (!drawing.segments.length) throw new DrawingError('This file has no straight lines in its model space.');
    doc = { text: saved?.drawing ?? text, source: saved?.source ?? f.name, layer: saved?.layer ?? null };
    project = saved && { handle };
    store = localStorage;
    if (saved) {
      name = saved.name;
      const kept = new Map<string, string>();
      store = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v), removeItem: (k) => void kept.delete(k) };
      saveOpenings(store, doc.source, saved.openings);
      savePitches(store, doc.source, saved.pitches);
      saveChecks(store, doc.source, saved.checks);
    }
    const choice = doc.layer ? { layers: [doc.layer], unsure: false } : wallLayers(drawing);
    if (choice) build(drawing, choice, name, f.name);
    else askLayer(drawing, name, f.name, 'No layer name in this drawing says it is the walls. Pick it from the list.');
  } catch (e) {
    if (!(e instanceof DrawingError)) console.error(e);
    doc = project = null;
    show(null, name, f.name, 'This file could not be read', e instanceof DrawingError ? e.message : 'Something went wrong while reading it.');
  }
}

file.addEventListener('change', () => {
  const f = file.files?.[0];
  // cleared so the same file can be picked again
  file.value = '';
  if (f) openPicked(f, null);
});
$('sample').addEventListener('click', () => {
  if (!mayLeave()) return;
  doc = project = null;
  store = localStorage;
  show(sampleHouse(), 'Sample house', 'Made up, not from a drawing');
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
  if (!(v >= 0 && v <= Number(distance.max))) return;
  distances[section.plane] = v;
  renderSection();
});
distance.addEventListener('change', () => {
  const v = distance.valueAsNumber;
  if (!Number.isNaN(v)) distances[section.plane] = Math.min(Number(distance.max), Math.max(0, v));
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
  const picked = house?.openings?.find((o) => o.id === id);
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
  if (!doc) throw new CommandError('The sample house cannot be saved');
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
show(null, 'Untitled house', '', 'Open a drawing to rebuild the house', 'Pick the architect\u2019s DXF file, or a project you saved. The file stays on this computer.');
