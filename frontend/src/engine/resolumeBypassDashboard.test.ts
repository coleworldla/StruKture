import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acceptResolumeSnapshot, addEffectWindow, getTimeline, relinkResolumeBindings, removeEffectWindow, reservedResolumeReason, setResolumeCatalogForTesting, setResolumeLive, transferParameterToKeyframes, useResolumeTimeline } from './resolumeTimeline';
import { readResolumeCatalog, resolumeLaneName } from './resolumeCatalog';
import { ARENA_STATIC, ARENA_TIMELINE } from './__fixtures__/resolumeTimeline';
import { allSongData, E, setActiveSong, songDataFor } from './state';
import type { Analysis } from './analysis';
import { clearHistory, undo } from './notes';
import { useApp } from '@/store/app';
import { registerMock } from '@/bridge/juce';
import type { ResolumeNativeSnapshot } from './resolumeTimelineTypes';

/** ARENA_TIMELINE with dashboards: the composition's Link 2 drives Exposure › Amount, Layer 2's Link 1 drives its opacity (the fixture's layer sits in Arena's second slot) */
const WITH_DASHBOARD = {
  ...ARENA_TIMELINE,
  dashboard: { 'Link 1': { id: 401, valuetype: 'ParamRange', min: 0, max: 1, value: 0.1 }, 'Link 2': { id: 402, valuetype: 'ParamRange', min: 0, max: 1, value: 0.25 } },
  layers: [null, { ...(ARENA_TIMELINE.layers[1] as object), dashboard: { 'Link 1': { id: 411, valuetype: 'ParamRange', min: 0, max: 1, value: 0.7 } } }],
};
const PHASES: Record<string, string> = { ...ARENA_STATIC, 401: 'static', 402: 'static', 411: 'static', 302: 'dashboard', 101: 'dashboard' };
const DIALS = { 302: 2, 101: 1 };

beforeEach(() => {
  delete window.__JUCE__;
  vi.useFakeTimers(); clearHistory(); allSongData().clear();
  const d = songDataFor('resolume-fx');
  d.analysis = { beatDur: 0.5, dur: 20, totalBeats: 40, tempoMap: [{ start: 0, bpm: 120 }], beats: [], downbeats: [], sections: [] } as unknown as Analysis;
  d.kfTracks = []; d.paramGroups = [];
  setActiveSong('resolume-fx');
  useApp.setState({ songs: [], activeSong: 0 });
  useResolumeTimeline.setState({ live: false, selectedPlacementId: null, status: null, host: '127.0.0.1', port: 8080 });
  setResolumeCatalogForTesting(readResolumeCatalog(WITH_DASHBOARD, PHASES, {}, DIALS));
  registerMock('httpRequest', async (args) => {
    const url = (args[0] as { url: string }).url;
    const id = url.split('/').at(url.endsWith('/phase-source') ? -2 : -1)!;
    if (url.endsWith('/phase-source')) return { status: 200, body: JSON.stringify(PHASES[id] === 'dashboard' ? { phase_source: 'dashboard', dial: DIALS[id as unknown as keyof typeof DIALS] } : { phase_source: 'static', dial: null }) };
    const p = useResolumeTimeline.getState().catalog?.parameters.find((q) => q.id === id);
    return { status: p ? 200 : 404, body: p ? JSON.stringify({ id: p.id, valuetype: p.valueType, value: p.value, min: p.min, max: p.max, options: p.options }) : '' };
  });
});
afterEach(() => { delete window.__JUCE__; void setResolumeLive(false); vi.clearAllTimers(); vi.useRealTimers(); });

describe('Resolume BYPASS and dashboard dials', () => {
  it('keys a composition effect’s BYPASS as an ON / OFF lane while the effect has no windows', async () => {
    const id = await transferParameterToKeyframes('301');
    expect(id).toBeTruthy();
    const track = E.kfTracks.find((t) => t.id === id)!;
    expect(track.smooth).toBe(false);
    expect(getTimeline().bindings.map((b) => [b.owner.id, b.propertyPath])).toEqual([['300', 'bypassed']]);
  });

  it('one owner for one switch: windows own BYPASS, and a BYPASS lane refuses windows', async () => {
    const catalog = useResolumeTimeline.getState().catalog!;
    const bypass = catalog.parameters.find((p) => p.id === '301')!;
    const w = addEffectWindow('300', 1)!;
    expect(reservedResolumeReason(bypass, catalog)).toContain('has windows on RESOLUME TIMELINE');
    expect(await transferParameterToKeyframes('301')).toBeNull();
    removeEffectWindow(w);
    expect(reservedResolumeReason(bypass, catalog)).toBe('');
    expect(await transferParameterToKeyframes('301')).toBeTruthy();
    expect(addEffectWindow('300', 1)).toBeNull();
    expect(useResolumeTimeline.getState().error).toContain('BYPASS is a lane in KEYFRAMES');
  });

  it('finds the dial a dashboard-linked parameter follows: its owner’s dashboard, Link N', () => {
    const catalog = useResolumeTimeline.getState().catalog!;
    const amount = catalog.parameters.find((p) => p.id === '302')!;
    const opacity = catalog.parameters.find((p) => p.id === '101')!;
    expect([amount.supported, amount.dashboardDialId, amount.dashboardDial]).toEqual([false, '402', 'the composition dashboard › Link 2']);
    expect([opacity.dashboardDialId, opacity.dashboardDial]).toEqual(['411', 'Layer 2 dashboard › Link 1']);
  });

  it('transfers a dashboard-linked parameter by keying its dial, the lane named for the effect and parameter it drives', async () => {
    const id = await transferParameterToKeyframes('302');
    expect(id).toBeTruthy();
    const binding = getTimeline().bindings[0];
    expect([binding.owner.kind, binding.propertyPath]).toEqual(['composition', 'dashboard/Link 2']);
    expect(binding.source).toEqual({ owner: { kind: 'effect', id: '300' }, propertyPath: 'params/Amount' });
    expect([binding.label, binding.ownerName]).toEqual(['Exposure › Amount', 'Exposure']);
    expect(E.kfTracks.find((t) => t.id === id)?.name).toBe('Exposure › Amount');
  });

  it('names lanes for the effect or source and the control — never the composition’s name or Arena’s params / video levels', () => {
    const catalog = useResolumeTimeline.getState().catalog!;
    const name = (id: string) => resolumeLaneName(catalog.parameters.find((p) => p.id === id)!, catalog);
    expect(['302', '301', '212', '204', '101', '402'].map(name)).toEqual(['Exposure › Amount', 'Exposure › bypassed', 'Pulse › Exposure › Amount', 'Pulse › opacity', 'Layer 2 › opacity', 'Composition › dashboard › Link 2']);
  });

  it('a snapshot that only moves the clock redraws nothing', () => {
    const base: ResolumeNativeSnapshot = { connected: true, connecting: false, armed: false, generation: 3, positionSec: 1, playing: true, error: '' };
    acceptResolumeSnapshot(base);
    const rev = useResolumeTimeline.getState().rev;
    acceptResolumeSnapshot({ ...base, positionSec: 1.05, sentFrames: 12 });
    expect(useResolumeTimeline.getState().rev).toBe(rev);
    acceptResolumeSnapshot({ ...base, positionSec: 1.1, armed: true });
    expect(useResolumeTimeline.getState().rev).toBe(rev + 1);
  });
});

describe('relinking lanes when Arena is connected again', () => {
  const STATIC_AMOUNT = { ...PHASES, 302: 'static' };
  const DIAL_FREE = { 101: 1 };
  // what Arena answers follows the composition each step installs
  let phaseNow: Record<string, string> = STATIC_AMOUNT, dialsNow: Record<string, number> = DIAL_FREE;
  const install = (composition: object, phases: Record<string, string>, dials: Record<string, number>) => {
    phaseNow = phases; dialsNow = dials;
    setResolumeCatalogForTesting(readResolumeCatalog(composition, phases, {}, dials));
  };
  beforeEach(() => {
    registerMock('httpRequest', async (args) => {
      const url = (args[0] as { url: string }).url;
      const id = url.split('/').at(url.endsWith('/phase-source') ? -2 : -1)!;
      if (url.endsWith('/phase-source')) return { status: 200, body: JSON.stringify(phaseNow[id] === 'dashboard' ? { phase_source: 'dashboard', dial: dialsNow[id] } : { phase_source: phaseNow[id] ?? 'static', dial: null }) };
      const p = useResolumeTimeline.getState().catalog?.parameters.find((q) => q.id === id);
      return { status: p ? 200 : 404, body: p ? JSON.stringify({ id: p.id, valuetype: p.valueType, value: p.value, min: p.min, max: p.max, options: p.options }) : '' };
    });
  });

  it('a parameter linked to a dashboard dial since is keyed through the dial — and directly again once the link is gone', async () => {
    install(WITH_DASHBOARD, STATIC_AMOUNT, DIAL_FREE);
    const id = (await transferParameterToKeyframes('302'))!;
    // a lane transferred before 0.33.0: Arena's whole label as its name
    const b = getTimeline().bindings[0];
    const old = 'Tour › Exposure › params › Amount';
    b.label = old; E.paramGroups.find((g) => g.id === b.groupId)!.label = old; E.kfTracks.find((t) => t.id === id)!.name = old;

    install(WITH_DASHBOARD, PHASES, DIALS);
    expect(relinkResolumeBindings()).toBe(1);
    let now = getTimeline().bindings[0];
    expect([now.owner.kind, now.propertyPath, now.trackIds]).toEqual(['composition', 'dashboard/Link 2', [id]]);
    expect(now.source).toEqual({ owner: { kind: 'effect', id: '300' }, propertyPath: 'params/Amount' });
    expect([E.kfTracks.find((t) => t.id === id)!.name, E.paramGroups.find((g) => g.id === now.groupId)!.label]).toEqual(['Exposure › Amount', 'Exposure › Amount']);
    expect(relinkResolumeBindings()).toBe(0);

    install(WITH_DASHBOARD, STATIC_AMOUNT, DIAL_FREE);
    expect(relinkResolumeBindings()).toBe(1);
    now = getTimeline().bindings[0];
    expect([now.owner.kind, now.owner.id, now.propertyPath, now.source]).toEqual(['effect', '300', 'params/Amount', undefined]);

    expect(undo()).toBe(true);
    expect(getTimeline().bindings[0].propertyPath).toBe('dashboard/Link 2');
  });

  it('keeps a lane renamed by hand, and finds an effect Arena gave a new id by its name — only when one matches', async () => {
    install(WITH_DASHBOARD, STATIC_AMOUNT, DIAL_FREE);
    const id = (await transferParameterToKeyframes('302'))!;
    E.kfTracks.find((t) => t.id === id)!.name = 'Strobe amount';
    E.paramGroups.find((g) => g.id === getTimeline().bindings[0].groupId)!.label = 'Strobe amount';
    const readded = (effects: object[]) => ({ ...WITH_DASHBOARD, video: { effects } });
    const exposure = (fx: number) => ({ id: fx, name: 'Exposure', bypassed: { id: fx + 1, valuetype: 'ParamBoolean', value: false }, params: { Amount: { id: fx + 2, valuetype: 'ParamRange', min: -10, max: 10, value: 0 } } });
    const phases = { ...STATIC_AMOUNT, 311: 'static', 312: 'static', 321: 'static', 322: 'static' };

    install(readded([exposure(310), exposure(320)]), phases, DIAL_FREE);
    expect(relinkResolumeBindings()).toBe(0);
    expect(getTimeline().bindings[0].owner.id).toBe('300');

    install(readded([exposure(310)]), phases, DIAL_FREE);
    expect(relinkResolumeBindings()).toBe(1);
    expect([getTimeline().bindings[0].owner.id, getTimeline().bindings[0].trackIds]).toEqual(['310', [id]]);
    expect(E.kfTracks.find((t) => t.id === id)!.name).toBe('Strobe amount');
  });
});
