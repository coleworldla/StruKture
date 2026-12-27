import { beforeEach, describe, expect, it } from 'vitest';
import type { Analysis } from './analysis';
import { E, setActiveSong, songDataFor } from './state';
import { undo } from './notes';
import { createStageLanes, keyStageLook, stageLaneOf, stageLanes } from './stageDesignLanes';

beforeEach(() => {
  const d = songDataFor('s');
  d.analysis = { dur: 20, beatDur: 0.5, bpm: 120, beats: [0], downbeats: [0], sections: [], totalBeats: 40 } as unknown as Analysis;
  d.kfTracks = []; d.kfGroups = []; d.paramGroups = [];
  setActiveSong('s');
});
const names = () => E.kfTracks.map((t) => t.name);

describe('STAGE DESIGN lanes', () => {
  it('are known by their name', () => {
    for (const [name, group, what] of [['Heads › Colour', 'heads', 'colour'], ['Heads › Color G', 'heads', 'colour'], [' Front  wash > LEVEL ', 'front wash', 'level'], ['A › B › Look', 'a › b', 'look']]) expect(stageLaneOf(name), name).toEqual({ group, what });
    for (const name of ['Heads', 'Heads › Brightness', '› Level', 'Level', '']) expect(stageLaneOf(name), name).toBeNull();
  });

  it('are made empty in a KEYFRAMES group of their own, once, in one undo step', () => {
    expect(createStageLanes(['Heads', 'Wash'], ['Colour', 'Level'])).toEqual(['Heads › Colour', 'Heads › Level', 'Wash › Colour', 'Wash › Level']);
    expect(names()).toEqual(['Heads › Colour R', 'Heads › Colour G', 'Heads › Colour B', 'Heads › Colour A', 'Heads › Level', 'Wash › Colour R', 'Wash › Colour G', 'Wash › Colour B', 'Wash › Colour A', 'Wash › Level']);
    expect(E.kfTracks.every((t) => t.keys.length === 0 && t.group === E.kfGroups[0].id && !t.addr)).toBe(true);
    expect(E.kfGroups.map((g) => g.name)).toEqual(['STAGE DESIGN']);
    expect(E.paramGroups.map((g) => [g.label, g.kind, g.colorStrip])).toEqual([['Heads › Colour', 'color', true], ['Wash › Colour', 'color', true]]);
    expect(stageLanes('heads', 'Colour')).toHaveLength(4);
    expect(createStageLanes(['HEADS', 'Wash'], ['Colour', 'Look'])).toEqual(['HEADS › Look', 'Wash › Look']);
    expect(E.kfGroups).toHaveLength(1);
    undo(); undo();
    expect([names(), E.kfGroups]).toEqual([[], []]);
  });

  it('are not put into a LOCKED group', () => {
    createStageLanes(['Heads'], ['Level']);
    E.kfGroups[0].locked = true;
    expect(() => createStageLanes(['Heads'], ['Zoom'])).toThrow('LOCKED');
    expect(names()).toEqual(['Heads › Level']);
    expect(() => keyStageLook('Heads', 1, 0, false)).toThrow('LOCKED');
  });

  it('key a look at the playhead, stepped, over the one that is there', () => {
    keyStageLook('Heads', 7, 2, true);
    keyStageLook('Heads', 12, 1, true);
    keyStageLook('Heads', 0, 2, true);
    expect(stageLanes('Heads', 'Look')[0].keys).toEqual([[2, 0.12, 'stepped'], [4, 0, 'stepped']]);
    undo();
    expect(stageLanes('Heads', 'Look')[0].keys[1][1]).toBe(0.07);
  });
});
