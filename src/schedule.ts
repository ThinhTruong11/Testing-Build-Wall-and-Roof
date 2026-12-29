// Door and window tables on the drawing: DOOR SCHEDULE, WINDOW SCHEDULE or OPENING SCHEDULE.
import type { P2 } from './house.ts';
import type { Text } from './dxf.ts';

export interface Row { width: number | null; height: number | null; sill: number | null }

const NAME = /(?<![\d.A-Z])([A-Z]{1,3})[ -]?(\d{1,3}[A-Z]?['\u2019]?)(?![\d.]|[A-Z])/;

/** An opening's name as it is compared: W01, W-1 and W 1 are all W1, but W1' is another one. */
export function openingName(text: string): string | null {
  const m = NAME.exec(text.toUpperCase());
  return m ? m[1] + m[2].replace(/^0+(?=\d)/, '').replace('\u2019', "'") : null;
}

/** The name as it is written on the drawing. */
export const writtenName = (text: string) => NAME.exec(text.toUpperCase())?.[0].trim() ?? null;

/** A size in mm. Below 10 it is in metres; between 10 and 100 it is no size at all. */
export function size(text: string): number | null {
  const v = parseFloat(text);
  return v > 0 && v < 10 ? Math.round(v * 1000) : v >= 100 && v <= 9999 ? Math.round(v) : null;
}

const column = (text: string): keyof Row | null => {
  const t = text.toUpperCase();
  if (t.length > 30) return null;
  return /\bSILL\b/.test(t) ? 'sill' : /\bWIDTH\b/.test(t) ? 'width' : /\bHEIGHT\b/.test(t) ? 'height' : null;
};

/** The rows of every table by opening name, and the texts that belong to the tables. */
export function readSchedules(texts: Text[]): { rows: Map<string, Row>; used: Set<Text> } {
  const rows = new Map<string, Row>();
  const used = new Set<Text>();
  const mid = (t: Text): P2 => t.mid;
  const titles = texts.filter((t) => /\b(DOORS?|WINDOWS?|OPENINGS?)\b.*\bSCHEDULE\b/i.test(t.text) && t.text.length <= 50);
  for (const title of titles) {
    const below = texts.filter((t) => t !== title && mid(t)[1] < mid(title)[1]);
    // the headings: the nearest row under the title that has a height or a width
    const first = below.filter((t) => ['height', 'width'].includes(column(t.text) ?? '')).sort((a, b) => Math.hypot(mid(a)[0] - mid(title)[0], mid(a)[1] - mid(title)[1]) - Math.hypot(mid(b)[0] - mid(title)[0], mid(b)[1] - mid(title)[1]))[0];
    if (!first || mid(title)[1] - mid(first)[1] > 15 * Math.max(title.height, first.height)) continue;
    const h = first.height || 1;
    const sameRow = below.filter((t) => Math.abs(mid(t)[1] - mid(first)[1]) <= 1.5 * h).sort((a, b) => mid(a)[0] - mid(b)[0]);
    // one table only: stop at a wide empty stretch
    const heads = [first];
    for (const t of sameRow.filter((o) => mid(o)[0] > mid(first)[0])) if (mid(t)[0] - mid(heads[heads.length - 1])[0] <= 30 * h) heads.push(t);
    for (const t of sameRow.filter((o) => mid(o)[0] < mid(first)[0]).reverse()) if (mid(heads[0])[0] - mid(t)[0] <= 30 * h) heads.unshift(t);
    const [x0, x1] = [mid(heads[0])[0] - 10 * h, mid(heads[heads.length - 1])[0] + 10 * h];
    let last = mid(first)[1];
    let step = 12 * h;
    const cells = below.filter((t) => mid(t)[1] < last - 0.8 * h && mid(t)[0] >= x0 && mid(t)[0] <= x1).sort((a, b) => mid(b)[1] - mid(a)[1]);
    [title, ...heads].forEach((t) => used.add(t));
    while (cells.length) {
      const y = mid(cells[0])[1];
      if (last - y > step || /\bSCHEDULE\b/i.test(cells[0].text)) break;
      const row = cells.filter((t) => y - mid(t)[1] <= 0.7 * h).sort((a, b) => mid(a)[0] - mid(b)[0]);
      cells.splice(0, row.length);
      const key = row.map((t) => (t.text.length <= 12 ? openingName(t.text) : null)).find((n) => n);
      if (key) {
        const out: Row = { width: null, height: null, sill: null };
        for (const t of row) {
          const head = [...heads].sort((a, b) => Math.abs(mid(a)[0] - mid(t)[0]) - Math.abs(mid(b)[0] - mid(t)[0]))[0];
          const field = column(head.text);
          if (field && /^\d/.test(t.text)) out[field] ??= field === 'sill' && parseFloat(t.text) === 0 ? 0 : size(t.text);
        }
        if (!rows.has(key)) rows.set(key, out);
        step = Math.max(6 * h, 2.5 * (last - y));
        last = y;
      }
      row.forEach((t) => used.add(t));
    }
  }
  return { rows, used };
}
