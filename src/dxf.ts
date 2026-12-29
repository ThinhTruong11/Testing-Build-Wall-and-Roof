// Reads a DXF file: straight lines, hatches and text from the model space, with blocks opened up.
// Nothing here knows about walls. Coordinates are left in the drawing's own units.
import type { P2 } from './house.ts';

export interface Segment { layer: string; a: P2; b: P2 }
/** color: the AutoCAD colour number, from the layer when the hatch has none of its own */
export interface Hatch { layer: string; pattern: string; color: number; loops: P2[][] }
/** A leader or a line narrowing to a point. A plain line with a head drawn on it is not one of these. */
export interface Arrow { layer: string; from: P2; to: P2 }
export interface Text {
  text: string;
  layer: string;
  /** where it is placed, and roughly its middle */
  at: P2;
  mid: P2;
  height: number;
  /** the way it is written */
  way: P2;
}
/** A placed block: the corners of the box round it, turned as the block is, and the layers drawn on in it. */
export interface Insert { name: string; layer: string; corners: P2[]; layers: string[] }
/** A placed block with the words in it or on it, such as a floor level. */
export interface Label { name: string; at: P2; texts: string[] }
/** An elevation, in its own coordinates. */
export interface Elevation { name: string; segments: Segment[]; texts: Text[] }

/** Blocks with these names are elevations. They are kept apart from the plan. */
const ELEVATION = /_E[1-8]$/i;

export interface Drawing {
  /** mm in one drawing unit, or null when the file does not say */
  unit: number | null;
  segments: Segment[];
  hatches: Hatch[];
  texts: Text[];
  inserts: Insert[];
  labels: Label[];
  elevations: Elevation[];
  arrows: Arrow[];
  /** filled or closed triangles, which can be arrow heads */
  triangles: P2[][];
  /** things that are not read, by layer: arcs, curved polyline parts, multilines and so on */
  skipped: Map<string, number>;
}

/** A file that cannot be read; the message is for the user. */
export class DrawingError extends Error {}

type Pair = [code: number, value: string];
interface Entity { type: string; pairs: Pair[]; vertices: Entity[] }
interface Block { name: string; base: P2; entities: Entity[] }
/** x' = a x + c y + e, y' = b x + d y + f */
type Matrix = [number, number, number, number, number, number];

const UNITS: Record<number, number> = { 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000 };
const NOT_READ = new Set(['ARC', 'CIRCLE', 'ELLIPSE', 'SPLINE', 'MLINE', 'REGION', '3DSOLID', 'BODY', '3DFACE', 'SOLID', 'TRACE']);

const apply = (m: Matrix, [x, y]: P2): P2 => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const times = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  ...apply(m, [n[4], n[5]]),
];

const text = (e: Entity, code: number, none = '') => e.pairs.find((p) => p[0] === code)?.[1].trim() ?? none;
const num = (e: Entity, code: number, none = 0) => {
  const v = parseFloat(text(e, code));
  return Number.isFinite(v) ? v : none;
};
/** Flat entities drawn facing down are stored mirrored. */
const facing = (e: Entity): Matrix => (num(e, 230, 1) < 0 ? [-1, 0, 0, 1, 0, 0] : [1, 0, 0, 1, 0, 0]);

function readPairs(source: string): Pair[] {
  if (source.startsWith('AutoCAD Binary DXF')) throw new DrawingError('This is a binary DXF. Save it again as an ASCII (text) DXF.');
  if (/^AC10\d\d/.test(source)) throw new DrawingError('This is a DWG file. Save it as DXF first.');
  const lines = source.split(/\r\n|\n|\r/);
  const pairs: Pair[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i], 10);
    if (Number.isNaN(code)) throw new DrawingError('This file is not a DXF, or it is damaged.');
    pairs.push([code, lines[i + 1]]);
  }
  return pairs;
}

/** The file's units, the blocks by name, and the entities in the model space. */
function readFile(source: string) {
  const pairs = readPairs(source);
  const blocks = new Map<string, Block>();
  const model: Entity[] = [];
  const layers: Entity[] = [];
  const records: Entity[] = [];
  let unit: number | null = null;
  let section = '';
  let block: Block | null = null;
  let current: Entity | null = null;
  let parent: Entity | null = null; // an old style polyline, whose vertices follow it

  for (let i = 0; i < pairs.length; i++) {
    const [code, raw] = pairs[i];
    if (code !== 0) {
      if (section === 'HEADER' && code === 9 && raw.trim() === '$INSUNITS') unit = UNITS[parseInt(pairs[i + 1]?.[1], 10)] ?? null;
      current?.pairs.push(pairs[i]);
      continue;
    }
    const type = raw.trim();
    if (current?.type === 'BLOCK' && block) {
      block.base = [num(current, 10), num(current, 20)];
      block.name = text(current, 2);
      blocks.set(text(current, 2).toUpperCase(), block);
    }
    current = null;
    if (type === 'SECTION') section = pairs[i + 1]?.[1].trim() ?? '';
    else if (type === 'ENDSEC') section = '';
    else if (section === 'TABLES' && type === 'LAYER') layers.push((current = { type, pairs: [], vertices: [] }));
    else if (section === 'TABLES' && type === 'BLOCK_RECORD') records.push((current = { type, pairs: [], vertices: [] }));
    else if (section !== 'BLOCKS' && section !== 'ENTITIES') continue;
    else if (type === 'BLOCK') {
      block = { name: '', base: [0, 0], entities: [] };
      current = { type, pairs: [], vertices: [] };
    } else if (type === 'ENDBLK') block = parent = null;
    else if (type === 'SEQEND') parent = null;
    else {
      current = { type, pairs: [], vertices: [] };
      if (type === 'VERTEX' && parent) parent.vertices.push(current);
      else {
        parent = type === 'POLYLINE' ? current : null;
        (section === 'BLOCKS' ? block?.entities : model)?.push(current);
      }
    }
  }
  if (!model.length) throw new DrawingError('Nothing is drawn in this file.');
  const colors = new Map(layers.map((l) => [text(l, 2), Math.abs(num(l, 62, 7))]));
  // a dynamic block that was changed is placed under a made-up name such as *U12, and points to its own block
  const byHandle = new Map(records.map((r) => [text(r, 5).toUpperCase(), text(r, 2)]));
  const names = new Map<string, string>();
  for (const r of records) {
    const tag = r.pairs.findIndex(([code, v]) => code === 1001 && v.trim().toUpperCase() === 'ACDBBLOCKREPBTAG');
    const own = tag < 0 ? undefined : byHandle.get(r.pairs.slice(tag).find(([code]) => code === 1005)?.[1].trim().toUpperCase() ?? '');
    if (own) names.set(text(r, 2).toUpperCase(), own);
  }
  return { unit, blocks, model, colors, names };
}

/** The outlines of a hatch. Its data has to be read in order, as the same codes come back many times. */
function hatchLoops(e: Entity): P2[][] {
  const p = e.pairs;
  let i = p.findIndex((x) => x[0] === 91);
  if (i < 0) return [];
  const seek = (code: number) => {
    while (i < p.length && p[i][0] !== code) i++;
    return i < p.length ? parseFloat(p[i++][1]) : 0;
  };
  const point = (): P2 => [seek(10), seek(20)];
  const loops: P2[][] = [];
  const count = seek(91);
  for (let n = 0; n < count && i < p.length; n++) {
    const loop: P2[] = [];
    if (seek(92) & 2) {
      const vertices = seek(93);
      for (let k = 0; k < vertices; k++) loop.push(point());
    } else {
      const edges = seek(93);
      for (let k = 0; k < edges && i < p.length; k++) {
        const kind = seek(72);
        if (kind === 1) {
          loop.push(point(), [seek(11), seek(21)]);
        } else if (kind === 2) {
          const [cx, cy] = point();
          const [r, from, to, anticlockwise] = [seek(40), seek(50), seek(51), seek(73)];
          for (let s = 0; s <= 8; s++) {
            const a = ((from + ((to - from) * s) / 8) * Math.PI) / 180;
            loop.push([cx + r * Math.cos(a), cy + r * Math.sin(anticlockwise ? a : -a)]);
          }
        } else break; // an ellipse or spline: not a wall
      }
    }
    if (loop.length > 2) loops.push(loop);
  }
  return loops;
}

const plainText = (s: string) => s
  .replace(/%%d/gi, '\u00b0')
  .replace(/\\U\+([0-9A-F]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
  .replace(/\\P/g, ' ')
  .replace(/\\[ACcFfHQTWp][^;\\]*;/g, '')
  .replace(/\\[LlOoKk]/g, '')
  .replace(/[{}]/g, '')
  .replace(/\s+/g, ' ')
  .trim();

/** The angle a text is written at. */
const textTurn = (e: Entity) => (e.type === 'MTEXT' && e.pairs.some((p) => p[0] === 11) ? Math.atan2(num(e, 21), num(e, 11)) : (num(e, 50) * Math.PI) / 180);

/** Roughly the middle of a text, from the point it is placed by. */
function textMiddle(e: Entity, whole: string): P2 {
  const [x, y, h] = [num(e, 10), num(e, 20), num(e, 40)];
  const lines = e.type === 'MTEXT' ? whole.split('\\P').map(plainText) : [plainText(whole)];
  const [w, tall] = [0.7 * h * Math.max(...lines.map((l) => l.length)), h * (1 + 1.6 * (lines.length - 1))];
  let [dx, dy] = [w / 2, h / 2];
  const turn = textTurn(e);
  if (e.type === 'MTEXT') {
    const place = Math.max(1, num(e, 71, 1)) - 1; // 0 to 8: left, middle, right, from the top row down
    dx = [w / 2, 0, -w / 2][place % 3];
    dy = [-tall / 2, 0, tall / 2][Math.floor(place / 3)] ?? 0;
  }
  return [x + dx * Math.cos(turn) - dy * Math.sin(turn), y + dx * Math.sin(turn) + dy * Math.cos(turn)];
}

export function readDxf(source: string): Drawing {
  const { unit, blocks, model, colors, names } = readFile(source);
  const out: Drawing = { unit, segments: [], hatches: [], texts: [], inserts: [], labels: [], elevations: [], arrows: [], triangles: [], skipped: new Map() };
  const skip = (layer: string) => out.skipped.set(layer, (out.skipped.get(layer) ?? 0) + 1);

  // where things are and on which layers, to size the blocks they are in
  let marks: { at: P2; layer: string }[] = [];
  const scales = new Map<string, number>();

  /** a leader's points start at its arrow head */
  const leader = (layer: string, m: Matrix, points: P2[]) => {
    if (points.length > 1) out.arrows.push({ layer, from: apply(m, points[1]), to: apply(m, points[0]) });
  };
  const pointsOf = (pairs: Pair[]) => pairs.flatMap(([code, v], i): P2[] => (code === 10 && pairs[i + 1]?.[0] === 20 ? [[parseFloat(v), parseFloat(pairs[i + 1][1])]] : []));

  const read = (entities: Entity[], m: Matrix, from: string | null, depth: number, blockColor = 7) => {
    // the words filled in on a block come right after it
    let label: Label | null = null;
    for (const e of entities) {
      if (e.type !== 'ATTRIB') label = null;
      if (num(e, 67) === 1 || num(e, 60) === 1) continue; // on a sheet, or hidden
      // layer 0 inside a block means the layer the block is placed on
      const own = text(e, 8, '0');
      const layer = own === '0' && from !== null ? from : own;
      const given = num(e, 62, 256);
      const color = given === 256 ? colors.get(layer) ?? 7 : given === 0 ? blockColor : given;
      if (e.type === 'LINE') {
        const [a, b] = [apply(m, [num(e, 10), num(e, 20)]), apply(m, [num(e, 11), num(e, 21)])];
        out.segments.push({ layer, a, b });
        marks.push({ at: a, layer }, { at: b, layer });
      } else if (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') {
        const points: { at: P2; bulge: number }[] = [];
        if (e.type === 'POLYLINE') {
          if (num(e, 70) & (16 | 64)) { // a mesh
            skip(layer);
            continue;
          }
          for (const v of e.vertices) points.push({ at: [num(v, 10), num(v, 20)], bulge: num(v, 42) });
        } else {
          for (const [code, value] of e.pairs) {
            const v = parseFloat(value);
            if (code === 10) points.push({ at: [v, 0], bulge: 0 });
            else if (code === 20 && points.length) points[points.length - 1].at[1] = v;
            else if (code === 42 && points.length) points[points.length - 1].bulge = v;
          }
        }
        const t = times(m, facing(e));
        for (const p of points) marks.push({ at: apply(t, p.at), layer });
        const sides = num(e, 70) & 1 ? points.length : points.length - 1;
        if (points.length === 3 && sides === 3) out.triangles.push(points.map((p) => apply(t, p.at)));
        if (e.type === 'LWPOLYLINE') {
          // the start and end width of each side come after its point
          let k = -1;
          const wide: P2[] = points.map(() => [0, 0]);
          for (const [code, value] of e.pairs) {
            if (code === 10) k++;
            else if (k >= 0 && (code === 40 || code === 41)) wide[k][code - 40] = parseFloat(value);
          }
          const head = wide.findIndex(([a, b]) => (a > 0) !== (b > 0));
          if (head >= 0 && head < sides && sides < 3) {
            const toEnd = wide[head][1] === 0;
            const [a, b] = [points[0].at, points[points.length - 1].at];
            out.arrows.push({ layer, from: apply(t, toEnd ? a : b), to: apply(t, toEnd ? b : a) });
          }
        }
        for (let i = 0; i < sides; i++) {
          if (Math.abs(points[i].bulge) > 1e-6) skip(layer);
          else out.segments.push({ layer, a: apply(t, points[i].at), b: apply(t, points[(i + 1) % points.length].at) });
        }
      } else if (e.type === 'HATCH') {
        const t = times(m, facing(e));
        out.hatches.push({ layer, pattern: text(e, 2).toUpperCase(), color, loops: hatchLoops(e).map((l) => l.map((p) => apply(t, p))) });
      } else if (e.type === 'TEXT' || e.type === 'MTEXT' || e.type === 'ATTRIB') {
        if (e.type === 'ATTRIB' && num(e, 70) & 1) continue; // not shown
        const whole = e.pairs.filter((p) => p[0] === 3 || p[0] === 1).map((p) => p[1]).join('');
        if (e.type === 'ATTRIB') label?.texts.push(plainText(whole));
        const turn = textTurn(e);
        const way: P2 = [m[0] * Math.cos(turn) + m[2] * Math.sin(turn), m[1] * Math.cos(turn) + m[3] * Math.sin(turn)];
        const long = Math.hypot(...way) || 1;
        out.texts.push({ way: [way[0] / long, way[1] / long], text: plainText(whole), layer, mid: apply(m, textMiddle(e, whole)), at: apply(m, [num(e, 10), num(e, 20)]), height: num(e, 40) * Math.hypot(m[0], m[1]) });
      } else if (e.type === 'INSERT') {
        const block = blocks.get(text(e, 2).toUpperCase());
        if (!block || depth > 12) continue;
        if (ELEVATION.test(block.name)) {
          scales.set(block.name, Math.abs(num(e, 41, 1)) * Math.hypot(m[0], m[1]));
          continue;
        }
        const outer = marks;
        const wordsBefore = out.texts.length;
        marks = [];
        const [sx, sy, turn] = [num(e, 41, 1), num(e, 42, 1), (num(e, 50) * Math.PI) / 180];
        const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
        for (let col = 0; col < Math.max(1, num(e, 70, 1)); col++) {
          for (let row = 0; row < Math.max(1, num(e, 71, 1)); row++) {
            const [x, y] = [col * num(e, 44), row * num(e, 45)];
            const place: Matrix = [cos * sx, sin * sx, -sin * sy, cos * sy, num(e, 10) + cos * x - sin * y, num(e, 20) + sin * x + cos * y];
            read(block.entities, times(times(times(m, facing(e)), place), [1, 0, 0, 1, -block.base[0], -block.base[1]]), layer, depth + 1, color);
          }
        }
        label = { name: names.get(block.name.toUpperCase()) ?? block.name, at: apply(m, apply(facing(e), [num(e, 10), num(e, 20)])), texts: out.texts.slice(wordsBefore).map((t) => t.text) };
        out.labels.push(label);
        if (marks.length) {
          // the box lies along the block's own X
          const axes = times(times(m, facing(e)), [cos, sin, -sin, cos, 0, 0]);
          const long = Math.hypot(axes[0], axes[1]) || 1;
          const u: P2 = [axes[0] / long, axes[1] / long];
          let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
          for (const { at: [x, y] } of marks) {
            const [a, b] = [x * u[0] + y * u[1], y * u[0] - x * u[1]];
            [x0, y0, x1, y1] = [Math.min(x0, a), Math.min(y0, b), Math.max(x1, a), Math.max(y1, b)];
          }
          const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([a, b]): P2 => [a * u[0] - b * u[1], a * u[1] + b * u[0]]);
          out.inserts.push({ name: block.name, layer, corners, layers: [...new Set(marks.map((k) => k.layer))] });
        }
        for (const k of marks) outer.push(k);
        marks = outer;
      } else if (e.type === 'LEADER') leader(layer, m, pointsOf(e.pairs));
      else if (e.type === 'MULTILEADER' || e.type === 'MLEADER') {
        const start = e.pairs.findIndex((p) => p[0] === 304 && p[1].includes('LEADER_LINE'));
        const end = e.pairs.findIndex((p, i) => i > start && p[0] === 305);
        if (start >= 0) leader(layer, m, pointsOf(e.pairs.slice(start, end < 0 ? undefined : end)));
      } else if (e.type === 'ACAD_TABLE') {
        // a table is drawn by a block of its own
        const block = blocks.get(text(e, 2).toUpperCase());
        const [x, y, turn] = [num(e, 10), num(e, 20), Math.atan2(num(e, 21), num(e, 11, 1))];
        if (block && depth <= 12) read(block.entities, times(m, [Math.cos(turn), Math.sin(turn), -Math.sin(turn), Math.cos(turn), x, y]), layer, depth + 1);
      } else if (e.type === 'ARC' || e.type === 'CIRCLE') {
        const t = times(m, facing(e));
        const [from, to] = e.type === 'ARC' ? [num(e, 50), num(e, 51)] : [0, 360];
        const sweep = (((to - from) % 360) + 360) % 360 || 360;
        for (let k = 0; k <= 12; k++) {
          const a = ((from + (sweep * k) / 12) * Math.PI) / 180;
          marks.push({ at: apply(t, [num(e, 10) + num(e, 40) * Math.cos(a), num(e, 20) + num(e, 40) * Math.sin(a)]), layer });
        }
        skip(layer);
      } else if (NOT_READ.has(e.type)) {
        skip(layer);
        if (e.type !== 'SOLID') continue;
        const t = times(m, facing(e));
        const corners = [0, 1, 2, 3].map((k): P2 => apply(t, [num(e, 10 + k), num(e, 20 + k)]));
        const three = corners.filter((p, i) => !corners.slice(0, i).some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-6));
        if (three.length === 3) out.triangles.push(three);
      }
    }
  };
  read(model, [1, 0, 0, 1, 0, 0], null, 0);
  // elevations count even when they are not placed in the drawing
  const plan = { ...out, skipped: new Map(out.skipped) };
  for (const block of blocks.values()) {
    if (!ELEVATION.test(block.name)) continue;
    Object.assign(out, { segments: [], texts: [], hatches: [], inserts: [], labels: [], arrows: [], triangles: [] });
    const k = scales.get(block.name) || 1;
    read(block.entities, [k, 0, 0, k, 0, 0], null, 1);
    plan.elevations.push({ name: block.name, segments: out.segments, texts: out.texts });
  }
  return plan;
}
