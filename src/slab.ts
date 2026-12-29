// Reads the slabs from the drawing: the rules are in docs/quy-tac-san.md.
//
// 1. The slab lines, with the outside line of the walls, close into areas. Under brick and Hebel the area along
//    the edge is a rebate. Other narrow strips go to the area beside them.
// 2. Areas beside each other are one slab, unless one is outdoors or the drawing gives a step between them.
// 3. An outdoor slab runs in under the brick, up to the frame, so there is no rebate and no brick at a door there.
// 4. The main slab of each house is at the floor. A slab beside it is lower by the step, or else by the levels,
//    or else an outdoor one by 100 mm.
import type { Drawing } from './dxf.ts';
import { along, footprints } from './footprint.ts';
import { SLAB_THICKNESS, wallAround, type Given, type Leaf, type Note, type Opening, type P2, type Roof, type Slab, type Wall } from './house.ts';
import { layerName } from './layers.ts';
import { areaOf, cells, far, isIn, sides } from './roof.ts';

const LAYERS = ['GENERIC-SLAB', 'GENERIC-FOOTING'];
const NOT_LINES = ['HATCH', 'PATT', 'TEXT', 'ANNO', 'DIM', 'NOTE', 'TAG'];
const LEVEL_BLOCK = 'FLOOR RL';
const STEP_BLOCK = 'STEP SYMBOL-METRIC';
const REBATE_DEPTH = 100;
/** an outdoor slab is this far below the floor when the drawing does not say */
const STEP_DOWN = 100;
/** the most one house can be above or below another */
const MAX_FLOOR = 5000;
/** a line this close to the frame (mm) is the edge of the rebate */
const BY_FRAME = 60;
/** strips narrower than this run along an edge */
const NARROW = 300;
const MIN_AREA = 0.3e6;
/** a wall stops this close to the corner of the house at most */
const SHORT = 400;
/** a step this close to the line between two slabs is about that line */
const NEAR = 600;
/** steps this close (mm) are the same */
const CLOSE = 5;

const mm = (v: number) => Math.round(v).toLocaleString('en-AU');
const dot = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1];
const widthOf = (p: P2[]) => (2 * Math.abs(areaOf(p))) / sides(p).reduce((sum, [a, b]) => sum + far(a, b), 0);
const toLine = (p: P2, [a, b]: [P2, P2]) => {
  const t = Math.min(1, Math.max(0, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / (far(a, b) ** 2 || 1)));
  return far(p, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
};
/** A place in an area, a little in from the middle of its longest side. */
function placeIn(p: P2[]): P2 {
  const [a, b] = [...sides(p)].sort((x, y) => far(...y) - far(...x))[0];
  const [long, by] = [far(a, b), Math.min(100, 0.45 * widthOf(p))];
  return [(a[0] + b[0]) / 2 - ((b[1] - a[1]) / long) * by, (a[1] + b[1]) / 2 + ((b[0] - a[0]) / long) * by];
}

/** The lines round areas that lie side by side: outlines anticlockwise, and the holes in them. */
function join(areas: P2[][]): { outline: P2[]; holes: P2[][] }[] {
  const all = areas.flatMap(sides);
  const next = all.filter(([a, b]) => !all.some(([c, d]) => a === d && b === c));
  const loops: P2[][] = [];
  while (next.length) {
    const loop = [next.shift()!];
    while (loop[loop.length - 1][1] !== loop[0][0]) {
      const [from, at] = loop[loop.length - 1];
      // where areas touch at a corner, the sharpest turn left keeps to the same area
      const turn = (to: P2) => {
        const [u, v]: P2[] = [[at[0] - from[0], at[1] - from[1]], [to[0] - at[0], to[1] - at[1]]];
        return Math.atan2(u[0] * v[1] - u[1] * v[0], dot(u, v));
      };
      const i = next.map((x, k) => ({ x, k })).filter(({ x }) => x[0] === at).sort((a, b) => turn(b.x[1]) - turn(a.x[1]))[0]?.k ?? -1;
      if (i < 0) break;
      loop.push(...next.splice(i, 1));
    }
    loops.push(loop.map(([a]) => a));
  }
  // no corner where the line goes straight on
  const straight = loops.map((l) => l.filter((p, i) => {
    const [a, b] = [l[(i - 1 + l.length) % l.length], l[(i + 1) % l.length]];
    return Math.abs((p[0] - a[0]) * (b[1] - p[1]) - (p[1] - a[1]) * (b[0] - p[0])) > 1e-3 * far(a, p) * far(p, b);
  })).filter((l) => l.length > 2);
  const outer = straight.filter((l) => areaOf(l) > 0).sort((a, b) => areaOf(b) - areaOf(a)).map((outline) => ({ outline, holes: [] as P2[][] }));
  for (const hole of straight.filter((l) => areaOf(l) < 0)) {
    // a place just inside the area that goes round the hole
    const [a, b] = sides(hole)[0];
    const long = far(a, b);
    const at: P2 = [(a[0] + b[0]) / 2 - (b[1] - a[1]) / long, (a[1] + b[1]) / 2 + (b[0] - a[0]) / long];
    [...outer].reverse().find((o) => isIn(at, o.outline))?.holes.push(hole);
  }
  return outer;
}

/** The brick or Hebel of an outside wall, and the ground from its face to the layer behind it. */
interface Strip { box: P2[]; width: number; brick: Leaf[]; opening: Opening | null }

function strips(walls: Wall[], openings: Opening[], lines: [P2, P2][]): Strip[] {
  const of = (w: Wall, leaves: Leaf[], opening: Opening | null): Strip[] => {
    const s = along(leaves);
    if (!s || !w.out || w.layers.length < 2 || !['brick', 'hebel'].includes(w.layers[0].material)) return [];
    const way = Math.sign(dot(w.out, s.n)) || 1;
    const face = way > 0 ? s.hi : s.lo;
    const depth = (l: Leaf) => Math.min(...l.stations.flatMap((x) => [x.p, x.q]).map((p) => (face - dot(p, s.n)) * way));
    const behind = leaves.map(depth).filter((v) => v > w.layers[0].thickness - 2);
    if (!behind.length) return [];
    let width = Math.min(...behind);
    // the line drawn by the frame has the last word
    const drawn = lines.filter(([a, b]) => far(a, b) > 1 && Math.abs(dot([b[0] - a[0], b[1] - a[1]], s.n)) < 0.002 * far(a, b)
      && Math.min(Math.max(dot(a, s.u), dot(b, s.u)), s.t1) - Math.max(Math.min(dot(a, s.u), dot(b, s.u)), s.t0) > 0.3 * (s.t1 - s.t0))
      .map(([a]) => (face - dot(a, s.n)) * way).filter((v) => v > 20 && Math.abs(v - width) <= BY_FRAME).sort((a, b) => Math.abs(a - width) - Math.abs(b - width))[0];
    width = drawn ?? width;
    const at = (t: number, c: number): P2 => [s.u[0] * t + s.n[0] * c, s.u[1] * t + s.n[1] * c];
    const back = face - way * width;
    return [{ box: [at(s.t0, face), at(s.t1, face), at(s.t1, back), at(s.t0, back)], width, brick: leaves.filter((l) => depth(l) < 2), opening }];
  };
  return [
    ...walls.flatMap((w) => of(w, w.leaves, null)),
    ...openings.flatMap((o) => walls.filter((w) => w.id === o.wall).flatMap((w) => of(w, o.solid, o))),
  ];
}

/** Takes the strips on to the corners of the house, where the walls themselves stop short. */
function toCorners(edges: Strip[], houses: P2[][]) {
  const width = new Map<string, number>();
  const found = edges.flatMap((e) => houses.flatMap((h, i) => sides(h).map(([a, b], k) => ({ e, h, i, k, a, b }))).filter(({ a, b }) => {
    const [p, q] = e.box;
    return far(a, b) > 1 && [p, q].every((x) => toLine(x, [a, b]) < 2);
  }).slice(0, 1));
  for (const { e, i, k } of found) width.set(`${i} ${k}`, Math.max(e.width, width.get(`${i} ${k}`) ?? 0));
  for (const { e, h, i, k, a, b } of found) {
    const [p, q, r, s] = e.box;
    const u: P2 = [(q[0] - p[0]) / far(p, q), (q[1] - p[1]) / far(p, q)];
    const n = h.length;
    const same = dot(u, [b[0] - a[0], b[1] - a[1]]) > 0;
    /** how far to go on past an end of the strip */
    const more = (end: P2, corner: P2, before: P2, after: P2, next: number) => {
      const gap = far(end, corner);
      if (gap > SHORT) return 0;
      const inward = (corner[0] - before[0]) * (after[1] - corner[1]) - (corner[1] - before[1]) * (after[0] - corner[0]) < 0;
      // at a corner that goes in, the rebate turns behind the corner
      return gap + (inward ? width.get(`${i} ${(next + n) % n}`) ?? 0 : 0);
    };
    const atA = more(same ? p : q, a, h[(k - 1 + n) % n], b, k - 1);
    const atB = more(same ? q : p, b, a, h[(k + 2) % n], k + 1);
    const [start, end] = same ? [atA, atB] : [atB, atA];
    const go = (x: P2, by: number): P2 => [x[0] + u[0] * by, x[1] + u[1] * by];
    e.box = [go(p, -start), go(q, end), go(r, end), go(s, -start)];
  }
}

interface Zone { areas: P2[][]; house: number | null }

/** A roof is at the floor of the house it is over. Heights in it are from that floor. */
export function setRoofFloors(roof: Roof, floorAt: (p: P2) => number, notes: Note[]) {
  for (const part of new Set(roof.part)) {
    const faces = roof.faces.filter((_, i) => roof.part[i] === part);
    const floors = roof.walls.filter((p) => faces.some((f) => isIn(p, f.plan))).map(floorAt);
    // an eave can reach over a wall of the house beside it
    const under = [...new Set(floors)].filter((v) => floors.filter((x) => x === v).length > 0.25 * floors.length);
    if (!under.length) continue;
    const floor = Math.max(...under);
    for (const f of faces) f.floor = floor;
    if (under.length > 1) notes.push({ text: 'One roof is over houses with floors at different levels. It is built at the height of the higher one. Please check.', on: faces.map((f) => f.id) });
  }
}

export function readSlabs(d: Drawing, local: (p: P2) => P2, walls: Wall[], openings: Opening[], notes: Note[], given: Given): { slabs: Slab[]; floorAt: (p: P2) => number } {
  const houses = footprints({ walls, openings });
  const thickness = given.slabThickness ?? SLAB_THICKNESS;
  const names = [...new Set(d.segments.map((s) => s.layer))];
  const own = LAYERS.map((l) => names.filter((n) => layerName(n) === l)).find((l) => l.length);
  const layers = own ?? names.filter((n) => layerName(n).includes('SLAB') && !NOT_LINES.some((w) => layerName(n).includes(w)));
  let lines = d.segments.filter((s) => layers.includes(s.layer)).map((s): [P2, P2] => [local(s.a), local(s.b)]);
  const count = lines.length;
  let drawn = cells(lines);
  let from = layers.join(', ');
  const noSlab = !drawn.length;
  if (noSlab) {
    lines = [];
    drawn = houses;
    from = 'Outline of the walls';
  }
  if (!drawn.length) return { slabs: [], floorAt: () => 0 };

  // ---- the areas
  const depth = given.rebateDepth ?? REBATE_DEPTH;
  const edges = strips(walls, openings, lines);
  toCorners(edges, houses);
  // where a slab line stops at the rebate, on either side, the rebate changes there too
  const across = edges.flatMap(({ box: [p, q, r, s] }) => [[p, q], [s, r]].flatMap(([a, b]) => lines.flat().filter((x) => toLine(x, [a, b]) < 2 && far(x, a) > 2 && far(x, b) > 2).map((x) => far(x, a) / far(a, b))).map((t): [P2, P2] => {
    return [[s[0] + (r[0] - s[0]) * t, s[1] + (r[1] - s[1]) * t], [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]];
  }));
  // the same point has to be the same object, to tell shared lines
  const points: P2[] = [];
  const one = (p: P2) => points.find((q) => far(p, q) < 0.01) ?? points[points.push(p) - 1];
  const rebates = new Set<P2[]>();
  let zones: Zone[] = [];
  for (const cell of cells([...lines, ...houses.flatMap(sides), ...edges.flatMap((e) => sides(e.box)), ...across])) {
    const at = placeIn(cell);
    if (!drawn.some((x) => isIn(at, x))) continue;
    const house = houses.findIndex((h) => isIn(at, h));
    const area = cell.map(one);
    if (house >= 0 && edges.some((e) => isIn(at, e.box))) rebates.add(area);
    zones.push({ areas: [area], house: house < 0 ? null : house });
  }
  // an outline inside another that it does not touch is a line drawn along the edge
  zones = zones.filter((z) => !zones.some((o) => o !== z && areaOf(o.areas[0]) > areaOf(z.areas[0]) && isIn(placeIn(z.areas[0]), o.areas[0])));

  const border = (a: Zone, b: Zone) => {
    const other = b.areas.flatMap(sides);
    return a.areas.flatMap(sides).filter(([p, q]) => other.some(([r, s]) => p === s && q === r));
  };
  const long = (list: [P2, P2][]) => list.reduce((sum, [a, b]) => sum + far(a, b), 0);
  const put = (z: Zone, into: Zone) => {
    into.areas.push(...z.areas);
    zones = zones.filter((x) => x !== z);
  };
  const small = (z: Zone) => rebates.has(z.areas[0]) || widthOf(z.areas[0]) < NARROW || areaOf(z.areas[0]) < MIN_AREA;
  // an outdoor slab runs in under the brick, up to the frame
  if (depth > 0) {
    const outdoors = zones.filter((z) => z.house === null && !small(z));
    const strip = () => zones.filter((z) => rebates.has(z.areas[0]));
    const take = (z: Zone, into: Zone) => {
      rebates.delete(z.areas[0]);
      put(z, into);
    };
    for (const z of strip()) {
      const beside = outdoors.find((o) => long(border(z, { areas: o.areas.slice(0, 1), house: null })) > 0.5 * Math.max(...sides(z.areas[0]).map((l) => far(...l))));
      if (beside) take(z, beside);
    }
    // and round a corner that goes in
    for (const z of strip()) {
      const beside = outdoors.find((o) => o.areas.slice(1).filter((a) => border(z, { areas: [a], house: null }).length).length > 1);
      if (beside) take(z, beside);
    }
  }
  // the narrowest strips first
  for (const z of zones.filter(small).sort((a, b) => widthOf(a.areas[0]) - widthOf(b.areas[0]))) {
    const beside = zones.filter((x) => x !== z).map((x) => ({ x, same: Number(x.house === z.house), by: long(border(z, x)) })).filter((x) => x.by > 1);
    const best = beside.sort((a, b) => b.same - a.same || b.by - a.by)[0];
    if (best && (best.same || !rebates.has(z.areas[0]))) put(z, best.x);
    else if (z.house === null) zones = zones.filter((x) => x !== z);
  }

  // ---- levels and steps: the blocks first, then plain words
  const numbers = (block: string, inBlock: RegExp, inText: RegExp) => {
    const read = (texts: string[], number: RegExp) => texts.map((t) => number.exec(t)?.slice(1).find((x) => x)).find((x) => x);
    const blocks = d.labels.filter((l) => layerName(l.name) === block).flatMap((l) => {
      const v = read(l.texts, inBlock);
      return v ? [{ at: local(l.at), value: Number(v), from: 'block' }] : [];
    });
    return blocks.length ? blocks : d.texts.flatMap((t) => {
      const v = t.text.length <= 40 ? read([t.text], inText) : undefined;
      return v ? [{ at: local(t.mid), value: Number(v), from: 'text' }] : [];
    });
  };
  const levels = numbers(LEVEL_BLOCK, /(-?\d{1,4}\.\d{1,3})/, /\b(?:F\.?\s?F?\.?L\.?|RL)\s*(?:RL)?\s*[:=]?\s*(-?\d{1,4}\.\d{2,3})/i);
  const steps = numbers(STEP_BLOCK, /^\D*(\d{1,3})\D*$/, /\b(\d{2,3})\s*(?:mm)?\s*(?:S\/D|STEP\s*DOWN)\b|STEP\s*DOWN\s*(\d{2,3})/i);
  /** what a slab is known by in the changes made by hand */
  const placeOf = (z: Zone) => placeIn(z.areas[0]).map(Math.round).join();
  const levelsOf = (z: Zone) => levels.filter((l) => z.areas.some((a) => isIn(l.at, a))).map((l) => l.value);
  const levelOf = (z: Zone) => levelsOf(z)[0] ?? null;
  /** each step with the two areas it is between */
  const stepAt = () => {
    const pairs = zones.flatMap((a, i) => zones.slice(i + 1).map((b) => ({ a, b, line: border(a, b) }))).filter((p) => p.line.length);
    const atEdge = (p: { a: Zone; b: Zone }) => Number((p.a.house === null) !== (p.b.house === null));
    return steps.map((s) => ({ s, on: pairs.map((p) => ({ p, off: Math.min(...p.line.map((l) => toLine(s.at, l))) })).filter((x) => x.off <= NEAR)
      // the edge of a house is the likely place for it
      .sort((x, y) => atEdge(y.p) - atEdge(x.p) || x.off - y.off)[0]?.p ?? null }));
  };
  // areas with nothing to tell them apart are one slab
  for (let again = true; again;) {
    again = false;
    const at = stepAt();
    for (const a of zones) {
      const b = zones.find((x) => x !== a && x.house === a.house && border(a, x).length && !at.some(({ on }) => on && [on.a, on.b].includes(a) && [on.a, on.b].includes(x))
        && (levelOf(a) === null || levelOf(x) === null || levelOf(a) === levelOf(x)));
      if (!b) continue;
      put(b, a);
      again = true;
      break;
    }
  }
  if (!zones.length) return { slabs: [], floorAt: () => 0 };

  const size = (z: Zone) => z.areas.reduce((sum, a) => sum + areaOf(a), 0);
  const corner = (z: Zone) => [0, 1].map((k) => Math.min(...z.areas.flat().map((p) => p[k])));
  zones.sort((a, b) => Number(a.house === null) - Number(b.house === null) || corner(a)[1] - corner(b)[1] || corner(a)[0] - corner(b)[0]);
  const id = (z: Zone) => `Slab ${zones.indexOf(z) + 1}`;
  /** the biggest slab of each house is its floor */
  const mains = houses.flatMap((_, i) => zones.filter((z) => z.house === i).sort((a, b) => size(b) - size(a)).slice(0, 1));
  const redraw = 'Draw the edge of the slab on layer GENERIC-Slab, then open the drawing again.';
  notes.push(noSlab ? { text: 'No slab on the drawing: nothing closed is on layer GENERIC-Slab or GENERIC-Footing. The outline of the walls is used.', on: zones.map(id), fix: redraw }
    : { text: `Slab read from layer ${from} (${count} ${count === 1 ? 'line' : 'lines'}).${own ? '' : ' Please check.'}`, on: zones.map(id), fix: redraw });
  const curves = layers.reduce((sum, l) => sum + (d.skipped.get(l) ?? 0), 0);
  if (curves) notes.push({ text: `${curves} ${curves === 1 ? 'curve' : 'curves'} on the slab layer not read. Please check the edge of the slab.` });
  const bare = houses.filter((_, i) => !zones.some((z) => z.house === i)).length;
  if (bare) notes.push({ text: `${bare} ${bare === 1 ? 'house has' : 'houses have'} walls but no slab drawn under them.`, fix: redraw });

  /** the level given by hand for the first house, or else the one on the drawing */
  const rlOf = (z: Zone) => given.rls?.[placeOf(z)] ?? levelOf(z);
  const stepped = stepAt();
  const done = new Map<Zone, { level: number; from: string }>(mains.map((z) => [z, { level: 0, from: 'Floor of the house' }]));
  /** the house a slab goes with */
  const home = new Map<Zone, number>(zones.flatMap((z) => (z.house === null ? [] : [[z, z.house]])));
  const ask = (z: Zone, text: string, value: number) => {
    notes.push({ text, ask: { key: 'steps', place: placeOf(z), name: 'Below the floor', value, min: -2000, max: 2000 }, on: [id(z)] });
  };
  // outwards from the main slabs, so a step can start from a slab that is itself lower
  for (let left = zones.filter((z) => !done.has(z)); left.length;) {
    const beside = left.flatMap((z) => [...done.keys()].map((o) => {
      const step = stepped.find(({ on }) => on && [on.a, on.b].includes(z) && [on.a, on.b].includes(o))?.s ?? null;
      return { z, o, step, by: long(border(z, o)) };
    })).filter((x) => x.by > 1).sort((a, b) => Number(b.step !== null) - Number(a.step !== null) || b.by - a.by)[0];
    const z = beside?.z ?? left[0];
    // one that touches no other goes by the nearest house
    const middle = placeIn(z.areas[0]);
    const off = (m: Zone) => Math.min(...m.areas.flat().map((p) => far(p, middle)));
    const near = beside?.o ?? [...mains].sort((a, b) => off(a) - off(b))[0];
    const start = near ? done.get(near)!.level : 0;
    const [mine, theirs] = [levelOf(z), near ? rlOf(near) : null];
    const byLevel = mine !== null && theirs !== null ? Math.round((theirs - mine) * 1000) : null;
    const step = beside?.step ?? null;
    const name = `${id(z)} (${z.house === null ? 'outdoors' : 'in the house'})`;
    const [down, how] = step ? [byLevel !== null && byLevel < 0 ? -step.value : step.value, step.from === 'block' ? 'Step symbol' : 'Text'] : byLevel !== null ? [byLevel, 'Levels'] : [z.house === null ? STEP_DOWN : 0, 'Assumed'];
    if (step && byLevel !== null && Math.abs(Math.abs(byLevel) - step.value) > CLOSE) ask(z, `${name}: the step on the drawing is ${mm(step.value)} mm, but RL ${theirs!.toFixed(3)} and RL ${mine!.toFixed(3)} are ${mm(Math.abs(byLevel))} mm apart. The step is used: ${mm(step.value)} mm.`, Math.max(0, down - start));
    else if (how === 'Assumed') ask(z, `${name} has no step and no level on the drawing. ${down ? `${down} mm below` : 'Level with'} the slab beside it is assumed.`, Math.max(0, down - start));
    const told = given.steps?.[placeOf(z)];
    done.set(z, told === undefined ? { level: start - down || 0, from: how } : { level: -told || 0, from: 'Given by you' });
    if (near && !home.has(z)) home.set(z, home.get(near)!);
    left = left.filter((x) => x !== z);
  }

  const first = mains.find((m) => rlOf(m) !== null);
  const base = first ?? mains[0];
  const housePlace = (z: Zone) => `house ${placeOf(z)}`;
  /** each house's floor, from the first one's */
  const floors = houses.map((_, i) => {
    const z = mains.find((m) => m.house === i);
    if (!z || z === base) return 0;
    const place = housePlace(z);
    const down = first && levelOf(z) !== null ? Math.round((rlOf(first)! - levelOf(z)!) * 1000) : 0;
    if (first && down) notes.push({
      text: `${id(z)} is at RL ${levelOf(z)!.toFixed(3)} and ${id(first)} at RL ${rlOf(first)!.toFixed(3)}, so the whole house on ${id(z)} is built ${mm(Math.abs(down))} mm ${down > 0 ? 'lower' : 'higher'}.`,
      ask: { key: 'steps', place, name: `Below ${id(first)}`, value: down, min: -MAX_FLOOR, max: MAX_FLOOR }, on: [id(z)],
    });
    return -(given.steps?.[place] ?? down) || 0;
  });
  const floorAt = (p: P2) => {
    const off = houses.map((h) => (isIn(p, h) ? 0 : Math.min(...sides(h).map((l) => toLine(p, l)))));
    return floors[off.indexOf(Math.min(...off))] ?? 0;
  };
  for (const w of walls.filter((x) => x.leaves.length)) {
    const ends = w.leaves.flatMap((l) => l.stations.flatMap((x) => [x.p, x.q]));
    w.floor = floorAt([0, 1].map((k) => ends.reduce((sum, x) => sum + x[k], 0) / ends.length) as P2);
  }
  const mixed = zones.filter((z) => new Set(levelsOf(z)).size > 1);
  if (mixed.length) notes.push({ text: `More than one level is written on ${mixed.map(id).join(', ')}, with no line or step between them. Please check.`, on: mixed.map(id), fix: 'Draw the line between the levels on layer GENERIC-Slab, then open the drawing again.' });
  const loose = stepped.filter((s) => !s.on).length;
  if (loose) notes.push({ text: `${loose} ${loose === 1 ? 'step is' : 'steps are'} not near a line between two slabs, so not used. Please check.` });
  notes.push({ text: `Slab thickness ${SLAB_THICKNESS} mm is assumed.`, ask: { key: 'slabThickness', name: 'Slab thickness', value: SLAB_THICKNESS, min: 50, max: 1000 }, on: zones.map(id) });

  const cut = zones.filter((z) => z.areas.some((a) => rebates.has(a)));
  if (cut.length) {
    notes.push({ text: `Slab rebate ${REBATE_DEPTH} mm deep is assumed under the brick or Hebel of the outside walls.`, ask: { key: 'rebateDepth', name: 'Rebate depth', value: REBATE_DEPTH, min: 0, max: 500 }, on: cut.map(id) });
  }
  // the brick stands in the rebate, or on the outdoor slab
  for (const e of depth > 0 ? edges : []) {
    const [p, q, r] = e.box;
    const under = Array.from({ length: 20 }, (_, i) => (i + 0.5) / 20).flatMap((t) => {
      const at: P2 = [p[0] + (q[0] - p[0]) * t + (r[0] - q[0]) / 2, p[1] + (q[1] - p[1]) * t + (r[1] - q[1]) / 2];
      const z = zones.find((x) => x.areas.some((a) => (x.house === null || rebates.has(a)) && isIn(at, a)));
      return z ? [{ outdoor: z.house === null, base: Math.min(0, done.get(z)!.level - (z.house === null ? 0 : depth)) }] : [];
    });
    if (!under.length) continue;
    for (const l of e.brick) {
      l.base = Math.min(...under.map((x) => x.base));
      l.overStep = under.filter((x) => x.outdoor).length > under.length / 2;
    }
    if (e.opening) e.opening.leaves = wallAround(e.opening.solid, e.opening.sill, e.opening.head);
  }

  // a post or a short wall out on an outdoor slab stands on it
  for (const l of walls.flatMap((w) => w.leaves).filter((x) => x.base === 0)) {
    const ends = l.stations.flatMap((x) => [x.p, x.q]);
    const middle: P2 = [0, 1].map((k) => ends.reduce((sum, x) => sum + x[k], 0) / ends.length) as P2;
    const z = zones.find((x) => x.house === null && x.areas.some((area) => isIn(middle, area)));
    if (z) l.base = Math.min(0, done.get(z)!.level);
  }

  const slabs = zones.map((z): Slab => {
    const { level, from: levelFrom } = done.get(z)!;
    const main = mains.includes(z);
    const step = z === base ? null : main ? housePlace(z) : placeOf(z);
    const changed = step !== null && given.steps?.[step] !== undefined;
    const houseFloor = floors[home.get(z) ?? 0] ?? 0;
    const zero = base ? rlOf(base) : null;
    // the level of the floor its top is measured from
    const floorRl = zero === null ? null : zero + (main ? 0 : houseFloor / 1000);
    const top = main ? houseFloor : level;
    const thick = given.thick?.[placeOf(z)] ?? thickness;
    const low = depth > 0 ? z.areas.filter((a) => rebates.has(a)) : [];
    const widths = edges.filter((e) => low.some((a) => isIn(placeIn(a), e.box))).map((e) => e.width);
    return {
      id: id(z), kind: z.house === null ? 'outdoor' : 'house', outline: join(z.areas)[0].outline, level, floor: houseFloor, thickness: thick, from,
      levelFrom: changed || (z === base && given.rls?.[placeOf(z)] !== undefined) ? 'Given by you' : main && step && houseFloor ? 'Levels' : levelFrom,
      // a top set by hand has its level with it
      rl: changed && floorRl !== null ? Math.round((floorRl + top / 1000) * 1000) / 1000 : rlOf(z),
      thicknessAssumed: given.slabThickness === undefined && given.thick?.[placeOf(z)] === undefined,
      timber: given.timber?.[placeOf(z)] ?? false, place: placeOf(z), step, above: { name: main && base ? id(base) : 'the floor', rl: floorRl },
      parts: [...join(z.areas.filter((a) => !low.includes(a))).map((p) => ({ ...p, top: level })), ...(low.length ? join(low).map((p) => ({ ...p, top: level - depth })) : [])],
      rebate: low.length ? { width: Math.max(...widths), depth, assumed: given.rebateDepth === undefined } : null,
    };
  });
  return { slabs, floorAt };
}
