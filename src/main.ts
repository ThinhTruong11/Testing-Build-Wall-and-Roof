// Starts the app and joins the panels in index.html to the house and the drawing area.
import { Vector3 } from 'three';
import './style.css';
import { commandLine, CommandError, type Command } from './command';
import { quantities, sampleHouse, walls, type House } from './house';
import type { Section, SectionPlane } from './section';
import { HouseView, type Part, type Tab } from './view';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const all = <T extends HTMLElement>(selector: string) => [...document.querySelectorAll<T>(selector)];

let house: House | null = null;
let selected: string | null = null;
const view = new HouseView($('viewport'));

const mm = (v: number) => `${Math.round(v).toLocaleString('en-AU')} mm`;
const roofName = (h: House) => h.roof[0].toUpperCase() + h.roof.slice(1);

function rows(list: [string, string][]): HTMLElement[] {
  return list.flatMap(([name, value]) => {
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = name;
    dd.textContent = value;
    return [dt, dd];
  });
}

function renderSelected() {
  const title = document.createElement('h2');
  title.textContent = selected ? `Selected: ${selected}` : 'Selected';
  const body = document.createElement(selected ? 'dl' : 'p');
  const wall = house && walls(house).find((w) => w.id === selected);
  if (house && wall) {
    body.append(...rows([
      ['Length', mm(wall.length)],
      ['Thickness', mm(house.wallThickness)],
      ['Highest point', mm(Math.max(...wall.outline.map((p) => p[1])))],
    ]));
  } else if (house && selected) {
    body.append(...rows([
      ['Shape', roofName(house)],
      ['Pitch', `${house.pitch} deg`],
      ['Area on the slope', `${quantities(house).roofArea.toFixed(1)} m\u00b2`],
    ]));
  } else {
    body.className = 'note';
    body.textContent = house ? 'Click a wall or the roof.' : 'Nothing to select yet.';
  }
  $('selected').replaceChildren(title, body);
}

const nameBox = $<HTMLInputElement>('name');
function setName(name: string) {
  nameBox.value = name;
  document.title = `${name} - Wall and Roof`;
}
nameBox.addEventListener('change', () => setName(nameBox.value.trim() || 'Untitled house'));
nameBox.addEventListener('keydown', (e) => { if (e.key === 'Enter') nameBox.blur(); });

/** Show a house, or the start screen with a message. */
function show(h: House | null, name: string, source: string, title = '', text = '') {
  house = h;
  selected = null;
  distances = {};
  setName(name);
  view.setHouse(h);
  $('source').textContent = source;
  $('empty').hidden = !!h;
  $('empty-title').textContent = title;
  $('empty-text').textContent = text;
  const q = h && quantities(h);
  const value = (f: (h: House) => string) => (h ? f(h) : '-');
  $('found').replaceChildren(...rows([
    ['Walls', value((x) => String(walls(x).length))],
    ['Wall height', value((x) => mm(x.wallHeight))],
    ['Floor area', q ? `${q.floorArea.toFixed(1)} m\u00b2` : '-'],
    ['Roof', value(roofName)],
    ['Roof pitch', value((x) => `${x.pitch} deg`)],
    ['Eaves', value((x) => mm(x.eaves))],
    ['Top of roof', q ? mm(q.roofTop) : '-'],
  ]));
  renderSelected();
  renderSection();
}

// ---- section
const section: Section = { plane: 'horizontal', distance: 1200, swap: false };
/** The distance last used on each plane; upright cuts start in the middle of the house. */
let distances: Partial<Record<SectionPlane, number>> = {};
const SECTION_LABEL: Record<SectionPlane, string> = { horizontal: 'Height above floor', front: 'Distance from front', left: 'Distance from left side' };

/** The largest distance (mm) a cut can be at. */
const furthest = (h: House, plane: SectionPlane) => ({ horizontal: Math.floor(quantities(h).roofTop), front: h.width, left: h.length })[plane];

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
file.addEventListener('change', () => {
  const f = file.files?.[0];
  // cleared so the same file can be picked again
  file.value = '';
  if (f) show(null, f.name.replace(/\.[^.]+$/, ''), f.name, f.name, 'The app cannot read drawings yet, so no house is built from this file. That is the next part to build.');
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
  tick('#see-through', 'GLASS', ['g'], 'See-through walls on or off'),
  tick('[data-show=slab]', 'SLAB', ['s'], 'Show or hide the slab'),
  { name: 'SECTION', short: ['se'], about: 'Cut: H, F or S, then mm', run: sectionCommand },
  plain('SWAP', ['sw'], 'Swap the side kept', () => {
    if ($('section-row').hidden) throw new CommandError('Turn SECTION on first');
    $('section-swap').click();
    return 'Side swapped';
  }),
]);

setTab('3d');
show(null, 'Untitled house', '', 'Open a drawing to rebuild the house', 'Pick the architect\u2019s DXF or DWG file. The file stays on this computer.');
