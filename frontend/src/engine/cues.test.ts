import { beforeEach, describe, expect, it } from 'vitest';
import {
  cueCsv, cueFrom, cueList, cueNumbers, cueOriginHelp, cueOriginWhat, cueOwnedByUser, cueTint, cueColor, filterCues, lightactTriggerTwins, renumberNote,
} from './cues';
import { cueSigOf, E, type Cue } from './state';
import { defaultSettings, useSettings } from '@/settings/settings';
import { defaultTransportApps } from '@/settings/transportPresets';

const cues: Cue[] = [
  { id: 'a', t: 0, name: 'Roll intro', dept: 'video', notes: 'Stand by' },
  { id: 'b', t: 12, name: 'Drop hit', dept: 'lighting', notes: 'Blue, then "white"\nFade slowly' },
  { id: 'c', t: 20, name: 'Outro', dept: 'audio', notes: '' },
];

beforeEach(() => { E.cues = cues.map((c) => ({ ...c })); });

describe('cue sheet selection and export', () => {
  it('combines department with case-insensitive search across fields', () => {
    expect(filterCues(cueList(), 'lighting', '  DROP white  ').map((c) => c.id)).toEqual(['b']);
    expect(filterCues(cueList(), 'video', 'white')).toEqual([]);
    expect(filterCues(cueList(), null, 'LIGHTING').map((c) => c.id)).toEqual(['b']);
    expect(filterCues(cueList(), null, '   ')).toHaveLength(3);
  });

  it('exports only matching cues with original numbering and escaped notes', () => {
    const selected = filterCues(cueList(), 'lighting');
    const csv = cueCsv(selected);
    expect(csv).toContain('\n"2",');
    expect(csv).toContain('"Blue, then ""white""\nFade slowly"');
    expect(csv).not.toContain('Roll intro');
    expect(csv).not.toContain('Outro');
    expect(E.cues).toHaveLength(3);
    expect(cueCsv()).toContain('Roll intro');
  });

  it('exports only the header for an empty selection', () => {
    expect(cueCsv([])).toBe('"#","TC","Time","Department","Name","Notes"');
  });
});

describe('adopted and imported cues [0.40.0]', () => {
  const rb = (over: Partial<Cue> = {}): Cue => ({ id: 'r1', t: 61, name: 'A · Drop', dept: 'general', notes: '', color: '#ff007f', src: { kind: 'rb', key: 'hot:A', ms: 61000, trimMs: 0, name: 'A · Drop', dept: 'general' }, ...over });
  const rp = (over: Partial<Cue> = {}): Cue => ({ id: 'p1', t: 30, name: 'Verse', dept: 'lighting', notes: '', src: { kind: 'reaper', key: 'm3', ms: 30000, name: 'Verse', dept: 'lighting' }, ...over });
  // StruKture's own REAPER export only numbered it: the cue is the user's own
  const link = (over: Partial<Cue> = {}): Cue => ({ id: 'x1', t: 40, name: 'Mine', dept: 'video', notes: '', src: { kind: 'reaper', key: 'm3' }, ...over });

  it('a cue is drawn in its source\'s colour, else its department\'s', () => {
    expect(cueTint(rb())).toBe('#ff007f');
    expect(cueTint(rp())).toBe(cueColor('lighting'));
    expect(cueTint({ dept: 'nope' })).toBe(cueColor('general'));
  });

  it('where it came from: an export link is the user\'s own cue', () => {
    expect(cueFrom(rb())).toBe('rb');
    expect(cueFrom(rp())).toBe('reaper');
    expect(cueFrom(link())).toBeNull();
    expect(cueFrom({})).toBeNull();
    // the user's own cue an import has paired since: still theirs [0.40.0 review]
    expect(cueFrom(link({ src: { kind: 'reaper', key: 'm3', ms: 40000, name: 'Mine', own: true } }))).toBeNull();
    expect(cueOriginHelp(link())).toBe('');
    expect(cueOriginHelp(cues[0])).toBe('');
    expect(cueOriginHelp(rb())).toBe(' From rekordbox (hot cue A) — ADOPT CUES again moves it with rekordbox and takes rekordbox\'s name and colour; a name, department or notes you gave it stay yours.');
    expect(cueOriginHelp(rp())).toBe(' From REAPER (marker M3) — importing the file again updates it; a name, department or notes you gave it stay yours.');
  });

  it('the search finds adopted cues by "rekordbox" and imported ones by "reaper" — an export link by neither', () => {
    E.cues = [...cues.map((c) => ({ ...c })), rb(), rp(), link()];
    expect(filterCues(cueList(), null, 'rekordbox').map((c) => c.id)).toEqual(['r1']);
    expect(filterCues(cueList(), null, 'REAPER').map((c) => c.id)).toEqual(['p1']);
    expect(filterCues(cueList(), 'lighting', 'reaper').map((c) => c.id)).toEqual(['p1']);
  });

  it('a cue the user gave notes, another department or another name is theirs', () => {
    expect(cueOwnedByUser(rb())).toBe(false);
    expect(cueOwnedByUser(rb({ notes: '  go on the drop ' }))).toBe(true);
    expect(cueOwnedByUser(rb({ notes: '   ' }))).toBe(false);
    expect(cueOwnedByUser(rb({ dept: 'pyro' }))).toBe(true);
    expect(cueOwnedByUser(rb({ name: 'DROP!' }))).toBe(true);
    expect(cueOwnedByUser(rp())).toBe(false);
    expect(cueOwnedByUser(rp({ dept: 'general' }))).toBe(true);
    // no source department recorded: rekordbox's 'general'
    expect(cueOwnedByUser(rb({ src: { kind: 'rb', key: 'hot:A', ms: 61000 } }))).toBe(false);
  });

  it('what each key names', () => {
    const w = (kind: 'rb' | 'reaper', key: string) => cueOriginWhat({ src: { kind, key, ms: 1 } });
    expect(w('rb', 'hot:A')).toBe('hot cue A');
    expect(w('rb', 'hot:H')).toBe('hot cue H');
    expect(w('rb', 'mem:61000')).toBe('memory point');
    expect(w('rb', 'memloop:61000')).toBe('memory loop');
    expect(w('reaper', 'm3')).toBe('marker M3');
    expect(w('reaper', 'm3.2')).toBe('marker M3 (its 2nd use in the file)');
    expect(w('reaper', 'm3.3')).toBe('marker M3 (its 3rd use in the file)');
    expect(w('reaper', 'm12.11')).toBe('marker M12 (its 11th use in the file)');
    expect(w('reaper', 'm1.21')).toBe('marker M1 (its 21st use in the file)');
    expect(w('reaper', 'n:Gerbs')).toBe('cue point "Gerbs"');
    expect(w('reaper', 'n:Gerbs.2')).toBe('cue point "Gerbs"');
    expect(w('reaper', 'n:v1.5 drop')).toBe('cue point "v1.5 drop"');
    // an export link names nothing
    expect(cueOriginWhat({ src: { kind: 'reaper', key: 'm3' } })).toBe('');
    expect(cueOriginWhat({})).toBe('');
  });

  it('show numbers as cueList gives them, and the note when cues that were there get another number', () => {
    const list: Cue[] = [{ ...cues[2] }, { ...cues[0] }, { ...cues[1] }];
    expect([...cueNumbers(list)]).toEqual([['a', 1], ['b', 2], ['c', 3]]);
    // two at the same time keep their order
    expect([...cueNumbers([{ ...cues[0], id: 'q' }, { ...cues[0], id: 'p' }])]).toEqual([['q', 1], ['p', 2]]);
    const before = new Map([['a', 1], ['b', 2], ['c', 3]]);
    expect(renumberNote(before, new Map([['a', 1], ['b', 2], ['c', 3], ['new', 4]]))).toBe('');
    // a removed cue is no renumbering of its own
    expect(renumberNote(before, new Map([['a', 1], ['b', 2]]))).toBe('');
    expect(renumberNote(new Map([['e', 5]]), new Map([['n', 1], ['e', 8]]))).toBe('cue 05 is now 08 — export the CSV again for the crew');
    const from = new Map(Array.from({ length: 19 }, (_, i) => [`c${i + 5}`, i + 5] as [string, number]));
    const to = new Map([...from].map(([id, n]) => [id, n === 23 ? 32 : n + 3] as [string, number]));
    expect(renumberNote(from, to)).toBe('cues 05–23 are now 08–32 — export the CSV again for the crew');
  });

  it('LightAct cue triggers still at a moved cue\'s old time: by time and name, or with no name', () => {
    const [la] = defaultTransportApps().filter((a) => a.preset === 'lightact');
    expect(la).toBeTruthy();
    const app = { ...la, name: 'LightAct', songCues: { s1: [
      { id: 't1', cue: '83.69.67', at: 62.4, name: 'D · Drop' },
      { id: 't2', cue: '', at: 62.41 },
      { id: 't3', cue: '1.2.3', at: 62.4, name: 'Other cue' },
      { id: 't4', cue: '4.5.6', at: 63, name: 'D · Drop' },
    ] } };
    useSettings.getState().replace({ ...defaultSettings(), transportApps: [app] });
    try {
      expect(lightactTriggerTwins('s1', [{ name: 'D · Drop', from: 62.4, to: 151.1 }])).toEqual([
        'LightAct cue trigger 83.69.67 still fires at 1:02.40 — "D · Drop" moved to 2:31.10 (Settings › TRANSPORT › LightAct › PER-SONG)',
        'LightAct cue trigger (no cue id) still fires at 1:02.41 — "D · Drop" moved to 2:31.10 (Settings › TRANSPORT › LightAct › PER-SONG)',
      ]);
      useSettings.getState().replace({ ...defaultSettings(), transportApps: [{ ...app, via: 'api' as const }] });
      expect(lightactTriggerTwins('s1', [{ name: 'D · Drop', from: 62.4, to: 151.1 }])[0]).toContain('(Settings › TRANSPORT › LightAct › ▾ SONGS)');
      useSettings.getState().replace({ ...defaultSettings(), transportApps: [app] });
      expect(lightactTriggerTwins('s2', [{ name: 'D · Drop', from: 62.4, to: 151.1 }])).toEqual([]);
      expect(lightactTriggerTwins('s1', [])).toEqual([]);
      // REAPER renamed the marker as it moved it: the trigger still has the old name [0.40.0 review, 15]
      expect(lightactTriggerTwins('s1', [{ name: 'Big Drop', was: 'D · Drop', from: 63, to: 64.5 }])).toEqual([
        'LightAct cue trigger 4.5.6 still fires at 1:03.00 — "D · Drop" (now "Big Drop") moved to 1:04.50 (Settings › TRANSPORT › LightAct › PER-SONG)',
      ]);
    } finally {
      useSettings.getState().replace(defaultSettings());
    }
  });

  it('undo / redo signatures drop the show number and an export link only', () => {
    const plain = { ...cues[0], num: 4 };
    expect(cueSigOf(plain)).toEqual({ ...cues[0], num: undefined, src: undefined });
    expect(cueSigOf({ ...link(), num: 2 }).src).toBeUndefined();
    expect(cueSigOf(rp()).src).toEqual(rp().src);
    expect(cueSigOf(rb()).src).toEqual(rb().src);
    expect(cueSigOf(rb()).color).toBe('#ff007f');
  });
});
