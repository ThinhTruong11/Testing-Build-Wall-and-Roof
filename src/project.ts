// A saved project: the drawing it was made from and everything changed by hand, in one file. HCT-ResiD opens the
// same file as a project of its own: it reads the house under `grey` and passes over the rest. A file that it saves
// again has only its own part, so this app cannot open that one.
import { DrawingError } from './dxf.ts';
import { goodChecks, type Checks, type SavedOpening, type SavedPitch } from './saved.ts';

export const PROJECT_FILE = '.hctresid.json';
/** what a project can end in: a second download is named .hctresid (1).json, and older projects are .wallroof */
export const PROJECT_ENDINGS = ['.json', '.wallroof'];
export const isProject = (name: string) => PROJECT_ENDINGS.some((e) => name.toLowerCase().endsWith(e));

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

/** grey: the house as HCT-ResiD has it, or null to leave that part out */
export const writeProject = (p: Project, grey: object | null) => JSON.stringify({
  app: 'wall-and-roof', version: 1, ...(grey ? { schema: 'hct-resid/project@0.1' } : {}), ...p, ...(grey ? { grey, members: [], connections: {} } : {}),
});

export function readProject(text: string): Project {
  let p: Partial<Project> & { app?: string; version?: number; schema?: unknown };
  try {
    p = JSON.parse(text);
  } catch {
    throw new DrawingError('This project file is damaged.');
  }
  if (p?.app !== 'wall-and-roof' && typeof p?.schema === 'string' && p.schema.startsWith('hct-resid/')) throw new DrawingError('This file was saved by HCT-ResiD and has no drawing in it. Open the project saved by this app instead.');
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
