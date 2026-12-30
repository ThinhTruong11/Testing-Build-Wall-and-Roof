// The house as a model file that HCT-ResiD opens (schema hct-resid/grey-model@0.1). It holds less than we do:
// a wall is one straight box with openings cut in it, so walls in line are joined over their openings. A roof is
// given as flat sheets, one for each face, in the shape it has here.
import { along, footprints, mainWay } from './footprint.ts';
import type { House, P2 } from './house.ts';
import { parapets } from './parapet.ts';

type RoofType = 'hip' | 'gable' | 'skillion' | 'flat';
interface Cut { kind: 'door' | 'window' | 'opening'; offset: number; width: number; sill: number; head: number; tag?: string; source: string }
interface Row { floor: number; u: P2; n: P2; lo: number; hi: number; spans: [number, number][]; cuts: { t0: number; t1: number; cut: Omit<Cut, 'offset' | 'width'> }[] }

/** mm: faces and ends this close are the same */
const SAME = 2;

const dot = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1];
const round = (v: number) => Math.round(v * 10) / 10 || 0;
const steep = (pitch: number) => Math.tan((pitch * Math.PI) / 180);
const isIn = (p: P2, loop: P2[]) => loop.reduce((odd, a, i) => {
  const b = loop[(i + 1) % loop.length];
  return a[1] > p[1] !== b[1] > p[1] && p[0] < a[0] + ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) ? !odd : odd;
}, false);

// ---- walls

function wallRows(h: House): Row[] {
  const rows: Row[] = [];
  const row = (s: NonNullable<ReturnType<typeof along>>, floor: number) => {
    let r = rows.find((x) => x.floor === floor && Math.abs(dot(x.u, s.n)) < 1e-3 && Math.abs(x.lo - s.lo) <= SAME && Math.abs(x.hi - s.hi) <= SAME);
    if (!r) rows.push((r = { floor, u: s.u, n: s.n, lo: s.lo, hi: s.hi, spans: [], cuts: [] }));
    return r;
  };
  const openings = h.openings ?? [];
  // the parts of a wall one by one: a door cut out of it is put back as an opening
  for (const w of h.walls) {
    const whole = along(w.leaves);
    if (whole) row(whole, w.floor).spans.push([whole.t0, whole.t1]);
  }
  for (const o of openings) {
    const s = along(o.solid);
    if (!s) continue;
    const r = row(s, h.walls.find((w) => w.id === o.wall)?.floor ?? 0);
    const beside = along(o.filler);
    r.spans.push([s.t0, s.t1], ...(beside ? [[beside.t0, beside.t1] as [number, number]] : []));
    // the middle of the opening is its width wide; layers at a corner can run on a little
    r.cuts.push({ t0: s.t0, t1: s.t1, cut: {
      kind: o.kind === 'window' ? 'window' : o.kind === 'door' ? 'door' : 'opening',
      sill: o.kind === 'gap' ? 0 : round(o.sill), head: round(o.kind === 'gap' ? h.wallHeight : Math.min(o.head, h.wallHeight)), source: o.from, ...(o.name ? { tag: o.name } : {}),
    } });
  }
  return rows;
}

function residWalls(h: House) {
  const out: { id: string; a: P2; b: P2; thickness: number; base: number; height: number; openings: Cut[] }[] = [];
  for (const { floor, u, n, lo, hi, spans, cuts } of wallRows(h)) {
    const joined: [number, number][] = [];
    for (const [s, t] of [...spans].sort((a, b) => a[0] - b[0])) {
      const last = joined[joined.length - 1];
      if (last && s <= last[1] + SAME) last[1] = Math.max(last[1], t);
      else joined.push([s, t]);
    }
    for (let [t0, t1] of joined) {
      let mine = cuts.filter((c) => c.t0 >= t0 - SAME && c.t1 <= t1 + SAME).sort((a, b) => a.t0 - b.t0);
      // nothing stands at an open gap, so a wall does not end with one
      const open = (c: (typeof mine)[number]) => c.cut.sill <= 0 && c.cut.head >= h.wallHeight;
      while (mine.length && open(mine[0]) && mine[0].t0 <= t0 + SAME) t0 = mine.shift()!.t1;
      while (mine.length && open(mine[mine.length - 1]) && mine[mine.length - 1].t1 >= t1 - SAME) t1 = mine.pop()!.t0;
      if (t1 - t0 < 1) continue;
      const c = (lo + hi) / 2;
      const at = (t: number): P2 => [round(u[0] * t + n[0] * c), round(u[1] * t + n[1] * c)];
      out.push({ id: '', a: at(t0), b: at(t1), thickness: round(hi - lo), base: floor, height: h.wallHeight, openings: mine.map((m) => ({ ...m.cut, offset: round(m.t0 - t0), width: round(m.t1 - m.t0) })) });
    }
  }
  out.sort((a, b) => Math.min(a.a[1], a.b[1]) - Math.min(b.a[1], b.b[1]) || a.a[0] - b.a[0]);
  out.forEach((w, i) => (w.id = `W${i + 1}`));
  return out;
}

// ---- slab: the ground inside the outside walls

/** Two outlines as one, joined along the shortest line between them, which is gone over there and back. */
function link(a: P2[], b: P2[]): P2[] {
  let best = { far: Infinity, i: 0, j: 0, p: a[0], q: b[0] };
  const try1 = (from: P2[], to: P2[], swap: boolean) => from.forEach((p, i) => to.forEach((c, j) => {
    const d = to[(j + 1) % to.length];
    const v: P2 = [d[0] - c[0], d[1] - c[1]];
    const t = Math.max(0, Math.min(1, dot([p[0] - c[0], p[1] - c[1]], v) / (dot(v, v) || 1)));
    const q: P2 = [c[0] + v[0] * t, c[1] + v[1] * t];
    const far = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (far < best.far) best = swap ? { far, i: j, j: i, p: q, q: p } : { far, i, j, p, q };
  }));
  try1(a, b, false);
  try1(b, a, true);
  const { i, j, p, q } = best;
  /** all the way round from a point on side k and back to it */
  const round1 = (loop: P2[], k: number, at: P2) => [at, ...loop.map((_, n) => loop[(k + 1 + n) % loop.length]), at].filter((v, n, all) => !n || Math.hypot(v[0] - all[n - 1][0], v[1] - all[n - 1][1]) > 0.01);
  return [...round1(a, i, p), ...round1(b, j, q)];
}

function slabs(h: House, upper = false) {
  const outlines = footprints(h);
  if (!outlines.length || !h.slabs.length) return [];
  // HCT-ResiD tells the outside walls, which it shows in layers, by one slab only: so houses apart share one
  const own = (id: number, outline: P2[], thickness: number, elevation: number, note: string) => ({ id: `S${id}`, level: 'FFL', thickness, elevation, outline: outline.map(([x, y]): P2 => [round(x), round(y)]), note });
  const outside = outlines.reduce(link);
  if (upper) return h.slabs.map((x, i) => own(i + 1, x.outline, x.thickness, x.floor + x.level, `${x.timber ? 'timber floor, ' : ''}floor`));
  const lowest = Math.min(...h.slabs.map((x) => x.floor));
  if (h.slabs.some((x) => x.floor !== lowest)) {
    // houses at different levels need slabs of their own, so the shared one is only a thin sheet under them
    const under = Math.min(...h.slabs.flatMap((x) => x.parts.map((p) => x.floor + p.top - x.thickness)));
    return [
      own(1, outside, 1, under, 'A thin sheet, only to tell HCT-ResiD which walls are outside walls. Not a slab.'),
      ...h.slabs.map((x, i) => own(i + 2, x.outline, x.thickness, x.floor + x.level, `${x.timber ? 'timber floor, ' : ''}${x.kind === 'house' ? 'house slab' : 'outdoor slab (alfresco, porch or patio)'}`)),
    ];
  }
  return [
    own(1, outside, h.slabs[0].thickness, lowest, 'Made from the outline of the walls.'),
    ...h.slabs.filter((x) => x.kind === 'outdoor').map((x, i) => own(i + 2, x.outline, x.thickness, x.floor + x.level, 'outdoor slab (alfresco, porch or patio)')),
  ];
}

// ---- roof

type P3 = [number, number, number];

/** One roof as flat sheets, each in the shape it is drawn. The rectangle and the kind are only to describe it: HCT-ResiD draws the sheets. */
function sheets(h: House, part: number) {
  const roof = h.roof!;
  const faces = roof.faces.filter((_, i) => roof.part[i] === part);
  const facets = faces.map((f) => f.under.map(([x, y, z]): P3 => [round(x), round(y), round(z + roof.thickness + f.floor)]));
  // the outside edges only, as hips and valleys run across
  const edges = faces.flatMap((f) => f.plan.map((p, i): [P2, P2] => [p, f.plan[(i + 1) % f.plan.length]]));
  const near = (p: P2, q: P2) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 10;
  const outer = edges.filter(([p, q]) => !edges.some(([v, w]) => near(p, w) && near(q, v)));
  const u = mainWay((outer.length ? outer : edges).map(([p, q]) => {
    const long = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    return { u: [(q[0] - p[0]) / long, (q[1] - p[1]) / long] as P2, long };
  }));
  const n: P2 = [-u[1], u[0]];
  const ends = (pts: P2[], way: P2): P2 => [Math.min(...pts.map((p) => dot(p, way))), Math.max(...pts.map((p) => dot(p, way)))];
  const corners = faces.flatMap((f) => f.plan);
  const walls = roof.walls.filter((p) => faces.some((f) => isIn(p, f.plan)));
  const [a, b] = [ends(corners, u), ends(corners, n)];
  const [c, d] = walls.length ? [ends(walls, u), ends(walls, n)] : [a, b];
  const eave = Math.max(0, Math.min(c[0] - a[0], a[1] - c[1], d[0] - b[0], b[1] - d[1]));
  const [along, across] = [a[1] - a[0] - 2 * eave, b[1] - b[0] - 2 * eave];
  const mid: P2 = [(a[0] + a[1]) / 2, (b[0] + b[1]) / 2];
  const pitch = Math.max(...faces.map((f) => f.pitch));
  const type: RoofType = pitch < 0.5 ? 'flat' : faces.length === 1 ? 'skillion' : faces.length === 2 ? 'gable' : 'hip';
  return {
    type, pitch, eave_overhang: round(eave),
    // the roof surface at the line of the walls
    base_elevation: round(Math.min(...facets.flat().map((q) => q[2])) + eave * steep(pitch)),
    rect: { center: [round(u[0] * mid[0] + n[0] * mid[1]), round(u[1] * mid[0] + n[1] * mid[1])] as P2, angle_deg: Math.round((((Math.atan2(u[1], u[0]) * 180) / Math.PI + (across > along ? 90 : 0)) % 180) * 1000) / 1000, length: round(Math.max(along, across)), width: round(Math.min(along, across)) },
    facets, note: 'Each roof face as a flat sheet, in the shape on the drawing.',
  };
}

/** What closes the gable ends, as sheets on the outside face of the walls. HCT-ResiD only closes them itself on a roof without sheets. */
function gableEnds(h: House) {
  const facets = parapets(h).flatMap(({ wall, leaves }): P3[][] => {
    const out = wall.out;
    if (!out) return [];
    const far = (l: (typeof leaves)[number]) => Math.max(dot(l.stations[0].p, out), dot(l.stations[0].q, out));
    const most = Math.max(...leaves.map(far));
    return leaves.filter((l) => far(l) > most - 1).map(({ stations, base }) => {
      const face = stations.map((s) => ({ at: dot(s.p, out) > dot(s.q, out) ? s.p : s.q, top: s.top }));
      // it leans in by 1 mm, as HCT-ResiD needs a sheet to have a shape seen from above
      const top = face.map(({ at, top }): P3 => [round(at[0] - out[0]), round(at[1] - out[1]), round(top + wall.floor)]).reverse();
      return [...[face[0], face[face.length - 1]].map(({ at }): P3 => [round(at[0]), round(at[1]), round(base + wall.floor)]), ...top];
    });
  });
  if (!facets.length) return [];
  const [x, y] = [0, 1].map((k) => facets.flat().map((q) => q[k])).map((v) => [Math.min(...v), Math.max(...v)]);
  return [{
    type: 'flat' as RoofType, pitch: 0, eave_overhang: 0, base_elevation: Math.min(...facets.flat().map((q) => q[2])),
    rect: { center: [round((x[0] + x[1]) / 2), round((y[0] + y[1]) / 2)] as P2, angle_deg: 0, length: round(x[1] - x[0]), width: round(y[1] - y[0]) },
    facets, note: 'Closes the gable ends between the walls and the roof. Not a roof.',
  }];
}

/** One storey of the house, in its place and at its height. The name is null when there is only one. */
export interface ResidStorey { name: string | null; house: House; floor: number }

/** The storeys lowest first; the one at 0 has the shared slab. */
export function toResid(storeys: ResidStorey[], source: string): object {
  const ground = Math.max(0, storeys.findIndex((s) => s.floor === 0));
  const [{ house: h }, ...rest] = [storeys[ground], ...storeys.filter((_, i) => i !== ground)];
  const walls = [storeys[ground], ...rest].flatMap((s) => residWalls(s.house)).map((w, i) => ({ ...w, id: `W${i + 1}` }));
  const cuts = walls.flatMap((w) => w.openings);
  const roofs = [h, ...rest.map((s) => s.house)].flatMap((x) => (x.roof ? [...[...new Set(x.roof.part)].map((p) => sheets(x, p)), ...gableEnds(x)] : []));
  const mm = (v: number) => Math.round(v).toLocaleString('en-AU');
  return {
    schema: 'hct-resid/grey-model@0.1', generator: 'Wall and Roof', units: 'mm', source: { plan: source, elevations: [] },
    levels: storeys.flatMap(({ name, house, floor }) => [
      { name: name && floor ? `FFL ${name}` : 'FFL', rl: floor / 1000, elevation: floor, ...(name ? { storey: name } : {}) },
      { name: name && floor ? `Ceiling ${name}` : 'Ceiling', rl: (floor + house.wallHeight) / 1000, elevation: floor + house.wallHeight },
    ]),
    walls, columns: [], slabs: [...slabs(h), ...rest.flatMap((s) => slabs(s.house, true).map((x) => ({ ...x, level: `FFL ${s.name}` })))].map((x, i) => ({ ...x, id: `S${i + 1}` })), roofs: roofs.map((b, i) => ({ id: `R${i + 1}`, ...b })), labels: [],
    import_report: {
      counts: { walls: walls.length, openings: cuts.length, doors: cuts.filter((c) => c.kind === 'door').length, windows: cuts.filter((c) => c.kind === 'window').length, columns: 0 },
      stripped: { blocks: 0, entities_on_ignored_layers: 0, top_blocks: [] }, views: [],
      level_notes: [`Exported from Wall and Roof. Levels are above the floor of the first house (0), not from the site. Wall height ${mm(h.wallHeight)} mm${h.heightAssumed ? ' is assumed' : ''}.`],
      warnings: [],
    },
  };
}
