import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// (the settings and the app store first: the engine's import cycles load in the app's order)
import { defaultSettings, useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import { allSongData, setActiveSong, songDataFor } from './state';
import { setMappings } from './routing';
import { pause, play, seekTo, useTransport } from './clock';
import { setMoods } from './moods';
import { fillerAnalysis, resetFillersForTest } from './fillers';
import { addFiller, startFiller } from './fillerEdits';
import { setTransportSender, startTransportOut, type OutPacket } from './transportOut';
import { lightactAddr, newTransportApp, SONG_TOKEN, type TransportApp } from '@/settings/transportPresets';
import { useProject } from './project';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import type { Analysis } from './analysis';

/**
 * FILLER [0.58.0] — the TRANSPORT apps at a punt over a playing song. An app an address is typed for in the filler is
 * handed to it: no pause or stop of the whole app from the song — the PER-SONG song-change stop included (Resolume's tempo
 * pause, QLab's /stop) — only a stop aimed at the song's own target. LightAct is never handed: its pause and stop name the
 * song's timeline, so that timeline halts and the filler's plays after it. An app not handed to it keeps the song's halt.
 */
let nowMs = 0;
beforeEach(() => {
  nowMs = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
  setFileStore(new MemoryFileStore());
  useSettings.getState().replace(defaultSettings());
  useProject.setState({ path: '', name: '', dirty: false, started: false, loading: false });
  useApp.setState({ songs: [], activeSong: 0, ready: true });
  allSongData().clear();
  setActiveSong(null);
  resetFillersForTest();
  setMappings([]);
  setMoods([]);
});
afterEach(() => { vi.restoreAllMocks(); setTransportSender(null); if (useTransport.getState().playing) pause(); });

const app = (name: string, preset: TransportApp['preset'], port: string, p: Partial<TransportApp> = {}): TransportApp => ({ ...newTransportApp(name, preset, '127.0.0.1', port, true), id: `tapp_${port}`, ...p });

/** "Bend and Break" plays (or was paused), then FILLER CHILL is punted over it: what each app (by its port) hears from the punt on, in order */
async function punt(apps: (fillerId: string) => TransportApp[], pausedFirst = false): Promise<Record<string, string[]>> {
  useApp.getState().addSong({ id: 'song_a', name: 'Bend and Break', dur: 20, bpm: 120, nEv: 0, source: 'C:\\Music\\Bend and Break.wav' }, { activate: false });
  songDataFor('song_a').analysis = fillerAnalysis({ bars: 10, bpm: 120 }) as Analysis;   // any analysis: 20 s at 120 BPM
  const f = addFiller('FILLER CHILL');
  useSettings.getState().update('transportApps', apps(f.id));
  const sent: OutPacket[] = [];
  setTransportSender((p) => sent.push(...p));
  const stop = startTransportOut();
  try {
    setActiveSong('song_a');
    useApp.setState({ activeSong: 0 });
    play();
    await Promise.resolve();
    expect(useTransport.getState().playing).toBe(true);
    if (pausedFirst) { seekTo(5); await Promise.resolve(); pause(); await Promise.resolve(); }
    sent.length = 0;
    await startFiller(f.id);
    await new Promise((r) => setTimeout(r, 0));
  } finally { stop(); }
  const by: Record<string, string[]> = {};
  for (const p of sent) (by[p.port] ??= []).push(p.address);
  return by;
}

describe('a punt: the apps handed to the filler', () => {
  it('a PER-SONG app with the filler\'s cue typed gets no stop of the whole app from the song — Resolume\'s tempo pause, QLab\'s /stop', async () => {
    const by = await punt((f) => [
      app('Resolume', 'resolume', '7000', {
        perSong: true, songValues: { song_a: '2' }, addr: { ...newTransportApp('x', 'resolume', '', '').addr, play: `/composition/columns/${SONG_TOKEN}/connect` },
        songAddr: { [f]: { play: '/composition/columns/3/connect' } },
      }),
      app('QLab', 'qlab', '53000', { perSong: true, songAddr: { [f]: { play: '/cue/F/start' } } }),
    ]);
    expect(by['7000']).not.toContain('/composition/tempocontroller/pause');
    expect(by['7000'].at(-1)).toBe('/composition/columns/3/connect');
    expect(by['53000']).toEqual(['/cue/F/start']);
  });

  it('a PER-SONG LightAct app with the filler\'s timeline typed still stops the song\'s own timeline, before the filler\'s plays', async () => {
    const by = await punt((f) => [
      app('LightAct', 'lightact', '8010', { perSong: true, addr: lightactAddr(SONG_TOKEN), songAddr: { [f]: { play: '/la/playctrl/timeline/7/play' } } }),
      // a stop typed for the song is the song's own too
      app('LightAct B', 'lightact', '8011', { perSong: true, addr: lightactAddr(SONG_TOKEN), songAddr: { song_a: { stop: '/la/playctrl/timeline/99/stop' }, [f]: { play: '/la/playctrl/timeline/8/play' } } }),
    ]);
    expect(by['8010']).toEqual(['/la/playctrl/timeline/bendandbreak/stop', '/la/playctrl/timeline/7/play']);
    expect(by['8011']).toEqual(['/la/playctrl/timeline/99/stop', '/la/playctrl/timeline/8/play']);
  });

  it('a song that was paused before the filler starts: LightAct would draw its timeline over the filler\'s, so it stops', async () => {
    const by = await punt(() => [app('LightAct', 'lightact', '8010', { perSong: true, addr: lightactAddr(SONG_TOKEN) })], true);
    expect(by['8010']).toEqual(['/la/playctrl/timeline/bendandbreak/stop', '/la/playctrl/timeline/fillerchill/play']);
  });

  it('a LightAct app with PER-SONG off and the filler\'s timeline typed is never handed to it: timeline 1, every song\'s, halts before the filler\'s plays', async () => {
    const by = await punt((f) => [app('LightAct', 'lightact', '8010', { songAddr: { [f]: { play: '/la/playctrl/timeline/7/play' } } })]);
    expect(by['8010']).toEqual(['/la/playctrl/timeline/1/stop', '/la/playctrl/timeline/7/play']);
  });
});

describe('a punt: the apps not handed to the filler keep the song\'s halt', () => {
  it('PER-SONG apps with no cue typed for the filler get the song-change stop as before; other apps the transport\'s stop', async () => {
    const by = await punt((f) => [
      app('LightAct', 'lightact', '8010', { perSong: true, addr: lightactAddr(SONG_TOKEN) }),
      app('Resolume', 'resolume', '7000', { perSong: true }),
      app('Resolume B', 'resolume', '7001'),
      // '' typed for the filler: nothing goes to this app for it, so it is not handed to it
      app('QLab', 'qlab', '53000', { songAddr: { [f]: { play: '' } } }),
    ]);
    expect(by['8010']).toEqual(['/la/playctrl/timeline/bendandbreak/stop', '/la/playctrl/timeline/fillerchill/play']);
    expect(by['7000'][0]).toBe('/composition/tempocontroller/pause');
    expect(by['7001']).toContain('/composition/tempocontroller/pause');
    expect(by['53000']).toEqual(['/stop']);
  });
});
