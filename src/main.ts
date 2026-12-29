// Starts the app and joins the panels in index.html to the house and the drawing area.
import { Vector3 } from 'three';
import './style.css';
import { commandLine, CommandError, type Command } from './command';
import { DrawingError, readDxf, type Drawing } from './dxf';
import { sampleHouse, slopeArea, type House, type Opening, type OpeningKind, type P2, type RoofFace, type Wall } from './house';
import { lineLayers, wallLayers, type LayerChoice } from './layers';
import { moveOpening, reach, toCorner } from './move';
import { DOOR_HEAD, WINDOW_HEAD, WINDOW_SILL } from './openings';
import { MAX_PITCH, OFF, roofTop, settle } from './roof';
import { loadOpenings, loadPitches, matchOpenings, matchPitches, openingToSave, putBack, saveOpenings, savePitches, toSave, type SavedOpening, type SavedPitch } from './saved';
import type { Section, SectionPlane } from './section';
import { parapets } from './parapet';
import { HouseView, type Part, type Tab } from './view';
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

/** the file that is open, and the changes saved for it that fit nothing on this drawing */
let openFile = '';
let noPlace: SavedOpening[] = [];
let noFace: SavedPitch[] = [];
const NOT_KEPT = 'This browser does not let the change be saved, so it is lost when the file is closed.';

const asDrawn = (o: Opening): Drawn => ({ kind: o.kind, sill: o.sill, head: o.head, assumed: o.assumed, from: o.from, shift: o.shift });
const keepOpenings = () => saveOpenings(localStorage, openFile, [...noPlace, ...[...drawn].map(([o, was]) => openingToSave(o, was))]);

/** Puts back the doors and windows changed the last time this file was open, and says so. */
function lastOpenings(h: House): string[] {
  const found = matchOpenings(h, h.openings ? loadOpenings(localStorage, openFile) : []);
  noPlace = found.noPlace;
  for (const { opening } of found.use) drawn.set(opening, asDrawn(opening));
  const short = putBack(h, found.use);
  const count = (n: number) => `${n} ${n === 1 ? 'opening' : 'openings'}`;
  return [
    ...(found.use.length ? [`${count(found.use.length)} put back as you changed ${found.use.length === 1 ? 'it' : 'them'} last time: ${found.use.map((u) => u.opening.id).join(', ')}.`] : []),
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

function keepPitches(): boolean {
  return savePitches(localStorage, openFile, [...noFace, ...[...drawnFaces].map(([f, was]) => toSave(f, was.pitch))]);
}

function changePitch(f: RoofFace, pitch: number) {
  if (!drawnFaces.has(f)) drawnFaces.set(f, { pitch: f.pitch, from: f.from, assumed: f.assumed });
  Object.assign(f, { pitch, from: 'Changed by you', assumed: false });
}

/** Puts back the pitches changed the last time this file was open, and says so. */
function lastPitches(h: House): string[] {
  noFace = [];
  if (!h.roof?.joints) return [];
  const found = matchPitches(h.roof.faces, loadPitches(localStorage, openFile));
  noFace = found.noFace;
  for (const { face, pitch } of found.use) changePitch(face, pitch);
  const count = (n: number) => `${n} roof ${n === 1 ? 'face' : 'faces'}`;
  const notes: string[] = [];
  if (found.use.length) {
    const gap = settle(h.roof, h.wallHeight);
    h.top = roofTop(h.roof);
    notes.push(`${count(found.use.length)} put back to the pitch you gave last time.`);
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
  } else {
    body.className = 'note';
    body.textContent = house ? `Click a wall${house.openings ? ', door, window' : ''}${house.roof ? ' or the roof' : ''}.` : 'Nothing to select yet.';
  }
  $('selected').replaceChildren(title, body);
  const far = opening ? toCorner(opening, corner) : null;
  if (opening && far !== null) {
    const { u, shift } = opening;
    const [x, y] = opening.sides[corner].face;
    const at = (by: number): [number, number] => [x + u[0] * by, y + u[1] * by];
    view.measure([at(shift), at(shift + (corner ? far : -far))]);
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

const nameBox = $<HTMLInputElement>('name');
function setName(name: string) {
  nameBox.value = name;
  document.title = `${name} - Wall and Roof`;
}
nameBox.addEventListener('change', () => setName(nameBox.value.trim() || 'Untitled house'));
nameBox.addEventListener('keydown', (e) => { if (e.key === 'Enter') nameBox.blur(); });

function pitches(faces: RoofFace[]): string {
  const all = [...new Set(faces.map((f) => f.pitch))].sort((a, b) => b - a);
  const shown = all.length > 3 ? `${all.at(-1)}\u00b0 to ${all[0]}\u00b0` : all.map((p) => `${p}\u00b0`).join(', ');
  return shown + (faces.some((f) => f.assumed) ? ' (assumed)' : '');
}

function renderFound() {
  const h = house;
  const closed = h ? parapets(h).length : 0;
  $('found').replaceChildren(...rows([
    ['Walls', h ? String(h.walls.length) : '-'],
    ...(h?.openings ? ([['Windows', 'window'], ['Doors', 'door'], ['Doorways', 'doorway'], ['Open gaps', 'gap']] as const).map(([name, kind]): [string, string] => [name, String(h.openings!.filter((o) => o.kind === kind).length)]) : []),
    ...(closed ? [['Parapet walls', String(closed)] as [string, string]] : []),
    ['Wall height', h ? mm(h.wallHeight) + (h.heightAssumed ? ' (assumed)' : '') : '-'],
    ['Overall size', h ? `${Math.round(h.length).toLocaleString('en-AU')} x ${mm(h.width)}` : '-'],
    ...(h?.roof ? [['Roof faces', String(h.roof.faces.length)], ['Roof pitch', pitches(h.roof.faces)], ['Top of roof', mm(h.top)]] as [string, string][] : []),
  ]));
}

/** Show a house, or the start screen with a message. */
function show(h: House | null, name: string, source: string, title = '', text = '') {
  house = h;
  selected = null;
  drawn.clear();
  drawnFaces.clear();
  wholeRoof = true;
  distances = {};
  asking = null;
  openFile = source;
  const last = h ? [...lastOpenings(h), ...lastPitches(h)] : [];
  setName(name);
  view.setHouse(h);
  $('source').textContent = source;
  $('empty').hidden = !!h;
  $('empty-title').textContent = title;
  $('empty-text').textContent = text;
  $('layer-form').hidden = true;
  renderFound();
  $('notes').replaceChildren(...[...last, ...(h?.notes ?? [])].map((note) => {
    const li = document.createElement('li');
    li.textContent = note;
    return li;
  }));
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

const file = $<HTMLInputElement>('file');
for (const id of ['open', 'open-main']) $(id).addEventListener('click', () => file.click());

/** The drawing waiting for the user to say which layer is the walls. */
let asking: { drawing: Drawing; name: string; source: string } | null = null;

function build(drawing: Drawing, choice: LayerChoice, name: string, source: string) {
  const h = readWalls(drawing, choice);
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
  if (asking) build(asking.drawing, { layers: [$<HTMLSelectElement>('layer').value], unsure: false }, asking.name, asking.source);
});

file.addEventListener('change', async () => {
  const f = file.files?.[0];
  // cleared so the same file can be picked again
  file.value = '';
  if (!f) return;
  const name = f.name.replace(/\.[^.]+$/, '');
  try {
    if (/\.dwg$/i.test(f.name)) throw new DrawingError('DWG files cannot be read. In AutoCAD, use Save As and pick DXF, then open that file.');
    const drawing = readDxf(await f.text());
    if (!drawing.segments.length) throw new DrawingError('This file has no straight lines in its model space.');
    const choice = wallLayers(drawing);
    if (choice) build(drawing, choice, name, f.name);
    else askLayer(drawing, name, f.name, 'No layer name in this drawing says it is the walls. Pick it from the list.');
  } catch (e) {
    if (!(e instanceof DrawingError)) console.error(e);
    show(null, name, f.name, 'This drawing could not be read', e instanceof DrawingError ? e.message : 'Something went wrong while reading it.');
  }
});
$('sample').addEventListener('click', () => show(sampleHouse(), 'Sample house', 'Made up, not from a drawing'));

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

view.onSelect = (id) => {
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
  plain('OPEN', ['o'], 'Open a drawing', () => {
    file.click();
    return 'Pick a drawing';
  }),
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
show(null, 'Untitled house', '', 'Open a drawing to rebuild the house', 'Pick the architect\u2019s DXF file. The file stays on this computer.');
