import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleMcpRequest } from './mcp';
import { MemoryFileStore } from '@/persist/fsMemory';
import { setFileStore } from '@/persist/fs';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { logEntries } from '@/log/log';
import { hasPanel } from '@/dock/tree';
import { allSongData, E, setActiveSong, songDataFor } from './state';
import { clearHistory } from './notes';
import { useTransport } from './clock';
import { flushSongRecords, libraryIndex, useLibrary, writeSongRecord } from './libraryStore';
import type { Analysis } from './analysis';

/** The REAPER round trip over MCP [0.40.0]: get_reaper_file, import_reaper, export_reaper — visible in the LOG, followed in the app. */
function fakeAnalysis(dur = 20): Analysis {
  const n = dur * 30;
  const energy = new Float32Array(n).fill(0.5);
  const C = { full: energy, low: energy, bass: energy, mid: energy, high: energy, pitch: energy, energy, brightness: energy, vocal: energy, density: energy };
  const beats = Array.from({ length: dur * 2 }, (_, i) => i * 0.5);
  return { dur, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats, downbeats: beats.filter((_, i) => i % 4 === 0), events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [{ start: 0, end: 20, e: 0.5, name: 'SONG', color: '#7dd8ff' }], bassNotes: [], totalBeats: dur * 2 } as Analysis;
}

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { isError: r.isError, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};
const lines = (src: string) => logEntries().filter((e) => e.src === src);
const isOpen = (key: Parameters<typeof hasPanel>[1]) => { const d = useApp.getState().dock; return !!d.floats[key] || hasPanel(d.layout, key); };

const A_ID = 'song_aaaaaaaaaaaa';
const B_ID = 'song_bbbbbbbbbbbb';
const RPP = ['<REAPER_PROJECT 0.1 "7.20/win64" 1', '  MARKER 1 2 "Hit" 0', '  MARKER 2 9 "Drop" 0', '>'].join('\n');
let disk: MemoryFileStore;

beforeEach(async () => {
  clearHistory();
  disk = new MemoryFileStore();
  setFileStore(disk);
  usePrefs.setState({ home: '/Users/test/Documents/StruKture', recent: [], lastProject: '', mcpDev: false, mcpFollow: false });
  useLibrary.setState({ entries: [], scannedAt: 0 });
  allSongData().clear();
  useTransport.setState({ playing: false });
  useApp.setState({ songs: [], activeSong: 0, drawer: false, songMenu: -1 });
  useApp.getState().choosePreset('STUDIO');
  useApp.getState().addSong({ id: A_ID, name: 'Show Song', dur: 20, bpm: 120, nEv: 0, source: '/audio/Show Song.wav', fingerprint: { sha256: 'a'.repeat(64), size: 1, durationSec: 20 } }, { activate: false });
  useApp.getState().addSong({ id: B_ID, name: 'Other Song', dur: 20, bpm: 120, nEv: 0, source: '/audio/Other Song.wav' }, { activate: false });
  songDataFor(A_ID).analysis = fakeAnalysis();
  songDataFor(B_ID).analysis = fakeAnalysis();
  setActiveSong(A_ID);
  useApp.setState({ activeSong: 0 });
  await disk.writeText('/in/show.rpp', RPP);
});

afterEach(async () => { await flushSongRecords(); setFileStore(null); });

describe('the REAPER tools', () => {
  it('are listed', async () => {
    const r = (await handleMcpRequest('tools/list', undefined)) as { tools: { name: string }[] };
    expect(r.tools.map((t) => t.name)).toEqual(expect.arrayContaining(['get_reaper_file', 'import_reaper', 'export_reaper']));
  });

  it('refuse an argument they do not take', async () => {
    for (const name of ['get_reaper_file', 'import_reaper', 'export_reaper']) {
      const r = await call(name, { x: 1 });
      expect(r).toEqual({ isError: true, value: 'unknown argument: x' });
    }
  });

  it('import_reaper: one mcp line with every argument, and the import\'s own line ending (mcp)', async () => {
    const mcp0 = lines('mcp').length;
    const reaper0 = lines('reaper').length;
    const r = await call('import_reaper', { song: 'Show Song', path: '/in/show.rpp' });
    expect(r.isError).toBe(false);
    expect(r.value).toMatchObject({ songId: A_ID, song: 'Show Song', active: true, changed: true, format: 'rpp', cues: { added: 2 } });
    expect(lines('mcp')).toHaveLength(mcp0 + 1);
    expect(lines('mcp').at(-1)!.detail).toBe('{"song":"Show Song","path":"/in/show.rpp"}');
    expect(lines('reaper')).toHaveLength(reaper0 + 1);
    expect(lines('reaper').at(-1)!.msg).toMatch(/^"Show Song" · from show\.rpp · 2 cues \(2 new\) .* \(mcp\)$/);
    expect(E.cues.map((c) => c.name)).toEqual(['Hit', 'Drop']);
  });

  it('FOLLOW THE MODEL: CUE SHEET for the active song; the song in SET LIST (and no CUE SHEET) for another', async () => {
    usePrefs.setState({ mcpFollow: true });
    const r = (await call('import_reaper', { path: '/in/show.rpp' })).value;
    await vi.waitFor(() => expect(isOpen('cuesheet')).toBe(true));
    expect(E.cueSel).toBe(r.firstCueId);
    useApp.getState().choosePreset('STUDIO');
    expect(isOpen('cuesheet')).toBe(false);
    await call('import_reaper', { song: B_ID, path: '/in/show.rpp' });
    await vi.waitFor(() => expect(useApp.getState().songMenu).toBe(1));
    expect(useApp.getState().drawer).toBe(true);
    expect(isOpen('cuesheet')).toBe(false);
  });

  it('get_reaper_file polled three times is one LOG line ×3, and changes nothing', async () => {
    const mcp0 = lines('mcp').length;
    let v: Record<string, unknown> = {};
    for (let k = 0; k < 3; k++) v = (await call('get_reaper_file', { path: '/in/show.rpp' })).value;
    expect(lines('mcp')).toHaveLength(mcp0 + 1);
    expect(lines('mcp').at(-1)!.msg).toMatch(/^get_reaper_file .* ×3$/);
    expect(v).toMatchObject({ songId: A_ID, song: 'Show Song', format: 'rpp', wouldChange: true, cues: { added: 2 }, sections: null, timeBase: 'no item plays Show Song.wav — times read from the project start' });
    expect((v.markers as { action: string }[]).map((m) => m.action)).toEqual(['new', 'new']);
    expect(E.cues).toEqual([]);
  });

  it('export_reaper writes into the song\'s Reaper folder, and is refused for a song with none', async () => {
    expect(await writeSongRecord(A_ID)).not.toBeNull();
    await libraryIndex(true);
    const r = await call('export_reaper', { formats: ['rpp', 'csv'] });
    expect(r.isError).toBe(false);
    expect(r.value.files.map((f: { path: string }) => f.path)).toEqual(['/Users/test/Documents/StruKture/Songs/Show Song/Reaper/Show Song.rpp', '/Users/test/Documents/StruKture/Songs/Show Song/Reaper/Show Song markers.csv']);
    expect(lines('reaper').at(-1)!.msg).toMatch(/ \(mcp\)$/);
    const e1 = await call('export_reaper', { song: B_ID });
    expect(e1.isError).toBe(true);
    expect(e1.value).toBe('"Other Song" has no song library folder yet — use Export for REAPER in its ⋯ menu (it asks where to save), or let the library write its record first');
  });
});
