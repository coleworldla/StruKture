import { beforeEach, describe, expect, it } from 'vitest';
import { sendArtnetTimecodeToTd, tdArtnetHost, tdTcSent, tdTimecodeGap } from './tdTimecodeFeed';
import { newTdClockMemory, noteTdClock, TD_ELSEWHERE_SETTLE_MS } from './showChecks/tdTimecodeGap';
import { useSettings } from '@/settings/settings';
import { outputEngineIndex, useTimecode } from './timecode';
import { useTouchDesigner } from './tdStore';

// TOUCHDESIGNER BRIDGE [0.63.1]: TIMECODE OUT is saved with each project and starts off, so a new project left the
// Strukture Timeline waiting for timecode (LOST) while SHOW CHECK said OK. These say when StruKture does not send the
// timecode the component's Clock Source reads, and switch Art-Net timecode out on for it.

const NONE = { artnet: false, any: false };
const ALL = { artnet: true, any: true };

describe('tdTimecodeGap', () => {
  it('an ART-NET clock not locked, StruKture sending no Art-Net timecode: artnet — whatever else it sends', () => {
    expect(tdTimecodeGap({ source: 'artnet', state: 'LOST' }, NONE)).toBe('artnet');
    expect(tdTimecodeGap({ source: 'artnet', state: 'FREEWHEEL' }, NONE)).toBe('artnet');
    expect(tdTimecodeGap({ source: 'artnet', state: 'LOST' }, { artnet: false, any: true })).toBe('artnet');
  });
  it('an LTC / MTC clock (its Timecode OP) not locked, StruKture sending no timecode at all: timecode', () => {
    expect(tdTimecodeGap({ source: 'timecode', state: 'LOST' }, NONE)).toBe('timecode');
    expect(tdTimecodeGap({ source: 'timecode', state: 'FREEWHEEL' }, NONE)).toBe('timecode');
    // StruKture sends some timecode: which one reaches the Timecode OP it cannot tell (SHOW CHECK's td-not-locked says the rest)
    expect(tdTimecodeGap({ source: 'timecode', state: 'LOST' }, ALL)).toBeNull();
  });
  it('nothing to say: locked, sent, a clock StruKture does not feed, no clock', () => {
    expect(tdTimecodeGap({ source: 'artnet', state: 'LOCKED' }, NONE)).toBeNull();
    expect(tdTimecodeGap({ source: 'timecode', state: 'LOCKED' }, NONE)).toBeNull();
    expect(tdTimecodeGap({ source: 'artnet', state: 'LOST' }, ALL)).toBeNull();
    expect(tdTimecodeGap({ source: 'internal', state: 'INTERNAL' }, NONE)).toBeNull();
    expect(tdTimecodeGap({ source: 'project', state: 'INTERNAL' }, NONE)).toBeNull();
    expect(tdTimecodeGap({ source: 'chop', state: 'LOST' }, NONE)).toBeNull();
    expect(tdTimecodeGap(null, NONE)).toBeNull();
    expect(tdTimecodeGap(undefined, NONE)).toBeNull();
  });
  it('another device is the show\'s clock: StruKture chases one, or one was seen feeding that kind', () => {
    expect(tdTimecodeGap({ source: 'artnet', state: 'LOST' }, NONE, { chasing: true })).toBeNull();
    expect(tdTimecodeGap({ source: 'artnet', state: 'LOST' }, NONE, { elsewhere: { artnet: true } })).toBeNull();
    expect(tdTimecodeGap({ source: 'timecode', state: 'LOST' }, NONE, { elsewhere: { timecode: true } })).toBeNull();
    // the other kind seen elsewhere says nothing of this one
    expect(tdTimecodeGap({ source: 'artnet', state: 'LOST' }, NONE, { elsewhere: { timecode: true } })).toBe('artnet');
  });
});

describe('noteTdClock — LOCKED on a kind StruKture has not sent for a while: another device feeds it', () => {
  const LOCKED_AN = { source: 'artnet', state: 'LOCKED' } as const;
  it('remembered once StruKture has sent none of it for the settle time, kept for the session', () => {
    const m = newTdClockMemory();
    expect(noteTdClock(m, LOCKED_AN, NONE, 1000)).toBe(false);
    expect(noteTdClock(m, LOCKED_AN, NONE, 1000 + TD_ELSEWHERE_SETTLE_MS - 1)).toBe(false);
    expect(noteTdClock(m, LOCKED_AN, NONE, 1000 + TD_ELSEWHERE_SETTLE_MS)).toBe(true);
    expect(m.elsewhere).toEqual({ artnet: true });
    expect(noteTdClock(m, { source: 'artnet', state: 'LOST' }, NONE, 99_000)).toBe(false);
    expect(m.elsewhere).toEqual({ artnet: true });
  });
  it('a project switched to one with TIMECODE OUT off: the component still LOCKED on what the last one sent is not counted', () => {
    const m = newTdClockMemory();
    noteTdClock(m, LOCKED_AN, ALL, 0);
    // the new project sends nothing; the component lets go within a second
    noteTdClock(m, LOCKED_AN, NONE, 500);
    noteTdClock(m, { source: 'artnet', state: 'FREEWHEEL' }, NONE, 1200);
    noteTdClock(m, { source: 'artnet', state: 'LOST' }, NONE, 6000);
    expect(m.elsewhere).toEqual({});
  });
  it('StruKture sending that kind starts the wait over; LOCKED to its own timecode is never someone else\'s', () => {
    const m = newTdClockMemory();
    noteTdClock(m, { source: 'timecode', state: 'LOST' }, NONE, 0);
    noteTdClock(m, { source: 'timecode', state: 'LOCKED' }, { artnet: false, any: true }, 10_000);
    noteTdClock(m, { source: 'timecode', state: 'LOCKED' }, NONE, 10_500);
    expect(m.elsewhere).toEqual({});
    noteTdClock(m, { source: 'timecode', state: 'LOCKED' }, NONE, 10_500 + TD_ELSEWHERE_SETTLE_MS);
    expect(m.elsewhere).toEqual({ timecode: true });
  });
});

describe('tdTcSent', () => {
  const S = { anTcOut: false, anHost: '127.0.0.1', tcOutOn: false, mtcOut: 'None' };
  it('Art-Net timecode goes out only with a Generator on and a host it can send to', () => {
    expect(tdTcSent({ ...S, anTcOut: true }, true)).toEqual(ALL);
    expect(tdTcSent({ ...S, anTcOut: true }, false)).toEqual(NONE);
    expect(tdTcSent({ ...S, anTcOut: true, anHost: '' }, true)).toEqual(NONE);
    expect(tdTcSent({ ...S, anTcOut: true, anHost: '192.168.1' }, true)).toEqual(NONE);
  });
  it('MTC needs a Generator; LTC out does not; nothing on sends nothing', () => {
    expect(tdTcSent({ ...S, mtcOut: 'StruKture MTC' }, true)).toEqual({ artnet: false, any: true });
    expect(tdTcSent({ ...S, mtcOut: 'StruKture MTC' }, false)).toEqual(NONE);
    expect(tdTcSent({ ...S, tcOutOn: true }, false)).toEqual({ artnet: false, any: true });
    expect(tdTcSent(S, true)).toEqual(NONE);
  });
});

describe('tdArtnetHost', () => {
  it('TouchDesigner\'s own IP address, 127.0.0.1 on this computer — over whatever unicast address was left', () => {
    expect(tdArtnetHost('127.0.0.1', '127.0.0.1')).toEqual({ host: '127.0.0.1' });
    expect(tdArtnetHost('', 'localhost')).toEqual({ host: '127.0.0.1' });
    expect(tdArtnetHost('127.0.0.1', '192.168.1.20')).toEqual({ host: '192.168.1.20' });
    expect(tdArtnetHost('192.168.1.50', '192.168.1.20')).toEqual({ host: '192.168.1.20' });
    expect(tdArtnetHost('10.0.0', '10.0.0.7')).toEqual({ host: '10.0.0.7' });
  });
  it('a broadcast address already set stays: TouchDesigner hears it with the rest of the show network', () => {
    expect(tdArtnetHost('10.0.0.255', '10.0.0.7')).toEqual({ host: '10.0.0.255' });
    expect(tdArtnetHost('255.255.255.255', '127.0.0.1')).toEqual({ host: '255.255.255.255' });
  });
  it('never a name: a TouchDesigner host that is one asks for its IP address', () => {
    const r = tdArtnetHost('127.0.0.1', 'td-server');
    expect(r).toEqual({ why: expect.stringContaining('type that computer\'s in Settings › TIMECODE › ART-NET TIMECODE OUT') });
  });
});

describe('sendArtnetTimecodeToTd', () => {
  const settings = (over: Partial<ReturnType<typeof useSettings.getState>['set']>) => useSettings.setState({ set: { ...useSettings.getState().set, anTcOut: false, anHost: '127.0.0.1', anPort: '6454', tcOutOn: false, mtcOut: 'None', ...over } });
  const engines = (on: (i: number) => boolean, src: (i: number) => string = (i) => (i === 0 ? 'Generator' : 'MTC')) => useTimecode.setState({ engines: useTimecode.getState().engines.map((e, i) => ({ ...e, on: on(i), src: src(i) as typeof e.src })) });
  beforeEach(() => {
    settings({});
    engines(() => false);
    useTouchDesigner.setState({ host: '127.0.0.1' });
  });

  it('switches Art-Net timecode out on, and a Generator engine when none is on: TouchDesigner on this computer gets 127.0.0.1', async () => {
    expect(outputEngineIndex()).toBe(-1);
    expect(await sendArtnetTimecodeToTd()).toBe(true);
    const s = useSettings.getState().set;
    expect([s.anTcOut, s.anHost, s.anPort]).toEqual([true, '127.0.0.1', '6454']);
    expect(outputEngineIndex()).toBe(0);
    expect(tdTcSent(s, outputEngineIndex() >= 0).artnet).toBe(true);
  });
  it('a new address goes on port 6454; the same address keeps its port', async () => {
    settings({ anHost: '192.168.1.50', anPort: '7000' });
    useTouchDesigner.setState({ host: '192.168.1.20' });
    expect(await sendArtnetTimecodeToTd()).toBe(true);
    expect([useSettings.getState().set.anHost, useSettings.getState().set.anPort]).toEqual(['192.168.1.20', '6454']);
    settings({ anHost: '192.168.1.20', anPort: '7000' });
    expect(await sendArtnetTimecodeToTd()).toBe(true);
    expect(useSettings.getState().set.anPort).toBe('7000');
    settings({ anHost: '10.0.0.255', anPort: '' });
    expect(await sendArtnetTimecodeToTd()).toBe(true);
    expect([useSettings.getState().set.anHost, useSettings.getState().set.anPort]).toEqual(['10.0.0.255', '6454']);
  });
  it('ART-NET OUT already on to an address, only the show clock missing: only the show clock starts', async () => {
    settings({ anTcOut: true, anHost: '127.0.0.1', anPort: '6455' });
    useTouchDesigner.setState({ host: '192.168.1.20' });
    const before = useSettings.getState().set;
    expect(await sendArtnetTimecodeToTd()).toBe(true);
    expect(useSettings.getState().set).toBe(before);
    expect(outputEngineIndex()).toBe(0);
  });
  it('refused before anything changes: TouchDesigner at a name, or every engine an input that is on', async () => {
    useTouchDesigner.setState({ host: 'td-server' });
    const before = useSettings.getState().set;
    expect(await sendArtnetTimecodeToTd()).toMatch(/^TouchDesigner is at td-server, and Art-Net timecode goes to an IP address/);
    expect(useSettings.getState().set).toBe(before);
    expect(outputEngineIndex()).toBe(-1);
    useTouchDesigner.setState({ host: '127.0.0.1' });
    engines(() => true, () => 'LTC');
    expect(await sendArtnetTimecodeToTd()).toBe('every timecode engine is an input that is switched on — remove one in TIMECODE so the show clock can run');
    expect(useSettings.getState().set).toBe(before);
  });
  it('already sending: nothing to do', async () => {
    settings({ anTcOut: true });
    engines((i) => i === 0);
    const before = useSettings.getState().set;
    expect(await sendArtnetTimecodeToTd()).toBe(false);
    expect(useSettings.getState().set).toBe(before);
  });
});
