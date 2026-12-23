import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ENGINES, setEngines, syncNative, tcChasing, TC_ENGINE_COUNT, useTimecode, type TcEngine } from './timecode';
import { defaultSettings, useSettings } from '@/settings/settings';

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@/bridge/juce', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/bridge/juce')>(),
  isNative: () => true,
  invoke: native.invoke,
}));

type Payload = { id: string; enabled: boolean; source: string; outputs: { mtc: boolean; artnetTimecode: boolean } };
const lastPayload = (): Payload[] => {
  const calls = native.invoke.mock.calls.filter((c) => c[0] === 'timecodeConfigure');
  return (calls.at(-1)![1] as [{ engines: Payload[] }])[0].engines;
};
const engines = (patch: Record<number, Partial<TcEngine>>): TcEngine[] => DEFAULT_ENGINES().map((en, i) => ({ ...en, on: false, ...patch[i] }));

beforeEach(() => {
  native.invoke.mockReset();
  native.invoke.mockResolvedValue({});
  useSettings.getState().replace({ ...defaultSettings(), mtcOut: 'Loopback MIDI', anHost: '2.255.255.255', tcGen: true, anTcOut: true });
  useTimecode.setState({ engines: DEFAULT_ENGINES() });
});

describe('TIMECODE engine slots', () => {
  it('there are eight, and every one reaches the native manager — ENG 5–8 used to be dropped', async () => {
    expect(TC_ENGINE_COUNT).toBe(8);
    expect(DEFAULT_ENGINES()).toHaveLength(TC_ENGINE_COUNT);
    expect(useTimecode.getState().native).toHaveLength(TC_ENGINE_COUNT);
    setEngines(engines({ 6: { on: true, src: 'Art-Net', rate: '25' } }));
    await syncNative();
    const payload = lastPayload();
    expect(payload.map((e) => e.id)).toEqual(['eng_1', 'eng_2', 'eng_3', 'eng_4', 'eng_5', 'eng_6', 'eng_7', 'eng_8']);
    expect(payload[6]).toMatchObject({ enabled: true, source: 'artnet' });
  });

  it('only the first Generator switched on carries the MTC / Art-Net outputs — a second one would send a second stream', async () => {
    setEngines(engines({ 0: { on: false, src: 'Generator' }, 2: { on: true, src: 'Generator' }, 5: { on: true, src: 'Generator' } }));
    await syncNative();
    const outputs = lastPayload().map((e) => e.outputs);
    expect(outputs[2]).toEqual({ mtc: true, artnetTimecode: true });
    expect(outputs.filter((o) => o.mtc || o.artnetTimecode)).toHaveLength(1);
  });

  it('TIMECODE OUT [0.38.0]: a Generator sends at the project rate, Art-Net has its own switch, HOLD reaches the manager', async () => {
    useSettings.getState().update('fps', '25');
    setEngines(engines({ 0: { on: true, src: 'Generator', rate: '30' }, 3: { on: true, src: 'Art-Net', rate: '30' } }));
    await syncNative();
    const call = () => (native.invoke.mock.calls.filter((c) => c[0] === 'timecodeConfigure').at(-1)![1] as [{ engines: (Payload & { smpteRate: string })[]; protocolSettings: { output: { hold: boolean } } }])[0];
    expect(call().engines[0].smpteRate).toBe('25'); // the row's own 30 is not what goes out
    expect(call().engines[3].smpteRate).toBe('30'); // an input engine keeps the rate it expects
    expect(call().protocolSettings.output.hold).toBe(true);
    useSettings.getState().update('anTcOut', false);
    useSettings.getState().update('tcHold', false);
    await syncNative();
    expect(call().engines[0].outputs).toEqual({ mtc: true, artnetTimecode: false });
    expect(call().protocolSettings.output.hold).toBe(false);
    useSettings.getState().update('mtcOut', 'None');
    await syncNative();
    expect(call().engines[0].outputs).toEqual({ mtc: false, artnetTimecode: false });
  });

  it('opening a project from before 0.38.0: its own Art-Net habit and the TIMECODE OUT defaults, never the previous project\'s', async () => {
    const { mergeSavedSettings } = await import('@/settings/settings');
    const current = { ...defaultSettings(), anTcOut: true, tcOutSource: 'generate' as const, tcHold: false, tcOutCh: '3' };
    const { anTcOut: _a, tcOutSource: _b, tcOutLevelDb: _c, tcOutCh: _d, tcHold: _e, ...old } = defaultSettings();
    const quiet = mergeSavedSettings(current, { ...old, tcGen: false, anHost: '192.168.1.40' });
    expect(quiet).toMatchObject({ anTcOut: false, tcOutSource: 'auto', tcHold: true, tcOutCh: 'both', tcOutLevelDb: -10 });
    expect(mergeSavedSettings(current, { ...old, tcGen: true, anHost: '192.168.1.40' }).anTcOut).toBe(true);
    // a 0.38.0 file keeps what it saved
    expect(mergeSavedSettings(defaultSettings(), { ...defaultSettings(), anTcOut: true, tcHold: false })).toMatchObject({ anTcOut: true, tcHold: false });
  });

  it('LTC source: AUTO generates unless the song carries a timecode side; FILE needs one; GENERATE always', async () => {
    const { tcBranchMode } = await import('./clock');
    expect(tcBranchMode({ source: 'auto', side: 'auto' }, null)).toBe('generate');
    expect(tcBranchMode({ source: 'auto', side: 'left' }, null)).toBe('generate'); // a forced side does not make a stereo song's music timecode
    expect(tcBranchMode({ source: 'auto', side: 'auto' }, 'right')).toBe('file');
    expect(tcBranchMode({ source: 'auto', side: 'auto' }, null, true)).toBe('file');
    expect(tcBranchMode({ source: 'file', side: 'left' }, null)).toBe('file');
    expect(tcBranchMode({ source: 'file', side: 'auto' }, null)).toBeNull();
    expect(tcBranchMode({ source: 'generate', side: 'auto' }, 'left')).toBe('generate');
    expect(tcBranchMode({ side: 'auto' }, 'left')).toBe('file'); // a config from before 0.38.0: the file's side
  });

  it('a project from before 0.38.0 keeps sending Art-Net timecode where Local generator and a host sent it', () => {
    const { anTcOut: _drop, ...old } = defaultSettings();
    useSettings.getState().replace({ ...old, tcGen: true, anHost: '192.168.1.40' } as never);
    expect(useSettings.getState().set.anTcOut).toBe(true);
    useSettings.getState().replace({ ...old, tcGen: false, anHost: '192.168.1.40' } as never);
    expect(useSettings.getState().set.anTcOut).toBe(false);
    expect(defaultSettings().anTcOut).toBe(false); // a new project sends nothing until switched on
    expect(useSettings.getState().set).toMatchObject({ tcOutSource: 'auto', tcOutLevelDb: -10, tcOutCh: 'both', tcHold: true });
  });

  it('RE-OPEN MTC PORT [0.39.0]: two configures, MTC off then on — no setting changed, nothing marked unsaved', async () => {
    const { reopenMtcOut } = await import('./timecode');
    const { useProject } = await import('./projectStore');
    const { logEntries } = await import('@/log/log');
    setEngines(engines({ 0: { on: true, src: 'Generator' } }));
    await syncNative();
    native.invoke.mockClear();
    useProject.setState({ dirty: false });
    const before = JSON.stringify(useSettings.getState().set);
    await reopenMtcOut();
    const sent = native.invoke.mock.calls.filter((c) => c[0] === 'timecodeConfigure').map((c) => (c[1] as [{ engines: Payload[] }])[0].engines[0].outputs.mtc);
    expect(sent).toEqual([false, true]);
    expect(JSON.stringify(useSettings.getState().set)).toBe(before);
    expect(useProject.getState().dirty).toBe(false);
    expect(logEntries().at(-1)).toMatchObject({ level: 'info', src: 'timecode', msg: 'MTC output re-opened' });
    // and the next ordinary sync sends nothing new
    native.invoke.mockClear();
    await syncNative();
    expect(native.invoke.mock.calls.filter((c) => c[0] === 'timecodeConfigure')).toHaveLength(0);
  });

  it('a setting changed while a configure is on its way goes out right after it, once [0.64.0]', async () => {
    const configures = () => native.invoke.mock.calls.filter((c) => c[0] === 'timecodeConfigure').map((c) => (c[1] as [{ engines: Payload[]; protocolSettings: { artnet: { host: string } } }])[0]);
    setEngines(engines({ 0: { on: true, src: 'Generator' } }));
    await syncNative();
    native.invoke.mockClear();
    let land = () => {};
    native.invoke.mockImplementation((name: string) => (name === 'timecodeConfigure' && configures().length === 1 ? new Promise((r) => { land = () => r({}); }) : Promise.resolve({})));
    useSettings.getState().update('tcHold', false);
    const first = syncNative();
    useSettings.getState().update('anHost', '10.0.0.7');
    void syncNative();
    useSettings.getState().update('mtcOut', 'None');
    void syncNative();
    expect(configures()).toHaveLength(1);
    land();
    await first;
    expect(configures()).toHaveLength(2);
    expect(configures()[1].protocolSettings.artnet.host).toBe('10.0.0.7');
    expect(configures()[1].engines[0].outputs).toEqual({ mtc: false, artnetTimecode: true });
    await syncNative();
    expect(configures()).toHaveLength(2);
  });

  it('a configure the host refuses is tried again once for a change made meanwhile, never in a loop [0.64.0]', async () => {
    const configures = () => native.invoke.mock.calls.filter((c) => c[0] === 'timecodeConfigure').length;
    await new Promise((r) => setTimeout(r, 20));   // the settings of the setup above reach the host first
    setEngines(engines({ 0: { on: true, src: 'Generator' } }));
    await syncNative();
    native.invoke.mockReset();
    native.invoke.mockRejectedValue(new Error('no answer'));
    const set = (p: object) => useSettings.setState((s) => ({ set: { ...s.set, ...p } }));   // (no sync of its own)
    set({ tcHold: false });
    const first = syncNative();
    set({ anHost: '10.0.0.7' });
    await syncNative();
    await first;
    await new Promise((r) => setTimeout(r, 20));
    expect(configures()).toBe(2);
  });

  it.each([['192.168.1', false], ['', false], ['stage-', false], ['192.168.1.40', true], ['stage-pc', true]])('Art-Net timecode to "%s": sent %s — a host still being typed never reaches the sender [0.64.0]', async (host, sent) => {
    useSettings.getState().update('anHost', host);
    setEngines(engines({ 0: { on: true, src: 'Generator' } }));
    await syncNative();
    expect(lastPayload()[0].outputs).toEqual({ mtc: true, artnetTimecode: sent });
  });

  it('an input engine past slot 4 can chase (FOLLOW)', () => {
    useTimecode.setState({ engines: engines({ 5: { on: true, src: 'MTC (MIDI device)', follow: true } }) });
    expect(tcChasing()).toBe(true);
  });
});
