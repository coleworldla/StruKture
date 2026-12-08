import { beforeEach, describe, expect, it } from 'vitest';
import { handleMcpRequest, isReadCall, toolList } from './mcp';
import { EARSHOT_TOOLS, resolveHeard } from './mcpEarshot';
import { allSongData, setActiveSong, songDataFor } from './state';
import { useStemEngine } from './stemEngine';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { clearLog, logEntries } from '@/log/log';
import type { Analysis, Section } from './analysis';

/**
 * 0.46.0 EARSHOT: the app's half of a model hearing audio — the operator's switch (the tools offered and refused), the
 * song / stem / section / span / file a listen names resolved to the file and side the MCP server hears, and the listen
 * order it answers with (strukture_mcp.py runs it; scripts/tests/test_strukture_earshot.py tests that half).
 */
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { isError: r.isError, text: r.content[0].text, value: r.isError ? null : JSON.parse(r.content[0].text) };
};
const names = () => toolList().map((t) => t.name);
const sec = (name: string, start: number, end: number): Section => ({ name, start, end, e: 0.5, color: '' });

function show(): void {
  useApp.setState({ songs: [], activeSong: 0, ready: true });
  allSongData().clear();
  setActiveSong(null);
  const add = (name: string, extra: Record<string, unknown> = {}) => useApp.getState().addSong({ name, dur: 200, bpm: 120, nEv: 0, source: `C:\\Music\\${name}.wav`, ...extra }, { activate: false });
  add('Fathom');
  add('Timecode Song', { channel: 'left' });
  add('Lost Song', { missing: true });
  const [fathom] = useApp.getState().songs;
  const d = songDataFor(fathom.id);
  d.analysis = { sections: [sec('INTRO', 0, 16), sec('VERSE', 16, 48), sec('CHORUS', 48, 80), sec('CHORUS 2', 112, 144)] } as unknown as Analysis;
  d.stems = { jobId: 'j', dir: 'C:\\Stems', backend: 'demucs', model: 'htdemucs', files: { vocals: { path: 'C:\\Stems\\vocals.wav' }, drums: { path: 'C:\\Stems\\drums.wav' } }, buffers: {}, curves: {} };
  useApp.setState({ activeSong: 0 });
  setActiveSong(fathom.id);
}

beforeEach(() => {
  show();
  clearLog();
  usePrefs.setState({ earshot: true });
  useStemEngine.setState({ state: 'ready', earshotState: 'ready', earshotMessage: 'earshot 0.4.0', earshot: { version: '0.4.0', pinned: '0.4.0', models: true, missing: [], home: 'C:\\se\\earshot', python: 'C:\\se\\python.exe', decoder: 'soundfile' } });
});

describe('the operator\'s switch', () => {
  it('offers only earshot_status while EARSHOT is off, and every listening tool once it is on', () => {
    usePrefs.setState({ earshot: false });
    expect(names().filter((n) => n.startsWith('earshot_'))).toEqual(['earshot_status']);
    usePrefs.setState({ earshot: true });
    expect(names().filter((n) => n.startsWith('earshot_'))).toEqual(EARSHOT_TOOLS.map((t) => t.name));
  });

  it('refuses a listen while EARSHOT is off, says where to switch it on, and logs the refusal', async () => {
    usePrefs.setState({ earshot: false });
    const r = await call('earshot_describe', {});
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/EARSHOT is off — the operator switches it on in Settings › MCP › EARSHOT/);
    expect(logEntries().some((e) => e.src === 'mcp' && /earshot_describe · refused: EARSHOT is off/.test(e.msg))).toBe(true);
  });

  it('earshot_status answers off with the way to switch it on, and on with a status order for the MCP server', async () => {
    usePrefs.setState({ earshot: false });
    const off = await call('earshot_status');
    expect(off.value).toMatchObject({ on: false, installed: '0.4.0', models: true });
    expect(off.value.hint).toMatch(/Settings › MCP › EARSHOT/);
    expect(off.value.earshot).toBeUndefined();
    usePrefs.setState({ earshot: true });
    const on = await call('earshot_status');
    expect(on.value.earshot).toMatchObject({ op: 'status', app: { on: true, installed: '0.4.0', decoder: 'soundfile', stemEngine: 'ready' } });
  });

  it('refuses a listen earshot could not run: not installed, or still installing', async () => {
    useStemEngine.setState({ earshotState: 'missing', earshotMessage: 'not installed', earshot: null });
    expect((await call('earshot_describe')).text).toMatch(/EARSHOT is not installed \(not installed\) — the operator installs it in Settings › MCP › INSTALL EARSHOT/);
    expect((await call('earshot_measure')).isError).toBe(true);
    useStemEngine.setState({ earshotState: 'installing' });
    expect((await call('earshot_describe')).text).toMatch(/still installing/);
  });

  it('still measures with earshot installed and its models not downloaded (measure needs none), and nothing else', async () => {
    useStemEngine.setState({ earshotState: 'missing', earshotMessage: 'earshot 0.4.0 · its models are not downloaded', earshot: { version: '0.4.0', pinned: '0.4.0', models: false, missing: ['laion/larger_clap_general'], home: '', python: '', decoder: 'soundfile' } });
    expect((await call('earshot_measure')).value.earshot.op).toBe('measure');
    expect((await call('earshot_describe')).text).toMatch(/its models are not downloaded/);
  });

  it('counts every earshot tool as a read: a STANDBY takes them and they never copy the show', () => {
    for (const t of EARSHOT_TOOLS) expect(isReadCall(t.name, {})).toBe(true);
  });
});

describe('what a listen hears', () => {
  it('hears the active song by default, its file and the whole length', async () => {
    const r = await call('earshot_describe');
    expect(r.value.earshot).toEqual({ op: 'describe', label: '"Fathom"', sides: { path: null }, args: { path: 'C:\\Music\\Fathom.wav', start: null, end: null } });
  });

  it('hears a stem from its own file, a section by name or number, and a span in song seconds', async () => {
    const v = (await call('earshot_describe', { stem: 'Vocals', section: 'chorus 2', top: 5 })).value.earshot;
    expect(v.args).toEqual({ path: 'C:\\Stems\\vocals.wav', start: 112, end: 144, top: 5 });
    expect(v.label).toBe('"Fathom" · vocals · CHORUS 2 (1:52.0–2:24.0)');
    expect((await call('earshot_measure', { section: 3, music: true })).value.earshot.args).toMatchObject({ start: 48, end: 80, music: true });
    expect((await call('earshot_find', { from: 30, to: 90.5, query: 'a vocal chop', kind: 'event' })).value.earshot).toMatchObject({
      op: 'find', label: '"Fathom" · 0:30.0–1:30.5', args: { path: 'C:\\Music\\Fathom.wav', start: 30, end: 90.5, query: 'a vocal chop', kind: 'event' },
    });
  });

  it('hears the music side of a song with timecode on the other channel (a stem needs no side)', async () => {
    expect((await call('earshot_timeline', { song: 'timecode' })).value.earshot).toMatchObject({ sides: { path: 'left' }, args: { path: 'C:\\Music\\Timecode Song.wav', detail: 'normal' } });
  });

  it('hears a stem made from the music side as it is, and one made from the stereo file (timecode in it) from the music side', async () => {
    const tc = useApp.getState().songs.find((s) => s.name === 'Timecode Song')!;
    const stems = (channel?: string) => ({ jobId: 'k', dir: 'C:\\TcStems', backend: 'demucs', model: 'htdemucs', ...(channel && { channel }), files: { drums: { path: 'C:\\TcStems\\drums.wav' } }, buffers: {}, curves: {} });
    songDataFor(tc.id).stems = stems('left');
    expect((await call('earshot_describe', { song: 'Timecode Song', stem: 'drums' })).value.earshot).toMatchObject({ sides: { path: null }, args: { path: 'C:\\TcStems\\drums.wav' } });
    songDataFor(tc.id).stems = stems();
    expect((await call('earshot_describe', { song: 'Timecode Song', stem: 'drums' })).value.earshot.sides).toEqual({ path: 'left' });
  });

  it('hears a file the operator names by its absolute path', async () => {
    const v = (await call('earshot_match', { file: 'D:\\Samples\\808 sub.flac', query: 'a distorted 808 sub bass', alts: ['a kick drum', 'a bass guitar'] })).value.earshot;
    expect(v).toMatchObject({ op: 'match', label: 'file "808 sub.flac"', args: { path: 'D:\\Samples\\808 sub.flac', query: 'a distorted 808 sub bass', alts: ['a kick drum', 'a bass guitar'] } });
  });

  it('A/B two places, each with its own side and span', async () => {
    const v = (await call('earshot_ab', { a: { section: 'CHORUS' }, b: { song: 'Timecode Song', from: 10, to: 20 }, query: 'a big chorus' })).value.earshot;
    expect(v).toMatchObject({
      op: 'ab', label: '"Fathom" · CHORUS (0:48.0–1:20.0) against "Timecode Song" · 0:10.0–0:20.0', sides: { a: null, b: 'left' },
      args: { a: 'C:\\Music\\Fathom.wav', b: 'C:\\Music\\Timecode Song.wav', a_start: 48, a_end: 80, b_start: 10, b_end: 20, query: 'a big chorus' },
    });
  });

  it('passes wait and full on, and collects a job by its number', async () => {
    expect((await call('earshot_sheet', { wait: 5, full: true, image: false })).value.earshot).toMatchObject({ op: 'sheet', wait: 5, args: { include_image: false, full: true } });
    expect((await call('earshot_result', { job: 3, wait: 30 })).value).toEqual({ earshot: { op: 'result', job: 3, wait: 30 } });
  });
});

describe('what a listen refuses, and says why', () => {
  it.each([
    [{ song: 'nothing like it' }, /no song matches "nothing like it"/],
    [{ song: 'Lost Song' }, /the audio of "Lost Song" is missing — Relink audio/],
    [{ stem: 'bass' }, /no stem "bass" — "Fathom" has vocals, drums \(or mix\)/],
    [{ song: 'Timecode Song', stem: 'vocals' }, /"Timecode Song" has no stems — Create stems first/],
    [{ section: 'OUTRO' }, /no section "OUTRO" in "Fathom" — 1 INTRO 0:00.0, 2 VERSE 0:16.0, 3 CHORUS 0:48.0, 4 CHORUS 2 1:52.0/],
    [{ section: 'CHOR' }, /section "CHOR" matches 2 — give its number/],
    [{ section: 9 }, /"Fathom" has 4 sections/],
    [{ song: 'Timecode Song', section: 1 }, /"Timecode Song" has no sections yet/],
    [{ section: 'CHORUS', from: 2 }, /give section or from \/ to, not both/],
    [{ from: 20, to: 10 }, /to must be after from/],
    [{ from: -1 }, /from must be a number of seconds/],
    [{ file: 'samples/kick.wav' }, /file must be the absolute path/],
    [{ file: 'C:\\notes.txt' }, /file must be audio .* not \.txt/],
    [{ file: 'C:\\a.wav', song: 'Fathom' }, /give file or song/],
    [{ wait: 56 }, /wait must be 0 – 55 seconds/],
    [{ volume: 3 }, /unknown argument: volume/],
  ])('%j', async (args, why) => {
    const r = await call('earshot_describe', args);
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(why);
  });

  it('checks the arguments of each listening tool', async () => {
    expect((await call('earshot_match', {})).text).toMatch(/query: a plain description/);
    expect((await call('earshot_match', { query: 'x', alts: [] })).text).toMatch(/alts: 1 – 5 descriptions/);
    expect((await call('earshot_find', { query: 'x', kind: 'loud' })).text).toMatch(/kind: one of auto, event, texture/);
    expect((await call('earshot_find', { query: 'x', top: 0 })).text).toMatch(/top: a whole number 1 – 50/);
    expect((await call('earshot_timeline', { detail: 'max' })).text).toMatch(/detail: one of low, normal, high/);
    expect((await call('earshot_ab', { a: 'Fathom', b: {} })).text).toMatch(/a: an object such as/);
    expect((await call('earshot_ab', { a: {}, b: { stem: 'bass' } })).text).toMatch(/b: no stem "bass"/);
    expect((await call('earshot_result', { job: 0 })).text).toMatch(/job must be the number/);
  });

  it('resolves a song played from the browser build as nothing it can hear', () => {
    useApp.setState({ songs: useApp.getState().songs.map((s, k) => (k === 0 ? { ...s, source: 'blob:http://localhost/123' } : s)) });
    expect(() => resolveHeard({})).toThrow(/runs in the desktop app/);
  });
});
