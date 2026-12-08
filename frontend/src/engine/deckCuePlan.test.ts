import { describe, expect, it } from 'vitest';
import { ADOPT_MAX, cueReadLine, cueReadWhy, cueSkipLine, cuesFromReply, cuesFromXml, deckAdoptWhy, FULL_SCOPE, olderListNote, pickAdoptSource, planAdopt, rbCueKey, rbCueName, scopeFromReply, type AdoptScope, type DeckCue } from './deckCuePlan';
import type { Cue } from './state';
import type { DeckMatch, DjDeck, DjTrack, SongLike } from './deckMatch';

/** ADOPT CUES' plan [0.40.0]: the rekordbox cues as GENERAL cues, re-adopted in place with the user's work kept. */
const hot = (h: number, ms: number, name = '', color: string | null = null, loop = false, endMs: number | null = null): DeckCue => ({ hot: h, loop, startMs: ms, endMs, name, color });
const mem = (ms: number, name = '', loop = false, endMs: number | null = null): DeckCue => ({ hot: 0, loop, startMs: ms, endMs, name, color: null });
let seq = 0;
const newId = () => `cue_new${++seq}`;
const plan = (existing: readonly Cue[], incoming: readonly DeckCue[], over: Partial<{ trimMs: number; durSec: number | null; scope: AdoptScope }> = {}) =>
  planAdopt(existing, incoming, { trimMs: 0, durSec: 300, newId, scope: FULL_SCOPE, ...over });
const SRC: DeckCue[] = [hot(1, 61002, 'Drop', '#ff007f'), hot(2, 90000), hot(3, 120000, '', '#28e214', true, 128000), mem(30000), mem(150000, '', true, 158000)];
const byName = (cues: readonly Cue[], name: string) => cues.find((c) => c.name === name)!;
const byKey = (cues: readonly Cue[], key: string) => cues.find((c) => c.src?.key === key)!;
const STD: AdoptScope = { hotMax: 3, memory: false, names: false, colours: false };

describe('ADOPT CUES — the first adopt', () => {
  it('names, department, colour, keys, time = rekordbox + TRIM, and the origin', () => {
    const p = plan([], SRC, { trimMs: 50 });
    expect(p.cues.map((c) => c.name)).toEqual(['MEMORY CUE', 'A · Drop', 'HOT CUE B', 'HOT LOOP C', 'MEMORY LOOP']);
    expect(p.cues.every((c) => c.dept === 'general' && c.notes === '' && c.gen === undefined)).toBe(true);
    expect(p.cues.map((c) => c.color)).toEqual([undefined, '#ff007f', undefined, '#28e214', undefined]);
    expect(p.cues.map((c) => c.src!.key)).toEqual(['mem:30000', 'hot:A', 'hot:B', 'hot:C', 'memloop:150000']);
    const a = byName(p.cues, 'A · Drop');
    expect(a.t).toBeCloseTo(61.052, 9);
    expect(a.src).toEqual({ kind: 'rb', key: 'hot:A', ms: 61002, trimMs: 50, name: 'A · Drop', dept: 'general' });
    expect(byName(p.cues, 'HOT LOOP C').src).toMatchObject({ ms: 120000, endMs: 128000 });
    expect(byName(p.cues, 'HOT CUE B').src!.endMs).toBeUndefined();
    expect(p).toMatchObject({ added: 5, updated: 0, unchanged: 0, removed: 0, kept: 0, held: 0, dropped: 0, skipped: 0, taken: 5, partial: false });
    expect(p.firstId).toBe(byName(p.cues, 'MEMORY CUE').id);
  });

  it('keys and names: a hot cue by its letter, a memory point by its time; a long name is cut at 120', () => {
    expect(rbCueKey(hot(8, 1000))).toBe('hot:H');
    expect(rbCueKey(mem(1234.6))).toBe('mem:1235');
    expect(rbCueKey(mem(10, '', true, 20))).toBe('memloop:10');
    expect(rbCueName(hot(2, 0, '  Build  '))).toBe('B · Build');
    expect(rbCueName(mem(0, 'Vocal in'))).toBe('Vocal in');
    expect(rbCueName(mem(0, '', true, 5))).toBe('MEMORY LOOP');
    expect(rbCueName(hot(1, 0, 'x'.repeat(200)))).toHaveLength(120);
  });

  it('never mutates the cues it was given', () => {
    const first = plan([], SRC).cues;
    const frozen = JSON.stringify(first);
    plan(first, [hot(1, 70000, 'Moved')], { trimMs: 300 });
    expect(JSON.stringify(first)).toBe(frozen);
  });
});

describe('ADOPT CUES — adopting again', () => {
  it('the same cues again: nothing changes, the same ids', () => {
    const first = plan([], SRC).cues;
    const again = plan(first, SRC);
    expect(again).toMatchObject({ added: 0, updated: 0, unchanged: 5, removed: 0, taken: 5, firstId: null });
    expect(again.cues).toEqual(first);
  });

  it('a TRIM change moves every cue by it, and a nudge the user gave a cue stays (the delta rule)', () => {
    const first = plan([], SRC).cues.map((c) => (c.name === 'A · Drop' ? { ...c, t: c.t - 0.2 } : c));
    const p = plan(first, SRC, { trimMs: 100 });
    expect(p.updated).toBe(5);
    expect(byKey(p.cues, 'hot:A').t).toBeCloseTo(61.002 - 0.2 + 0.1, 6);
    expect(byKey(p.cues, 'hot:B').t).toBeCloseTo(90.1, 6);
    expect(byKey(p.cues, 'hot:A').src!.trimMs).toBe(100);
    expect(byKey(p.cues, 'hot:A').id).toBe(byKey(first, 'hot:A').id);
  });

  it('the DJ moves a cue the user never touched: it moves with rekordbox, keeping its id', () => {
    const first = plan([], SRC).cues;
    const p = plan(first, [hot(1, 63002, 'Drop', '#ff007f'), ...SRC.slice(1)]);
    const a = byKey(p.cues, 'hot:A');
    expect(a.id).toBe(byKey(first, 'hot:A').id);
    expect(a.t).toBeCloseTo(63.002, 6);
    expect(a.src!.ms).toBe(63002);
    expect(p).toMatchObject({ updated: 1, unchanged: 4, held: 0 });
    expect(p.moved).toEqual([{ id: a.id, name: 'A · Drop', from: 61.002, to: a.t }]);
    expect(p.firstId).toBe(a.id);
  });

  it('the DJ moves a cue the user gave a department and notes: it is held where the user put it, and listed', () => {
    const first = plan([], SRC).cues.map((c) => (c.src!.key === 'hot:A' ? { ...c, dept: 'pyro', notes: 'safety hold' } : c));
    const old = byKey(first, 'hot:A');
    const moved = [hot(1, 63002, 'Drop', '#ff007f'), ...SRC.slice(1)];
    const p = plan(first, moved);
    expect(byKey(p.cues, 'hot:A')).toEqual(old);
    expect(p).toMatchObject({ held: 1, updated: 0, unchanged: 4 });
    expect(p.heldList).toEqual([{ id: old.id, name: 'A · Drop', dept: 'pyro', t: 61.002, newT: 63.002, what: 'hot cue A', newName: 'A · Drop' }]);
    expect(p.moved).toEqual([]);
    // held again on the next adopt, until the user moves it — once it sits where rekordbox has it, it is updated in place
    expect(plan(p.cues, moved).held).toBe(1);
    const placed = p.cues.map((c) => (c.id === old.id ? { ...c, t: 63.002 } : c));
    const q = plan(placed, moved);
    expect(q).toMatchObject({ held: 0, updated: 1 });
    expect(byKey(q.cues, 'hot:A')).toMatchObject({ id: old.id, t: 63.002, dept: 'pyro', notes: 'safety hold', src: { ms: 63002 } });
    expect(plan(q.cues, moved)).toMatchObject({ held: 0, unchanged: 5 });
  });

  it('a rekordbox rename: followed on a cue the user never renamed; a name the user gave stays', () => {
    const first = plan([], SRC).cues;
    const renamed = [SRC[0], hot(2, 90000, 'Build'), ...SRC.slice(2)];
    const p = plan(first, renamed);
    expect(byKey(p.cues, 'hot:B')).toMatchObject({ name: 'B · Build', src: { name: 'B · Build' } });
    // the user renamed B: an adopt with rekordbox's old name keeps it
    const mine = first.map((c) => (c.src!.key === 'hot:B' ? { ...c, name: 'Riser' } : c));
    expect(byKey(plan(mine, SRC).cues, 'hot:B').name).toBe('Riser');
    // and rekordbox renaming it too holds it, with the name the user gave it
    const both = plan(mine, renamed);
    expect(both.held).toBe(1);
    expect(byKey(both.cues, 'hot:B').name).toBe('Riser');
    expect(both.heldList[0]).toMatchObject({ name: 'Riser', newName: 'B · Build', what: 'hot cue B' });
  });

  it('a cue rekordbox no longer has: removed when untouched, kept when the user gave it notes', () => {
    const first = plan([], SRC).cues;
    const gone = SRC.filter((c) => c.hot !== 3);
    const p = plan(first, gone);
    expect(p.removed).toBe(1);
    expect(p.removedIds).toEqual([byKey(first, 'hot:C').id]);
    expect(byKey(p.cues, 'hot:C')).toBeUndefined();
    const noted = first.map((c) => (c.src!.key === 'hot:C' ? { ...c, notes: 'strobe here' } : c));
    const q = plan(noted, gone);
    expect(q).toMatchObject({ removed: 0, kept: 1 });
    expect(byKey(q.cues, 'hot:C').notes).toBe('strobe here');
  });

  it('a memory point the DJ moved by 300 ms is the same point (its key re-written); by 800 ms another one', () => {
    const first = plan([], SRC).cues;
    const old = byKey(first, 'mem:30000');
    const p = plan(first, [...SRC.filter((c) => !(c.hot === 0 && !c.loop)), mem(30300)]);
    expect(byKey(p.cues, 'mem:30300')).toMatchObject({ id: old.id, src: { ms: 30300 } });
    expect(byKey(p.cues, 'mem:30300').t).toBeCloseTo(30.3, 6);
    expect(p).toMatchObject({ updated: 1, added: 0, removed: 0 });
    const q = plan(first, [...SRC.filter((c) => !(c.hot === 0 && !c.loop)), mem(30800)]);
    expect(q).toMatchObject({ added: 1, removed: 1 });
    expect(q.removedIds).toEqual([old.id]);
    expect(byKey(q.cues, 'mem:30800').id).not.toBe(old.id);
  });

  it('the song\'s edges: a cue just past the end sits on it, further out it is left out; a negative TRIM at 0 sits at 0', () => {
    const p = plan([], [hot(1, 100200), hot(2, 100300), hot(3, 0), mem(50)], { durSec: 100, trimMs: -100 });
    // 100.2 − 0.1 = 100.1 ≤ 100.25 → at 100; 100.3 − 0.1 = 100.2 → at 100 too; 0 − 0.1 → 0; 0.05 − 0.1 → 0
    expect(p.cues.map((c) => [c.src!.key, c.t])).toEqual([['hot:C', 0], ['mem:50', 0], ['hot:A', 100], ['hot:B', 100]]);
    const q = plan([], [hot(1, 100300), hot(2, 100250)], { durSec: 100, trimMs: 0 });
    expect(q).toMatchObject({ added: 1, dropped: 1 });
    expect(q.cues[0]).toMatchObject({ t: 100, src: { key: 'hot:B', ms: 100250 } });
    expect(plan([], [hot(1, 0)], { trimMs: -300 })).toMatchObject({ added: 0, dropped: 1 });
    // with no length known, nothing is too late
    expect(plan([], [hot(1, 9_000_000)], { durSec: null }).cues[0].t).toBe(9000);
  });

  it('a cue put on the song\'s edge: a TRIM change adds no shift that was never applied, and a nudge still stays [0.40.0]', () => {
    // hot cue A at rekordbox 0 ms with TRIM −150 sits at 0 (on the edge), so does a memory point near the end with TRIM +200
    const first = plan([], [hot(1, 0), mem(99950)], { durSec: 100, trimMs: -150 });
    expect(first.cues.map((c) => c.t)).toEqual([0, 99.8]);
    const a1 = plan(first.cues, [hot(1, 0), mem(99950)], { durSec: 100, trimMs: -50 });
    expect(byKey(a1.cues, 'hot:A').t).toBe(0);
    const a2 = plan(a1.cues, [hot(1, 0), mem(99950)], { durSec: 100, trimMs: -250 });
    expect(byKey(a2.cues, 'hot:A').t).toBe(0);
    const a3 = plan(a2.cues, [hot(1, 0), mem(99950)], { durSec: 100, trimMs: 0 });
    expect(byKey(a3.cues, 'hot:A').t).toBe(0);
    // the end: placed on it at +200, then back to +20 → 99.97, where rekordbox + TRIM puts it
    const e1 = plan([], [mem(99950)], { durSec: 100, trimMs: 200 });
    expect(e1.cues[0].t).toBe(100);
    expect(plan(e1.cues, [mem(99950)], { durSec: 100, trimMs: 20 }).cues[0].t).toBeCloseTo(99.97, 9);
    // a nudge the user gave the edge cue stays its own: +0.2 s from where the adopt put it
    const nudged = a3.cues.map((c) => (c.src!.key === 'hot:A' ? { ...c, t: 0.2 } : c));
    expect(byKey(plan(nudged, [hot(1, 0), mem(99950)], { durSec: 100, trimMs: -100 }).cues, 'hot:A').t).toBeCloseTo(0.2, 9);
  });

  it('first adopted from the older list (no names), then from a full one: rekordbox\'s name arrives, nothing is held, TRIM still moves it [0.40.0]', () => {
    const fromStd = plan([], [hot(1, 61000)], { scope: STD }).cues;
    expect(fromStd[0]).toMatchObject({ name: 'HOT CUE A', src: { name: 'HOT CUE A', unnamed: true } });
    // the older list again keeps it as it is
    expect(plan(fromStd, [hot(1, 61000)], { scope: STD })).toMatchObject({ unchanged: 1, updated: 0 });
    // the user makes it a PYRO cue: theirs now
    const mine = fromStd.map((c) => ({ ...c, dept: 'pyro' }));
    const full = plan(mine, [hot(1, 61000, 'Drop', '#ff007f')]);
    expect(full).toMatchObject({ held: 0, updated: 1 });
    expect(byKey(full.cues, 'hot:A')).toMatchObject({ name: 'A · Drop', dept: 'pyro', src: { name: 'A · Drop', ms: 61000, trimMs: 0 } });
    expect(byKey(full.cues, 'hot:A').src!.unnamed).toBeUndefined();
    // and a later TRIM correction moves it with every other cue
    const trimmed = plan(full.cues, [hot(1, 61000, 'Drop', '#ff007f')], { trimMs: 120 });
    expect(trimmed.held).toBe(0);
    expect(byKey(trimmed.cues, 'hot:A').t).toBeCloseTo(61.12, 9);
    // a name the DJ really changed in rekordbox still holds an owned cue
    expect(plan(full.cues, [hot(1, 61000, 'Big Drop', '#ff007f')]).held).toBe(1);
  });

  it('the older list\'s half-frame times: switching between it and an exact source moves nothing and warns nothing [0.40.0]', () => {
    const STD_MEM: AdoptScope = { ...STD, memory: true, stepMs: 1000 / 150 };
    // from the XML at 61.002 s (and a memory point at 30.002 s), then from a deck's older list (61.000, 30.000)
    const xml = plan([], [hot(1, 61002, 'Build'), mem(30002)]).cues;
    const std = plan(xml, [hot(1, 61000), mem(30000)], { scope: STD_MEM });
    expect(std).toMatchObject({ unchanged: 2, updated: 0, moved: [], added: 0, removed: 0 });
    expect(std.cues).toEqual(xml);
    expect(plan(std.cues, [hot(1, 61002, 'Build'), mem(30002)])).toMatchObject({ unchanged: 2, moved: [] });
    // a move bigger than the rounding is a move
    expect(plan(xml, [hot(1, 61500), mem(30000)], { scope: STD_MEM }).moved.map((m) => m.name)).toEqual(['A · Build']);
    // the older list first, then the XML: the exact time is taken, but it is no move to warn about
    const stdFirst = plan([], [hot(1, 61000)], { scope: STD_MEM }).cues;
    const exact = plan(stdFirst, [hot(1, 61002, 'Build')]);
    expect(byKey(exact.cues, 'hot:A')).toMatchObject({ t: 61.002, src: { ms: 61002 } });
    expect(exact.moved).toEqual([]);
    // while a TRIM change on such a cue still is one
    expect(plan(stdFirst, [hot(1, 61000)], { scope: STD_MEM, trimMs: 100 }).moved).toHaveLength(1);
  });

  it('the same cue twice, and past ADOPT_MAX, are left out', () => {
    expect(plan([], [hot(1, 1000), hot(1, 2000)])).toMatchObject({ added: 1, skipped: 1 });
    const many = Array.from({ length: ADOPT_MAX + 5 }, (_, k) => mem(k * 1000));
    expect(plan([], many, { durSec: null })).toMatchObject({ added: ADOPT_MAX, skipped: 5 });
  });

  it('two cues of the song with one key: the nearest by rekordbox time pairs, the other goes', () => {
    const a1: Cue = { id: 'a1', t: 61, name: 'A · Drop', dept: 'general', notes: '', src: { kind: 'rb', key: 'hot:A', ms: 61000, trimMs: 0, name: 'A · Drop', dept: 'general' } };
    const a2: Cue = { ...a1, id: 'a2', t: 70, src: { ...a1.src!, ms: 70000 } };
    const p = plan([a1, a2], [hot(1, 69500, 'Drop')]);
    expect(byKey(p.cues, 'hot:A').id).toBe('a2');
    expect(p.removedIds).toEqual(['a1']);
  });

  it('the user\'s own cues, generated ones and REAPER\'s are never touched', () => {
    const own: Cue = { id: 'u1', t: 61.002, name: 'My drop', dept: 'lighting', notes: '' };
    const gen: Cue = { id: 'g1', t: 0, name: 'VID · roll content', dept: 'video', notes: 'Auto', gen: true };
    const rp: Cue = { id: 'r1', t: 5, name: 'Verse', dept: 'general', notes: '', src: { kind: 'reaper', key: 'm1', ms: 5000, name: 'Verse', dept: 'general' } };
    const p = plan([own, gen, rp], SRC);
    expect(p.cues.find((c) => c.id === 'u1')).toEqual(own);
    expect(p.cues.find((c) => c.id === 'g1')).toEqual(gen);
    expect(p.cues.find((c) => c.id === 'r1')).toEqual(rp);
    expect(p.added).toBe(5);
    // and they stay when rekordbox has nothing at all
    expect(plan([own, gen, rp], []).cues).toHaveLength(3);
  });
});

describe('ADOPT CUES — a source that carries less', () => {
  const full = () => plan([], [...SRC, hot(4, 200000, 'Outro', '#3355ff'), hot(8, 250000, 'End')]).cues;

  it('the older list (A–C, no names or colours): D–H and memory points are never touched, A–C keep name and colour', () => {
    const first = full();
    const std = [hot(1, 61002), hot(2, 90000), hot(3, 120000, '', null, true, 128000), hot(4, 1000)];
    const p = plan(first, std, { scope: STD });
    expect(p).toMatchObject({ unchanged: 3, removed: 0, kept: 0, added: 0, partial: true });
    expect(p.cues).toEqual(first);
    // C gone from the older list: removed, as a cue that source speaks for; D (not in its scope) stays
    const q = plan(first, std.slice(0, 2), { scope: STD });
    expect(q.removedIds).toEqual([byKey(first, 'hot:C').id]);
    expect(byKey(q.cues, 'hot:D').name).toBe('D · Outro');
    expect(byKey(q.cues, 'mem:30000')).toBeDefined();
  });

  it('the analysis file without its memory tag leaves the memory points alone', () => {
    const first = full();
    const anlz: AdoptScope = { hotMax: 8, memory: false, names: true, colours: true };
    const p = plan(first, SRC.filter((c) => c.hot > 0), { scope: anlz });
    expect(byKey(p.cues, 'mem:30000')).toEqual(byKey(first, 'mem:30000'));
    expect(byKey(p.cues, 'memloop:150000')).toBeDefined();
    expect(p.partial).toBe(true);
    // D and H not in this list: they go (this source speaks for every hot cue)
    expect(p.removed).toBe(2);
  });

  it('the scope of a reply: anything missing cannot be carried', () => {
    expect(scopeFromReply({ hotMax: 3, memory: false, names: false, colours: false })).toEqual(STD);
    expect(scopeFromReply({ hotMax: 8, memory: true, names: true, colours: true })).toEqual(FULL_SCOPE);
    expect(scopeFromReply(null)).toEqual({ hotMax: 0, memory: false, names: false, colours: false });
    expect(scopeFromReply({ hotMax: 99 }).hotMax).toBe(8);
  });
});

describe('ADOPT CUES — reading the sources', () => {
  it('the host\'s cue array: bad entries are dropped, a loop needs an end after its start', () => {
    const list = cuesFromReply([
      { hot: 1, loop: false, startMs: 61002, name: 'Drop', rgb: '#FF007F', colorId: 0 },
      { hot: 0, loop: true, startMs: 30000, endMs: 37742, name: '', rgb: '', colorId: 3 },
      { hot: 0, loop: true, startMs: 40000, endMs: 40000, name: '' },
      { hot: 9, startMs: 1 }, { hot: 1.5, startMs: 1 }, { hot: 2, startMs: -1 }, { hot: 2, startMs: Number.NaN }, { hot: 2, startMs: 5, name: 7 },
      null, 'x', { hot: 2, startMs: 5, rgb: 'red' },
    ]);
    expect(list).toEqual([
      { hot: 1, loop: false, startMs: 61002, endMs: null, name: 'Drop', color: '#ff007f' },
      { hot: 0, loop: true, startMs: 30000, endMs: 37742, name: '', color: null },
      { hot: 0, loop: false, startMs: 40000, endMs: null, name: '', color: null },
      { hot: 2, loop: false, startMs: 5, endMs: null, name: '', color: null },
    ]);
    expect(cuesFromReply('nope')).toEqual([]);
  });

  it('the rekordbox XML\'s cues: Num 0 → A, −1 → a memory point, Type 4 with End → a loop', () => {
    const list = cuesFromXml({ title: 'T', via: 'xml', cues: [
      { name: 'Drop', start: 61.002, num: 0, type: 0, color: '#ff007f' },
      { name: '', start: 30, num: -1, type: 4, end: 37.742 },
      { name: 'Loop', start: 70, num: 7, type: 4, end: 78 },
      { name: 'Bad', start: 80, num: 8, type: 0 },
      { name: 'Point', start: 90, num: -1, type: 4 },
    ] });
    expect(list).toEqual([
      { hot: 1, loop: false, startMs: 61002, endMs: null, name: 'Drop', color: '#ff007f' },
      { hot: 0, loop: true, startMs: 30000, endMs: 37742, name: '', color: null },
      { hot: 8, loop: true, startMs: 70000, endMs: 78000, name: 'Loop', color: null },
      { hot: 0, loop: false, startMs: 90000, endMs: null, name: 'Point', color: null },
    ]);
    expect(cuesFromXml(undefined)).toEqual([]);
    expect(plan([], list).cues.map((c) => c.name)).toEqual(['MEMORY LOOP', 'A · Drop', 'H · Loop', 'Point']);
  });
});

const track = (p: Partial<DjTrack> = {}): DjTrack => ({
  state: 'ok', error: '', sourcePlayer: 2, slot: 3, trackType: 1, rekordboxId: 77, title: 'Night Drive', artist: '', album: '', key: '', genre: '',
  durationSec: 245, bpm: 124, beats: 0, firstBeatSec: null, trackKey: 'k2', cues: 9, cueSource: 'ext', cueState: 'done', ...p,
});
const deck = (player: number, t: Partial<DjTrack> = {}, p: Partial<DjDeck> = {}): DjDeck => ({
  player, name: 'CDJ-3000', ip: '192.168.1.22', playing: false, playState: 3, onAir: false, onAirFromMixer: false, master: false, synced: false,
  pitchPercent: 0, trackBpm: 124, effectiveBpm: 124, beat: 1, beatInBar: 1, positionSec: 0, precise: true, gridTimed: false, trackLengthSec: 245,
  playingForMs: null, onAirForMs: null, statusAgeMs: 50, track: track(t), ...p,
});
const linked: DeckMatch = { i: 0, score: 1, how: 'linked' };

describe('ADOPT CUES — which source, and why not', () => {
  const xmlSong: SongLike = { id: 's1', name: 'Night Drive', dur: 245, dj: { title: 'Night Drive', via: 'xml', cues: [{ name: 'Drop', start: 61, num: 0, type: 0 }] } };
  const plainSong: SongLike = { id: 's1', name: 'Night Drive', dur: 245 };

  it('a deck with its full list, then the XML, then a deck with its older list, then none — the followed deck first', () => {
    const ext = deck(3, { cueSource: 'ext', cues: 9 });
    const std = deck(1, { cueSource: 'std', cues: 3 });
    const m = { 1: linked, 2: linked, 3: linked };
    expect(pickAdoptSource(0, [xmlSong], [std, ext], m, 0).src).toEqual({ from: 'deck', player: 3, count: 9, cueSource: 'ext' });
    expect(pickAdoptSource(0, [xmlSong], [std], m, 0).src).toEqual({ from: 'xml', count: 1, cueSource: 'xml' });
    expect(pickAdoptSource(0, [plainSong], [std], m, 0).src).toEqual({ from: 'deck', player: 1, count: 3, cueSource: 'std' });
    // two decks with the full list: the followed one, else the lowest player number
    const ext2 = deck(2, { cueSource: 'anlz', cues: 4 });
    expect(pickAdoptSource(0, [plainSong], [ext, ext2], m, 0).src).toMatchObject({ player: 2 });
    expect(pickAdoptSource(0, [plainSong], [ext, ext2], m, 3).src).toMatchObject({ player: 3 });
    // a deck still sending its cues is no candidate
    const pending = deck(3, { cueState: 'pending', cues: -1 });
    expect(pickAdoptSource(0, [xmlSong], [pending], m, 0).src).toMatchObject({ from: 'xml' });
    expect(pickAdoptSource(0, [plainSong], [pending], m, 0)).toEqual({ src: null, why: 'player 3 plays it and is still sending its cues' });
    // a MIX deck never is one, nor a deck matched to another song
    expect(pickAdoptSource(0, [plainSong], [deck(21, {}, { mix: { songId: 's1', score: 1, margin: 1, lead: true } })], { 21: linked }, 0).src).toBeNull();
    expect(pickAdoptSource(0, [plainSong], [ext], { 3: { ...linked, i: 1 } }, 0).src).toBeNull();
  });

  it('says why there is none', () => {
    const m = { 2: linked };
    expect(pickAdoptSource(0, [plainSong], [deck(2, { cues: 0 })], m, 0).why).toBe('player 2 plays it, but rekordbox has no hot cues or memory points on this track');
    expect(pickAdoptSource(0, [plainSong], [deck(2, { cues: -1, cueSource: '' })], m, 0).why).toMatch(/^player 2 plays it but sent no cue list \(TRACK DETAILS off/);
    expect(pickAdoptSource(0, [plainSong], [], {}, 0).why).toBe('no deck on the Pro DJ Link network plays “Night Drive”, and the rekordbox XML has no cues for it — load its track on a player (LINK it in DECK SYNC if it is not matched) or IMPORT REKORDBOX XML in DECK SYNC');
  });

  it('a deck\'s button: why it cannot adopt, in order', () => {
    const song = { id: 's1', name: 'Night Drive' };
    expect(deckAdoptWhy(deck(2), linked, song, '', false)).toBe('');
    expect(deckAdoptWhy(deck(21, {}, { mix: { songId: 's1', score: 1, margin: 1, lead: true } }), null, undefined, '', false)).toBe('');
    expect(deckAdoptWhy(deck(2), null, undefined, '', false)).toBe('this track is not in the set list — LINK it to a song in DECK SYNC first');
    expect(deckAdoptWhy(deck(2, { state: 'fetching' }), linked, song, '', false)).toBe('the player is still sending the track\'s details');
    expect(deckAdoptWhy(deck(2, { state: 'failed', error: 'timed out' }), linked, song, '', false)).toBe('the player\'s track details could not be read (timed out)');
    expect(deckAdoptWhy(deck(2, { cueState: 'pending' }), linked, song, '', false)).toBe('the player is still sending the track\'s cues');
    expect(deckAdoptWhy(deck(2, { cues: -1 }), linked, song, '', false)).toMatch(/^the player sent no cue list for this track \(TRACK DETAILS off in DECK SYNC › NETWORK/);
    expect(deckAdoptWhy(deck(2, { cues: 0 }), linked, song, '', false)).toBe('rekordbox has no hot cues or memory points on this track');
    expect(deckAdoptWhy(deck(2), linked, song, 'a song.json … cannot be read', false)).toBe('“Night Drive” is held back — a song.json … cannot be read');
    expect(deckAdoptWhy(deck(2), linked, song, '', true)).toBe('“Night Drive” is the song that is playing — its cues do not change mid-song; adopt after it, or into the next song');
  });

  it('a read that got no cue list is never "rekordbox has no hot cues", and says why when the host knows [0.40.0]', () => {
    const song = { id: 's1', name: 'Night Drive' };
    const m = { 2: linked };
    const failed = deck(2, { cues: -1, cueSource: '', cueError: 'could not reach 192.168.1.22:12523' });
    expect(deckAdoptWhy(failed, linked, song, '', false)).toBe('the player sent no cue list for this track: its cues could not be read (could not reach 192.168.1.22:12523) — load the track again to read them again');
    const late = deck(2, { cues: -1, cueSource: '', cueUnanswered: ['ext', 'std', 'anlz'] });
    expect(deckAdoptWhy(late, linked, song, '', false)).toBe('the player sent no cue list for this track: its full cue list, its older cue list and the cue tags of its analysis file did not come in time — load the track again to ask again');
    const skipped = deck(2, { cues: -1, cueSource: '', cueSkipped: ['ext', 'std'] });
    expect(pickAdoptSource(0, [{ id: 's1', name: 'Night Drive', dur: 245 }], [skipped], m, 0).why).toBe('player 2 plays it but sent no cue list: it is no longer asked for its full cue list and its older cue list (DECK SYNC\'s LOG says why) — load the track again, or change its media, to ask again');
    // every list answered "none" (another reply type: a file rekordbox has not analysed) — the host's decision, named
    const none = deck(2, { cues: -1, cueSource: '', cueRefused: ['ext', 'std', 'anlz'] });
    const noneWhy = 'it answered “none” to its full cue list, its older cue list and the cue tags of its analysis file (a file rekordbox has not analysed, or a player that does not share them)';
    expect(deckAdoptWhy(none, linked, song, '', false)).toBe(`the player sent no cue list for this track: ${noneWhy}`);
    expect(cueReadWhy(none.track)).toBe(noneWhy);
    expect(cueReadLine(none)).toBe(`player 2's "Night Drive" · no cue list: ${noneWhy}`);
    expect(pickAdoptSource(0, [{ id: 's1', name: 'Night Drive', dur: 245 }], [none], m, 0).why).toBe(`player 2 plays it but sent no cue list: ${noneWhy}`);
    // an older host's 0 without a source is no list either
    const zero = deck(2, { cues: 0, cueSource: '' });
    expect(deckAdoptWhy(zero, linked, song, '', false)).toMatch(/^the player sent no cue list for this track \(TRACK DETAILS off/);
    expect(pickAdoptSource(0, [{ id: 's1', name: 'Night Drive', dur: 245 }], [zero], m, 0).why).toMatch(/^player 2 plays it but sent no cue list \(TRACK DETAILS off/);
  });

  it('the LOG\'s lines: the lists a player is no longer asked for, a read that came back short; the older list\'s note [0.40.0]', () => {
    expect(cueSkipLine({ player: 2, name: 'CDJ-3000', cueSkip: [] })).toBe('');
    expect(cueSkipLine({ player: 2, name: 'CDJ-3000', cueSkip: [{ tier: 'ext', why: 'silent' }, { tier: 'std', why: 'silent' }] }))
      .toBe('player 2 (CDJ-3000) is no longer asked for its full cue list or its older cue list (no answer on 3 tracks in a row) — its cues come from what it still answers; DECK SYNC asks for every list again after a media change, or for a track loaded again');
    expect(cueReadLine(deck(2))).toBe('');
    expect(cueReadLine(deck(2, { cues: -1, cueSource: '', cueError: 'could not reach 192.168.1.22:12523' })))
      .toBe('player 2\'s "Night Drive" · no cue list: its cues could not be read (could not reach 192.168.1.22:12523) — load the track again to read them again');
    expect(cueReadLine(deck(2, { cues: 3, cueSource: 'std', cueUnanswered: ['ext'] })))
      .toBe('player 2\'s "Night Drive" · its full cue list did not come in time — its cues are from its older list (hot cues A–C and memory points, no names or colours); load the track again to ask again');
    expect(cueReadLine(deck(2, { cues: -1, cueSource: '' }))).toBe('');
    expect(cueReadLine(deck(2, { cueState: 'pending', cues: -1, cueError: 'x' }))).toBe('');
    // the full list answered "none" for this track: the LOG names it, and get_decks' cueWhy (cueReadWhy) too [0.40.0]
    const older = deck(2, { cues: 3, cueSource: 'std', cueRefused: ['ext'] });
    expect(cueReadLine(older)).toBe('player 2\'s "Night Drive" · it answered “none” to its full cue list (a file rekordbox has not analysed, or a player that does not share it) — its cues are from its older list (hot cues A–C and memory points, no names or colours)');
    expect(cueReadWhy(older.track)).toBe('it answered “none” to its full cue list (a file rekordbox has not analysed, or a player that does not share it)');
    expect(cueReadLine(deck(2, { cues: 9, cueSource: 'ext', cueRefused: [] }))).toBe('');
    // the full list answered with another reply type is about this track only: never "this player shares only …" [0.40.0]
    expect(olderListNote({})).toBe('The player sent only its older cue list for this track: hot cues A–C and memory points, without names or colours.');
    expect(olderListNote({ cueUnanswered: ['ext'] })).toMatch(/^The player did not send its full cue list in time, only its older one/);
    expect(olderListNote({ cueSkipped: ['ext'] }, 'silent')).toMatch(/^This player is no longer asked for its full cue list \(no answer on 3 tracks in a row\)/);
    expect(olderListNote({ cueRefused: ['ext'] })).toBe('The player answered “none” to its full cue list for this track and sent its older one: hot cues A–C and memory points, without names or colours.');
  });

  it('a track whose cues were never asked (StruKture holds no player number) says so — never "the player sent no cue list" [0.40.0]', () => {
    const song = { id: 's1', name: 'Night Drive' };
    const unasked = deck(2, { cues: -1, cueSource: '', cueState: '' });
    const why = 'StruKture has not asked the player for this track\'s cues: it asks only while it holds a player number on the Pro DJ Link network and TRACK DETAILS is on (DECK SYNC › NETWORK), and asks them once it does again';
    expect(deckAdoptWhy(unasked, linked, song, '', false)).toBe(why);
    expect(pickAdoptSource(0, [{ id: 's1', name: 'Night Drive', dur: 245 }], [unasked], { 2: linked }, 0).why)
      .toBe('player 2 plays it, but StruKture has not asked it for this track\'s cues: it asks only while it holds a player number on the Pro DJ Link network and TRACK DETAILS is on (DECK SYNC › NETWORK), and asks them once it does again');
    expect(cueReadLine(unasked)).toBe(`player 2's "Night Drive" · ${why}`);
    expect(cueReadWhy(unasked.track)).toBe(why);
    // the XML still wins over a deck that was not asked; an older host (no cueState) is not "not asked"
    const xmlSong: SongLike = { id: 's1', name: 'Night Drive', dur: 245, dj: { title: 'Night Drive', via: 'xml', cues: [{ name: 'Drop', start: 61, num: 0, type: 0 }] } };
    expect(pickAdoptSource(0, [xmlSong], [unasked], { 2: linked }, 0).src).toMatchObject({ from: 'xml' });
    expect(deckAdoptWhy(deck(2, { cues: -1, cueSource: '', cueState: undefined }), linked, song, '', false)).toMatch(/^the player sent no cue list for this track \(TRACK DETAILS off/);
    expect(cueReadLine(deck(2, { state: 'fetching', cueState: '' }))).toBe('');
  });

  it('a track that still holds an earlier read\'s list when its re-read is dropped (cueState \'\') was asked: its list adopts [0.40.0]', () => {
    // the DJ reloaded the track to ask for the full list again, and StruKture gave up its number before the re-read ran: the
    // host clears cueState and keeps the list the first read got
    const song = { id: 's1', name: 'Night Drive' };
    const kept = deck(2, { cues: 3, cueSource: 'std', cueUnanswered: ['ext'], cueState: '' });
    expect(deckAdoptWhy(kept, linked, song, '', false)).toBe('');
    expect(cueReadWhy(kept.track)).toBe('its full cue list did not come in time — load the track again to ask again');
    expect(cueReadLine(kept)).toBe('player 2\'s "Night Drive" · its full cue list did not come in time — its cues are from its older list (hot cues A–C and memory points, no names or colours); load the track again to ask again');
    expect(pickAdoptSource(0, [{ id: 's1', name: 'Night Drive', dur: 245 }], [kept], { 2: linked }, 0).src).toEqual({ from: 'deck', player: 2, count: 3, cueSource: 'std' });
    // its full list held: the deck wins over the XML as any read in full does
    const xmlSong: SongLike = { id: 's1', name: 'Night Drive', dur: 245, dj: { title: 'Night Drive', via: 'xml', cues: [{ name: 'Drop', start: 61, num: 0, type: 0 }] } };
    expect(pickAdoptSource(0, [xmlSong], [deck(2, { cues: 9, cueSource: 'ext', cueState: '' })], { 2: linked }, 0).src).toMatchObject({ from: 'deck', player: 2 });
  });
});
