/** LIGHTACT API: which timeline each song has in the project LightAct has open, and what the row says about the link. */
import { describe, expect, it } from 'vitest';
import { apiNameKey, apiStatus, isThisComputer, matchSongs, pickFor, projectKey, withPick, type ApiTimeline } from './lightactApi';
import { nameKey } from './lightactTimelines';

const tl = (id: number, name: string): ApiTimeline => ({ id, name, duration: 100 });
const song = (id: string, name: string, over: object = {}) => ({ id, name, ...over });
const how = (timelines: ApiTimeline[], ...songs: ReturnType<typeof song>[]) => matchSongs(songs, timelines).map((m) => [m.how, m.timeline?.id ?? null, m.candidates.map((c) => c.id)]);

describe('apiNameKey', () => {
  it('is the bridge\'s rule for names in plain letters', () => {
    for (const n of ['Glass Harbor', 'GLASS_HARBOR_TC_01450000', 'glass-harbor!', 'Low Tide (Reprise)', '7 Nights']) expect(apiNameKey(n)).toBe(nameKey(n));
  });
  it('keeps the letters of every script, so two such names are not one', () => {
    expect(apiNameKey('Café')).toBe(apiNameKey('CAFE'));
    expect(apiNameKey('夜曲 2')).not.toBe(apiNameKey('朝 2'));
    expect(apiNameKey('が')).not.toBe(apiNameKey('か'));
    expect(apiNameKey('夜曲')).toBe('夜曲');
  });
  it('a name with no letter or digit has none', () => { expect(apiNameKey(' — ')).toBe(''); });
});

describe('matchSongs', () => {
  it('takes the one timeline of the song\'s name by itself', () => {
    expect(how([tl(2, 'GLASS HARBOR_TC_01000000'), tl(7, 'Night Signal')], song('a', 'Glass Harbor'), song('b', 'Night Signal'))).toEqual([['name', 2, []], ['name', 7, []]]);
  });
  it('a part of a name is only offered, never taken', () => {
    expect(how([tl(3, 'Glass Harbor Intro')], song('a', 'Glass Harbor'))).toEqual([['confirm', null, [3]]]);
    expect(how([tl(3, 'Glass Harbor Intro'), tl(4, 'Glass Harbor Outro')], song('a', 'Glass Harbor'))).toEqual([['confirm', null, [3, 4]]]);
  });
  describe('LightAct keeps the first 31 characters of a timeline\'s name', () => {
    const LONG = 'Mara Vell & Juno Hale - Paper Moons (Extended)', CUT = 'Mara Vell & Juno Hale - Paper M';
    it('a name cut there is the song\'s, however it is written', () => {
      expect(CUT).toHaveLength(31);
      expect(how([tl(3, CUT), tl(4, 'Night Signal')], song('a', LONG))).toEqual([['name', 3, []]]);
      expect(how([tl(3, CUT.toUpperCase().replace(/ /g, '_'))], song('a', `${LONG}_TC_01450000`))).toEqual([['name', 3, []]]);
      // cut inside the timecode tail
      expect(how([tl(3, 'STRANGERS BY THE GLASS_TC_01000')], song('a', 'STRANGERS BY THE GLASS_TC_01000000'))).toEqual([['name', 3, []]]);
    });
    it('a shorter one is a part of the name and waits, and so does one that only starts alike', () => {
      expect(how([tl(3, CUT.slice(0, 30))], song('a', LONG))).toEqual([['confirm', null, [3]]]);
      expect(how([tl(3, 'Glass Harbor ------------------')], song('a', 'Glass Harbor, Glass Harbor and Glass Harbor'))).toEqual([['confirm', null, [3]]]);
    });
    it('two songs that begin the same, or one whose whole name it is: neither takes it by itself', () => {
      const live = song('b', 'Mara Vell & Juno Hale - Paper Moons (Live)');
      expect(how([tl(3, CUT)], song('a', LONG), live)).toEqual([['confirm', null, [3]], ['confirm', null, [3]]]);
      expect(how([tl(3, CUT)], song('a', LONG), song('b', CUT))).toEqual([['confirm', null, [3]], ['name', 3, []]]);
      expect(matchSongs([song('a', LONG)], [tl(3, CUT)], [song('a', LONG), live])[0].how).toBe('confirm');      // asked for one song of the set
      expect(how([tl(3, CUT)], song('a', LONG), song('b', LONG))).toEqual([['name', 3, []], ['name', 3, []]]);   // the same song twice
    });
    it('the whole name comes first, and two timelines cut alike are several', () => {
      expect(how([tl(3, CUT), tl(4, LONG)], song('a', LONG))).toEqual([['name', 4, []]]);
      expect(how([tl(3, CUT), tl(4, CUT)], song('a', LONG))).toEqual([['several', null, [3, 4]]]);
    });
  });
  it('one or two letters are no part of a name', () => {
    expect(how([tl(3, 'Night Signal'), tl(4, 'A')], song('a', 'I'), song('b', 'Paper Moons'))).toEqual([['none', null, []], ['none', null, []]]);
  });
  it('two timelines of the song\'s name: several, none taken', () => {
    expect(how([tl(3, 'Low Tide'), tl(9, 'LOW TIDE')], song('a', 'Low Tide'))).toEqual([['several', null, [3, 9]]]);
  });
  it('no timeline: none; a name without letters is never matched', () => {
    expect(how([tl(3, 'Low Tide'), tl(4, '—')], song('a', 'Paper Moons'), song('b', '...'))).toEqual([['none', null, []], ['none', null, []]]);
  });
  it('a pick wins over the name, a bridge binding comes next, and both only while that timeline is there', () => {
    const tls = [tl(3, 'Low Tide'), tl(9, 'Tide Alt'), tl(11, 'Bound')];
    expect(how(tls, song('a', 'Low Tide', { pick: { id: 9, name: 'Tide Alt' }, boundId: 11 }))).toEqual([['pick', 9, []]]);
    expect(how(tls, song('a', 'Low Tide', { boundId: 11 }))).toEqual([['binding', 11, []]]);
    expect(how(tls, song('a', 'Low Tide', { pick: { id: 50, name: 'Gone' }, boundId: 51 }))).toEqual([['name', 3, []]]);
    expect(matchSongs([song('a', 'Low Tide', { pick: { id: 50, name: 'Gone' } })], tls)[0].lostPick).toBe('Gone');
  });
  it('LIGHTACT BRIDGE binds a part of a name by itself too: that still waits for the user, and never beats the song\'s own name', () => {
    const intro = tl(3, 'Glass Harbor Intro');
    expect(how([intro], song('a', 'Glass Harbor', { boundId: 3 }))).toEqual([['confirm', null, [3]]]);
    expect(how([intro, tl(4, 'Glass Harbor')], song('a', 'Glass Harbor', { boundId: 3 }))).toEqual([['name', 4, []]]);
    // of two with the song's name, the one it is bound to was chosen by hand
    expect(how([tl(3, 'Low Tide'), tl(9, 'LOW TIDE')], song('a', 'Low Tide', { boundId: 9 }))).toEqual([['binding', 9, []]]);
  });
  it('a pick made in the file this one was exported from holds only for the same timeline: its id and its name', () => {
    const from = { inherited: { id: 9, name: 'Tide Alt' } };
    expect(how([tl(3, 'Low Tide'), tl(9, 'Tide Alt')], song('a', 'Low Tide', from))).toEqual([['pick', 9, []]]);
    expect(how([tl(3, 'Low Tide'), tl(9, 'Another')], song('a', 'Low Tide', from))).toEqual([['name', 3, []]]);
    expect(matchSongs([song('a', 'Low Tide', from)], [tl(3, 'Low Tide')])[0].lostPick).toBeUndefined();
  });
  it('a renamed timeline keeps its pick', () => {
    expect(how([tl(9, 'New name')], song('a', 'Low Tide', { pick: { id: 9, name: 'Tide Alt' } }))).toEqual([['pick', 9, []]]);
  });
});

describe('picks', () => {
  it('are kept per song and per project file, however its path is written', () => {
    const one = withPick(undefined, 'a', 'C:\\Shows\\Northline.la', { id: 9, name: 'Tide Alt' });
    expect(one).toEqual({ a: { [projectKey('c:/shows/northline.la')]: { id: 9, name: 'Tide Alt' } } });
    const two = withPick(one, 'a', 'C:/Shows/Other.la', { id: 1, name: 'X' });
    expect(Object.keys(two.a)).toHaveLength(2);
    expect(withPick(two, 'a', 'C:/Shows/Northline.la', null)).toEqual({ a: { [projectKey('C:/Shows/Other.la')]: { id: 1, name: 'X' } } });
    expect(withPick(one, 'a', 'C:/Shows/Northline.la', null)).toEqual({});
    expect(one.a).toBeTruthy();   // never changed in place
  });
  it('are found for the file, or for the show file a LIGHTACT BRIDGE export was made from', () => {
    const p = { id: 9, name: 'Tide Alt' }, copy = 'C:/Shows/Northline__curves_20260920T033434372Z_77d7a37b.la';
    const picks = withPick(undefined, 'a', 'C:/Shows/Northline.la', p).a;
    expect(pickFor(picks, 'c:\\shows\\Northline.la')).toEqual({ pick: p });
    expect(pickFor(picks, copy)).toEqual({ inherited: p });
    expect(pickFor(picks, 'C:/Shows/Other.la')).toEqual({});
    expect(pickFor(picks, 'D:/Elsewhere/Northline.la')).toEqual({});
    expect(pickFor(picks, '')).toEqual({});
    expect(pickFor(undefined, copy)).toEqual({});
    // "by name" in the copy forgets the pick that came along too, or it would be back at once
    const both = withPick(withPick({ a: picks }, 'a', copy, { id: 3, name: 'Low Tide' }), 'a', 'C:/Shows/Other.la', p);
    expect(withPick({ a: picks }, 'a', copy, null)).toEqual({});
    expect(withPick(both, 'a', copy, null)).toEqual({ a: { [projectKey('C:/Shows/Other.la')]: p } });
  });
});

describe('isThisComputer', () => {
  it('a loopback name or one of this computer\'s own addresses', () => {
    for (const h of ['127.0.0.1', '127.0.1.1', 'localhost', ' LOCALHOST ', '::1', '10.0.0.4']) expect(isThisComputer(h, ['10.0.0.4'])).toBe(true);
    for (const h of ['', '10.0.1.50', '127.0.0.1.example', '10.0.0.255', '0.0.0.0']) expect(isThisComputer(h, ['10.0.0.4'])).toBe(false);
  });
});

describe('apiStatus', () => {
  const link = { state: 'connected' as const, reason: '', detail: '', stalled: false, project: { path: 'C:/Shows/Northline.la', name: 'Northline' }, timelines: [tl(2, 'Glass Harbor')] };
  const m = (...hows: string[]) => hows.map((h, i) => ({ songId: `s${i}`, how: h, timeline: null, candidates: [] })) as never;
  it('connected: the project and how many songs have a timeline', () => {
    expect(apiStatus(link, true, m('name', 'pick', 'binding', 'several', 'confirm', 'none'))).toEqual({ tone: 'ok', text: 'connected · Northline · 3 of 6 songs have a timeline · 1 to confirm · 1 with several · 1 with none' });
    expect(apiStatus(link, true, m('name')).text).toBe('connected · Northline · 1 of 1 song has a timeline');
    expect(apiStatus(link, true, m()).text).toBe('connected · Northline · no songs in the set list');
  });
  it('connected with no project, or while LightAct is busy', () => {
    expect(apiStatus({ ...link, project: null }, true, m('none')).text).toBe('connected · no project open in LightAct');
    expect(apiStatus({ ...link, project: { path: '', name: '' } }, true, m('name')).text).toBe('connected · a project not saved yet · 1 of 1 song has a timeline');
    expect(apiStatus({ ...link, project: { path: '', name: '' } }, true, m('confirm')).text).toBe('connected · a project not saved yet · 0 of 1 song has a timeline · 1 to confirm · save the LightAct project to choose timelines');
    expect(apiStatus({ ...link, stalled: true }, true, m('name'))).toMatchObject({ tone: 'wait', text: expect.stringContaining('not answering right now') });
  });
  it('a project LightAct is still opening has no timelines yet: no song is said to be without one', () => {
    expect(apiStatus({ ...link, timelines: [] }, true, m('none', 'none'))).toEqual({ tone: 'wait', text: 'connected · Northline · no timelines in it yet' });
  });
  it('a host that is another computer: why it cannot', () => {
    const s = apiStatus({ ...link, state: 'off' }, false, m('name'));
    expect(s.tone).toBe('off');
    expect(s.text).toContain('only on its own computer');
  });
  it('not connected: every reason has its words, and the closed one says where the switch is', () => {
    const words = (reason: string, detail = '') => apiStatus({ ...link, state: 'down', reason, detail, project: null }, true, m('name')).text;
    expect(words('closed')).toContain('Edit › Preferences › Enable REST & WebUI');
    expect(words('not-api')).toContain('4.18');
    expect(words('missing', 'section.list')).toContain('section.list');
    expect(words('refused', 'Unsupported apiVersion')).toContain('Unsupported apiVersion');
    const all = ['closed', 'not-api', 'no-answer', 'lost', 'bad-answer', 'missing', 'refused'].map((r) => words(r));
    expect(new Set(all).size).toBe(all.length);
    for (const t of all) expect(t).toMatch(/^not connected · /);
  });
});
