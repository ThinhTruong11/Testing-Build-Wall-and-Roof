// Reads the roof from the drawing and sets the height of every face: the rules are in docs/quy-tac-mai.md.
//
// 1. The faces are the roof hatches, and the closed areas between the roof lines where there is no hatch.
// 2. Each face gets a pitch and the way it falls, from the text and arrow on it, or else by rule.
// 3. Faces that share a line are joined there, which sets their heights against each other. Each roof
//    is then put at the height an elevation gives, or else on top of the walls.
import type { Drawing } from './dxf.ts';
import type { Placed } from './elevations.ts';
import { ROOF_THICKNESS } from './house.ts';
import type { Joint, P2, P3, Roof, RoofFace, Given, Note } from './house.ts';
import { layerName } from './layers.ts';

const ROOF_LAYER = 'GENERIC-ROOF';
const NOT_LINES = ['HATCH', 'PATT', 'TEXT', 'ANNO', 'DIM'];
const PATTERN = 'ANSI31';
const COLOR = 11;
const DEFAULT_PITCH = 22.5;
export const MAX_PITCH = 75;
/** the roof surface is this far above the top of the walls at the lowest place over them, as in HCT-ResiD */
const HEEL = 150;
const GIVEN = 'Given by you';
/** points this close are the same point */
const SAME = 5;
/** smaller or thinner areas are arrow heads, gutters and the like */
const MIN_AREA = 0.2e6;
const MIN_WIDTH = 200;
/** more than this apart (mm) is reported */
export const OFF = 50;

const dot = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1];
const minus = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
export const far = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const unitOf = (v: P2): P2 => {
  const long = Math.hypot(v[0], v[1]) || 1;
  return [v[0] / long, v[1] / long];
};
const steep = (pitch: number) => Math.tan((pitch * Math.PI) / 180);
const mm = (v: number) => Math.round(v).toLocaleString('en-AU');
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const areaOf = (p: P2[]) => p.reduce((sum, [x, y], i) => sum + x * p[(i + 1) % p.length][1] - p[(i + 1) % p.length][0] * y, 0) / 2;
export const sides = (p: P2[]) => p.map((a, i): [P2, P2] => [a, p[(i + 1) % p.length]]);
export const isIn = (p: P2, loop: P2[]) => sides(loop).reduce((odd, [a, b]) => (a[1] > p[1] !== b[1] > p[1] && p[0] < a[0] + ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) ? !odd : odd), false);

/** Points spread over the inside of an area. */
function spread(loop: P2[]): P2[] {
  const [xs, ys] = [loop.map((p) => p[0]), loop.map((p) => p[1])];
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const out: P2[] = [];
  for (let i = 0; i < 15; i++) for (let j = 0; j < 15; j++) {
    const p: P2 = [x0 + ((i + 0.47) * (x1 - x0)) / 15, y0 + ((j + 0.53) * (y1 - y0)) / 15];
    if (isIn(p, loop)) out.push(p);
  }
  return out;
}
const shareIn = (loop: P2[], other: P2[]) => {
  const points = spread(loop);
  return points.length ? points.filter((p) => isIn(p, other)).length / points.length : 0;
};
const wideEnough = (loop: P2[]) => {
  const area = Math.abs(areaOf(loop));
  return area >= MIN_AREA && (2 * area) / sides(loop).reduce((sum, [a, b]) => sum + far(a, b), 0) >= MIN_WIDTH;
};

/** Every closed area between lines that touch or cross, anticlockwise. Areas side by side have the same corners along the line they share. */
export function cells(lines: [P2, P2][]): P2[][] {
  const nodes: P2[] = [];
  const node = (p: P2) => {
    const i = nodes.findIndex((q) => far(p, q) <= SAME);
    return i >= 0 ? i : nodes.push(p) - 1;
  };
  const at = lines.map(([a, b]) => [node(a), node(b)]).filter(([a, b]) => a !== b);
  for (let i = 0; i < at.length; i++) for (let j = i + 1; j < at.length; j++) {
    const [a, b, c, d] = [...at[i], ...at[j]].map((k) => nodes[k]);
    const [u, v, w] = [minus(b, a), minus(d, c), minus(c, a)];
    const cross = u[0] * v[1] - u[1] * v[0];
    if (Math.abs(cross) < 1e-3 * far(a, b) * far(c, d)) continue;
    const [s, t] = [(w[0] * v[1] - w[1] * v[0]) / cross, (w[0] * u[1] - w[1] * u[0]) / cross];
    if (s > 0 && s < 1 && t > 0 && t < 1) node([a[0] + u[0] * s, a[1] + u[1] * s]);
  }
  // each line is cut at the points on it
  const next = new Map<number, Set<number>>();
  for (const [i, j] of at) {
    const [a, u, long] = [nodes[i], unitOf(minus(nodes[j], nodes[i])), far(nodes[i], nodes[j])];
    const on = nodes.map((p, k) => ({ k, t: dot(minus(p, a), u), off: Math.abs(dot(minus(p, a), [-u[1], u[0]])) })).filter((x) => x.off <= SAME && x.t >= -SAME && x.t <= long + SAME).sort((x, y) => x.t - y.t);
    for (let k = 1; k < on.length; k++) for (const [p, q] of [[on[k - 1].k, on[k].k], [on[k].k, on[k - 1].k]]) next.set(p, (next.get(p) ?? new Set()).add(q));
  }
  // lines that end in the open close nothing
  for (let changed = true; changed;) {
    changed = false;
    for (const [p, set] of next) if (set.size === 1) {
      next.get([...set][0])!.delete(p);
      next.delete(p);
      changed = true;
    } else if (!set.size) next.delete(p);
  }
  const round = new Map([...next].map(([p, set]) => [p, [...set].sort((a, b) => Math.atan2(...(minus(nodes[a], nodes[p]).reverse() as P2)) - Math.atan2(...(minus(nodes[b], nodes[p]).reverse() as P2)))]));
  const done = new Set<string>();
  const out: P2[][] = [];
  for (const [p, list] of round) for (const q of list) {
    const loop: P2[] = [];
    for (let [a, b] = [p, q]; !done.has(`${a},${b}`);) {
      done.add(`${a},${b}`);
      loop.push(nodes[a]);
      const turn = round.get(b)!;
      [a, b] = [b, turn[(turn.indexOf(a) - 1 + turn.length) % turn.length]];
    }
    if (loop.length > 2 && areaOf(loop) > 0) out.push(loop);
  }
  return out;
}

function closedAreas(lines: [P2, P2][]): P2[][] {
  // Lines that touch nothing else make areas inside others: an outline drawn twice, or a skylight.
  let kept = cells(lines).filter(wideEnough);
  for (const big of [...kept].sort((a, b) => areaOf(b) - areaOf(a))) {
    const inside = kept.filter((x) => x !== big && areaOf(x) < areaOf(big) && shareIn(x, big) > 0.95);
    if (!inside.length || !kept.includes(big)) continue;
    const full = inside.reduce((sum, x) => sum + areaOf(x), 0) > 0.8 * areaOf(big);
    kept = kept.filter((x) => (full ? x !== big : !inside.includes(x)));
  }
  return kept;
}

/** Corners close together become one, and corners of one area lying on the side of another are added to it. */
function tidy(loops: P2[][]): P2[][] {
  const nodes: P2[] = [];
  const snapped = loops.map((l) => l.map((p) => nodes.find((q) => far(p, q) <= SAME) ?? nodes[nodes.push(p) - 1])).map((l) => l.filter((p, i) => p !== l[(i + 1) % l.length]));
  return snapped.filter((l) => l.length > 2).map((l) => (areaOf(l) < 0 ? [...l].reverse() : l)).map((l) => sides(l).flatMap(([a, b]) => {
    const [u, long] = [unitOf(minus(b, a)), far(a, b)];
    const on = nodes.map((p) => ({ p, t: dot(minus(p, a), u), off: Math.abs(dot(minus(p, a), [-u[1], u[0]])) })).filter((x) => x.p !== a && x.p !== b && x.off <= SAME && x.t > SAME && x.t < long - SAME);
    return [a, ...on.sort((x, y) => x.t - y.t).map((x) => x.p)];
  }));
}

interface Slope { value: number; at: P2; height: number; shared: boolean; layer: string }
interface Fall { from: P2; to: P2; layer: string }

/** Texts that give a pitch: 11 deg alone, or with a word such as ROOF PITCH, which can be for the whole roof. */
function pitchTexts(d: Drawing, local: (p: P2) => P2, unit: number): Slope[] {
  return d.texts.flatMap((t): Slope[] => {
    if (t.text.length > 40) return [];
    const m = /^([A-Z\s:=@.,-]*)(\d{1,2}(?:\.\d+)?)\s*(?:\u00b0|DEG(?:REES?)?\b)([A-Z\s.,-]*)$/i.exec(t.text);
    if (!m || Number(m[2]) > MAX_PITCH || /\b(LESS|MORE|MIN|MAX|UNDER|OVER)/i.test(t.text)) return [];
    const words = `${m[1]} ${m[3]}`;
    const shared = /ROOF|PITCH/i.test(words);
    if (!shared && /[A-Z]{2}/i.test(words) && !/SLOPE|FALL/i.test(words)) return [];
    return [{ value: Number(m[2]), at: local(t.mid), height: t.height * unit, shared, layer: layerName(t.layer) }];
  });
}

/** Arrows of any kind: leaders, tapered lines, and lines with a head drawn on one end. */
function arrows(d: Drawing, local: (p: P2) => P2, inRoof: (p: P2) => boolean): Fall[] {
  const out: Fall[] = d.arrows.map((a) => ({ layer: layerName(a.layer), from: local(a.from), to: local(a.to) }));
  const lines = d.segments.map((s) => ({ layer: layerName(s.layer), a: local(s.a), b: local(s.b) })).filter((s) => far(s.a, s.b) > 5 && far(s.a, s.b) <= 6000 && inRoof(s.a) && inRoof(s.b));
  const heads = [...d.triangles, ...d.hatches.filter((h) => h.pattern === 'SOLID').flatMap((h) => h.loops)].map((t) => t.map(local).filter((p, i, all) => !all.slice(0, i).some((q) => far(p, q) < 1))).filter((t) => t.length === 3 && t.every(inRoof));
  const cell = (p: P2) => p.map((v) => Math.round(v / 20));
  const ends = new Map<string, { at: P2; to: P2 }[]>();
  for (const { a, b } of lines) for (const [at, to] of [[a, b], [b, a]]) ends.set(cell(at).join(), [...(ends.get(cell(at).join()) ?? []), { at, to }]);
  for (const { layer, a, b } of lines) {
    const long = far(a, b);
    if (long < 150) continue;
    for (const [tail, tip] of [[a, b], [b, a]]) {
      const back = unitOf(minus(tail, tip));
      const [cx, cy] = cell(tip);
      const barbs = [-1, 0, 1].flatMap((i) => [-1, 0, 1].flatMap((j) => ends.get(`${cx + i},${cy + j}`) ?? [])).filter((e) => far(e.at, tip) <= 5 && far(e.at, e.to) <= Math.min(1000, 0.6 * long)).map((e) => {
        const v = unitOf(minus(e.to, e.at));
        return (Math.atan2(back[0] * v[1] - back[1] * v[0], dot(back, v)) * 180) / Math.PI;
      });
      if (barbs.some((x) => x >= 5 && x <= 50) && barbs.some((x) => x <= -5 && x >= -50)) out.push({ layer, from: tail, to: tip });
      for (const t of heads) {
        const point = [...t].sort((p, q) => far(q, tail) - far(p, tail))[0];
        const [p, q] = t.filter((x) => x !== point);
        const base: P2 = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
        const size = far(base, point);
        // the line runs up to the head or into it, and the head points the same way
        if (size <= long && (far(tip, base) <= 0.3 * size || far(tip, point) <= 0.3 * size) && dot(unitOf(minus(point, base)), back) < -0.95) out.push({ layer, from: tail, to: point });
      }
    }
  }
  return out;
}

/** The lines where faces meet. */
function jointsOf(plans: P2[][]): Joint[] {
  const out: Joint[] = [];
  plans.forEach((p, a) => plans.forEach((q, b) => {
    if (b <= a) return;
    for (const [from, to] of sides(p)) for (const [c, e] of sides(q)) if (far(from, e) <= SAME && far(to, c) <= SAME) out.push({ a, b, from, to });
  }));
  return out;
}

/** How unlike the slopes of two faces are along the line they share: 0 when they can meet all along it. */
function twist(j: Joint, slope: (face: number) => P2): number {
  const e = unitOf(minus(j.to, j.from));
  return Math.abs(dot(slope(j.a), e) - dot(slope(j.b), e));
}

/**
 * The way each face falls where there is no arrow: from where the roofs meet to the outside. A face can have
 * a few outside edges (a gable has its eave and its ends), so the ways are picked that let the faces meet.
 */
function fallOutwards(plans: P2[][], joints: Joint[], pitch: number[], fixed: (P2 | null)[]): P2[] {
  const inner = (i: number, a: P2, b: P2) => joints.some((j) => (j.a === i || j.b === i) && ((far(j.from, a) <= SAME && far(j.to, b) <= SAME) || (far(j.from, b) <= SAME && far(j.to, a) <= SAME)));
  const outward = ([a, b]: [P2, P2]): P2 => unitOf([b[1] - a[1], a[0] - b[0]]);
  const distinct = (list: P2[]) => list.filter((v, i) => !list.slice(0, i).some((w) => dot(v, w) > 0.9998));
  const edges = plans.map((p, i) => sides(p).filter(([a, b]) => far(a, b) > SAME && !inner(i, a, b)).sort((x, y) => far(...y) - far(...x)));
  const all = distinct(edges.flat().map(outward));
  const choices = plans.map((_, i) => (fixed[i] ? [fixed[i]!] : edges[i].length ? distinct(edges[i].map(outward)) : all));
  const mine = plans.map((p, i) => joints.filter((j) => j.a === i || j.b === i).map((j) => {
    const [a, b] = sides(p).find(([x, y]) => (far(x, j.from) <= SAME && far(y, j.to) <= SAME) || (far(x, j.to) <= SAME && far(y, j.from) <= SAME))!;
    const out = outward([a, b]);
    return { j, long: far(a, b), inwards: [-out[0], -out[1]] as P2 };
  }));
  const pick = choices.map((c) => c[0] ?? ([0, -1] as P2));
  /** steepness does not matter here, but unlike pitches do */
  const most = Math.max(0.01, ...pitch.map(steep));
  const slope = (i: number): P2 => [(-pick[i][0] * steep(pitch[i])) / most, (-pick[i][1] * steep(pitch[i])) / most];
  const cost = (i: number) => mine[i].reduce((sum, { j, long, inwards }) => {
    const other = slope(j.a === i ? j.b : j.a);
    const same = Math.hypot(other[0] - slope(i)[0], other[1] - slope(i)[1]) < 0.02;
    // the faces should meet all along the line, bend there, and fall away from it
    return sum + long * (twist(j, slope) + (same ? 0.5 : 0) - 0.1 * dot(pick[i], inwards));
  }, 0);
  const best = (i: number, score: () => number) => {
    const before = pick[i];
    let [found, least] = [before, score() - 1e-6];
    for (const c of choices[i]) {
      pick[i] = c;
      const v = score();
      if (v < least) [found, least] = [c, v];
    }
    pick[i] = found;
    return found !== before;
  };
  // first each face on its own, then together until nothing gets better
  plans.forEach((_, i) => best(i, () => mine[i].reduce((sum, { long, inwards }) => sum - long * dot(pick[i], inwards), 0)));
  for (let turn = 0, changed = true; changed && turn < 50; turn++) {
    changed = false;
    plans.forEach((_, i) => { if (best(i, () => cost(i))) changed = true; });
    if (changed) continue;
    // two neighbours at once
    for (const j of joints) {
      const [a, b] = [pick[j.a], pick[j.b]];
      const total = () => cost(j.a) + cost(j.b);
      let [least, found] = [total() - 1e-6, null as [P2, P2] | null];
      for (const x of choices[j.a]) for (const y of choices[j.b]) {
        [pick[j.a], pick[j.b]] = [x, y];
        if (total() < least) [least, found] = [total(), [x, y]];
      }
      [pick[j.a], pick[j.b]] = found ?? [a, b];
      if (found) changed = true;
    }
  }
  return pick;
}

/** Sets the height of every face from the pitches. Gives the largest gap (mm) left where faces should meet. */
export function settle(roof: Roof, wallTop: number): number {
  const { faces, joints, part } = roof;
  if (!joints) return 0;
  /** height at a point, less the face's own offset */
  const drop = (i: number, p: P2) => -steep(faces[i].pitch) * dot(faces[i].down, p);
  const offset = faces.map(() => 0);
  const group = faces.map((_, i) => i);
  const apart = (j: Joint, p: P2) => offset[j.a] + drop(j.a, p) - offset[j.b] - drop(j.b, p);
  // the lines along which two faces really can meet come first
  const slope = (i: number): P2 => [-steep(faces[i].pitch) * faces[i].down[0], -steep(faces[i].pitch) * faces[i].down[1]];
  const order = joints.map((j) => ({ j, off: Math.round(twist(j, slope) * far(j.from, j.to)) })).sort((a, b) => a.off - b.off || far(b.j.from, b.j.to) - far(a.j.from, a.j.to));
  for (const { j } of order) {
    if (group[j.a] === group[j.b]) continue;
    const by = (apart(j, j.from) + apart(j, j.to)) / 2;
    const moved = group[j.b];
    group.forEach((g, i) => {
      if (g !== moved) return;
      offset[i] += by;
      group[i] = group[j.a];
    });
  }
  const height = (i: number, p: P2) => offset[i] + drop(i, p);
  for (const n of new Set(part)) {
    const mine = faces.map((_, i) => i).filter((i) => part[i] === n);
    const lifts = roof.known.filter((k) => part[k.face] === n).map((k) => k.z - height(k.face, k.at)).sort((a, b) => a - b);
    let lift = lifts[Math.floor(lifts.length / 2)];
    if (lift === undefined) {
      // the lowest place over a wall
      const over = roof.walls.flatMap((p) => mine.filter((i) => isIn(p, faces[i].plan)).map((i) => height(i, p)));
      lift = wallTop + roof.above - (over.length ? Math.min(...over) : Math.min(...mine.flatMap((i) => faces[i].plan.map((p) => height(i, p)))));
    }
    for (const i of mine) offset[i] += lift;
  }
  faces.forEach((f, i) => (f.under = f.plan.map((p): P3 => [p[0], p[1], height(i, p) - roof.thickness])));
  return Math.max(0, ...joints.flatMap((j) => [j.from, j.to].map((p) => Math.abs(apart(j, p)))));
}

export const roofTop = (roof: Roof) => Math.max(...roof.faces.flatMap((f) => f.under.map((p) => p[2] + f.floor))) + roof.thickness;

/** A face seen edge-on in an elevation shows as a sloping line: its pitch, and the height of a point on it. */
function onElevation(plan: P2[], down: P2, views: Placed[], unit: number, wallTop: number): { name: string; pitch: number; at: P2; z: number } | null {
  const found = views.flatMap((v) => {
    const right: P2 = [-v.out[1], v.out[0]];
    if (Math.abs(dot(down, right)) < 0.98) return [];
    const xs = plan.map((p) => dot(p, right));
    const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
    const lines = v.segments.flatMap((s) => {
      const [a, b] = [s.a, s.b].map((p): P2 => [p[0] * unit - v.shift, p[1] * unit - v.floor]).sort((p, q) => p[0] - q[0]);
      const run = b[0] - a[0];
      const pitch = (Math.atan2(Math.abs(b[1] - a[1]), run) * 180) / Math.PI;
      const shared = Math.min(b[0], x1) - Math.max(a[0], x0);
      if (run < 500 || pitch < 1 || pitch > MAX_PITCH || (b[1] - a[1]) * dot(down, right) > 0 || shared < 0.6 * Math.min(run, x1 - x0) || Math.max(a[1], b[1]) < wallTop - 300) return [];
      const x = (Math.max(a[0], x0) + Math.min(b[0], x1)) / 2;
      return [{ pitch, shared, x, z: a[1] + ((b[1] - a[1]) * (x - a[0])) / run }];
    });
    // the longest, and of those side by side the top one
    const long = Math.max(...lines.map((l) => l.shared));
    const line = lines.filter((l) => l.shared >= 0.8 * long).sort((a, b) => b.z - a.z)[0];
    if (!line) return [];
    const middle = plan[0];
    const by = line.x - dot(middle, right);
    return [{ name: v.name, pitch: Math.round(line.pitch * 10) / 10, at: [middle[0] + right[0] * by, middle[1] + right[1] * by] as P2, z: line.z, long }];
  });
  return found.sort((a, b) => b.long - a.long)[0] ?? null;
}

/** Reads the roof; null when the drawing has none that can be built. */
export function readRoof(d: Drawing, local: (p: P2) => P2, unit: number, walls: P2[], wallTop: number, views: Placed[], notes: Note[], given: Given): Roof | null {
  const names = [...new Set([...d.segments, ...d.hatches].map((s) => s.layer))];
  const own = names.filter((n) => layerName(n) === ROOF_LAYER);
  const layers = own.length ? own : names.filter((n) => layerName(n).includes('ROOF') && !NOT_LINES.some((w) => layerName(n).includes(w)));
  if (!layers.length) {
    notes.push({ text: `No roof on the drawing: nothing is on layer ${ROOF_LAYER} or another layer with ROOF in its name.` });
    return null;
  }
  const lines = d.segments.filter((s) => layers.includes(s.layer)).map((s): [P2, P2] => [local(s.a), local(s.b)]);
  notes.push({ text: `Roof read from layer ${layers.join(', ')} (${count(lines.length, 'line')}).${own.length ? '' : ' Please check.'}` });
  const fromLayer = notes[notes.length - 1];
  fromLayer.fix = `Put the roof lines on layer ${ROOF_LAYER}, then open the drawing again.`;
  const curves = layers.reduce((sum, l) => sum + (d.skipped.get(l) ?? 0), 0);
  if (curves) notes.push({ text: `${count(curves, 'curve or other shape', 'curves or other shapes')} on the roof layer not read.` });

  // ---- the faces
  const hatches = d.hatches.filter((h) => layerName(h.layer) === ROOF_LAYER);
  const zones = hatches.filter((h) => h.pattern === PATTERN && h.color === COLOR);
  const other = hatches.filter((h) => !zones.includes(h) && h.pattern !== 'SOLID').length;
  if (other) notes.push({ text: `${count(other, 'hatch', 'hatches')} on layer ${ROOF_LAYER} not used: a roof area is hatched ${PATTERN} in colour ${COLOR}.` });
  const hatched = zones.flatMap((h) => {
    const loops = h.loops.map((l) => l.map(local)).filter((l) => Math.abs(areaOf(l)) >= MIN_AREA);
    return loops.filter((l) => !loops.some((o) => o !== l && Math.abs(areaOf(o)) > Math.abs(areaOf(l)) && shareIn(l, o) > 0.95));
  });
  const between = closedAreas(lines).filter((l) => !hatched.some((h) => shareIn(l, h) > 0.5));
  let plans = tidy([...hatched, ...between]);
  if (!plans.length) {
    notes.push({ text: 'The roof lines do not close into areas, so no roof is built.' });
    return null;
  }

  // ---- which faces belong together, and whether they are over the house
  let joints = jointsOf(plans);
  const together = (n: number, list: Joint[]) => {
    const part = Array.from({ length: n }, (_, i) => i);
    for (const j of list) {
      const [a, b] = [part[j.a], part[j.b]];
      if (a !== b) part.forEach((p, i) => { if (p === b) part[i] = a; });
    }
    return part;
  };
  const first = together(plans.length, joints);
  const covers = new Set(first.filter((_, i) => walls.some((p) => isIn(p, plans[i]))));
  const away = new Set(first).size - covers.size;
  if (away) notes.push({ text: `${count(away, 'roof')} on the drawing not over any wall, so not built.` });
  plans = plans.filter((_, i) => covers.has(first[i]));
  if (!plans.length) return null;
  // numbered from the front, left to right
  const middle = (p: P2[]): P2 => [0, 1].map((k) => (Math.min(...p.map((v) => v[k])) + Math.max(...p.map((v) => v[k]))) / 2) as P2;
  plans.sort((a, b) => Math.round((middle(a)[1] - middle(b)[1]) / 100) || middle(a)[0] - middle(b)[0]);
  joints = jointsOf(plans);
  const part = together(plans.length, joints);

  // ---- pitch and fall
  const texts = pitchTexts(d, local, unit);
  const [xs, ys] = [0, 1].map((k) => plans.flat().map((p) => p[k]));
  const box = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const inBox = (p: P2) => p[0] >= box[0] && p[0] <= box[1] && p[1] >= box[2] && p[1] <= box[3];
  const shown = arrows(d, local, inBox);
  const isRoof = (layer: string) => layer.includes('ROOF');
  const toLine = (p: P2, a: P2, b: P2) => {
    const t = Math.min(1, Math.max(0, dot(minus(p, a), minus(b, a)) / (far(a, b) ** 2 || 1)));
    return far(p, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  };
  const clash: string[] = [];
  const read = plans.map((plan, i) => {
    const mine = texts.filter((t) => isIn(t.at, plan));
    const best = [...mine].sort((a, b) => Number(a.shared) - Number(b.shared) || Number(isRoof(b.layer)) - Number(isRoof(a.layer)))[0] ?? null;
    if (new Set(mine.filter((t) => t.shared === best?.shared).map((t) => t.value)).size > 1) clash.push(`Roof ${i + 1}`);
    // the arrow beside the text, or one on the roof layer
    const fall = shown.filter((a) => isIn([(a.from[0] + a.to[0]) / 2, (a.from[1] + a.to[1]) / 2], plan))
      .map((a) => ({ a, off: best ? toLine(best.at, a.from, a.to) : Infinity }))
      .filter(({ a, off }) => isRoof(a.layer) || (best && off <= Math.max(1500, 8 * best.height)))
      .sort((p, q) => p.off - q.off)[0]?.a;
    let down = fall ? unitOf(minus(fall.to, fall.from)) : null;
    // drawn by hand, so nearly square to an edge is square to it
    if (down) down = sides(plan).filter(([a, b]) => far(a, b) > 300).flatMap(([a, b]): P2[] => [unitOf([b[1] - a[1], a[0] - b[0]]), unitOf([a[1] - b[1], b[0] - a[0]])]).filter((n) => dot(n, down!) > Math.cos(Math.PI / 18)).sort((p, q) => dot(q, down!) - dot(p, down!))[0] ?? down;
    return { text: best, down };
  });
  if (clash.length) notes.push({ text: `More than one pitch is written on ${clash.join(', ')}. Please check.`, on: clash });
  const lost = texts.filter((t) => isRoof(t.layer) && !t.shared && !plans.some((p) => isIn(t.at, p)));
  if (lost.length) notes.push({ text: `${count(lost.length, 'pitch', 'pitches')} not on any roof area, please check: ${lost.map((t) => `${t.value}\u00b0`).join(', ')}.` });

  const shared = texts.find((t) => t.shared)?.value ?? null;
  const downs = fallOutwards(plans, joints, read.map((r) => r.text?.value ?? shared ?? given.pitch ?? DEFAULT_PITCH), read.map((r) => r.down));
  const seen = plans.map((plan, i) => onElevation(plan, downs[i], views, unit, wallTop));
  // a roof is mostly one pitch, so what is measured on one face is good for the faces not seen edge-on
  const usual = (n: number) => {
    const votes = new Map<number, number>();
    seen.forEach((s, i) => { if (s && part[i] === n) votes.set(s.pitch, (votes.get(s.pitch) ?? 0) + 1); });
    return [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  };
  const differ: string[] = [];
  const faces = plans.map((plan, i): RoofFace => {
    const { text, down } = read[i];
    const measured = seen[i]?.pitch ?? usual(part[i]);
    if (text && seen[i] && Math.abs(text.value - seen[i]!.pitch) > 1) differ.push(`Roof ${i + 1} (${text.value}\u00b0, ${seen[i]!.pitch}\u00b0 on ${seen[i]!.name})`);
    const [pitch, from] = text ? [text.value, 'Text'] : measured !== null ? [measured, 'Elevation'] : shared !== null ? [shared, 'Text for the whole roof'] : given.pitch !== undefined ? [given.pitch, GIVEN] : [DEFAULT_PITCH, 'Assumed'];
    return { id: `Roof ${i + 1}`, plan, pitch, from, assumed: from === 'Assumed', down: downs[i], downAssumed: !down, under: [], floor: 0 };
  });
  if (differ.length) notes.push({ text: `Pitch in the text is not the pitch on the elevation, the text is used: ${differ.join(', ')}.`, on: differ.map((t) => t.split(' (')[0]) });

  const roof: Roof = {
    thickness: ROOF_THICKNESS, above: given.roofAbove ?? HEEL, faces, joints, part, walls,
    known: seen.flatMap((s, face) => (s ? [{ face, at: s.at, z: s.z }] : [])),
  };
  const gap = settle(roof, wallTop);
  // the roof is drawn as one, so heights that do not agree are told
  const off = roof.known.map(({ face, at, z }) => {
    const { under, down, pitch } = faces[face];
    return Math.abs(under[0][2] + roof.thickness - steep(pitch) * dot(down, minus(at, [under[0][0], under[0][1]])) - z);
  });
  if (Math.max(0, ...off) > OFF) notes.push({ text: `Roof heights on the elevations do not agree, by up to ${mm(Math.max(...off))} mm. Please check.` });
  notes.push({ text: hatched.length ? `${count(hatched.length, 'roof face')} from hatches${between.length ? `, ${between.length} from the lines` : ''}.` : `No roof hatch found, so each closed area between the roof lines is a roof face: ${faces.length}.`, on: faces.map((f) => f.id), fix: `Hatch each roof area with ${PATTERN} in colour ${COLOR} on layer ${ROOF_LAYER}, then open the drawing again.` });
  fromLayer.on = faces.map((f) => f.id);
  const guessedOnes = faces.filter((f) => f.assumed || f.from === GIVEN);
  const guessed = guessedOnes.length;
  if (guessed) notes.push({
    text: `${count(guessed, 'roof face has', 'roof faces have')} no pitch on the drawing, so ${DEFAULT_PITCH}\u00b0 is assumed.`,
    on: guessedOnes.map((f) => f.id),
    ask: { key: 'pitch', name: 'Roof pitch', value: DEFAULT_PITCH, min: 0, max: MAX_PITCH },
  });
  const outwards = faces.filter((f) => f.downAssumed).length;
  if (outwards) notes.push({ text: `${count(outwards, 'roof face has', 'roof faces have')} no arrow, so ${outwards === 1 ? 'it is' : 'they are'} taken to fall to the outside walls.`, on: faces.filter((f) => f.downAssumed).map((f) => f.id), fix: 'Draw an arrow to the low side on each face that is wrong, then open the drawing again.' });
  const parts = [...new Set(part)];
  if (parts.some((n) => !roof.known.some((k) => part[k.face] === n))) notes.push({
    text: `The roof height is assumed: the roof surface is ${HEEL} mm above the top of the outside walls.`,
    on: faces.filter((_, i) => !roof.known.some((k) => part[k.face] === part[i])).map((f) => f.id),
    ask: { key: 'roofAbove', name: 'Above the walls', value: HEEL, min: 0, max: 3000 },
  });
  if (gap > OFF) notes.push({ text: `Some roof faces do not meet along the line between them, by up to ${mm(gap)} mm. Please check the pitches and arrows.` });
  return roof;
}
