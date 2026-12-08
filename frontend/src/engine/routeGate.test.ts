/**
 * BEAT GATES [0.42.0] — the GATE as data: validation (the copy boundary), what a source can open, the gates the ON·
 * sources and MIDI NOTE routes play without one of their own, the editor's draft, the compiled gate and its words.
 */
import { describe, expect, it } from 'vitest';
import {
  compileGate, gateClockOf, gateLabel, gatePreview, gateSourceProblem, gateSpanText, implicitGate, isEventLikeSource, isLivePulseSource,
  isMidiNoteAddr, isValidatedGate, newGateDraft, ON_SOURCES, onKindOf, opensWords, parseMidiNoteAddr, setPluginLaneKind, sourceFamily,
  validateRouteGate, type GateTrigger, type RouteGate,
} from './routeGate';
import { routeSources, sourceSlug, type Mapping } from './routing';

const gate = (over: Record<string, unknown> = {}) => ({ version: 1, enabled: true, length: { n: 1, unit: 'beat' }, repeat: null, send: 'edges', ...over });
const valid = (over: Record<string, unknown> = {}): RouteGate => { const r = validateRouteGate(gate(over)); if (!r.ok) throw new Error(r.error); return r.gate; };
const row = (curve: string, over: Partial<Mapping> = {}): Pick<Mapping, 'gate' | 'curve' | 'src' | 'kind' | 'addr'> => ({ curve, src: curve === 'energy' ? 'AN·ENERGY' : curve, kind: 'OSC', addr: '/g/x', ...over });
const NOTE = { kind: 'MIDI' as const, addr: 'MIDI NOTE 36 · ch 10' };
const err = (v: unknown) => { const r = validateRouteGate(v); return r.ok ? '' : r.error; };

describe('validateRouteGate — every message for its input', () => {
  it('refuses what is not a GATE, with the exact words', () => {
    expect(err(null)).toBe('GATE needs an object');
    expect(err([gate()])).toBe('GATE needs an object');
    expect(err('gate')).toBe('GATE needs an object');
    expect(err(gate({ version: 2 }))).toBe('Unsupported GATE version');
    expect(err(gate({ enabled: 'yes' }))).toBe('GATE ENABLED is true or false');
    expect(err(gate({ length: 'long' }))).toBe('GATE LENGTH is a number of beats or bars, or "drawn"');
    expect(err(gate({ length: { n: 1, unit: 'second' } }))).toBe('GATE LENGTH is a number of beats or bars, or "drawn"');
    expect(err(gate({ length: { n: 1 / 32, unit: 'beat' } }))).toBe('GATE LENGTH runs from 1/16 beat to 64 bars, in steps of 1/16 beat');
    expect(err(gate({ length: { n: 65, unit: 'bar' } }))).toBe('GATE LENGTH runs from 1/16 beat to 64 bars, in steps of 1/16 beat');
    expect(err(gate({ length: { n: 0.1, unit: 'beat' } }))).toBe('GATE LENGTH runs from 1/16 beat to 64 bars, in steps of 1/16 beat');
    expect(err(gate({ repeat: { every: 2 } }))).toBe('GATE REPEAT is {every:{n, unit}, offsetBeats} or null');
    expect(err(gate({ repeat: { every: { n: 1, unit: 'beat' } } }))).toBe('GATE REPEAT is {every:{n, unit}, offsetBeats} or null');
    expect(err(gate({ repeat: { every: { n: 1 / 8, unit: 'beat' }, offsetBeats: 0 } }))).toBe('GATE REPEAT EVERY is ¼ beat to 64 beats in quarter beats, or 1 to 64 whole bars');
    expect(err(gate({ repeat: { every: { n: 1.5, unit: 'bar' }, offsetBeats: 0 } }))).toBe('GATE REPEAT EVERY is ¼ beat to 64 beats in quarter beats, or 1 to 64 whole bars');
    expect(err(gate({ repeat: { every: { n: 65, unit: 'beat' }, offsetBeats: 0 } }))).toBe('GATE REPEAT EVERY is ¼ beat to 64 beats in quarter beats, or 1 to 64 whole bars');
    for (const offsetBeats of [-0.25, 2, 0.1, Infinity, NaN]) expect(err(gate({ repeat: { every: { n: 2, unit: 'beat' }, offsetBeats } })), String(offsetBeats)).toBe('GATE STARTING ON is a beat inside the REPEAT, in quarter beats');
    expect(err(gate({ send: 'burst' }))).toBe('GATE SEND is stream or edges');
  });

  it('takes the limits: 1/16 beat to 64 bars, ¼ to 64 beats or 1 to 64 bars, an offset inside the REPEAT', () => {
    for (const length of [{ n: 1 / 16, unit: 'beat' }, { n: 256, unit: 'beat' }, { n: 64, unit: 'bar' }, { n: 0.5, unit: 'bar' }, 'drawn']) expect(err(gate({ length })), JSON.stringify(length)).toBe('');
    expect(err(gate({ repeat: { every: { n: 0.25, unit: 'beat' }, offsetBeats: 0 } }))).toBe('');
    expect(err(gate({ repeat: { every: { n: 64, unit: 'bar' }, offsetBeats: 255.75 } }))).toBe('');
    expect(err(gate({ repeat: { every: { n: 4, unit: 'beat' }, offsetBeats: 3.75 } }))).toBe('');
    expect(err(gate({ send: 'stream' }))).toBe('');
  });

  it('is the copy boundary: a new frozen object, unknown keys dropped, the input free to change afterwards', () => {
    const input = { ...gate({ repeat: { every: { n: 2, unit: 'beat' }, offsetBeats: 1 } }), colour: 'red' } as Record<string, unknown>;
    const r = validateRouteGate(input);
    if (!r.ok) throw new Error(r.error);
    expect(r.gate).not.toBe(input);
    expect(r.gate).not.toHaveProperty('colour');
    expect(Object.isFrozen(r.gate) && Object.isFrozen(r.gate.length) && Object.isFrozen(r.gate.repeat) && Object.isFrozen(r.gate.repeat!.every)).toBe(true);
    expect(() => { (r.gate as { enabled: boolean }).enabled = false; }).toThrow(TypeError);   // strict mode (ES modules)
    (input.repeat as { offsetBeats: number }).offsetBeats = 0;
    input.send = 'stream';
    expect(r.gate.repeat!.offsetBeats).toBe(1);
    expect(r.gate.send).toBe('edges');
    expect(isValidatedGate(r.gate)).toBe(true);
    expect(isValidatedGate(JSON.parse(JSON.stringify(r.gate)))).toBe(false);
  });

  it('rounds to a millionth before it judges a step', () => {
    expect(err(gate({ length: { n: 0.1250000001, unit: 'beat' } }))).toBe('');
    expect(valid({ length: { n: 0.1250000001, unit: 'beat' } }).length).toEqual({ n: 0.125, unit: 'beat' });
  });
});

describe('what opens a GATE', () => {
  it('names the source families — the ON· sources, hits, notes, live pulses, levels', () => {
    expect(sourceFamily('on:beat')).toBe('on');
    expect(sourceFamily('on:nothing')).toBe('level');
    for (const c of ['kick', 'lyric:word', 'deck:f:hit', 'deck:2:hit']) expect(sourceFamily(c), c).toBe('hits');
    expect(sourceFamily('sn:0')).toBe('notes');
    for (const c of ['ess:onset', 'ess:beat', 'rt:onset']) expect(sourceFamily(c), c).toBe('pulse');
    // [0.45.0] a deck's ESSENTIA beats and onsets are lists: events on the deck clock, not live pulses
    for (const c of ['deckess:f:onset', 'deckess:3:beat']) expect(sourceFamily(c), c).toBe('hits');
    for (const c of ['energy', 'rt:energy', 'deck:2:low', 'deckess:f:rms', 'phase:bar', 'kf:kt1', 'an:b1', 'ext:audioslice.kick']) expect(sourceFamily(c), c).toBe('level');
  });

  it('reads a plugin lane\'s kind through the injected lookup — a hit or pulse lane is a live pulse', () => {
    setPluginLaneKind((k) => (k === 'ext:p.kick' ? 'hit' : k === 'ext:p.beat' ? 'pulse' : 'level'));
    try {
      expect(sourceFamily('ext:p.kick')).toBe('pulse');
      expect(isLivePulseSource('ext:p.beat')).toBe(true);
      expect(sourceFamily('ext:p.level')).toBe('level');
      expect(compileGate({ ...row('ext:p.kick'), ...NOTE })!.trigger).toEqual({ kind: 'rise', what: 'hit' });
    } finally { setPluginLaneKind(null); }
    expect(sourceFamily('ext:p.kick')).toBe('level');
  });

  it('event-like sources start on EDGES', () => {
    for (const c of ['on:bar', 'kick', 'deck:1:hit', 'ess:onset', 'rt:onset']) expect(isEventLikeSource(c), c).toBe(true);
    for (const c of ['energy', 'sn:0', 'phase:beat']) expect(isEventLikeSource(c), c).toBe(false);
  });

  it('a DECK· source follows its deck; everything else the song', () => {
    expect(gateClockOf('deck:2:low')).toEqual({ kind: 'deck', sel: 2 });
    expect(gateClockOf('deckess:f:onset')).toEqual({ kind: 'deck', sel: 'f' });
    expect(gateClockOf('ess:onset')).toEqual({ kind: 'song' });
    expect(gateClockOf('rt:energy')).toEqual({ kind: 'song' });
  });

  it('the source problems, exactly', () => {
    expect(gateSourceProblem(valid(), row('energy'))).toBe('Nothing opens this GATE: AN·ENERGY has no beats or hits of its own — switch REPEAT on to open it every N beats or bars.');
    expect(gateSourceProblem(valid({ repeat: { every: { n: 1, unit: 'beat' }, offsetBeats: 0 } }), row('energy'))).toBe('');
    expect(gateSourceProblem(valid({ repeat: { every: { n: 1, unit: 'beat' }, offsetBeats: 0 } }), row('on:section'))).toBe('ON·SECTION opens at each section start and takes no REPEAT — ON·BEAT or ON·BAR with a REPEAT opens on the grid.');
    expect(gateSourceProblem(valid({ length: 'drawn' }), row('kick'))).toBe('AS DRAWN is each SIGNAL NOTE\'s own length — for a NOTE· lane with REPEAT off.');
    expect(gateSourceProblem(valid({ length: 'drawn', repeat: { every: { n: 1, unit: 'beat' }, offsetBeats: 0 } }), row('sn:0'))).toBe('AS DRAWN is each SIGNAL NOTE\'s own length — for a NOTE· lane with REPEAT off.');
    expect(gateSourceProblem(valid({ length: 'drawn' }), row('sn:0'))).toBe('');
    expect(compileGate({ ...row('energy'), ...NOTE })!.problem).toBe('A MIDI NOTE route plays one note per GATE opening — AN·ENERGY has no beats or hits of its own: set a GATE with a REPEAT.');
  });
});

describe('the gates a route plays without one of its own', () => {
  it('only the ON· sources and MIDI NOTE routes have one — every 0.41 route stays ungated', () => {
    expect(implicitGate(row('on:beat'))).toMatchObject({ enabled: true, length: { n: 0.25, unit: 'beat' }, repeat: null, send: 'edges' });
    for (const c of ['on:bar', 'on:phrase', 'on:section']) expect(implicitGate(row(c)), c).toMatchObject({ length: { n: 1, unit: 'beat' }, send: 'edges' });
    for (const c of ['kick', 'lyric:word', 'deck:2:hit', 'sn:0', 'energy', 'ess:onset']) expect(implicitGate(row(c)), c).toBeNull();
    expect(implicitGate(row('kick', { kind: 'DMX', addr: 'Art-Net U1 · Ch 1' }))).toBeNull();
    expect(implicitGate({ ...row('kick'), ...NOTE })!.length).toEqual({ n: 0.25, unit: 'beat' });
    expect(implicitGate({ ...row('ess:beat'), ...NOTE })!.length).toEqual({ n: 0.25, unit: 'beat' });
    expect(implicitGate({ ...row('sn:0'), ...NOTE })!.length).toBe('drawn');
    expect(compileGate({ ...row('energy'), ...NOTE })!.trigger).toBeNull();
    expect(compileGate(row('energy'))).toBeNull();
  });

  it('the editor\'s draft per family', () => {
    const own = valid({ length: { n: 2, unit: 'bar' } });
    expect(newGateDraft({ ...row('energy'), gate: own })).toBe(own);
    expect(newGateDraft(row('on:bar'))).toMatchObject({ length: { n: 1, unit: 'beat' }, repeat: null, send: 'edges' });
    expect(newGateDraft(row('kick'))).toMatchObject({ length: { n: 1, unit: 'beat' }, repeat: null, send: 'edges' });
    expect(newGateDraft({ ...row('kick'), ...NOTE })).toMatchObject({ length: { n: 0.25, unit: 'beat' } });
    expect(newGateDraft(row('ess:onset'))).toMatchObject({ length: { n: 1, unit: 'beat' }, send: 'edges' });
    expect(newGateDraft(row('sn:2'))).toMatchObject({ length: 'drawn', repeat: null, send: 'edges' });
    expect(newGateDraft(row('energy'))).toMatchObject({ length: { n: 0.5, unit: 'beat' }, repeat: { every: { n: 1, unit: 'beat' }, offsetBeats: 0 }, send: 'stream' });
    expect(newGateDraft({ ...row('energy'), ...NOTE }).repeat).toEqual({ every: { n: 1, unit: 'beat' }, offsetBeats: 0 });
    for (const c of ['on:beat', 'kick', 'sn:0', 'energy']) expect(validateRouteGate(newGateDraft(row(c))).ok, c).toBe(true);
  });
});

describe('compileGate', () => {
  it('cuts a LENGTH that reaches the next opening to the REPEAT', () => {
    const c = compileGate({ ...row('energy'), gate: valid({ length: { n: 3, unit: 'beat' }, repeat: { every: { n: 2, unit: 'beat' }, offsetBeats: 1 } }) })!;
    expect(c).toMatchObject({ lenBeats: 2, clamped: true, carry: 'live', carries: 'edges', implicit: false });
    expect(c.trigger).toEqual({ kind: 'repeat', unit: 'beat', every: 2, offsetBeats: 1, periodBeats: 2 });
    expect(compileGate({ ...row('on:beat'), gate: valid({ length: { n: 1, unit: 'beat' } }) })).toMatchObject({ lenBeats: 1, clamped: false });
    expect(compileGate({ ...row('on:beat'), gate: valid({ length: { n: 2, unit: 'beat' } }) })).toMatchObject({ lenBeats: 1, clamped: true });
    expect(compileGate({ ...row('on:phrase'), gate: valid({ length: { n: 64, unit: 'bar' } }) })).toMatchObject({ lenBeats: 32, clamped: true });
  });

  it('what an opening carries, and how it leaves: NOTES on a MIDI NOTE route, a LEVEL on DMX, else the SEND', () => {
    expect(compileGate({ ...row('kick'), ...NOTE })).toMatchObject({ carries: 'notes', carry: 'event', implicit: true });
    expect(compileGate({ ...row('kick', { kind: 'DMX', addr: 'Art-Net U1 · Ch 1' }), gate: valid() })).toMatchObject({ carries: 'level' });
    expect(compileGate({ ...row('kick'), gate: valid({ send: 'stream' }) })).toMatchObject({ carries: 'stream', carry: 'event' });
    expect(compileGate({ ...row('on:bar') })).toMatchObject({ carry: 'one', carries: 'edges', trigger: { kind: 'bar' } });
    expect(compileGate({ ...row('deck:2:low'), gate: valid({ repeat: { every: { n: 1, unit: 'bar' }, offsetBeats: 0 } }) })!.clock).toEqual({ kind: 'deck', sel: 2 });
    expect(compileGate({ ...row('deckess:f:onset'), gate: valid() })).toMatchObject({ clock: { kind: 'deck', sel: 'f' }, trigger: { kind: 'events', list: 'deckEss', what: 'onset', sel: 'f' }, carry: 'event' });
    expect(compileGate({ ...row('sn:3'), gate: valid({ length: 'drawn' }) })).toMatchObject({ lenBeats: 'drawn', trigger: { kind: 'events', list: 'notes', lane: 3 } });
    expect(compileGate({ ...row('kick'), gate: valid({ length: 'drawn' }) })).toMatchObject({ lenBeats: 1 });   // saved anyway: read as 1 beat
  });

  it('ENABLED off plays the source\'s own gate, or none', () => {
    const off = valid({ enabled: false, length: { n: 2, unit: 'bar' } });
    expect(compileGate({ ...row('on:beat'), gate: off })).toMatchObject({ implicit: true, lenBeats: 0.25 });
    expect(compileGate({ ...row('energy'), gate: off })).toBeNull();
  });

  it('REPEAT replaces an ON· source\'s own line with a value of 1 — but never on ON·SECTION', () => {
    const rep = { repeat: { every: { n: 2, unit: 'beat' }, offsetBeats: 1 } };
    expect(compileGate({ ...row('on:beat'), gate: valid(rep) })).toMatchObject({ trigger: { kind: 'repeat', every: 2, offsetBeats: 1 }, carry: 'one' });
    expect(compileGate({ ...row('on:section'), gate: valid(rep) })).toMatchObject({ trigger: { kind: 'section' }, carry: 'one' });
  });
});

describe('the words', () => {
  const rep = (unit: 'beat' | 'bar', every: number, offsetBeats: number): GateTrigger => ({ kind: 'repeat', unit, every, offsetBeats, periodBeats: every * (unit === 'bar' ? 4 : 1) });
  it('opensWords — every form', () => {
    const cases: [GateTrigger | null, string][] = [
      [{ kind: 'beat' }, 'every beat'], [{ kind: 'bar' }, 'every bar'], [{ kind: 'phrase' }, 'every phrase (8 bars)'], [{ kind: 'section' }, 'each section start'],
      [{ kind: 'events', list: 'kick' }, 'each kick'], [{ kind: 'events', list: 'words' }, 'each sung word'], [{ kind: 'events', list: 'deckHits' }, 'each hit'], [{ kind: 'events', list: 'notes', lane: 0 }, 'each note'],
      [{ kind: 'rise', what: 'onset' }, 'each onset'], [{ kind: 'rise', what: 'beat' }, 'each beat pulse'],
      [rep('beat', 1, 0), 'every beat'], [rep('beat', 1, 0.5), 'every beat, on the and'],
      [rep('beat', 2, 0), 'every 2 beats — on the 1 and the 3'], [rep('beat', 2, 1), 'every 2 beats — on the 2 and the 4'],
      [rep('beat', 4, 0), 'every 4 beats — on the 1'], [rep('beat', 4, 3), 'every 4 beats — on the 4'],
      [rep('beat', 0.5, 0), 'every ½ beat (eighths)'], [rep('beat', 0.25, 0), 'every ¼ beat (sixteenths)'],
      [rep('beat', 3, 0), 'every 3 beats'], [rep('beat', 0.5, 0.25), 'every ½ beat, ¼ beat after the line'], [rep('beat', 1.5, 0), 'every 1½ beats'],
      [rep('bar', 1, 0), 'every bar — on the 1'], [rep('bar', 1, 1.5), 'every bar — on the 2½'],
      [rep('bar', 2, 0), 'every 2 bars — bars 1, 3, 5 …'], [rep('bar', 4, 0), 'every 4 bars — bars 1, 5, 9 …'], [rep('bar', 3, 0), 'every 3 bars from bar 1'],
      [rep('bar', 2, 1), 'every 2 bars — bars 1, 3, 5 …, 1 beat in'], [rep('bar', 8, 4), 'every 8 bars from bar 1, 4 beats in'],
      [null, 'nothing'],
    ];
    for (const [t, w] of cases) expect(opensWords(t, 'AN·ENERGY'), JSON.stringify(t)).toBe(w);
  });

  it('gateSpanText', () => {
    const cases: [Parameters<typeof gateSpanText>[0], string][] = [
      [{ n: 1 / 16, unit: 'beat' }, '1/16 beat'], [{ n: 0.125, unit: 'beat' }, '⅛ beat'], [{ n: 0.25, unit: 'beat' }, '¼ beat'], [{ n: 0.5, unit: 'beat' }, '½ beat'],
      [{ n: 0.75, unit: 'beat' }, '¾ beat'], [{ n: 1, unit: 'beat' }, '1 beat'], [{ n: 1.5, unit: 'beat' }, '1½ beats'], [{ n: 2, unit: 'beat' }, '2 beats'],
      [{ n: 1, unit: 'bar' }, '1 bar'], [{ n: 2, unit: 'bar' }, '2 bars'], ['drawn', 'as drawn'], [1.1875, '1 3/16 beats'],
      [{ n: 1.25, unit: 'bar' }, '1¼ bars'],
      // a typed bar length off the sixteenths of a bar says what it plays, in beats — never the whole bar it rounds to
      [{ n: 1.015625, unit: 'bar' }, '4 1/16 beats'], [{ n: 0.515625, unit: 'bar' }, '2 1/16 beats'],
    ];
    for (const [l, w] of cases) expect(gateSpanText(l), JSON.stringify(l)).toBe(w);
    expect(compileGate({ ...row('energy'), gate: valid({ length: { n: 1.015625, unit: 'bar' }, repeat: { every: { n: 2, unit: 'bar' }, offsetBeats: 0 } }) })!.label).toBe('every 2 bars — bars 1, 3, 5 … · 4 1/16 beats · EDGES');
  });

  it('gateLabel — opens · length · how it leaves, a deck\'s grid, a cut, never', () => {
    expect(compileGate(row('on:beat'))!.label).toBe('every beat · ¼ beat · EDGES');
    expect(compileGate({ ...row('energy'), gate: valid({ length: { n: 0.5, unit: 'beat' }, repeat: { every: { n: 2, unit: 'beat' }, offsetBeats: 1 } }) })!.label).toBe('every 2 beats — on the 2 and the 4 · ½ beat · EDGES');
    expect(compileGate({ ...row('kick'), gate: valid() })!.label).toBe('each kick · 1 beat · EDGES');
    expect(compileGate({ ...row('sn:0'), ...NOTE })!.label).toBe('each note · as drawn · NOTES');
    expect(compileGate({ ...row('deck:2:low'), gate: valid({ send: 'stream', repeat: { every: { n: 1, unit: 'beat' }, offsetBeats: 0 } }) })!.label).toBe('every beat · 1 beat · STREAM · DECK 2\'s grid');
    expect(compileGate({ ...row('deck:f:hit', { kind: 'DMX', addr: 'Art-Net U1 · Ch 2' }), gate: valid({ length: { n: 1, unit: 'bar' } }) })!.label).toBe('each hit · 1 bar · LEVEL · the followed deck\'s grid');
    expect(compileGate({ ...row('on:bar'), gate: valid({ length: { n: 2, unit: 'bar' } }) })!.label).toBe('every bar · 1 bar · EDGES (cut to the REPEAT)');
    const never = compileGate({ ...row('energy'), ...NOTE })!;
    expect(never.label).toBe(`never opens — ${never.problem}`);
    const { label: _l, ...base } = compileGate(row('on:beat'))!;
    expect(gateLabel(base, 'ON·BEAT', 'MIX')).toBe('every beat · ¼ beat · EDGES');
  });

  it('gatePreview — the windows of two bars of 4/4, and the captions of what has none', () => {
    expect(gatePreview(compileGate(row('on:beat'))!).windows).toEqual(Array.from({ length: 8 }, (_, k) => ({ from: k, to: k + 0.25 })));
    expect(gatePreview(compileGate(row('on:bar'))!).windows).toEqual([{ from: 0, to: 1 }, { from: 4, to: 5 }]);
    expect(gatePreview(compileGate(row('on:phrase'))!).windows).toEqual([{ from: 0, to: 1 }]);
    expect(gatePreview(compileGate(row('on:section'))!)).toEqual({ windows: [], caption: 'opens at each section start' });
    const and = compileGate({ ...row('energy'), gate: valid({ length: { n: 0.25, unit: 'beat' }, repeat: { every: { n: 2, unit: 'beat' }, offsetBeats: 1 } }) })!;
    expect(gatePreview(and)).toEqual({ windows: [1, 3, 5, 7].map((f) => ({ from: f, to: f + 0.25 })), caption: 'every 2 beats — on the 2 and the 4' });
    const bars = compileGate({ ...row('energy'), gate: valid({ length: { n: 2, unit: 'beat' }, repeat: { every: { n: 1, unit: 'bar' }, offsetBeats: 3 } }) })!;
    expect(gatePreview(bars).windows).toEqual([{ from: 3, to: 5 }, { from: 7, to: 8 }]);
    expect(gatePreview(compileGate({ ...row('kick'), gate: valid() })!)).toEqual({ windows: [], caption: 'opens on each kick' });
    expect(gatePreview(compileGate({ ...row('sn:0'), ...NOTE })!)).toEqual({ windows: [], caption: 'each note for its own length' });
  });
});

describe('the ON· sources in ROUTING', () => {
  it('slug on_<kind>, listed after PHASE·BAR in their own group, no name another source has', () => {
    expect(sourceSlug('on:bar', 'ON·BAR')).toBe('on_bar');
    expect(onKindOf('on:phrase')).toBe('phrase');
    const list = routeSources();
    const at = list.findIndex((s) => s.v === 'phase:bar');
    expect(list.slice(at + 1, at + 5).map((s) => [s.v, s.name, s.group])).toEqual(ON_SOURCES.map((s) => [s.v, s.name, 'song triggers']));
    const others = list.filter((s) => !s.v.startsWith('on:')).map((s) => s.name);
    for (const s of ON_SOURCES) expect(others).not.toContain(s.name);
  });
});

describe('MIDI NOTE addresses (X4)', () => {
  it('any address with the word NOTE is one; the parse is strict', () => {
    expect(isMidiNoteAddr('MIDI NOTE 300 · ch 10')).toBe(true);
    expect(isMidiNoteAddr('MIDI CC 74 · ch 1')).toBe(false);
    expect(isMidiNoteAddr('/strukture/TD/notes')).toBe(false);
    expect(parseMidiNoteAddr('MIDI NOTE 300 · ch 10')).toBeNull();
    expect(compileGate({ ...row('kick'), kind: 'MIDI', addr: 'MIDI NOTE 300 · ch 10' })!.carries).toBe('notes');
  });

  it('a channel of three digits is that channel, never channel 1: ch 100 does not parse, ch 016 is 16', () => {
    expect(parseMidiNoteAddr('MIDI NOTE 36 · ch 100')).toBeNull();
    expect(parseMidiNoteAddr('MIDI NOTE 36 · ch 017')).toBeNull();
    expect(parseMidiNoteAddr('MIDI NOTE 36 · ch 016')).toEqual({ note: 36, ch: 15 });
    expect(parseMidiNoteAddr('MIDI NOTE 36 · ch 10')).toEqual({ note: 36, ch: 9 });
  });
});
