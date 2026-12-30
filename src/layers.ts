// Which layers hold the wall lines: rule 2 in docs/quy-tac-tuong.md.
import type { Drawing } from './dxf.ts';

const WALL_LAYER = 'GENERIC-WALL';
const PARTS = ['-WALL', '-BRICK', '-HEBEL', '-STUD', '-PARTITION', '-MASONRY', '-CLADDING', '-BLOCKWORK', 'INTERNAL WALL', 'EXTERNAL WALL'];
const NOT_LINES = ['HATCH', 'PATT', 'TAG', 'TEXT', 'DIM', 'NOTE'];
const PLAIN = ['WALL', 'WALLS', 'BRICK'];

/** A layer name as it is compared: capitals, no xref name in front, one way to write spaces. */
export const layerName = (layer: string) => layer.split(/\||\$\d+\$/).pop()!.toUpperCase().replace(/_/g, ' ').replace(/\s*-\s*/g, '-').replace(/\s+/g, ' ').trim();

export const isWallLayer = (layer: string) => layerName(layer) === WALL_LAYER;

/** Hatch that fills the timber frame of a wall, such as solid on A-WALL-PATT; ANSI32 is brick. */
export const isFrameHatch = (layer: string, pattern: string) => pattern !== 'ANSI32' && (isWallLayer(layer) || PARTS.some((p) => layerName(layer).includes(p)));

export interface LayerChoice {
  layers: string[];
  /** a name so plain that the user should check it */
  unsure: boolean;
}

/** The layers with lines on them, the fullest first. */
export function lineLayers(d: Drawing): { layer: string; lines: number }[] {
  const count = new Map<string, number>();
  for (const s of d.segments) count.set(s.layer, (count.get(s.layer) ?? 0) + 1);
  return [...count].map(([layer, lines]) => ({ layer, lines })).sort((a, b) => b.lines - a.lines);
}

/** The wall layers, or null when no name tells and the user has to pick. */
export function wallLayers(d: Drawing): LayerChoice | null {
  const all = lineLayers(d).map((l) => l.layer);
  const steps: ((name: string) => boolean)[] = [
    (n) => n === WALL_LAYER,
    (n) => PARTS.some((p) => n.includes(p)) && !NOT_LINES.some((p) => n.includes(p)),
    (n) => PLAIN.includes(n),
  ];
  for (const [i, fits] of steps.entries()) {
    const layers = all.filter((l) => fits(layerName(l)));
    if (layers.length) return { layers, unsure: i === 2 };
  }
  return null;
}
