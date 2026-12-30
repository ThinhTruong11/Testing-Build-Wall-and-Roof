// The floor plan as a PDF at A3, a page for each storey, drawn to the largest usual scale that fits.
import { acrossWall, type House, type P2 } from './house.ts';
import { LAYERS, outline, planLines } from './export.ts';

/** points in 1 mm of paper */
const PT = 72 / 25.4;
const SCALES = [20, 25, 50, 100, 200, 250, 500, 1000, 2000];
/** mm of paper kept clear at the sides, and at the bottom for the words */
const [EDGE, FOOT] = [15, 28];

/** Letters the PDF's own font has: marks come off the others, so a Vietnamese name can still be read. */
const plainText = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\u0111/g, 'd').replace(/\u0110/g, 'D').replace(/[^ -~]/g, '?').replace(/[\\()]/g, '\\$&');

function planPage(h: House, name: string, plan: string): { w: number; t: number; page: string } {
  const lines = planLines(h).filter((l) => l.layer !== LAYERS.roof);
  const all = lines.flatMap((l) => [l.a, l.b]);
  const span = (k: 0 | 1) => all.reduce(([lo, hi], p) => [Math.min(lo, p[k]), Math.max(hi, p[k])], [Infinity, -Infinity]);
  const [[x0, x1], [y0, y1]] = [span(0), span(1)];
  const choices = [[420, 297], [297, 420]].map(([w, t]) => ({
    w, t, scale: SCALES.find((s) => (x1 - x0) / s <= w - 2 * EDGE && (y1 - y0) / s <= t - EDGE - FOOT) ?? Math.ceil(Math.max((x1 - x0) / (w - 2 * EDGE), (y1 - y0) / (t - EDGE - FOOT))),
  }));
  const { w, t, scale } = choices[1].scale < choices[0].scale ? choices[1] : choices[0];
  const [left, low] = [(w - (x1 - x0) / scale) / 2, FOOT + (t - EDGE - FOOT - (y1 - y0) / scale) / 2];
  const n = (v: number) => String(Number(v.toFixed(3)) || 0);
  const at = ([x, y]: P2) => `${n((left + (x - x0) / scale) * PT)} ${n((low + (y - y0) / scale) * PT)}`;
  const fill = (loops: [P2, P2][][]) => loops.map((loop) => `${at(loop[0][0])} m ${loop.slice(1).map(([p]) => `${at(p)} l`).join(' ')} h f`);
  const draw = (layer: string) => lines.filter((l) => l.layer === layer).map((l) => `${at(l.a)} m ${at(l.b)} l S`);
  const words = (size: number, y: number, text: string) => `BT /F1 ${size} Tf ${n(EDGE * PT)} ${n(y * PT)} Td (${plainText(text)}) Tj ET`;
  const openings = h.openings ?? [];
  const page = [
    '0.85 0.87 0.88 rg', ...fill([...h.walls.flatMap((v) => v.leaves), ...openings.flatMap((o) => o.filler)].map(outline)),
    '0.84 0.92 0.96 rg', ...fill(openings.filter((o) => o.kind === 'window').map((o) => outline(acrossWall(o.solid)))),
    '1 J 1 j 0.35 w 0.55 0.6 0.63 RG', ...draw(LAYERS.slab),
    '0.5 w 0.16 0.48 0.66 RG', ...draw(LAYERS.opening),
    '0.7 w 0.11 0.15 0.17 RG', ...draw(LAYERS.wall),
    '0.11 0.15 0.17 rg', words(14, 16, name), words(9, 10, `${plan}, scale 1:${scale} at A3. For layout only. Nothing here is design checked.`),
  ].join('\n');
  return { w, t, page };
}

/** plan: what the page is called, such as Ground floor plan */
export function planPdf(storeys: { house: House; plan: string }[], name: string): string {
  const pages = storeys.map((s) => planPage(s.house, name, s.plan));
  const n = (v: number) => String(Number(v.toFixed(3)) || 0);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + 2 * i} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    ...pages.flatMap(({ w, t, page }, i) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(w * PT)} ${n(t * PT)}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + 2 * i} 0 R >>`,
      `<< /Length ${page.length} >>\nstream\n${page}\nendstream`,
    ]),
  ];
  // all of it is plain ASCII, so a letter is a byte
  let text = '%PDF-1.4\n';
  const places = objects.map((o, i) => {
    const place = text.length;
    text += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return place;
  });
  const table = text.length;
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${places.map((p) => `${String(p).padStart(10, '0')} 00000 n \n`).join('')}`;
  return `${text}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
}
