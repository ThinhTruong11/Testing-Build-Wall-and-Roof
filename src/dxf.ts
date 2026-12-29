// Reads a DXF file: straight lines, hatches and text from the model space, with blocks opened up.
// Nothing here knows about walls. Coordinates are left in the drawing's own units.
import type { P2 } from './house.ts';

export interface Segment { layer: string; a: P2; b: P2 }
export interface Hatch { layer: string; pattern: string; loops: P2[][] }
export interface Text { text: string; at: P2; height: number }

export interface Drawing {
  /** mm in one drawing unit, or null when the file does not say */
  unit: number | null;
  segments: Segment[];
  hatches: Hatch[];
  texts: Text[];
  /** things that are not read, by layer: arcs, curved polyline parts, multilines and so on */
  skipped: Map<string, number>;
}

/** A file that cannot be read; the message is for the user. */
export class DrawingError extends Error {}

type Pair = [code: number, value: string];
interface Entity { type: string; pairs: Pair[]; vertices: Entity[] }
interface Block { base: P2; entities: Entity[] }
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
      blocks.set(text(current, 2).toUpperCase(), block);
    }
    current = null;
    if (type === 'SECTION') section = pairs[i + 1]?.[1].trim() ?? '';
    else if (type === 'ENDSEC') section = '';
    else if (section !== 'BLOCKS' && section !== 'ENTITIES') continue;
    else if (type === 'BLOCK') {
      block = { base: [0, 0], entities: [] };
      current = { type, pairs: [], vertices: [] };
    } else if (type === 'ENDBLK') block = parent = null;
    else if (type === 'SEQEND') parent = null;
    else {
      current = { type, pairs: [], vertices: [] };
      if (type === 'VERTEX' && parent) parent.vertices.push(current);
      else if (type !== 'ATTRIB') {
        parent = type === 'POLYLINE' ? current : null;
        (section === 'BLOCKS' ? block?.entities : model)?.push(current);
      }
    }
  }
  if (!model.length) throw new DrawingError('Nothing is drawn in this file.');
  return { unit, blocks, model };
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
  .replace(/\\P/g, ' ')
  .replace(/\\[ACcFfHQTWp][^;\\]*;/g, '')
  .replace(/\\[LlOoKk]/g, '')
  .replace(/[{}]/g, '')
  .replace(/\s+/g, ' ')
  .trim();

export function readDxf(source: string): Drawing {
  const { unit, blocks, model } = readFile(source);
  const out: Drawing = { unit, segments: [], hatches: [], texts: [], skipped: new Map() };
  const skip = (layer: string) => out.skipped.set(layer, (out.skipped.get(layer) ?? 0) + 1);

  const read = (entities: Entity[], m: Matrix, from: string | null, depth: number) => {
    for (const e of entities) {
      if (num(e, 67) === 1 || num(e, 60) === 1) continue; // on a sheet, or hidden
      // layer 0 inside a block means the layer the block is placed on
      const own = text(e, 8, '0');
      const layer = own === '0' && from !== null ? from : own;
      if (e.type === 'LINE') {
        out.segments.push({ layer, a: apply(m, [num(e, 10), num(e, 20)]), b: apply(m, [num(e, 11), num(e, 21)]) });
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
        const sides = num(e, 70) & 1 ? points.length : points.length - 1;
        for (let i = 0; i < sides; i++) {
          if (Math.abs(points[i].bulge) > 1e-6) skip(layer);
          else out.segments.push({ layer, a: apply(t, points[i].at), b: apply(t, points[(i + 1) % points.length].at) });
        }
      } else if (e.type === 'HATCH') {
        const t = times(m, facing(e));
        out.hatches.push({ layer, pattern: text(e, 2).toUpperCase(), loops: hatchLoops(e).map((l) => l.map((p) => apply(t, p))) });
      } else if (e.type === 'TEXT' || e.type === 'MTEXT') {
        const whole = e.pairs.filter((p) => p[0] === 3 || p[0] === 1).map((p) => p[1]).join('');
        out.texts.push({ text: plainText(whole), at: apply(m, [num(e, 10), num(e, 20)]), height: num(e, 40) * Math.hypot(m[0], m[1]) });
      } else if (e.type === 'INSERT') {
        const block = blocks.get(text(e, 2).toUpperCase());
        if (!block || depth > 12) continue;
        const [sx, sy, turn] = [num(e, 41, 1), num(e, 42, 1), (num(e, 50) * Math.PI) / 180];
        const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
        for (let col = 0; col < Math.max(1, num(e, 70, 1)); col++) {
          for (let row = 0; row < Math.max(1, num(e, 71, 1)); row++) {
            const [x, y] = [col * num(e, 44), row * num(e, 45)];
            const place: Matrix = [cos * sx, sin * sx, -sin * sy, cos * sy, num(e, 10) + cos * x - sin * y, num(e, 20) + sin * x + cos * y];
            read(block.entities, times(times(times(m, facing(e)), place), [1, 0, 0, 1, -block.base[0], -block.base[1]]), layer, depth + 1);
          }
        }
      } else if (NOT_READ.has(e.type)) skip(layer);
    }
  };
  read(model, [1, 0, 0, 1, 0, 0], null, 0);
  return out;
}
