// A saved project: the drawing it was made from and everything changed by hand, in one file.
import { DrawingError } from './dxf.ts';
import { goodChecks, type Checks, type SavedOpening, type SavedPitch } from './saved.ts';

export const PROJECT_FILE = '.wallroof';

export interface Project {
  /** project or house name */
  name: string;
  /** name of the drawing file */
  source: string;
  /** the drawing itself, as DXF text */
  drawing: string;
  /** the wall layer, when it was picked by hand */
  layer: string | null;
  openings: SavedOpening[];
  pitches: SavedPitch[];
  /** answers to the warning notes */
  checks: Checks;
}

export const writeProject = (p: Project) => JSON.stringify({ app: 'wall-and-roof', version: 1, ...p });

export function readProject(text: string): Project {
  let p: Partial<Project> & { app?: string; version?: number };
  try {
    p = JSON.parse(text);
  } catch {
    throw new DrawingError('This project file is damaged.');
  }
  if (p?.app !== 'wall-and-roof' || typeof p.drawing !== 'string') throw new DrawingError('This is not a project saved by this app.');
  if (p.version !== 1) throw new DrawingError('This project was saved by a newer version of the app.');
  const words = (v: unknown, or: string) => (typeof v === 'string' && v ? v : or);
  return {
    name: words(p.name, 'Untitled house'), source: words(p.source, 'drawing.dxf'), drawing: p.drawing,
    layer: typeof p.layer === 'string' ? p.layer : null,
    // each change is checked when it is put back
    openings: Array.isArray(p.openings) ? p.openings : [], pitches: Array.isArray(p.pitches) ? p.pitches : [],
    checks: goodChecks(p.checks),
  };
}
