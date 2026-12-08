import { describe, expect, it } from 'vitest';
import { engines, factoryRoutes, fxApp, fxData, fxRoute, fxSong, FX_SONG_ID, NATIVE_SENTINEL, nativeSentinels, showCtx } from './fixtures';
import { destForDests, emptyMachine } from './derive';
import { AREA_SUMMARIES, SHOW_CHECKS } from './index';
import { AREA_ORDER } from '../showCheckStore';
import type { ShowCtx } from './types';

/** 0.39.0 SHOW CHECK — the fixture every area test starts from, and what the context derives (§3.0's shorthand). */
describe('the fresh-show fixture', () => {
  it('is the desktop app on Windows, one analysed song that plays, the example routes not judged, nothing chasing or sending timecode', () => {
    const c = showCtx();
    expect(c).toMatchObject({ native: true, mac: false, platform: 'Windows', failed: {} });
    expect(c.songs.act?.id).toBe(FX_SONG_ID);
    expect(c.songs).toMatchObject({ playingId: FX_SONG_ID, mismatch: null, activeOk: true });
    expect(c.songs.present).toHaveLength(1);
    expect(c.routes.factoryOn).toBe(4);
    expect(c.routes.userOn).toEqual([]);
    expect(c.routes.fallbackDest).toMatchObject({ host: '127.0.0.1', port: 9000 });
    expect(c.tc).toMatchObject({ gen: 0, chasing: false, genOut: false, tcOutAny: false, rates: [], mtcOn: false, autoChase: false });
    expect(c.tc.engines.map((e) => [e.input, e.chases])[0]).toEqual([false, false]);
    expect(c.needs).toMatchObject({ mtcPorts: { inputs: [], outputs: [] }, oscSenders: [], nets: [], peek: { named: true } });
    expect(SHOW_CHECKS.length).toBeGreaterThanOrEqual(0);
  });

  it('derives from what a test overrides, and keeps a derived field the test sets itself', () => {
    const c = showCtx({ S: { mtcOut: 'Port A', tcAutoPlay: true }, tc: { engines: engines({ 1: { on: true, src: 'MTC (MIDI device)', rate: '25' } }) } });
    expect(c.tc).toMatchObject({ mtcOn: true, genOut: true, tcOutAny: true, chasing: true, chasers: [1], chaseRates: ['25'], rates: ['30', '25'], autoChase: true });
    expect(c.tc.engines[1]).toMatchObject({ input: true, chases: true });
    expect(showCtx({ native: false, S: { mtcOut: 'Port A' } }).tc).toMatchObject({ genOut: false, tcOutAny: false });
    expect(showCtx({ tc: { chasing: true } }).tc.chasing).toBe(true);
    // the browser's page LTC is timecode out too
    expect(showCtx({ native: false, S: { tcOutOn: true } }).tc).toMatchObject({ tcOutAny: true, rates: ['30'] });
    // the outputs: the sinks from Settings, the music output's name from the peeked list, the cable LTC can go to
    const cable = { id: 'cab', name: 'CABLE Input (VB-Audio Virtual Cable)' };
    const peek = { devices: [{ id: 'default', name: 'System default output' }, { id: 'spk', name: 'Speakers' }, cable], defaultName: 'Speakers', named: true };
    expect(showCtx({ S: { outDev: 'cab', tcOutDev: 'spk' }, needs: { peek } }).audio).toMatchObject({ outSink: 'cab', tcSink: 'spk', musicName: cable.name, musicIsCable: true, tcCable: cable });
    expect(showCtx({ needs: { peek } }).audio).toMatchObject({ outSink: 'default', musicName: 'Speakers', musicIsCable: false, tcCable: cable });
    expect(showCtx({ S: { outDev: 'cab' }, needs: { peek }, audio: { musicName: 'As the test says' } }).audio.musicName).toBe('As the test says');
  });

  it('several overrides merge in order; nativeSentinels puts the sentinel in the host\'s texts', () => {
    const c = showCtx(nativeSentinels(), { S: { mtcOut: 'Port A' } }, { S: { tcOutOn: true } });
    expect(c.S).toMatchObject({ mtcOut: 'Port A', tcOutOn: true });
    expect(c.tc.out?.mtc?.lastError).toBe(NATIVE_SENTINEL);
    expect(c.needs.oscSenders?.[0].lastError).toBe(NATIVE_SENTINEL);
    expect(c.tc.engines).toHaveLength(8);
  });

  it('songs: indexed as listed; a highlighted song never loaded, or whose analysis failed, is not the one that plays', () => {
    const two = [fxSong(), fxSong({ id: 'song_b', name: 'Song B' })];
    const c = showCtx({ songs: { list: two, active: 1, data: { song_b: fxData({ decoded: false, analysed: false }) } } });
    expect(c.songs.list.map((s) => s.i)).toEqual([0, 1]);
    // a decode that is tried and fails marks the song ⚠ NO AUDIO: not decoded and not missing is never tried (no 'decode')
    expect(c.songs.mismatch).toEqual({ reason: 'not-loaded', songId: 'song_b', name: 'Song B', playingName: 'Song One' });
    expect(c.songs.activeOk).toBe(false);
    expect(showCtx({ songs: { list: two, active: 1, data: { song_b: fxData({ analysed: false }) } } }).songs.mismatch?.reason).toBe('analysis');
    // in memory and analysed, just never made active (the highlight moved): not an analysis failure
    expect(showCtx({ songs: { list: two, active: 1, data: { song_b: fxData() } } }).songs.mismatch?.reason).toBe('not-loaded');
    // nothing in memory and no file to load it from
    expect(showCtx({ songs: { list: [fxSong(), fxSong({ id: 'song_b', name: 'Song B', source: '' })], active: 1 } }).songs.mismatch?.reason).toBe('no-file');
    expect(showCtx({ songs: { list: two, active: 1, playingId: null } }).songs.mismatch?.playingName).toBe('no song');
    // missing or still loading: not this check's
    expect(showCtx({ songs: { list: [fxSong(), fxSong({ id: 'song_b', name: 'Song B', missing: true })], active: 1 } }).songs.mismatch).toBeNull();
  });

  it('songs: the import queue\'s first song into an empty set list is pending while it is fingerprinted and analysed, not a mismatch', () => {
    const first = fxSong({ id: 'song_n', name: 'New', analyzing: true });
    const pending = showCtx({ songs: { list: [first], active: 0, playingId: null, importing: true, data: { song_n: fxData({ analysed: false }) } } });
    expect(pending.songs).toMatchObject({ importPending: true, mismatch: null, activeOk: true });
    // analysed, the activation still to come (the library cache write in between)
    expect(showCtx({ songs: { list: [first], active: 0, playingId: null, importing: true, data: { song_n: fxData() } } }).songs.mismatch).toBeNull();
    // the import over (an analysis that threw leaves RUNNING… behind): the song is not playing, and that counts
    const over = showCtx({ songs: { list: [first], active: 0, playingId: null, importing: false, data: { song_n: fxData({ analysed: false }) } } });
    expect(over.songs).toMatchObject({ importPending: false, mismatch: { reason: 'analysis' }, activeOk: false });
    // an import into a set list that has songs never switches the highlight: a mismatch there is real
    const two = [fxSong(), fxSong({ id: 'song_b', name: 'Song B' })];
    expect(showCtx({ songs: { list: two, active: 1, importing: true, data: { song_b: fxData({ analysed: false }) } } }).songs.mismatch?.reason).toBe('analysis');
    // once it is the active song (E holds it) nothing is pending
    expect(showCtx({ songs: { list: [first], active: 0, playingId: 'song_n', importing: true, data: { song_n: fxData() } } }).songs).toMatchObject({ importPending: false, mismatch: null });
  });

  it('routes: the user\'s routes, where their OSC goes, and every receiver the show sends to', () => {
    const wall = fxRoute({ target: 'Wall' });
    const pinnedElsewhere = fxRoute({ songId: 'song_gone', inSet: false });
    const c = showCtx({
      S: { natOsc: true, dests: [{ on: true, name: 'Wall', host: '10.0.0.9', port: '7000' }, { on: true, name: 'Other', host: '10.0.0.10', port: 'abc' }] },
      routes: { all: [...factoryRoutes(), wall, pinnedElsewhere], apps: [fxApp(), fxApp({ id: 'off', on: false }), fxApp({ id: 'half', host: '192.168', hostProblem: 'IP address incomplete' })] },
    });
    expect(c.routes.userOn.map((r) => r.id)).toEqual([wall.id]);
    expect(c.routes.userOn[0].dest).toEqual({ host: '10.0.0.9', port: 7000, name: 'Wall', byName: true });
    expect(c.routes.oscTargets.map((t) => [t.key, t.dest, t.appId, t.routes, t.realtime, t.portText])).toEqual([
      ['10.0.0.9:7000', true, null, 1, true, '7000'],
      ['127.0.0.1:9000', false, 'fx_app', 0, false, '9000'],
    ]);
    expect(destForDests(c.S.dests, 'nothing like it')).toEqual({ host: '10.0.0.9', port: 7000, name: 'Wall', byName: false });
    expect(destForDests(c.S.dests, 'Other')).toEqual({ host: '10.0.0.10', port: 9000, name: 'Other', byName: true });
  });

  it('timecode out reads a song\'s TC offset only where it carries it: page LTC that plays the files\' own side reads none', () => {
    const l = fxSong({ id: 'song_l', name: 'L', channel: 'left', tcSide: 'right', tcOffset: '01:02:10:27' });
    const r = fxSong({ id: 'song_r', name: 'R', channel: 'right', tcSide: 'left', tcOffset: '01:10:00:00' });
    const st = fxSong({ id: 'song_s', name: 'S', tcOffset: '01:20:00:00' });
    // the browser's page LTC (the desktop app on Windows plays it the same way), LTC source FILE: each file's own side
    const file = showCtx({ native: false, S: { tcOutOn: true, tcOutSource: 'file', fps: '25' }, songs: { list: [l, r] } });
    expect(file.tc.ltcModes).toEqual({ song_l: 'file', song_r: 'file' });
    expect(file.tc).toMatchObject({ tcOutAny: false, rates: [], offsetsRead: { song_l: false, song_r: false } });
    // AUTO: the stereo song's LTC is generated from the show clock (its offset), the L / R songs' is their file's
    const auto = showCtx({ native: false, S: { tcOutOn: true, fps: '25' }, songs: { list: [l, r, st] } });
    expect(auto.tc.ltcModes).toEqual({ song_l: 'file', song_r: 'file', song_s: 'generate' });
    expect(auto.tc).toMatchObject({ tcOutAny: true, rates: ['25'], offsetsRead: { song_l: false, song_r: false, song_s: true } });
    expect(showCtx({ native: false, S: { tcOutOn: true }, songs: { list: [l, r] } }).tc.tcOutAny).toBe(false);
    // a forced side under AUTO still plays the file for a song with a timecode side — the forced side of it
    expect(showCtx({ native: false, S: { tcOutOn: true, tcOutSide: 'left' }, songs: { list: [l, st] } }).tc.ltcModes).toEqual({ song_l: 'file', song_s: 'generate' });
    // the Generator, or FOLLOW, reads every song's offset
    expect(showCtx({ S: { tcOutOn: true, tcOutSource: 'file', mtcOut: 'Port A' }, songs: { list: [l, r] } }).tc).toMatchObject({ tcOutAny: true, offsetsRead: { song_l: true, song_r: true } });
    expect(showCtx({ S: { tcOutOn: true, tcOutSource: 'file', tcAutoPlay: true }, songs: { list: [l, r] }, tc: { engines: engines({ 1: { on: true, src: 'MTC (MIDI device)' } }) } }).tc.offsetsRead).toEqual({ song_l: true, song_r: true });
  });

  it('timecode out: whether the Generator sends now (HOLD or playing), the MTC loop\'s port kind, the LTC input\'s feed', () => {
    expect(showCtx({ S: { mtcOut: 'Port A' } }).tc.outSendsNow).toBe(true);
    expect(showCtx({ S: { mtcOut: 'Port A', tcHold: false } }).tc.outSendsNow).toBe(false);
    expect(showCtx({ S: { mtcOut: 'Port A', tcHold: false }, transport: { playing: true } }).tc.outSendsNow).toBe(true);
    expect(showCtx({ native: false, S: { mtcOut: 'Port A' } }).tc.outSendsNow).toBe(false);
    // MTC in and out on one port: StruKture's own, a virtual cable by its driver's name, or a name a hardware interface gives both jacks
    const loop = (mtcOut: string, mtcIn: string) => showCtx({ S: { mtcOut, mtcIn } }).tc.mtcLoop;
    expect(loop('@strukture', 'StruKture MTC')).toEqual({ port: 'StruKture MTC', kind: 'own' });
    expect(loop('loopMIDI Port', 'loopMIDI Port')).toEqual({ port: 'loopMIDI Port', kind: 'cable' });
    expect(loop('IAC Driver Bus 1', 'IAC Driver Bus 1')).toEqual({ port: 'IAC Driver Bus 1', kind: 'cable' });
    expect(loop('UM-ONE', 'UM-ONE')).toEqual({ port: 'UM-ONE', kind: 'unknown' });
    expect(loop('UM-ONE', 'loopMIDI Port')).toBeNull();
    expect(loop('None', 'UM-ONE')).toBeNull();
    expect(loop('UM-ONE', 'None')).toBeNull();
    const feed = (message: string, state = 'offline') => showCtx({ tc: { ltc: { message, state } } }).tc.ltcFeed;
    expect(feed('signal on channel 1 but no LTC frames yet')).toBe('waiting');
    expect(feed('LTC present but unreadable for 4.2 s - raise the timecode feed (level 3%)', 'online')).toBe('unreadable');
    expect(feed('no LTC on channel 2 (silent)')).toBe('silent');
    expect(feed('LTC 30 fps on channel 1', 'online')).toBe('reading');
    expect(feed('')).toBe('');
  });

  it('the fresh show: nothing streams, U1 … U64 can go out, no send error standing, the outputs\' errors are the current choices\'', () => {
    const c = showCtx();
    expect(c.routes).toMatchObject({ streaming: false, maxUniverses: 64, artnetErrorSeen: null });
    expect(c.tc.outErrorSeen).toEqual({ mtc: null, artnet: null });
    expect(c.audio).toMatchObject({ error: '', tcError: '', appliedSink: '', tcAppliedSink: '', canPick: true });
    expect(c.needs).toMatchObject({ arenaIssues: null, arenaIssuesStale: false });
  });

  it('the "Checked:" lines: one per area, null where nothing is in use', () => {
    const lines = AREA_SUMMARIES(showCtx());
    expect(lines.map((l) => l.area)).toEqual([...AREA_ORDER]);
    const by = Object.fromEntries(lines.map((l) => [l.area, l.what]));
    // this computer [0.40.0]: the home's drive and the minute's CPU on the lines the fresh show already has
    expect(by.PROJECT).toBe('Fixture · autosave on · 400 GB free on C:');
    expect(by.SONGS).toBe('1 song · 1 analysed');
    expect(by.PLAYBACK).toBe('TEMPO ×1.00 · music → the system default · CPU 14 %');
    expect(by.ROUTING).toBe('0 routes on · 4 example routes from a new project are not judged — change one and it is');
    for (const a of ['TIMECODE', 'OUTPUTS', 'DECKS & LIVE', 'INTEGRATIONS', 'MCP'] as const) expect(by[a]).toBeNull();
    const busy = Object.fromEntries(AREA_SUMMARIES(showCtx({ S: { mtcOut: '@strukture', anTcOut: true }, ds: { on: true }, mcp: { enabled: true, running: true, port: 47410 } })).map((l) => [l.area, l.what]));
    expect(busy.TIMECODE).toBe('MTC out on StruKture MTC · Art-Net timecode to 127.0.0.1');
    expect(busy['DECKS & LIVE']).toBe('DECK SYNC');
    expect(busy.MCP).toBe('MCP server on port 47410');
  });

  it('the "Checked:" lines carry this computer\'s readings only where they were read, and only on a line the area has [0.40.0]', () => {
    const line = (area: string, ...overs: Parameters<typeof showCtx>) => AREA_SUMMARIES(showCtx(...overs)).find((l) => l.area === area)!.what;
    // no drive read, the load read only for 3 s: nothing added
    expect(line('PROJECT', { needs: { disk: null } })).toBe('Fixture · autosave on');
    expect(line('PLAYBACK', { needs: { load: { now: 0.1, avg10: 0.1, avg60: 0.1, peak60: 0.1, seconds: 3, cores: 8 } } })).toBe('TEMPO ×1.00 · music → the system default');
    // the home's drive first, else the show's; a drive that is gone is not the line's
    const home = { root: 'D:\\', label: 'Data', kind: 'fixed' as const, present: true, freeBytes: 8.5 * 1024 ** 3, totalBytes: 900 * 1024 ** 3, roles: ['home' as const], paths: { home: 'D:\\StruKture' } };
    const gone = { ...home, root: 'E:\\', present: false, roles: ['home' as const] };
    expect(line('PROJECT', { needs: { disk: { volumes: [{ ...home, root: 'F:\\', freeBytes: 50 * 1024 ** 3, roles: ['project' as const] }, gone, home] } } })).toBe('Fixture · autosave on · 8.5 GB free on D:');
    // a Mac: decimal GB, the volume by its name
    expect(line('PROJECT', { needs: { disk: { volumes: [gone, { ...home, root: 'F:\\', freeBytes: 50 * 1024 ** 3, roles: ['project' as const] }] } } })).toBe('Fixture · autosave on · 50.0 GB free on F:');
    expect(line('PROJECT', { mac: true, needs: { disk: { volumes: [{ ...home, root: '/', label: 'Macintosh HD', freeBytes: 250e9 }] } } })).toBe('Fixture · autosave on · 250 GB free on Macintosh HD');
    // OUTPUTS: the pauses once the show streamed 10 s, the engine's median from 20 answers — on a line OUTPUTS has
    const sent = { S: { dests: [{ on: true, name: 'Wall', host: '10.0.0.9', port: '7000' }] }, routes: { all: [fxRoute({ target: 'Wall' })] } };
    const machine = (over: Partial<ShowCtx['machine']>) => ({ machine: { ...emptyMachine(), windowMs: 60_000, ...over } });
    expect(line('OUTPUTS', sent, machine({ streamedMs: 12_000, host: { samples: 30, medianMs: 6, p95Ms: 9, maxMs: 12, tcSlowShare: 0 } }))).toBe('1 destination in use · no pauses while the show ran · the engine answers in 6 ms');
    expect(line('OUTPUTS', sent, machine({ streamedMs: 12_000, pauses: [{ at: 1, ms: 300, playing: true, cause: '', label: '' }, { at: 2, ms: 400, playing: true, cause: 'edit', label: 'your edit' }] }))).toBe('1 destination in use · 2 pauses while the show ran');
    expect(line('OUTPUTS', sent, machine({ streamedMs: 4_000, host: { samples: 5, medianMs: 6, p95Ms: 9, maxMs: 12, tcSlowShare: 0 } }))).toBe('1 destination in use');
    expect(line('OUTPUTS', machine({ streamedMs: 12_000, host: { samples: 30, medianMs: 6, p95Ms: 9, maxMs: 12, tcSlowShare: 0 } }))).toBeNull();
    // DECKS & LIVE: the capture's lost audio in the last minute
    const capturing = { decks: { capture: { capturing: true, active: true, status: 'running', inputChannels: 2, source: 'system_loopback', devices: [] } } };
    expect(line('DECKS & LIVE', capturing, machine({ capture: { ...emptyMachine().capture, running: true, gaps: 2, overflows: 1 } }))).toBe('capture (3 gaps in the last minute)');
    expect(line('DECKS & LIVE', capturing)).toBe('capture');
    expect(line('DECKS & LIVE', machine({ capture: { ...emptyMachine().capture, gaps: 3 } }))).toBeNull();
  });
});
