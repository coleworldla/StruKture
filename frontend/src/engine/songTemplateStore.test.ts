import { beforeEach, describe, expect, it } from 'vitest';
import { applyTemplatePlan, captureSongTemplate, prepareTemplate, saveSongTemplate } from './songTemplateStore';
import { allSongData, E, setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import { clearHistory, redo, undo, undoDepth } from './notes';
import { restoreMappings, useRouting } from './routing';
import { useLightAct } from './lightactStore';
import { useProject } from './projectStore';
import { emptyReuseLibrary, getReuseLibrary, setProjectReuseLibrary } from './reuseLibraryStore';

beforeEach(() => {
  clearHistory(); allSongData().clear(); useApp.setState({ songs: [], activeSong: 0 }); useProject.setState({ path: '/test.struk', dirty: false });
  setProjectReuseLibrary(emptyReuseLibrary());
  useLightAct.setState({ songId: null, catalog: null, preset: null, sessions: {}, reports: {} }); restoreMappings([]);
  for (const id of ['source', 'a', 'b']) { useApp.getState().addSong({ id, name: id, source: `${id}.wav`, dur: 20, bpm: 120, nEv: 0 }); songDataFor(id).kfTracks = []; }
  songDataFor('source').kfTracks = [{ id: 'fade', name: 'Fade', addr: '', color: '#fff', smooth: false, keys: [[0, 0, 'ease:0.12345678912345678,2.718281828459045'], [4, 1]] }];
  setActiveSong('source');
});
describe('template preparation and atomic apply', () => {
  it('saves a project template as one undoable library action', () => {
    expect(saveSongTemplate('source', { name: 'Layout' }).changed).toBe(true); expect(undoDepth()).toBe(1); expect(getReuseLibrary('project').templates).toHaveLength(1);
    expect(undo()).toBe(true); expect(getReuseLibrary('project').templates).toEqual([]); expect(redo()).toBe(true); expect(getReuseLibrary('project').templates).toHaveLength(1);
  });
  it('materializes two songs in one undo, carries detached recipes and is idempotent', () => {
    restoreMappings([{ id: 'r', songId: 'source', curve: 'kf:fade', src: 'KEY·Fade', color: '#fff', target: 'app', addr: '/fade', kind: 'OSC', on: true }]);
    const template = captureSongTemplate('source', { name: 'Wash', includeKeys: true });
    const plan = prepareTemplate(template, ['a', 'b'], { includeKeys: true }); expect(plan.cost.estimate).toBe(true); expect(undoDepth()).toBe(0);
    expect(applyTemplatePlan(plan).changed).toBe(true); expect(undoDepth()).toBe(1);
    for (const id of ['a', 'b']) { expect(songDataFor(id).kfTracks[0].keys).toEqual(template.tracks[0].keys); expect(songDataFor(id).reuse?.applications).toHaveLength(1); }
    template.tracks[0].keys[0][1] = .9;
    expect(songDataFor('a').kfTracks[0].keys[0][1]).toBe(0);
    setActiveSong('b'); expect(undo()).toBe(true); expect(songDataFor('a').kfTracks).toEqual([]); expect(E.kfTracks).toEqual([]); expect(useRouting.getState().mappings).toHaveLength(1);
    setActiveSong('a'); expect(redo()).toBe(true); expect(E.kfTracks).toHaveLength(1);
    const same = captureSongTemplate('source', { name: 'Wash', includeKeys: true, id: plan.templateId });
    const again = prepareTemplate(same, ['a', 'b'], { includeKeys: true, overwrite: true });
    expect(applyTemplatePlan(again).changed).toBe(false); expect(undoDepth()).toBe(1);
  });
  it('refuses stale destinations and altered plan payloads before changing anything', () => {
    const template = captureSongTemplate('source', { name: 'Wash' }); const plan = prepareTemplate(template, ['a', 'b']);
    songDataFor('b').kfTracks.push({ id: 'later', name: 'Later', addr: '', color: '#fff', smooth: false, keys: [] });
    expect(applyTemplatePlan(plan).error).toMatch(/stale/); expect(songDataFor('a').kfTracks).toEqual([]); expect(undoDepth()).toBe(0);
    const next = prepareTemplate(template, ['a']); next.songs[0].tracks[0].name = 'Tampered';
    expect(applyTemplatePlan(next).error).toMatch(/preview changed/); expect(songDataFor('a').kfTracks).toEqual([]);
  });
});
