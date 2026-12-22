/**
 * PANIC and BLACKOUT leave the rig dark [0.64.0], through gateRuntime and ROUTING's own sends onto the wire. PANIC while a
 * deck, a live input or another source keeps ROUTING streaming switches BLACKOUT on — its zeros were overwritten by the
 * next frame — and says so; with nothing streaming it leaves BLACKOUT alone. BLACKOUT with nothing streaming sends the
 * zeros itself, once, and gives the playhead's values back when it is released, unless a PANIC sent the zeros.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetRoutingStream, routeRateTick, routingStreaming } from './routing';
import { setRouteOverride } from './gateRuntime';
import { isBlackout, panic, toggleBlackout, usePerform } from './perform';
import { pause, play, seekTo, useTransport } from './clock';
import { RT_ZERO, setExternalVals } from './realtime';
import { E } from './state';
import { PERFORM_TOOLS } from './mcpPerform';
import { clearLog, logEntries } from '@/log/log';
import { dmxChannel, gateRoute, pageRole, resetWire, wire, type WireEvent } from '@/test/gateTestKit';
import { deckSnapshot, liveRig, oscTo, resetDecks, type LiveRig } from '@/test/gateEdgesKit';

vi.mock('@/bridge/juce', async (orig) => ({ ...(await orig<typeof import('@/bridge/juce')>()), isNative: () => true, invoke: (await import('@/test/gateTestKit')).fakeInvoke }));
vi.mock('./midi', async (orig) => {
  const m = await orig<typeof import('./midi')>();
  const cc = (await import('@/test/gateTestKit')).fakeMidiPort('CC Out');
  return { ...m, midiOutput: () => cc };
});

const ROUTES = [
  gateRoute('osc'),
  gateRoute('int', { argType: 'i' }),
  gateRoute('fast', { target: 'Media server' }),
  gateRoute('cc', { kind: 'MIDI', addr: 'MIDI CC 20 · ch 1' }),
  gateRoute('dmx', { kind: 'DMX', addr: 'Art-Net U1 · Ch 5' }),
  gateRoute('off', { on: false }),
  gateRoute('other', { songId: 'another-song' }),
];
const DESTS = [{ on: true, name: 'TouchDesigner', host: '127.0.0.1', port: '9000' }, { on: true, name: 'Media server', host: '127.0.0.1', port: '9001', rateHz: 60 }];

let L: LiveRig;
let clockMs = 1000;
beforeEach(() => {
  resetDecks(); setExternalVals(null); clearLog();
  L = liveRig(ROUTES, { dests: DESTS });
  L.rated = true;
  L.perf.at(clockMs += 100_000);   // past anything an earlier test sent
  resetRoutingStream();
});
afterEach(() => {
  pageRole('off'); setExternalVals(null); resetDecks();
  L.stop();
  usePerform.setState({ blackout: false });
});

/** what each route's receiver got among some wire events: OSC arguments, CC values, DMX levels */
const osc = (es: readonly WireEvent[], id: string) => oscTo(es, `/g/${id}`).map((p) => Object.values(p.args[0] as object)[0] as number);
const cc = (es: readonly WireEvent[]) => es.flatMap((e) => (e.kind === 'midi' && e.port === 'CC Out' && e.bytes[0] === 0xb0 && e.bytes[1] === 20 ? [e.bytes[2]] : []));
const dmx = (es: readonly WireEvent[]) => es.flatMap((e) => (e.kind === 'dmx' ? [dmxChannel(e.frames, 1, 5)] : []));
const all = (es: readonly WireEvent[]) => [...osc(es, 'osc'), ...osc(es, 'int'), ...osc(es, 'fast'), ...cc(es), ...dmx(es)];
const msgs = () => logEntries().filter((e) => e.src === 'perform').map((e) => e.msg);
const PANICKED = () => `PANIC · transport stopped · ${E.kfTracks.length} tracks + routes zeroed`;
const frames = (n: number, each?: () => void) => { for (let i = 0; i < n; i++) { each?.(); L.frame(); } };

describe('PANIC while something keeps ROUTING streaming', () => {
  it.each([
    ['a deck', () => deckSnapshot(performance.now()), 'a DJ deck still streams'],
    ['the live input', () => setExternalVals({ ...RT_ZERO(), energy: 0.7 }), 'the live input still streams'],
    ['both', () => { deckSnapshot(performance.now()); setExternalVals({ ...RT_ZERO(), energy: 0.7 }); }, 'the live input and a DJ deck still stream'],
  ])('%s: BLACKOUT goes on, the LOG says why, and every send after it is a 0', (_, feed, why) => {
    feed();
    play();
    frames(30, feed);
    expect(osc(wire.events, 'osc').at(-1)).toBe(0.625);
    resetWire();
    panic();
    expect(useTransport.getState().playing).toBe(false);
    frames(60, feed);
    const got = all(wire.events);
    expect(osc(wire.events, 'osc').length).toBeGreaterThan(5);
    expect(osc(wire.events, 'fast').length).toBeGreaterThan(20);
    expect(cc(wire.events).length).toBeGreaterThan(5);
    expect(dmx(wire.events).length).toBeGreaterThan(5);
    expect(got.filter((v) => v !== 0)).toEqual([]);
    expect(isBlackout()).toBe(true);
    expect(msgs().at(-1)).toBe(`${PANICKED()} · BLACKOUT is on because ${why} — release it to send again`);
    // released: the stream's values again
    resetWire();
    toggleBlackout();
    frames(10, feed);
    expect(osc(wire.events, 'osc').at(-1)).toBe(0.625);
  });

  it('nothing streaming: as before — the zeros once, BLACKOUT as it was', () => {
    play(); frames(30); resetWire();
    panic();
    frames(60);
    expect(osc(wire.events, 'osc')).toEqual([0]);
    expect(isBlackout()).toBe(false);
    expect(msgs().at(-1)).toBe(PANICKED());
  });

  it('BLACKOUT on already: it stays on, and the line does not claim PANIC did it', () => {
    deckSnapshot(performance.now()); frames(5); toggleBlackout();
    panic();
    expect(isBlackout()).toBe(true);
    expect(msgs().at(-1)).toBe(PANICKED());
  });

  it('a STANDBY\'s PANIC is refused and touches no BLACKOUT', () => {
    deckSnapshot(performance.now());
    pageRole('standby');
    panic();
    expect(isBlackout()).toBe(false);
  });

  it('perform (MCP, the web remote) answers with the BLACKOUT it switched on', () => {
    deckSnapshot(performance.now()); frames(5);
    const tool = PERFORM_TOOLS.find((t) => t.name === 'perform')!;
    expect(tool.run({ action: 'panic' })).toEqual({ panic: true, playing: false, blackout: true });
  });
});

describe('BLACKOUT with nothing streaming', () => {
  /** played to 1 s and paused there: the rig holds what the routes last sent */
  const parked = () => { play(); frames(60); pause(); frames(10); expect(routingStreaming(false)).toBe(false); resetWire(); };

  it('on: every active route\'s 0 goes out once — OSC, a RATE destination\'s, MIDI CC, DMX; off: the playhead\'s values, once', () => {
    parked();
    toggleBlackout();
    frames(120);
    expect([osc(wire.events, 'osc'), osc(wire.events, 'int'), osc(wire.events, 'fast'), cc(wire.events), dmx(wire.events)]).toEqual([[0], [0], [0], [0], [0]]);
    expect([osc(wire.events, 'off'), osc(wire.events, 'other')]).toEqual([[], []]);
    resetWire();
    toggleBlackout();
    frames(120);
    expect([osc(wire.events, 'osc'), osc(wire.events, 'int'), osc(wire.events, 'fast'), cc(wire.events), dmx(wire.events)]).toEqual([[0.625], [1], [0.625], [79], [159]]);
  });

  it('an OVERRIDE is sent with the rest, not twice', () => {
    parked();
    setRouteOverride('osc', 0.25);
    resetWire();
    toggleBlackout();
    expect(osc(wire.events, 'osc')).toEqual([0]);
    toggleBlackout();
    expect(osc(wire.events, 'osc')).toEqual([0, 0.25]);
  });

  it('after a PANIC the outputs stay at 0 until PLAY, whichever came first', () => {
    parked();
    toggleBlackout(); panic(); resetWire();
    toggleBlackout();
    frames(30);
    expect(all(wire.events)).toEqual([]);          // BLACKOUT, PANIC, released
    toggleBlackout(); toggleBlackout();
    frames(30);
    expect(all(wire.events).filter((v) => v !== 0)).toEqual([]);   // BLACKOUT again after the PANIC, released
    play(); frames(30); pause();                   // PLAY: the outputs follow the show again
    toggleBlackout(); resetWire(); toggleBlackout();
    expect(osc(wire.events, 'osc')).toEqual([0.625]);
  });

  it('switched on while the song plays, released after the stop: nothing is sent', () => {
    play(); frames(30); toggleBlackout(); frames(10); pause(); frames(10);
    resetWire();
    toggleBlackout();
    frames(30);
    expect(all(wire.events)).toEqual([]);
  });

  it('a STANDBY copying the LIVE computer\'s BLACKOUT sends nothing, on or off — nor does it after a takeover', () => {
    seekTo(1);
    pageRole('standby');
    resetWire();
    usePerform.setState({ blackout: true });
    frames(5);
    pageRole('live');
    usePerform.setState({ blackout: false });
    frames(5);
    expect(wire.events).toEqual([]);
  });

  it('routeRateTick sends nothing of its own while nothing streams', () => {
    parked(); toggleBlackout(); resetWire();
    routeRateTick(performance.now() + 5000);
    expect(wire.events).toEqual([]);
  });
});
