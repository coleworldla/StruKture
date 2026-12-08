/**
 * Set list › ORDER FROM CSV — a client's running order as a CSV (or a plain
 * list, one song per line) rearranges the set list by song name. Names are
 * matched loosely (case, punctuation, file extensions and leading numbers
 * ignored; then containment; then word overlap), songs the file does not name
 * keep their relative order at the end, and the LOG lists what did not match.
 */
import { useApp } from '@/store/app';
import { log } from '@/log/log';
import { isReaperCsv, splitCsvLine } from './reaper';

// the CSV cell splitter lives with REAPER's marker CSV reader (engine/reaper.ts, pure) since 0.40.0; exported here as before
export { splitCsvLine };

/** One row of the file → the song name it carries. */
export function parseSetlistCsv(text: string): string[] {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const out: string[] = [];
  const HEADER = /^(#|no\.?|number|order|idx|index|pos|position|track|title|song|name|artist|tc|timecode|time|start|duration)$/i;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const cells = splitCsvLine(line).map((c) => c.trim());
    // a header row: every cell is a known column name
    if (cells.length > 1 && cells.every((c) => HEADER.test(c))) continue;
    if (cells.length === 1 && HEADER.test(cells[0]) && out.length === 0) continue;
    // the name cell: the first cell that is not a bare number / timecode / duration
    const name = cells.find((c) => c && !/^\d+[.)]?$/.test(c) && !/^\d{1,2}[:;.]\d{2}([:;.]\d{2}){0,2}$/.test(c));
    if (name) out.push(name);
  }
  return out;
}

/** "03 - Song Name (Club Mix).wav" → "song name club mix" */
export function normalizeSongName(s: string): string {
  return s
    .toLowerCase()
    .replace(/\.(wav|wave|mp3|flac|aif|aiff|aifc|ogg|m4a|aac)$/i, '')
    .replace(/^\s*\d{1,3}[ab]?\s*[-–—.)_]\s*/i, '')   // leading track numbers "03 - ", "3. ", "03_" and DJ key prefixes "7A - "
    .replace(/_tc_\d{6,8}(\s*\([0-9a-f]{6}\))?$/i, '')   // client "_TC_HHMMSSFF" suffix (+ library hash)
    .replace(/\s*\([0-9a-f]{6}\)\s*$/i, '')         // "(5c0027)" library disambiguator
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export interface OrderPlan {
  /** song ids in the new order (every set-list song exactly once) */
  order: string[];
  /** names from the file that matched no song */
  unmatched: string[];
  /** set-list songs the file did not name (appended in their old order) */
  leftover: string[];
  /** how each file name matched: exact · loose · words */
  matches: { name: string; song: string; how: 'exact' | 'loose' | 'words' }[];
}

/** Plan the new order for `songs` from the file's names. Pure. */
export function planOrder(names: string[], songs: { id: string; name: string }[]): OrderPlan {
  const pool = songs.map((s) => ({ id: s.id, name: s.name, key: normalizeSongName(s.name), words: new Set(normalizeSongName(s.name).split(' ').filter((w) => w.length > 1)) }));
  const used = new Set<string>();
  const order: string[] = [];
  const unmatched: string[] = [];
  const matches: OrderPlan['matches'] = [];
  const take = (id: string, name: string, song: string, how: 'exact' | 'loose' | 'words') => { used.add(id); order.push(id); matches.push({ name, song, how }); };
  for (const raw of names) {
    const key = normalizeSongName(raw);
    if (!key) continue;
    const free = pool.filter((p) => !used.has(p.id));
    let hit = free.find((p) => p.key === key);
    if (hit) { take(hit.id, raw, hit.name, 'exact'); continue; }
    hit = free.find((p) => p.key.includes(key) || key.includes(p.key));
    if (hit && Math.min(key.length, hit.key.length) >= 4) { take(hit.id, raw, hit.name, 'loose'); continue; }
    // word overlap: most shared words wins, needs at least two-thirds of the shorter side
    const words = key.split(' ').filter((w) => w.length > 1);
    let best: { p: typeof pool[number]; score: number } | null = null;
    for (const p of free) {
      const shared = words.filter((w) => p.words.has(w)).length;
      const need = Math.ceil(Math.min(words.length, p.words.size) * 2 / 3);
      if (shared >= Math.max(1, need) && (!best || shared > best.score)) best = { p, score: shared };
    }
    if (best) { take(best.p.id, raw, best.p.name, 'words'); continue; }
    unmatched.push(raw);
  }
  const leftover = pool.filter((p) => !used.has(p.id));
  for (const p of leftover) order.push(p.id);
  return { order, unmatched, leftover: leftover.map((p) => p.name), matches };
}

/** Apply a file's running order to the set list; returns the plan (or null when nothing usable was in the file). */
export function applySetlistOrder(text: string, source = 'CSV'): OrderPlan | null {
  // REAPER's marker / region list is not a running order: its marker names would reorder the set [0.40.0]
  if (isReaperCsv(text)) {
    log('warn', 'set list', `${source} · this is a REAPER marker / region list, not a running order — use the song's ⋯ › Import from REAPER… (or drop it on the song)`);
    return null;
  }
  const names = parseSetlistCsv(text);
  const app = useApp.getState();
  if (!names.length) { log('warn', 'set list', `${source} · no song names found (one song per line, or a name/title column)`); return null; }
  if (!app.songs.length) { log('warn', 'set list', `${source} · the set list is empty — add the songs first`); return null; }
  const plan = planOrder(names, app.songs);
  const changed = plan.order.some((id, i) => app.songs[i]?.id !== id);
  app.setSongOrder(plan.order);
  const matched = plan.matches.length;
  log(plan.unmatched.length ? 'warn' : 'info', 'set list',
    `${source} · ${matched} of ${names.length} name${names.length === 1 ? '' : 's'} matched${changed ? ' · set list rearranged' : ' · order unchanged'}`
    + (plan.unmatched.length ? ` · not in the set: ${plan.unmatched.map((n) => `"${n}"`).join(', ')}` : '')
    + (plan.leftover.length ? ` · not in the file (kept at the end): ${plan.leftover.map((n) => `"${n}"`).join(', ')}` : ''));
  for (const m of plan.matches) if (m.how !== 'exact') log('info', 'set list', `  "${m.name}" → "${m.song}" (${m.how} match)`);
  return plan;
}
