/**
 * A new project starts with every output off: timecode (LTC, MTC, Art-Net), cue outputs and transport apps. They stayed
 * on from the show that was open before it. Where they go — the devices, ports, hosts and addresses — stays: that is the
 * rig's, not the show's.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { settle } from '@/test/backupTestKit';
import { setBackupMachine, usePrefs } from '@/persist/prefs';
import { fs, setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { defaultSettings, useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import { captureOverlay, startOverlayCapture } from './backupOverlay';
import { createProject, loadProject, newProject, openProjectPath, saveProject, useProject, type ProjectFile } from './project';
import { allSongData } from './state';
import { DEFAULT_ENGINES, syncNativeSettled, useTimecode } from './timecode';

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@/bridge/juce', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/bridge/juce')>(),
  isNative: () => true,
  invoke: native.invoke,
}));

const S = () => useSettings.getState().set;
/** each output, on or off */
const outputs = (s = S()) => ({
  ltc: s.tcOutOn, mtc: s.mtcOut !== 'None', artnet: s.anTcOut, cueOsc: s.cueOutOn, cueMidi: s.cueMidiOn,
  apps: s.transportApps.filter((a) => a.on).map((a) => a.id),
});
const OFF = { ltc: false, mtc: false, artnet: false, cueOsc: false, cueMidi: false, apps: [] };

/** A saved show that sends on every output, to a rig of its own. */
async function showThatSends(): Promise<{ path: string; on: ReturnType<typeof outputs> }> {
  const r = await createProject('Northline Tour');
  const apps = S().transportApps.map((a, i) => (i < 2 ? { ...a, on: true, host: `10.0.9.${i + 1}` } : a));
  useSettings.setState((x) => ({ set: { ...x.set, tcOutOn: true, tcOutDev: 'interface-3-4', tcOutCh: '3', mtcOut: 'Port A', anTcOut: true, anHost: '2.0.0.7', cueOutOn: true, cueOutAddr: '/mine/{dept}', cueMidiOn: true, cueMidiCh: 5, midiOut: 'Synth A', transportApps: apps } }));
  expect(await saveProject()).toBe(true);
  return { path: r.path!, on: outputs() };
}

beforeEach(() => {
  native.invoke.mockReset();
  native.invoke.mockResolvedValue({});
  setFileStore(new MemoryFileStore());
  usePrefs.setState({ home: '/Users/test/Documents/StruKture', recent: [], lastProject: '', backupMachine: null });
  useProject.setState({ path: '', name: '', dirty: false, started: false, loading: false });
  useSettings.getState().replace(defaultSettings());
  useTimecode.setState({ engines: DEFAULT_ENGINES() });
  useApp.setState({ songs: [], activeSong: 0 });
  allSongData().clear();
});

describe('a new project starts with every output off', () => {
  it('File › New switches off the closed show\'s timecode, cue outputs and transport apps, and keeps where they go', async () => {
    const { on } = await showThatSends();
    expect(on).toEqual({ ltc: true, mtc: true, artnet: true, cueOsc: true, cueMidi: true, apps: S().transportApps.slice(0, 2).map((a) => a.id) });
    const { dests } = S();
    await newProject();
    expect(outputs()).toEqual(OFF);
    expect(S()).toMatchObject({ tcOutDev: 'interface-3-4', tcOutCh: '3', anHost: '2.0.0.7', cueOutAddr: '/mine/{dept}', cueMidiCh: 5, midiOut: 'Synth A', dests });
    expect(S().transportApps.slice(0, 2).map((a) => a.host)).toEqual(['10.0.9.1', '10.0.9.2']);
    expect(useProject.getState().dirty).toBe(false);
  });

  it('the new project is saved with them off, and the show turns its own back on when it opens', async () => {
    const { path, on } = await showThatSends();
    const made = await createProject('Night Signal');   // with the show still open
    expect(outputs()).toEqual(OFF);
    const saved = JSON.parse(await fs().readText(made.path!)) as ProjectFile;
    expect(outputs({ ...defaultSettings(), ...saved.strukture.settings })).toEqual(OFF);
    expect(await openProjectPath(path)).toBe(true);
    expect(outputs()).toEqual(on);
    expect(S().mtcOut).toBe('Port A');
  });

  it('the native side stops MTC and Art-Net timecode: a setting alone does not reach it', async () => {
    await showThatSends();
    await syncNativeSettled();
    const sent = () => (native.invoke.mock.calls.filter((c) => c[0] === 'timecodeConfigure').at(-1)![1] as [{ engines: { outputs: { mtc: boolean; artnetTimecode: boolean } }[] }])[0].engines.map((e) => e.outputs);
    expect(sent()[0]).toEqual({ mtc: true, artnetTimecode: true });
    await newProject();
    await settle();
    expect(sent().some((o) => o.mtc || o.artnetTimecode)).toBe(false);
  });

  it('opening a show turns MTC and Art-Net timecode on in the native side too, with no song loaded', async () => {
    const { path } = await showThatSends();
    await syncNativeSettled();
    await newProject();
    await settle();
    const sent = () => (native.invoke.mock.calls.filter((c) => c[0] === 'timecodeConfigure').at(-1)![1] as [{ engines: { outputs: { mtc: boolean; artnetTimecode: boolean } }[]; protocolSettings: { mtc: { outputDevice: string }; artnet: { host: string } } }])[0];
    expect(sent().engines[0].outputs).toEqual({ mtc: false, artnetTimecode: false });
    expect(await openProjectPath(path)).toBe(true);
    await settle();
    expect(sent().engines[0].outputs).toEqual({ mtc: true, artnetTimecode: true });
    expect(sent().protocolSettings).toMatchObject({ mtc: { outputDevice: 'Port A' }, artnet: { host: '2.0.0.7' } });
  });

  it('RESET DEFAULTS stops them in the native side too', async () => {
    await showThatSends();
    await syncNativeSettled();
    useSettings.getState().reset();
    await settle();
    expect(outputs()).toEqual(OFF);
    const last = native.invoke.mock.calls.filter((c) => c[0] === 'timecodeConfigure').at(-1)![1] as [{ engines: { outputs: { mtc: boolean; artnetTimecode: boolean } }[] }];
    expect(last[0].engines.some((e) => e.outputs.mtc || e.outputs.artnetTimecode)).toBe(false);
  });

  it('BACKUP keeps this computer\'s MTC port: nobody picked None here', async () => {
    await showThatSends();
    setBackupMachine(captureOverlay(S()));
    const stop = startOverlayCapture();
    await settle();
    await newProject();
    await settle();
    expect(S().mtcOut).toBe('None');
    expect(usePrefs.getState().backupMachine?.settings.mtcOut).toBe('Port A');
    stop();
  });

  it('a show saved before StruKture had these switches opens with them off, not as the last show had them', async () => {
    const { path } = await showThatSends();
    const old = JSON.parse(await fs().readText(path)) as ProjectFile;
    const saved = old.strukture.settings as unknown as Record<string, unknown>;
    for (const k of ['tcOutOn', 'mtcOut', 'anTcOut', 'tcGen', 'cueOutOn', 'cueMidiOn', 'transportApps']) delete saved[k];
    expect(outputs().ltc).toBe(true);                    // the last show is still open, and sends
    await loadProject(old);
    expect(outputs()).toEqual(OFF);
    expect(S().transportApps.slice(0, 2).map((x) => x.host)).toEqual(['10.0.9.1', '10.0.9.2']);
  });

  it('one show opened after another: the timecode has no gap, its settings go from one to the other', async () => {
    const { path, on } = await showThatSends();
    const file = JSON.parse(await fs().readText(path)) as ProjectFile;
    file.strukture.songs = [{ id: 'song_a', title: 'Glass Harbor', audio: { path: 'x.wav', name: 'x.wav', durationSec: 5 } } as unknown as ProjectFile['strukture']['songs'][number]];
    let during: unknown = 'the audio was never asked for';
    await loadProject(file, async () => { during = outputs(); return { buffer: null }; });
    expect(during).toEqual(on);
    expect(outputs()).toEqual(on);
  });
});
