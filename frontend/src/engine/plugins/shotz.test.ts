/**
 * The SHOTZ plugin [0.52.0] — SHOTZ's status protocol 1 as ext:shotz lanes (SHOTZ's docs/build/wave10-strukture-plugin.md
 * §8, tests 1–15, and Prompt 3's §7).
 *
 * `../__fixtures__/shotz-status.golden.json` is a byte-for-byte copy of SHOTZ's
 * `docs/build/wave10-strukture-plugin-golden.json`, copied 2026-11-02,
 * sha256 1ad1cbe4cac88855f94d62f15a7168b81d3ec8b308c7299b5e16ef3a55fe2b0a (200 lines, 198 messages): recorded from SHOTZ's
 * real `out.strukture` node, with the exact OSC type tags SHOTZ sends.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../oscIn', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../oscIn')>();
  return { ...actual, openOscReceiver: vi.fn(actual.openOscReceiver) };
});

import { analyzerLaneForAddress, analyzerLaneState, analyzersLive, analyzerVal, registerAnalyzer, resetAnalyzers } from '../analyzers';
import { closeOscReceiver, ingestOscEvent, injectOscIn, openOscReceiver, openOscReceivers, oscReceiverOpen, resetOscIn } from '../oscIn';
import { eventsFromBatch } from '../laneCapture';
import { E } from '../state';
import { useApp, type Song } from '@/store/app';
import { setAudioSlicePrefs, setShotzPrefs, usePrefs } from '@/persist/prefs';
import { clearLog, logEntries } from '@/log/log';
import { settingsRows, useSettings } from '@/settings/settings';
import { audioSlicePlugin, AUDIOSLICE_DEFAULTS } from './audioslice';
import golden from '../__fixtures__/shotz-status.golden.json';
import {
  checkShotzReceiver, readShotzSettings, readShotzValue, resetShotzForTests, setShotz, SHOTZ_DEFAULTS, shotzLanes, shotzLineTick, shotzPlugin, shotzPortProblem,
  shotzSessionsForTests, shotzSettings, shotzStatusLine, syncShotz, useShotz, type ShotzSettings,
} from './shotz';

const ACTIVE = 'song_0123456789ab';
const OTHER = 'song_bbbbbbbbbbbb';
const P = '/shotz/status/';
const cfg = (p: Partial<ShotzSettings> = {}) => setShotzPrefs({ ...SHOTZ_DEFAULTS, on: true, ...p });
const val = (key: string, at: number) => analyzerVal(`ext:shotz.${key}`, at);
const hits = (key: string) => analyzerLaneState(`ext:shotz.${key}`).hits;
const say = (address: string, args: unknown[], at: number, src = 'shotz') => injectOscIn([{ address: P + address, args, src }], at);
const line = (at: number) => shotzStatusLine(at);
const logs = () => logEntries().map((e) => String(e.msg));
const laneOf = (key: string) => shotzLanes(shotzSettings()).find((l) => l.key === key)!;
const rx = vi.mocked(openOscReceiver);

beforeEach(() => {
  resetOscIn();
  resetAnalyzers();
  resetShotzForTests();
  setShotzPrefs(SHOTZ_DEFAULTS);
  setAudioSlicePrefs(AUDIOSLICE_DEFAULTS);
  usePrefs.setState((s) => ({ oscInPort: 9010, shotzBridge: { ...s.shotzBridge, on: false }, unrealBridge: { ...s.unrealBridge, port: 47930 } }));
  E.songId = ACTIVE;
  useApp.setState({ songs: [{ id: ACTIVE, name: 'Golden Song' }, { id: OTHER, name: 'B Side' }] as unknown as Song[] });
  rx.mockClear();
  clearLog();
});

afterEach(() => {
  resetShotzForTests();
  E.songId = null;
});

describe('SHOTZ plugin lanes (spec §8)', () => {
  it('1: off, every lane reads 0; the plugin is registered while off', () => {
    say('program', [3, 16], 1000);
    say('cam/3', [1], 1000);
    for (const l of shotzLanes(shotzSettings())) expect(val(l.key, 1000)).toBe(0);
    expect(shotzPlugin.enabled()).toBe(false);
    expect(analyzerLaneForAddress(`${P}cut`)?.plugin.id).toBe('shotz');
  });

  it('2: program is camera ÷ camera lanes, cam/<n> 1 while on program; i and f read alike', () => {
    cfg();
    say('program', [3, 16], 1000);
    say('cam/3', [1], 1000);
    say('cam/2', [0], 1000);
    expect(val('program', 1000)).toBeCloseTo(3 / 16, 9);
    expect(val('cam3', 1000)).toBe(1);
    expect(val('cam2', 1000)).toBe(0);
    say('program', [3.0, 16], 1100);
    expect(val('program', 1100)).toBeCloseTo(3 / 16, 9);
    say('program', [20, 16], 1200);                       // a camera above SHOTZ's camera lanes reads as the top one
    expect(val('program', 1200)).toBe(1);
    say('program', [2, 0], 1300);                         // no count: the plugin's own camera lanes
    expect(val('program', 1300)).toBeCloseTo(2 / 16, 9);
  });

  it('3: a level reads 0 2 001 ms after its last message', () => {
    cfg();
    say('program', [3, 16], 1000);
    expect(val('program', 3000)).toBeCloseTo(3 / 16, 9);
    expect(val('program', 3001)).toBe(0);
  });

  it('4: one hit per newer cutSeq per session, whichever path brought it', () => {
    cfg();
    say('cut', [3, 5, '12', 4.5, 77], 1000);
    say('cut', [2, 4, '11', 4.0, 77], 1100);                // older, reordered: dropped
    expect(hits('cut')).toBe(1);
    expect(val('cut', 1000)).toBe(1);
    expect(val('cut', 1350)).toBe(0);
    // a restarted sender: a new session starts at 1 — with its hello after, or before, in the same batch
    injectOscIn([{ address: `${P}cut`, args: [1, 1, '', -1, 88], src: 'shotz' }, { address: `${P}hello`, args: ['SHOTZ', '1.0.0', 1, 88], src: 'shotz' }], 2000);
    expect(hits('cut')).toBe(2);
    injectOscIn([{ address: `${P}hello`, args: ['SHOTZ', '1.0.0', 1, 99], src: 'shotz' }, { address: `${P}cut`, args: [1, 1, '', -1, 99], src: 'shotz' }], 2100);
    expect(hits('cut')).toBe(3);
    // the same cut by both paths: one hit
    say('cut', [4, 2, '13', 6, 99], 2200, 'shotz');
    say('cut', [4, 2, '13', 6, 99], 2210, 'shotz-bridge');
    expect(hits('cut')).toBe(4);
  });

  it('4: two senders on two paths count every cut twice and say so', () => {
    cfg();
    injectOscIn([{ address: `${P}cut`, args: [1, 1, '1', 1, 111], src: 'shotz' }, { address: `${P}cut`, args: [1, 1, '1', 1, 222], src: 'shotz-bridge' }], 1000);
    expect(hits('cut')).toBe(2);
    injectOscIn([{ address: `${P}cut`, args: [2, 2, '2', 2, 111], src: 'shotz' }, { address: `${P}cut`, args: [2, 2, '2', 2, 222], src: 'shotz-bridge' }], 2000);
    expect(hits('cut')).toBe(4);
    expect(line(2000)).toEqual({ text: 'SHOTZ status arrives over UDP 9120 and the SHOTZ BRIDGE: in SHOTZ send to this computer one way only', fg: '#ffc94d' });
  });

  it('4: two senders on one path, heard by hello only, are told within 7.5 s; a restart is not', () => {
    cfg();
    say('hello', ['SHOTZ', '1.0.0', 1, 111], 0);
    say('hello', ['SHOTZ', '1.0.0', 1, 222], 2500);
    say('hello', ['SHOTZ', '1.0.0', 1, 111], 5000);
    expect(line(5000).text).not.toContain('two SHOTZ senders');   // 2 alternations so far
    say('hello', ['SHOTZ', '1.0.0', 1, 222], 7500);
    expect(line(7500).text).toBe('two SHOTZ senders: each cut counts twice — one StruKture Status Out per computer');
    resetShotzForTests();
    cfg();
    say('hello', ['SHOTZ', '1.0.0', 1, 333], 20000);
    say('hello', ['SHOTZ', '1.0.0', 1, 444], 25000);
    say('hello', ['SHOTZ', '1.0.0', 1, 444], 30000);
    expect(line(30000).text).not.toContain('two SHOTZ senders');
  });

  it('4 [with SHOTZ]: a feed the SHOTZ BRIDGE hands back (A → B → A within 20 s) is never two senders', () => {
    cfg();
    const hi = (session: number, at: number) => say('hello', ['SHOTZ', '1.0.0', 1, session], at, 'shotz-bridge');
    hi(111, 0); hi(111, 5000);                              // A feeds, then drops
    hi(222, 6000); hi(222, 11000);                          // B takes the feed
    hi(111, 15000); hi(111, 20000); hi(111, 25000);         // A is back within 20 s and takes it back
    for (const t of [6000, 11000, 15000, 20000, 25000]) expect([t, line(t).text]).not.toEqual([t, expect.stringContaining('two SHOTZ senders')]);
    expect(line(15000).text).toContain('via SHOTZ BRIDGE');
  });

  it('4 [with SHOTZ]: A → B → A → B spread over 13.5 s is not two senders; the same within 7.5 s is', () => {
    cfg();
    const hi = (session: number, at: number) => say('hello', ['SHOTZ', '1.0.0', 1, session], at);
    hi(111, 0); hi(222, 4500); hi(111, 9000); hi(222, 13500);
    expect(line(13500).text).not.toContain('two SHOTZ senders');
    hi(111, 15000);                                          // the 4th alternation: 3 within the last 12 s
    expect(line(15000).text).toBe('two SHOTZ senders: each cut counts twice — one StruKture Status Out per computer');
    expect(line(16000 + 12000).text).not.toContain('two SHOTZ senders');   // no alternation for 12 s: it clears
  });

  it('4: 5 000 sessions in one batch keep the session memory at 8', () => {
    cfg();
    injectOscIn(Array.from({ length: 5000 }, (_, i) => ({ address: `${P}hello`, args: ['SHOTZ', '1.0.0', 1, i], src: 'shotz' })), 1000);
    expect(shotzSessionsForTests()).toBe(8);
  });

  it('4a: readValue answers a message the same way twice', () => {
    cfg();
    const cut = [3, 1, '1', 2, 77];
    expect(readShotzValue(laneOf('cut'), cut, 1000)).toBe(1);
    expect(readShotzValue(laneOf('cut'), cut, 1000)).toBe(1);
    const song = ['Golden Song', ACTIVE, 1];
    expect(readShotzValue(laneOf('same'), song, 1000)).toBe(1);
    E.songId = OTHER;
    expect(readShotzValue(laneOf('same'), song, 1000)).toBe(1);
    const armed = [1];
    expect(readShotzValue(laneOf('armed'), armed, 1000)).toBe(1);
    expect(readShotzValue(laneOf('armed'), armed, 1000)).toBe(1);
  });

  it('4b: a song message gates only the cuts after it in a batch, and a second read agrees', () => {
    cfg();
    const first = [{ address: `${P}cut`, args: [3, 1, '1', 2, 77], src: 'shotz' }, { address: `${P}song`, args: ['B Side', OTHER, 2], src: 'shotz' }];
    injectOscIn(first, 1000);
    expect(hits('cut')).toBe(1);
    expect(readShotzValue(laneOf('cut'), first[0].args, 1000)).toBe(1);
    const second = [{ address: `${P}song`, args: ['B Side', OTHER, 2], src: 'shotz' }, { address: `${P}cut`, args: [4, 2, '2', 3, 77], src: 'shotz' }];
    injectOscIn(second, 1100);
    expect(hits('cut')).toBe(1);
    expect(readShotzValue(laneOf('cut'), second[1].args, 1100)).toBeNull();
  });

  it('5: standby is a 150 ms pulse, whatever its time', () => {
    cfg();
    say('standby', [2, '1', -0.5], 1000);
    expect(val('standby', 1000)).toBe(1);
    expect(val('standby', 1150)).toBe(0);
  });

  it('6: Same song only — another song gates program, CAM, cut and next; the title rule for an unlinked song', () => {
    cfg();
    say('song', ['T', 'song_aaaaaaaaaaaa', 1], 1000);       // an id this show does not have, a title that is not the active song
    say('program', [3, 16], 1000);
    say('cam/3', [1], 1000);
    say('cut', [3, 1, '1', 2, 77], 1000);
    say('next', [4, '2', 2], 1000);
    expect([val('program', 1000), val('cam3', 1000), hits('cut'), val('next', 1000)]).toEqual([0, 0, 0, 0]);
    say('song', ['Golden Song', ACTIVE, 1], 1100);
    say('program', [3, 16], 1100);
    expect(val('program', 1100)).toBeCloseTo(3 / 16, 9);
    expect(val('same', 1100)).toBe(1);
    for (const title of ['Golden Song', 'Golden Song_TC_06150000']) {
      say('song', [title, '', 1], 1200);
      say('cam/3', [1], 1200);
      expect(val('same', 1200)).toBe(1);
      expect(val('cam3', 1200)).toBe(1);
    }
    say('song', ['B Side', OTHER, 2], 1300);
    say('cam/3', [1], 1300);
    say('preview', [3, 16], 1300);
    expect(val('cam3', 1300)).toBe(0);
    expect(val('preview', 1300)).toBeCloseTo(3 / 16, 9);   // the gate is never on preview
  });

  it('6b: an alternate id matches when it is the active song\'s id', () => {
    cfg();
    E.songId = 'song_aaaaaaaaaaaa_k3x9q2m';
    useApp.setState({ songs: [{ id: 'song_aaaaaaaaaaaa_k3x9q2m', name: 'Alt' }] as unknown as Song[] });
    say('song', ['Alt', 'song_aaaaaaaaaaaa_k3x9q2m', 1], 1000);
    expect(val('same', 1000)).toBe(1);
    say('song', ['Alt', 'song_aaaaaaaaaaaa', 1], 1100);      // the base id is another id
    expect(val('same', 1100)).toBe(1);                       // … but the title rule still finds the song
  });

  it('7: Live cuts only — armed 0 gates, armed 1 opens; before any armed it is closed', () => {
    cfg({ liveOnly: true });
    say('program', [3, 16], 1000);
    expect(val('program', 1000)).toBe(0);
    say('armed', [0], 1100);
    say('cut', [3, 1, '1', 2, 77], 1100);
    expect(hits('cut')).toBe(0);
    say('armed', [1], 1200);
    say('cut', [3, 2, '1', 2, 77], 1200);
    say('program', [3, 16], 1200);
    expect(hits('cut')).toBe(1);
    expect(val('program', 1200)).toBeCloseTo(3 / 16, 9);
    expect(val('armed', 1200)).toBe(1);
  });

  it('8: next ramps over the last nearSec seconds; an unknown time or no camera reads 0', () => {
    cfg({ nearSec: 4 });
    say('next', [3, '24', 2], 1000);
    expect(val('next', 1000)).toBeCloseTo(0.5, 9);
    say('next', [3, '24', -1], 1100);
    expect(val('next', 1100)).toBe(0);
    say('next', [0, '', 1], 1200);
    expect(val('next', 1200)).toBe(0);
  });

  it('9: settings normalise; lanes() is 8 + cameras (+ cameras with preview lanes)', () => {
    expect(readShotzSettings(undefined)).toEqual(SHOTZ_DEFAULTS);
    expect(readShotzSettings({ on: 'yes', listenPort: 70000, maxCameras: 65, nearSec: 0.2, previewLanes: 1, sameSongOnly: 'no', liveOnly: 1, keepStreaming: 'true' })).toEqual(SHOTZ_DEFAULTS);
    expect(readShotzSettings({ maxCameras: 3.5 }).maxCameras).toBe(16);
    expect(readShotzSettings({ listenPort: '1023', maxCameras: '8', nearSec: '2.5', sameSongOnly: false }).listenPort).toBe('1023');   // kept: refused by shotzPortProblem
    expect(readShotzSettings({ maxCameras: 8, nearSec: 2.5, sameSongOnly: false })).toMatchObject({ maxCameras: 8, nearSec: 2.5, sameSongOnly: false });
    expect(shotzLanes(readShotzSettings({ maxCameras: 16 })).length).toBe(24);
    expect(shotzLanes(readShotzSettings({ maxCameras: 16, previewLanes: true })).length).toBe(40);
    expect(shotzPlugin.capture).toBe(false);
  });

  it('10: protocol 2 asks for an update; the lanes still read', () => {
    cfg();
    say('state', [2, 'chase', 1, 0, 0, 0], 1000);
    say('program', [3, 16], 1000);
    expect(line(1000)).toEqual({ text: 'SHOTZ sends protocol v2: update the SHOTZ plugin', fg: '#ffc94d' });
    expect(val('program', 1000)).toBeCloseTo(3 / 16, 9);
  });
});

describe('SHOTZ plugin receiver (test 11)', () => {
  it('a port change closes the old receiver and opens the new one', async () => {
    cfg({ listenPort: '9121' });
    await syncShotz();
    expect(oscReceiverOpen(9121)).toBe(true);
    setShotz({ listenPort: '9122' });
    await syncShotz();
    expect(oscReceiverOpen(9121)).toBe(false);
    expect(oscReceiverOpen(9122)).toBe(true);
    setShotz({ on: false });
    await syncShotz();
    expect(oscReceiverOpen(9122)).toBe(false);
    expect(logs()).toContain('SHOTZ plugin — lanes off');
  });

  it('never opens or closes a refused port, and says why in red', async () => {
    await openOscReceiver(9300, 'incoming:9300');
    const cases: [number, string][] = [
      [9010, 'OSC INCOMING is set to 9010'],
      [9722, 'AudioSlice listens on 9722'],
      [9300, 'incoming:9300 has it open'],
      [9110, 'SHOTZ listens for StruKture\'s TIME stream on 9110'],
      [47959, 'the BACKUP uses 47950 and 47959'],
      [6454, 'Art-Net uses 6454'],
      [50001, 'DECK SYNC (Pro DJ Link) uses 50000 to 50002 and 12523'],
      [1023, 'a port is a whole number from 1024 to 65535'],
    ];
    for (const [port, why] of cases) {
      cfg({ listenPort: String(port) });
      await syncShotz();
      expect(shotzPortProblem(port, [])).toBe(port === 9010 || port === 9722 || port === 9300 ? '' : why);
      expect(line(1e9)).toEqual({ text: `UDP ${port} cannot be used (${why}): pick another port`, fg: '#f36f7c' });
      expect(logs()).toContain(`SHOTZ plugin — UDP ${port} cannot be used (${why}) — pick another port in Settings › PLUGINS`);
    }
    expect(rx.mock.calls.filter((c) => c[1] === 'shotz')).toEqual([]);
    setShotz({ on: false });
    await syncShotz();
    expect(openOscReceivers()).toEqual([{ port: 9300, label: 'incoming:9300' }]);
  });

  it('the Listen port row applies on Enter or blur only', () => {
    const rows = settingsRows('plugins', useSettings.getState());
    const at = rows.findIndex((r) => r.kind === 'head' && (r as { label: string }).label === 'SHOTZ');
    const port = rows.slice(at).find((r) => r.kind === 'text' && r.label === 'Listen port');
    expect(port).toMatchObject({ kind: 'text', commit: 'blur', val: '9120' });
  });

  it('three port changes in a row open the last one only', async () => {
    cfg({ listenPort: '9121' });
    const a = syncShotz();
    setShotz({ listenPort: '9122' });
    void syncShotz();
    setShotz({ listenPort: '9123' });
    await syncShotz();
    await a;
    expect(rx.mock.calls.filter((c) => c[1] === 'shotz').map((c) => c[0])).toEqual([9121, 9123]);
    expect(openOscReceivers()).toEqual([{ port: 9123, label: 'shotz' }]);
    expect(logs().filter((m) => m.includes('9122'))).toEqual([]);
  });

  it('a port another part moved onto stays open for it when the plugin lets go', async () => {
    cfg({ listenPort: '9121' });
    await syncShotz();
    usePrefs.setState({ oscInPort: 9121 });
    setShotz({ on: false });
    await syncShotz();
    expect(oscReceiverOpen(9121)).toBe(true);
    expect(logs().filter((m) => m.startsWith('SHOTZ plugin — UDP 9121 is now used elsewhere'))).toEqual(['SHOTZ plugin — UDP 9121 is now used elsewhere (OSC INCOMING is set to 9121): left open for it — pick another port in Settings › PLUGINS']);
  });

  it('a receiver that fails is said, in the LOG and in red', async () => {
    rx.mockResolvedValueOnce({ ok: false, error: 'port in use' });
    cfg();
    await syncShotz();
    expect(line(1e9)).toEqual({ text: 'could not listen on UDP 9120 · port in use: pick another port', fg: '#f36f7c' });
    expect(logs()).toContain('SHOTZ plugin — could not listen on UDP 9120 · port in use — pick another port in Settings › PLUGINS');
  });

  it('Settings redraw: useShotz moves on the first message, a refusal and 2 s of silence', async () => {
    cfg();
    await syncShotz();
    let rev = useShotz.getState().rev;
    say('state', [1, 'chase', 1, 0, 0, 0], 1000);
    expect(useShotz.getState().rev).toBeGreaterThan(rev);
    rev = useShotz.getState().rev;
    shotzLineTick(3001);
    expect(useShotz.getState().rev).toBeGreaterThan(rev);
    rev = useShotz.getState().rev;
    shotzLineTick(3500);
    expect(useShotz.getState().rev).toBe(rev);               // nothing changed: no redraw
    setShotz({ listenPort: '9010' });
    await syncShotz();
    expect(useShotz.getState().rev).toBeGreaterThan(rev);
    expect(line(1e9)).toEqual({ text: 'UDP 9010 cannot be used (OSC INCOMING is set to 9010): pick another port', fg: '#f36f7c' });
  });

  it('[review] a port another part moved onto and off again: the plugin opens it again once it is closed under it', async () => {
    cfg({ listenPort: '9121' });
    await syncShotz();
    usePrefs.setState({ oscInPort: 9121 });                 // OSC INCOMING moved onto the plugin's port
    await syncShotz();
    expect(oscReceiverOpen(9121)).toBe(true);                // left open for it
    await openOscReceiver(9121, 'incoming:9121');            // OSC INCOMING shares the open receiver
    usePrefs.setState({ oscInPort: 9010 });                  // … and moves away again: the plugin takes 9121 back
    await syncShotz();
    await closeOscReceiver(9121);                            // OSC INCOMING's stop closes 9121 for everyone
    expect(oscReceiverOpen(9121)).toBe(false);
    checkShotzReceiver();                                    // the 1 s check
    await syncShotz();
    expect(oscReceiverOpen(9121)).toBe(true);
    expect(line(1e9).text).toBe('LISTENING on UDP 9121 · in SHOTZ add StruKture Status Out (this computer, port 9121)');
  });

  it('[review] a part that never shares the receiver (a TCP port, BACKUP) gets the port closed, not left open', async () => {
    cfg({ listenPort: '9121' });
    await syncShotz();
    usePrefs.setState((s) => ({ unrealBridge: { ...s.unrealBridge, port: 9121 } }));
    await syncShotz();
    expect(oscReceiverOpen(9121)).toBe(false);
    expect(logs().some((m) => m.includes('left open for it'))).toBe(false);
    expect(line(1e9).text).toBe('UDP 9121 cannot be used (the UNREAL BRIDGE is set to 9121): pick another port');
  });

  it('[review] the Listen port row refuses a number that is not a port, and says so', () => {
    cfg({ listenPort: '9121' });
    const rows = settingsRows('plugins', useSettings.getState());
    const at = rows.findIndex((r) => r.kind === 'head' && (r as { label: string }).label === 'SHOTZ');
    const port = rows.slice(at).find((r) => r.kind === 'text' && r.label === 'Listen port') as { set: (v: string) => void };
    port.set('99999');
    port.set('0');
    expect(shotzSettings().listenPort).toBe('9121');
    expect(logs()).toContain('SHOTZ plugin — 99999 is not a UDP port (1–65535): Listen port stays 9121');
    port.set('09122');
    expect(shotzSettings().listenPort).toBe('9122');
  });
});

describe('SHOTZ plugin and the rest of StruKture', () => {
  it('13: a paused show streams for SHOTZ only with Keep routes running while paused', () => {
    registerAnalyzer(audioSlicePlugin);
    setAudioSlicePrefs({ ...AUDIOSLICE_DEFAULTS, on: true });
    cfg();
    say('program', [3, 16], 1000);
    expect(analyzersLive(1000)).toBe(false);
    setShotz({ keepStreaming: true });
    expect(analyzersLive(1000)).toBe(true);
    setShotz({ keepStreaming: false });
    injectOscIn([{ address: '/audioslice/kick/onset', args: [0.8] }], 1000);
    expect(analyzersLive(1000)).toBe(true);
  });

  it('14: ● AS CAPTURE records no SHOTZ row and never reads it; AudioSlice\'s rows stay', () => {
    registerAnalyzer(audioSlicePlugin);
    setAudioSlicePrefs({ ...AUDIOSLICE_DEFAULTS, on: true });
    cfg();
    const readFor: string[] = [];
    const rows = eventsFromBatch([
      { src: 'shotz', address: `${P}cut`, args: [3, 1, '1', 2, 77], at: 1000 },
      { src: 'audioslice', address: '/audioslice/kick/onset', args: [0.8], at: 1000 },
      { src: 'shotz', address: `${P}cam/3`, args: [1], at: 1010 },
    ], { playing: true, rate: 1, songId: ACTIVE, heardPos: (w) => w / 1000, laneFor: analyzerLaneForAddress, readValue: (p, l, a) => { readFor.push(p.id); return p.readValue ? p.readValue(l, a) : (a[0] as number); }, lastLevelAt: new Map() });
    expect(rows.map((r) => [r.plugin.id, r.event.key])).toEqual([['audioslice', 'kick.onset']]);
    expect(readFor).toEqual(['audioslice']);
  });

  it('the gate starts open for Same song only and closed for Live cuts only', () => {
    cfg();
    say('cut', [3, 1, '1', 2, 77], 1000);
    say('cam/3', [1], 1000);
    expect(hits('cut')).toBe(1);
    expect(val('cam3', 1000)).toBe(1);
    resetShotzForTests();
    cfg({ liveOnly: true });
    say('cam/3', [1], 1000);
    expect(val('cam3', 1000)).toBe(0);
  });

  it('song "none": SHOTZ with no song, and StruKture with no song, both read 0 and say so', () => {
    cfg();
    say('song', ['', '', 0], 1000);
    say('cam/3', [1], 1000);
    say('cut', [3, 1, '1', 2, 77], 1000);
    expect([val('cam3', 1000), hits('cut')]).toEqual([0, 0]);
    expect(line(1000)).toEqual({ text: 'SHOTZ has no song active: camera lanes read 0', fg: '#ffc94d' });
    E.songId = null;
    say('song', ['Golden Song', ACTIVE, 1], 1100);
    expect(val('same', 1100)).toBe(0);
    expect(line(1100)).toEqual({ text: 'no song is active here: camera lanes read 0', fg: '#ffc94d' });
  });

  it('stale states lapse: a SHOTZ that went quiet turns to LISTENING, and an old armed opens nothing', () => {
    cfg();
    say('song', ['B Side', OTHER, 2], 1000);
    expect(line(1000).text).toBe('SHOTZ is on another song (“B Side”): camera lanes read 0');
    expect(line(3001)).toEqual({ text: 'LISTENING on UDP 9120 · in SHOTZ add StruKture Status Out (this computer, port 9120)', fg: '#8a90a0' });
    resetShotzForTests();
    cfg({ liveOnly: true });
    say('armed', [1], 1000);
    say('cut', [3, 1, '1', 2, 555], 3002);                  // a new sender, 2 002 ms after the last armed
    expect(hits('cut')).toBe(0);
  });
});

describe('SHOTZ plugin status line (6.3)', () => {
  const live = (msgs: [string, unknown[]][], at: number, src = 'shotz') => injectOscIn(msgs.map(([a, args]) => ({ address: P + a, args, src })), at);

  it('off, LISTENING, and LISTENING with the SHOTZ BRIDGE on', () => {
    expect(line(1000)).toEqual({ text: 'OFF', fg: '#575d6d' });
    cfg();
    expect(line(1000).text).toBe('LISTENING on UDP 9120 · in SHOTZ add StruKture Status Out (this computer, port 9120)');
    usePrefs.setState((s) => ({ shotzBridge: { ...s.shotzBridge, on: true } }));
    expect(line(1000).text).toBe('LISTENING on UDP 9120 · in SHOTZ add StruKture Status Out (this computer, port 9120) — or let SHOTZ feed it over the SHOTZ BRIDGE');
  });

  it('the live line, its parts in order', () => {
    cfg();
    live([['state', [1, 'chase', 1, 0, 0, 0]], ['song', ['Golden Song', ACTIVE, 1]], ['program', [3, 4]], ['next', [5, '7', 1.5]]], 1000);
    expect(line(1000)).toEqual({ text: 'SHOTZ CHASE · ARMED · CAM 3 · “Golden Song” · next CAM 5 in 1.5 s · via UDP 9120', fg: '#6ee7b7' });
    // from here over the bridge, more than 2 s after the UDP batch (else: the both-paths line)
    const song: [string, unknown[]] = ['song', ['Golden Song', ACTIVE, 1]];
    live([['state', [1, 'rehearsal', 0, 0, 0, 0]], song, ['next', [0, '', -1]]], 5000, 'shotz-bridge');
    expect(line(5000)).toEqual({ text: 'SHOTZ REHEARSAL (planned) · CAM 3 · “Golden Song” · via SHOTZ BRIDGE', fg: '#ffc94d' });
    live([['state', [1, 'chase', 0, 0, 0, 0]], ['song', ['Golden Song', ACTIVE, 1]]], 5100, 'shotz-bridge');
    expect(line(5100).text).toBe('SHOTZ CHASE · SAFE (planned) · CAM 3 · “Golden Song” · via SHOTZ BRIDGE');
    live([['state', [1, 'chase', 1, 1, 0, 0]], ['song', ['Golden Song', ACTIVE, 1]], ['next', [5, '', -1]]], 5200, 'shotz-bridge');
    expect(line(5200)).toEqual({ text: 'SHOTZ CHASE · ARMED · HELD · CAM 3 · “Golden Song” · next CAM 5 · via SHOTZ BRIDGE', fg: '#ffc94d' });
    live([['standby', [5, '7', -0.4]], ['program', [0, 4]]], 5300, 'shotz-bridge');
    expect(line(5300).text).toBe('SHOTZ CHASE · ARMED · HELD · no camera · “Golden Song” · next CAM 5 · via SHOTZ BRIDGE');
    expect(line(5300).text).not.toContain(' in -');
  });

  it('StruKture\'s fake: state armed, no song, no armed message', () => {
    cfg();
    live([['state', [1, 'chase', 1, 0, 0, 1]], ['program', [2, 4]], ['cam/2', [1]]], 1000, 'shotz-bridge');
    expect(line(1000)).toEqual({ text: 'SHOTZ CHASE · ARMED · CAM 2 · no song named · via SHOTZ BRIDGE', fg: '#6ee7b7' });
    setShotz({ liveOnly: true });
    expect(line(1000)).toEqual({ text: 'SHOTZ CHASE · ARMED · CAM 2 · no song named · Live cuts only: camera lanes read 0 until SHOTZ sends armed · via SHOTZ BRIDGE', fg: '#ffc94d' });
  });

  it('another source names itself, and a refused port turns no line red while SHOTZ arrives', async () => {
    cfg({ listenPort: '9010' });
    await syncShotz();
    live([['state', [1, 'chase', 1, 0, 0, 0]], ['program', [3, 4]]], 1000, 'incoming:9010');
    expect(line(1000)).toEqual({ text: 'SHOTZ CHASE · ARMED · CAM 3 · no song named · UDP 9010 refused · via incoming:9010', fg: '#6ee7b7' });
    expect(val('program', 1000)).toBeCloseTo(3 / 4, 9);
  });

  it('the song id is not in this show; another song by StruKture\'s name when SHOTZ gives no title', () => {
    cfg();
    live([['song', ['Elsewhere', 'song_zzzzzzzzzzzz', 1]]], 1000);
    expect(line(1000)).toEqual({ text: 'SHOTZ\'s song id is not in this show: Re-sync in SHOTZ', fg: '#ffc94d' });
    live([['song', ['', OTHER, 2]]], 1100);
    expect(line(1100).text).toBe('SHOTZ is on another song (“B Side”): camera lanes read 0');
  });
});

describe('SHOTZ plugin golden replay (7.3)', () => {
  type Row = { atMs: number; address: string; types: string; args: (number | string)[] };
  const rows = golden as Row[];
  const times = [...new Set(rows.map((r) => r.atMs))].sort((a, b) => a - b);

  function replay(shape: 'udp' | 'bridge') {
    resetOscIn(); resetAnalyzers(); resetShotzForTests();
    cfg({ previewLanes: true, maxCameras: 4 });
    const seen: { t: number; armed: number; held: number; next: number; line: string; cutHits: number; cutAt: number; standbyAt: number }[] = [];
    for (const t of times) {
      const batch = rows.filter((r) => r.atMs === t);
      if (shape === 'udp') injectOscIn(batch.map((r) => ({ address: r.address, src: 'shotz', args: r.args.map((x, i) => (r.types[i] === 'f' ? Math.fround(x as number) : x)) })), t);
      else ingestOscEvent({ t, dropped: 0, msgs: batch.map((r) => ({ src: 'shotz-bridge', address: r.address, args: r.args, t, from: '127.0.0.1:50000' })) }, t);
      seen.push({ t, armed: val('armed', t), held: val('held', t), next: val('next', t), line: line(t).text, cutHits: hits('cut'), cutAt: analyzerLaneState('ext:shotz.cut').hitAt, standbyAt: analyzerLaneState('ext:shotz.standby').hitAt });
    }
    return seen;
  }

  for (const shape of ['udp', 'bridge'] as const) {
    it(`gives the golden answers ${shape === 'udp' ? 'as UDP (f through float32)' : 'as the SHOTZ BRIDGE delivers it'}`, () => {
      const seen = replay(shape);
      const cutTimes = seen.filter((s, i) => s.cutHits > (i ? seen[i - 1].cutHits : 0)).map((s) => s.cutAt);
      expect(cutTimes).toEqual([1040, 2540, 3000, 3200]);
      expect(seen[seen.length - 1].cutHits).toBe(4);
      expect(seen.find((s) => s.standbyAt > 0)?.standbyAt).toBe(700);
      for (const s of seen) {
        expect([s.t, s.armed]).toEqual([s.t, s.t >= 1500 && s.t <= 3999 ? 1 : 0]);
        expect([s.t, s.held]).toEqual([s.t, s.t >= 3500 && s.t <= 3999 ? 1 : 0]);
        if (s.t >= 3500) expect([s.t, s.next]).toEqual([s.t, 0]);
      }
      expect(seen.find((s) => s.t === 3300)!.next).toBeCloseTo(0.7625, 3);
      for (const key of ['program', 'preview', 'cam1', 'cam2', 'cam3', 'cam4', 'pvw1', 'pvw2', 'pvw3', 'pvw4', 'armed']) expect([key, val(key, 4500)]).toEqual([key, 0]);
      expect(val('same', 4500)).toBe(1);
      expect(val('same', 6001)).toBe(0);
      const at2600 = seen.find((s) => s.t === 2600)!.line;
      expect(at2600).toContain('CHASE · ARMED');
      expect(at2600).toContain(shape === 'udp' ? 'via UDP 9120' : 'via SHOTZ BRIDGE');
      expect(rows.filter((r) => r.address === `${P}hello`).map((r) => r.atMs)).toEqual([0]);
      expect(rows.find((r) => r.atMs === 1040 && r.address === `${P}cut`)?.types).toBe('iisii');
      expect(rows.find((r) => r.atMs === 3000 && r.address === `${P}cut`)?.args[2]).toBe('');
    });
  }
});
