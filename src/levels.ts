// The wall height from the floor and ceiling levels (RL) written on the drawing.
import type { Text } from './dxf.ts';

const RL = /\bRL\s*[:=]?\s*(\d{1,4}\.\d{1,3})\b/i;
const BARE = /(?<![\d.])(\d{1,4}\.\d{2,3})(?![\d.])/;
const ONLY = /^(?:RL\s*)?\d{1,4}\.\d{2,3}$/i;

export function label(text: string): 'floor' | 'ceiling' | null {
  if (/\b(NGL|EGL|GROUND\s+LINE)\b/i.test(text)) return null;
  if (/\b(CEILING|CLG|[GF]\.?C\.?L|TOP\s+OF\s+WALL|TOW|PLATE)\b/i.test(text)) return 'ceiling';
  if (/\b(FFL|F\.F\.L|FLOOR|SLAB)\b/i.test(text)) return 'floor';
  return null;
}

/** The one floor level written on a plan, in metres; null for none or more than one. */
export function floorLevel(texts: Text[]): number | null {
  const found = new Set(texts.filter((t) => t.text.length <= 40 && label(t.text) === 'floor').flatMap((t) => {
    const m = RL.exec(t.text) ?? BARE.exec(t.text);
    return m ? [parseFloat(m[1])] : [];
  }));
  return found.size === 1 ? [...found][0] : null;
}

/** Floor levels with the name of their storey: FIRST FLOOR RL 28.500, in one text or in two beside each other. */
export function storeyLevels(texts: Text[], nameIn: (text: string) => string | null): { name: string; rl: number }[] {
  const names = texts.filter((t) => t.text.length <= 40 && label(t.text) !== 'ceiling' && nameIn(t.text));
  return texts.filter((t) => t.text.length <= 40).flatMap((t) => {
    const m = RL.exec(t.text) ?? (ONLY.test(t.text) || label(t.text) ? BARE.exec(t.text) : null);
    if (!m || label(t.text) === 'ceiling') return [];
    const far = (o: Text) => Math.hypot(o.at[0] - t.at[0], o.at[1] - t.at[1]);
    const by = nameIn(t.text) ? t : names.filter((o) => far(o) <= 8 * Math.max(t.height, o.height)).sort((a, b) => far(a) - far(b))[0];
    return by ? [{ name: nameIn(by.text)!, rl: parseFloat(m[1]) }] : [];
  });
}

/** Ceiling level less floor level, in mm; null when not written or not sensible. */
export function wallHeight(texts: Text[], unit: number): number | null {
  const found: Record<'floor' | 'ceiling', number[]> = { floor: [], ceiling: [] };
  for (const t of texts) {
    if (t.text.length > 40) continue; // a note, not a level
    const level = RL.exec(t.text) ?? (label(t.text) ? BARE.exec(t.text) : null) ?? (ONLY.test(t.text) ? BARE.exec(t.text) : null);
    if (!level) continue;
    let what = label(t.text);
    if (!what) {
      // the word may be a text of its own, beside the level or just above it
      const h = Math.max(t.height, 100 / unit);
      const near = texts
        .filter((o) => o !== t && o.text.length <= 30 && label(o.text) && !BARE.test(o.text) && Math.abs(o.at[0] - t.at[0]) <= 12 * h && o.at[1] - t.at[1] >= -1.5 * h && o.at[1] - t.at[1] <= 4 * h)
        .sort((a, b) => Math.hypot(a.at[0] - t.at[0], a.at[1] - t.at[1]) - Math.hypot(b.at[0] - t.at[0], b.at[1] - t.at[1]));
      what = near.length ? label(near[0].text) : null;
    }
    if (what) found[what].push(parseFloat(level[1]));
  }
  if (!found.floor.length || !found.ceiling.length) return null;
  const height = Math.round((Math.min(...found.ceiling) - Math.min(...found.floor)) * 1000);
  return height >= 2100 && height <= 4500 ? height : null;
}
