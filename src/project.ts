// A saved project: the drawings it was made from, one for each storey, and everything changed by hand, in one file. HCT-ResiD opens the
// same file as a project of its own: it reads the house under `grey` and passes over the rest. A file that it saves
// again has only its own part, so this app cannot open that one.
import { DrawingError } from './dxf.ts';
import { rank } from './storeys.ts';
import { goodChecks, type Checks, type SavedOpening, type SavedPitch } from './saved.ts';

export const PROJECT_FILE = '.hctresid.json';
/** what a project can end in: a second download is named .hctresid (1).json, and older projects are .wallroof */
export const PROJECT_ENDINGS = ['.json', '.wallroof'];
export const isProject = (name: string) => PROJECT_ENDINGS.some((e) => name.toLowerCase().endsWith(e));

/** One drawing with what was changed on it. */
export interface SavedDrawing {
  /** the storey it is of: GF, L1 */
  storey: string;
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

export interface Project {
  /** project or house name */
  name: string;
  /** lowest storey first */
  drawings: SavedDrawing[];
  /** answers to the notes about the storeys together */
  joint: Checks;
}

/** grey: the house as HCT-ResiD has it, or null to leave that part out */
export const writeProject = (p: Project, grey: object | null) => JSON.stringify({
  app: 'wall-and-roof', version: 2, ...(grey ? { schema: 'hct-resid/project@0.1' } : {}), ...p, ...(grey ? { grey, members: [], connections: {} } : {}),
});

export function readProject(text: string): Project {
  let p: Partial<Project> & Partial<SavedDrawing> & { app?: string; version?: number; schema?: unknown };
  try {
    p = JSON.parse(text);
  } catch {
    throw new DrawingError('This project file is damaged.');
  }
  if (p?.app !== 'wall-and-roof' && typeof p?.schema === 'string' && p.schema.startsWith('hct-resid/')) throw new DrawingError('This file is for HCT-ResiD and has no drawing in it. Open the DXF drawings, or the .hctresid.json file made with File, Save in this app.');
  // version 1 had one drawing, with its changes beside the name
  const drawings: Partial<SavedDrawing>[] = p?.version === 1 ? [p] : Array.isArray(p?.drawings) ? p.drawings : [];
  const newer = typeof p?.version === 'number' && p.version > 2;
  if (p?.app !== 'wall-and-roof' || (!newer && (!drawings.length || drawings.some((d) => typeof d?.drawing !== 'string')))) throw new DrawingError('This is not a project saved by this app.');
  if (newer) throw new DrawingError('This project was saved by a newer version of the app.');
  const words = (v: unknown, or: string) => (typeof v === 'string' && v ? v : or);
  return {
    name: words(p.name, 'Untitled house'), joint: goodChecks(p.joint),
    drawings: drawings.map((d) => ({
      storey: rank(words(d.storey, 'GF')) < 0 ? 'GF' : words(d.storey, 'GF'), source: words(d.source, 'drawing.dxf'), drawing: d.drawing!,
      layer: typeof d.layer === 'string' ? d.layer : null,
      // each change is checked when it is put back
      openings: Array.isArray(d.openings) ? d.openings : [], pitches: Array.isArray(d.pitches) ? d.pitches : [],
      checks: goodChecks(d.checks),
    })),
  };
}
