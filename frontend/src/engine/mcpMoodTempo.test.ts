/**
 * set_mood and set_tempo [0.41.0] (P11): a MOODS fader and the TEMPO slider over MCP, as the fader and the slider move
 * them — no undo step, the call its one LOG line — so a model can run the UNREAL BRIDGE test unattended. With FOLLOW THE
 * MODEL on, set_mood opens MOODS; TEMPO lives in the transport bar, always on screen, so set_tempo brings only the LOG.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleMcpRequest, resetFollowReads } from './mcp';
import { pause, play, rate, setRateV, useTransport } from './clock';
import { useMoods, type Mood } from './moods';
import { undoDepth } from './notes';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { hasPanel } from '@/dock/tree';
import { clearLog, logEntries } from '@/log/log';

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { isError: r.isError, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};
const isOpen = (key: Parameters<typeof hasPanel>[1]) => { const d = useApp.getState().dock; return !!d.floats[key] || hasPanel(d.layout, key); };
const mood = (id: string, name: string, weight = 0): Mood => ({ id, name, color: '#fff', weight, mods: {} });
const settle = () => new Promise((r) => setTimeout(r, 30));

beforeEach(() => {
  useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().choosePreset('STUDIO');
  usePrefs.setState({ mcpFollow: false, mcpDev: false });
  useMoods.setState({ moods: [mood('m1', 'Chaos'), mood('m2', 'Calm', 0.5), mood('m3', 'Twin'), mood('m4', 'twin')] });
  useTransport.setState({ playing: false });
  setRateV(100);
  resetFollowReads();
  clearLog();
});
afterEach(() => { setRateV(100); });

describe('set_mood: a MOODS fader', () => {
  it('by name or id, 0–1, as the fader: no undo step, one LOG line; FOLLOW opens MOODS', async () => {
    usePrefs.setState({ mcpFollow: true });
    expect(isOpen('moods')).toBe(false);
    const depth = undoDepth(), logged = logEntries().length;
    const r = await call('set_mood', { mood: 'chaos', weight: 0.4 });
    expect(r.isError).toBe(false);
    expect(r.value).toEqual({ id: 'm1', name: 'Chaos', weight: 0.4, moodsUp: ['Chaos', 'Calm'] });
    expect(useMoods.getState().moods[0].weight).toBe(0.4);
    expect(undoDepth()).toBe(depth);
    expect(logEntries().slice(logged).map((e) => [e.src, e.msg.replace(/ · \d+ ms/, '')])).toEqual([['mcp', 'set_mood {"mood":"chaos","weight":0.4}']]);
    await vi.waitFor(() => expect(isOpen('moods')).toBe(true));
    expect((await call('set_mood', { mood: 'm2', weight: 0 })).value).toEqual({ id: 'm2', name: 'Calm', weight: 0, moodsUp: ['Chaos'] });
  });

  it('refuses a mood it cannot name for sure and a weight out of range, and changes nothing', async () => {
    expect((await call('set_mood', { mood: 'Nope', weight: 1 })).value).toBe('no mood "Nope" — the moods are "Chaos", "Calm", "Twin", "twin"');
    expect((await call('set_mood', { mood: 'TWIN', weight: 1 })).value).toBe('2 moods are named "TWIN" — pass the id (get_moods lists them)');
    expect((await call('set_mood', { mood: 'Chaos', weight: 1.5 })).value).toBe('weight must be a number from 0 to 1 (0 = off)');
    expect((await call('set_mood', { mood: 'Chaos' })).value).toBe('weight must be a number from 0 to 1 (0 = off)');
    expect((await call('set_mood', { mood: 'Chaos', weight: 1, fader: 2 })).isError).toBe(true);
    expect(useMoods.getState().moods.map((m) => m.weight)).toEqual([0, 0.5, 0, 0]);
    useMoods.setState({ moods: [] });
    expect((await call('set_mood', { mood: 'Chaos', weight: 1 })).value).toBe('no mood "Chaos" — there are none yet (MOODS › + MOOD adds one)');
  });
});

describe('set_tempo: the TEMPO slider', () => {
  it('whole percent 50–150, as the slider: get_transport reads it back; no undo step, one LOG line; FOLLOW brings the LOG only', async () => {
    usePrefs.setState({ mcpFollow: true });
    const depth = undoDepth(), logged = logEntries().length;
    const view = () => { const d = useApp.getState().dock; return JSON.stringify([d.layout, Object.keys(d.floats).filter((k) => k !== 'log').sort(), d.maxPanel]); };
    const before = view();
    const r = await call('set_tempo', { percent: 110.4 });
    expect(r.isError).toBe(false);
    expect(r.value).toEqual({ percent: 110, rate: 1.1, playing: false });
    expect(rate()).toBe(1.1);
    expect(undoDepth()).toBe(depth);
    expect(logEntries().slice(logged).map((e) => [e.src, e.msg.replace(/ · \d+ ms/, '')])).toEqual([['mcp', 'set_tempo {"percent":110.4}']]);
    expect((await call('get_transport')).value).toMatchObject({ rateV: 110, rate: 1.1 });
    await vi.waitFor(() => expect(isOpen('log')).toBe(true));
    await settle();
    // nothing but the LOG came into view: the slider is in the transport bar
    expect(view()).toBe(before);
  });

  it('playing: the song goes on at the new speed, and the LOG has one TEMPO line where it changed — no stop, no play [0.41.0]', async () => {
    play();
    expect(useTransport.getState().playing).toBe(true);
    const logged = logEntries().length;
    const r = await call('set_tempo', { percent: 110 });
    expect(r.value).toEqual({ percent: 110, rate: 1.1, playing: true });
    expect(useTransport.getState().playing).toBe(true);
    const lines = logEntries().slice(logged).map((e) => [e.src, e.msg.replace(/ · \d+ ms/, '')]);
    expect(lines).toEqual([['transport', expect.stringMatching(/^TEMPO 110 % @ \d+:\d\d\.\d\d$/)], ['mcp', 'set_tempo {"percent":110}']]);
    // the slider dragged while playing: one line, the newest speed, ×N — never a stop and a play a step
    const before = logEntries().length;
    for (const v of [111, 112, 113, 114]) setRateV(v);
    const drag = logEntries().slice(before);
    expect(drag).toHaveLength(1);
    expect(drag[0]).toMatchObject({ src: 'transport' });
    expect(drag[0].msg).toMatch(/^TEMPO 114 % @ \d+:\d\d\.\d\d ×4$/);
    expect(logEntries().slice(logged).some((e) => e.src === 'transport' && /^(stop|play) @/.test(e.msg))).toBe(false);
    expect(rate()).toBe(1.14);
    pause();
  });

  it('the tool says what the LOG shows', async () => {
    const tool = ((await handleMcpRequest('tools/list', undefined)) as { tools: { name: string; description: string }[] }).tools.find((t) => t.name === 'set_tempo')!;
    expect(tool.description).toMatch(/The call is one LOG line; while the song plays the transport adds one more, as the slider does: TEMPO 110 % @ 0:50\.20/);
    expect(tool.description).not.toMatch(/the call is one LOG line\.$/);
  });

  it('refuses a speed the slider does not have, and changes nothing', async () => {
    for (const percent of [49, 151, '120', null]) expect((await call('set_tempo', { percent })).value).toBe('percent must be a number from 50 to 150 (100 = the song\'s own speed)');
    expect((await call('set_tempo', {})).value).toBe('percent must be a number from 50 to 150 (100 = the song\'s own speed)');
    expect(useTransport.getState().rateV).toBe(100);
  });
});
