/**
 * CUE LANES, the show's own cue types and CUE OUT [0.59.0]: a lane a type with its key, a cue dropped on a lane, moved
 * and given a length in one undo step, types added and removed, and one OSC message a destination when a cue is called GO.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addCueType, beginCueEdit, cueLanes, dropCueOnLane, endCueEdit, laneForKey, moveCueTo, orphanTypes, removeCueType, setCueLength } from './cueLanes';
import { allDepts, cueTypeId, customCueTypes, deptColorOf, deptNameOf, normalizeCueTypes, setCustomCueTypes, CUE_TYPE_COLOURS, CUE_TYPE_MAX } from './cueTypes';
import { cueColor, deptName } from './cues';
import { CUE_OUT_ADDRESS, cueOutAddress, cueOutPackets, setCueOutSender, startCueOut } from './cueOut';
import { cueCallerTick, resetCueCallerForTest } from './cueCaller';
import { E, type Cue } from './state';
import type { Analysis } from './analysis';
import { discardLastUndo, pushUndo, undo, undoDepth } from './notes';
import { defaultSettings, useSettings } from '@/settings/settings';
import type { OutPacket } from './transportOut';

const A = { dur: 100, beatDur: 0.5 } as Analysis;
const cue = (id: string, t: number, dept = 'lighting', name = id): Cue => ({ id, t, name, dept, notes: '' });

beforeEach(() => {
  while (undoDepth()) discardLastUndo();
  useSettings.setState({ set: defaultSettings() });
  setCustomCueTypes([]);
  E.songId = 'song-1';
  E.A = A;
  E.cues = [cue('a', 10), cue('b', 20, 'pyro'), cue('c', 40, 'video')];
});
afterEach(() => { E.cues = []; E.A = null; E.songId = null; setCustomCueTypes([]); setCueOutSender(null); resetCueCallerForTest(); });

describe('the lanes', () => {
  it('the eight departments in order, keys 1–8 — CAMERA [0.61.5] after GENERAL, so the first seven keep their keys', () => {
    expect(cueLanes().map((l) => `${l.key}:${l.name}`)).toEqual(['1:VIDEO', '2:LIGHTING', '3:AUDIO', '4:PYRO', '5:LASER', '6:STAGE', '7:GENERAL', '8:CAMERA']);
    expect(laneForKey('4')?.id).toBe('pyro');
    expect(laneForKey('8')).toMatchObject({ id: 'camera', custom: false });
    expect(laneForKey('9')).toBeUndefined();
  });

  it('the show\'s own types come after them: 9, 0 — a tenth lane has no key', () => {
    for (const n of ['CO2', 'Bump 1', 'Follow Spot']) expect(typeof addCueType(n)).toBe('object');
    const lanes = cueLanes();
    expect(lanes.slice(8).map((l) => `${l.key}:${l.name}:${l.custom}`)).toEqual(['9:CO2:true', '0:BUMP 1:true', ':FOLLOW SPOT:true']);
    expect(laneForKey('0')?.name).toBe('BUMP 1');
    // saved with the show
    expect(useSettings.getState().set.cueTypes.map((t) => t.name)).toEqual(['CO2', 'Bump 1', 'Follow Spot']);
  });

  it('CAMERA is a department of its own [0.61.5]: its name, its colour — not VIDEO\'s, not PYRO\'s — and a cue dropped on its lane', () => {
    expect(deptNameOf('camera')).toBe('CAMERA');
    expect(deptColorOf('camera')).toBe('#ff6ad5');
    expect(new Set(allDepts().map((d) => d[2])).size).toBe(8);
    expect(CUE_TYPE_COLOURS).not.toContain(deptColorOf('camera'));
    expect(dropCueOnLane('camera', 12)).toMatchObject({ t: 12, dept: 'camera' });
  });

  it('a key drops a cue of its lane\'s type at that moment, one undo step', () => {
    const c = dropCueOnLane('pyro', 33.3)!;
    expect(c).toMatchObject({ t: 33.3, dept: 'pyro', name: 'Cue 4' });
    expect(E.cues).toHaveLength(4);
    expect(undoDepth()).toBe(1);
  });

  it('no song: nothing is dropped', () => {
    E.A = null;
    expect(dropCueOnLane('pyro', 3)).toBeNull();
    expect(E.cues).toHaveLength(3);
  });
});

describe('moving a cue and giving it a length', () => {
  it('a drag is one undo step, kept inside the song, and the cues are in order after it', () => {
    expect(beginCueEdit('a')).toBe(true);
    moveCueTo('a', 30);
    moveCueTo('a', 250);
    expect(E.cues.find((c) => c.id === 'a')!.t).toBe(100);
    moveCueTo('a', 25);
    endCueEdit();
    expect(undoDepth()).toBe(1);
    expect(E.cues.find((c) => c.id === 'a')!.t).toBe(25);
  });

  it('a length makes the cue a block; under a twentieth of a second it is a moment again; it never runs past the song', () => {
    beginCueEdit('c');
    setCueLength('c', 8);
    expect(E.cues.find((c) => c.id === 'c')!.dur).toBe(8);
    setCueLength('c', 500);
    expect(E.cues.find((c) => c.id === 'c')!.dur).toBe(60);
    setCueLength('c', 0.01);
    expect(E.cues.find((c) => c.id === 'c')!.dur).toBeUndefined();
    endCueEdit();
    expect(undoDepth()).toBe(1);
  });

  it('a block moved to the end is cut to what is left of the song', () => {
    E.cues[0].dur = 20;
    beginCueEdit('a');
    moveCueTo('a', 95);
    expect(E.cues.find((c) => c.id === 'a')).toMatchObject({ t: 95, dur: 5 });
    endCueEdit();
  });
});

describe('a held cue drag [0.64.0]', () => {
  const a = () => E.cues.find((c) => c.id === 'a')!;

  it('a block dragged past the end and back in the same drag has its own length again', () => {
    E.cues[0].dur = 20;
    beginCueEdit('a');
    moveCueTo('a', 95);
    expect(a()).toMatchObject({ t: 95, dur: 5 });
    moveCueTo('a', 60);
    expect(a()).toMatchObject({ t: 60, dur: 20 });
    moveCueTo('a', 100);
    expect(a().dur).toBeUndefined();
    moveCueTo('a', 30);
    endCueEdit();
    expect(a()).toMatchObject({ t: 30, dur: 20 });
    expect(undoDepth()).toBe(1);
  });

  it('Ctrl+Z under the held pointer ends the drag: the cue stays where the undo put it', () => {
    beginCueEdit('a');
    moveCueTo('a', 40);
    expect(undo()).toBe(true);
    expect(a().t).toBe(10);
    moveCueTo('a', 45);
    setCueLength('a', 8);
    expect(a()).toMatchObject({ t: 10 });
    expect(a().dur).toBeUndefined();
    endCueEdit();
    expect(a().t).toBe(10);
    expect(undoDepth()).toBe(0);
    beginCueEdit('a');                                          // the next drag is one of its own
    moveCueTo('a', 45);
    endCueEdit();
    expect(a().t).toBe(45);
    expect(undoDepth()).toBe(1);
  });

  it('another step taken under the hand (a MIDI pad note) leaves the drag going', () => {
    beginCueEdit('a');
    moveCueTo('a', 40);
    pushUndo({ label: 'pad note' });
    moveCueTo('a', 45);
    endCueEdit();
    expect(a().t).toBe(45);
    expect(undoDepth()).toBe(2);
  });
});

describe('the show\'s own cue types', () => {
  it('a type has a name, a colour and an id of its own; its cues read by them', () => {
    const t = addCueType('  CO2  ', '#4DD0E1');
    expect(t).toEqual({ id: 'x-co2', name: 'CO2', color: '#4dd0e1' });
    expect(deptName('x-co2')).toBe('CO2');
    expect(cueColor('x-co2')).toBe('#4dd0e1');
    expect(allDepts()).toHaveLength(9);
  });

  it('refuses no name, a name there already is, and more than the show takes', () => {
    expect(addCueType('   ')).toBe('Give the cue type a name.');
    expect(addCueType('lighting')).toBe('LIGHTING is a cue type already.');
    expect(addCueType('Camera')).toBe('CAMERA is a cue type already.');
    addCueType('CO2');
    expect(addCueType('co2')).toBe('CO2 is a cue type already.');
    for (let i = 1; i < CUE_TYPE_MAX; i++) expect(typeof addCueType(`Bump ${i}`)).toBe('object');
    expect(addCueType('One more')).toBe(`A show takes ${CUE_TYPE_MAX} cue types of its own.`);
  });

  it('ids stay unique when two names make the same one', () => {
    expect(cueTypeId('Bump 1', [])).toBe('x-bump-1');
    expect(cueTypeId('bump-1', ['x-bump-1'])).toBe('x-bump-1-2');
    expect(cueTypeId('***', [])).toBe('x-type');
  });

  it('a removed type leaves its cues on a lane of their own, in GENERAL\'s colour, until they are given another', () => {
    const t = addCueType('CO2') as { id: string };
    dropCueOnLane(t.id, 50);
    removeCueType(t.id);
    expect(customCueTypes()).toEqual([]);
    expect(useSettings.getState().set.cueTypes).toEqual([]);
    expect(orphanTypes()).toEqual(['x-co2']);
    expect(deptNameOf('x-co2')).toBe('X-CO2');
    expect(deptColorOf('x-co2')).toBe(deptColorOf('general'));
  });

  it('a stored list is made safe: no built-in\'s id, no duplicate, a colour as #rrggbb', () => {
    expect(normalizeCueTypes([{ id: 'pyro', name: 'P', color: '#ffffff' }, { id: 'camera', name: 'C', color: '#ffffff' }, { id: 'x-a', name: 'A', color: 'red' }, { id: 'x-b', name: 'B', color: '#ABCDEF' }, { id: 'x-b', name: 'B2', color: '#000000' }, null, 3]))
      .toEqual([{ id: 'x-b', name: 'B', color: '#abcdef' }]);
    expect(normalizeCueTypes(undefined)).toEqual([]);
  });
});

describe('CUE OUT', () => {
  const dests = [{ on: true, name: 'TD', host: '127.0.0.1', port: '9000' }, { on: false, name: 'Off', host: '10.0.0.2', port: '9000' }, { on: true, name: 'Desk', host: '10.0.0.5', port: '8000' }, { on: true, name: 'Bad', host: '', port: '9000' }];

  it('the address: {dept} is the cue\'s type, {n} its number in the song; an unusable template falls back to the default', () => {
    expect(cueOutAddress(CUE_OUT_ADDRESS, { dept: 'lighting' }, 4)).toBe('/strukture/cue/lighting');
    expect(cueOutAddress('/desk/{dept}/go/{n}', { dept: 'x-co2' }, 12)).toBe('/desk/x-co2/go/12');
    expect(cueOutAddress('no slash', { dept: 'pyro' }, 1)).toBe('/strukture/cue/pyro');
    expect(cueOutAddress('', { dept: 'pyro' }, 1)).toBe('/strukture/cue/pyro');
    expect(cueOutAddress('/a b', { dept: 'pyro' }, 1)).toBe('/strukture/cue/pyro');
  });

  it('off: nothing; on: one message a destination that is on and complete — the number as an int, then the name', () => {
    const S = { cueOutOn: false, cueOutAddr: CUE_OUT_ADDRESS, dests };
    expect(cueOutPackets({ dept: 'lighting', name: 'Wash' }, 4, S)).toEqual([]);
    expect(cueOutPackets({ dept: 'lighting', name: 'Wash' }, 4, { ...S, cueOutOn: true })).toEqual([
      { host: '127.0.0.1', port: 9000, address: '/strukture/cue/lighting', args: [{ i: 4 }, 'Wash'] },
      { host: '10.0.0.5', port: 8000, address: '/strukture/cue/lighting', args: [{ i: 4 }, 'Wash'] },
    ]);
  });

  it('goes out when CUE CALLER calls the cue GO — the playhead ran into it — and never for a seek past it', () => {
    const sent: OutPacket[] = [];
    setCueOutSender((p) => sent.push(...p));
    useSettings.setState({ set: { ...defaultSettings(), cueOutOn: true, dests: [dests[0]] } });
    resetCueCallerForTest();
    const stop = startCueOut();
    const run = (id: number, start: number) => ({ id, start });
    cueCallerTick(9.95, true, run(1, 0), 1000);
    cueCallerTick(10.0, true, run(1, 0), 1050);
    expect(sent.map((p) => `${p.address} ${JSON.stringify(p.args)}`)).toEqual(['/strukture/cue/lighting [{"i":1},"a"]']);
    // a seek from 12 to 45: the cues between are jumped, nothing is sent for them
    cueCallerTick(45, true, run(2, 45), 1100);
    cueCallerTick(45.1, true, run(2, 45), 1150);
    expect(sent).toHaveLength(1);
    stop();
    // stopped: a later GO sends nothing
    cueCallerTick(19.95, true, run(3, 15), 2000);
    cueCallerTick(20.0, true, run(3, 15), 2050);
    expect(sent).toHaveLength(1);
  });
});
