import { describe, expect, it, vi } from 'vitest';
import { E, setActiveSong, songDataFor, type SigNote } from './state';
import { collectOutputs, DEFAULT_MAPPINGS, frameIndex, oscMonitor, routeRateTick, routeSends, routeValues, routingTick, setMappings, stopRateTimer, type Mapping, type OscPacket, type RouteArg } from './routing';
import { defaultRouteResponse } from './routeResponse';
import { play, seekTo, useTransport } from './clock';
import { panic, usePerform } from './perform';
import { useApp } from '@/store/app';
import { useSettings } from '@/settings/settings';
import type { Analysis } from './analysis';

/**
 * The 0.41.3 wire, frozen [0.42.0]: ten seconds of what ROUTING sends for a schema-8 project — OSC batches (a TIME
 * destination's bundles, a RATE destination's own sends), MIDI CC bytes, Art-Net frames — through a BLACKOUT and a PANIC.
 * Written on the untouched 0.41.3 tree before BEAT GATES; a project with no GATE and no MIDI NOTE route must send exactly
 * this after them, byte for byte.
 */
const cap = vi.hoisted(() => ({ frame: -1, out: [] as string[] }));
vi.mock('@/bridge/juce', async (importOriginal) => {
  const m = await importOriginal<typeof import('@/bridge/juce')>();
  return {
    ...m, isNative: () => true,
    invoke: async (name: string, args: unknown[]) => {
      if (name === 'oscBatch') cap.out.push(`@${cap.frame} OSC ${(args[0] as OscPacket[]).map(pkt).join(' ')}`);
      if (name === 'artnetDmx') cap.out.push(`@${cap.frame} DMX ${(args[0] as { port: number; universe: number; data: number[] }[]).map((p) => `${p.port}/u${p.universe}[${p.data.length}]{${p.data.map((v, i) => (v ? `${i + 1}:${v}` : '')).filter(Boolean).join(',')}}`).join(' ')}`);
      return { ok: true, sent: 1 };
    },
  };
});
vi.mock('./midi', async (importOriginal) => {
  const m = await importOriginal<typeof import('./midi')>();
  const port = { name: 'Golden MIDI Out', send: (d: number[]) => { cap.out.push(`@${cap.frame} MIDI ${d.map((b) => b.toString(16).padStart(2, '0')).join(' ')}`); } };
  return { ...m, midiOutput: () => port };
});

function num(v: number): string { return Number.isInteger(v) ? String(v) : v.toFixed(6); }
function arg(a: RouteArg): string { return 'i' in a ? `i${a.i}` : `f${num(a.f)}`; }
function pkt(p: OscPacket): string { return `${p.port}${p.address}${p.bundle ? `#${p.bundle}` : ''}=${p.args.map(arg).join(',')}`; }
/** 32-bit FNV-1a: one frame's collectOutputs in eight characters */
function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

function analysis(): Analysis {
  const curve = (j: number) => Float32Array.from({ length: 600 }, (_, i) => 0.5 + 0.45 * Math.sin(i * 0.05 * (j + 1) + j));
  const keys = ['full', 'low', 'bass', 'mid', 'high', 'pitch', 'energy', 'brightness', 'vocal', 'density'] as const;
  const C = Object.fromEntries(keys.map((k, j) => [k, curve(j)]));
  // no BPM / BEAT GRID: the detected beats sit at a 0.137 s phase, a downbeat every 4
  const beats = Array.from({ length: 39 }, (_, i) => 0.137 + i * 0.5);
  const kicks = [0.137, 1.137, 2.137, 2.637, 3.137, 4.137, 5.137, 6.137, 6.387, 7.137, 8.137, 9.137].map((t, i) => ({ t, intensity: 0.4 + 0.05 * i }));
  return { dur: 20, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 39, beats, downbeats: beats.filter((_, i) => i % 4 === 0), C, flux: curve(11), wpk: curve(12), pitchData: curve(13),
    events: { KICK: kicks, SNARE: [], HAT: [] }, allEvents: [], sections: [{ start: 0, end: 8.137, label: 'INTRO' }, { start: 8.137, end: 20, label: 'VERSE' }], bassNotes: [] } as unknown as Analysis;
}

describe('the 0.41.3 routing wire [0.42.0 golden]', () => {
  it('ten seconds of OSC, MIDI and DMX for a schema-8 project send exactly what 0.41.3 sent', async () => {
    const settings0 = useSettings.getState().set;
    useSettings.setState({ set: { ...settings0, oscMs: 100, natOsc: false, mirrorOn: false, midiOut: 'Golden MIDI Out', dmxHost: '127.0.0.1', dmxPort: '6454', dmxUniverses: 1, dests: [
      { on: true, name: 'TouchDesigner', host: '127.0.0.1', port: '9000', timestamp: true },
      { on: true, name: 'Unreal Engine', host: '127.0.0.1', port: '8000' },
      { on: true, name: 'Resolume Arena', host: '127.0.0.1', port: '7000', rateHz: 30 },
    ] } });
    useApp.setState({ songs: [], activeSong: 0 });
    const i = useApp.getState().addSong({ name: 'Golden', dur: 20, bpm: 120, nEv: 0, source: '' });
    const song = useApp.getState().songs[i];
    const d = songDataFor(song.id);
    d.analysis = analysis();
    const notes: SigNote[] = [
      { id: 'g1', lane: 0, start: 2, dur: 1, label: '', velocity: 0.9, curve: 'pluck' },
      { id: 'g2', lane: 0, start: 6.5, dur: 0.5, label: '', velocity: 0.6, curve: 'hold' },
      { id: 'g3', lane: 0, start: 12, dur: 2, label: '', velocity: 1, curve: 'ramp' },
    ];
    d.notes = notes;
    d.kfTracks[0].keys = [[0, 0], [4, 1, 'linear'], [10, 0.3, 'smooth'], [16, 0.8]];
    setActiveSong(song.id);
    useTransport.setState({ dur: 20 });

    const on = (o: Omit<Mapping, 'id' | 'on' | 'kind' | 'color' | 'songId'> & Partial<Mapping>, id: string): Mapping => ({ id, color: '#fff', kind: 'OSC', on: true, songId: null, ...o });
    const routes: Mapping[] = [
      ...DEFAULT_MAPPINGS().map((m) => ({ ...m, on: true })),
      on({ src: 'AN·KICK', curve: 'kick', target: 'Unreal Engine', addr: '/g/kick' }, 'g_kick'),
      on({ src: 'NOTE·Drums', curve: 'sn:0', target: 'Unreal Engine', addr: '/g/note' }, 'g_note'),
      on({ src: 'AN·MID', curve: 'mid', target: 'Unreal Engine', addr: '/g/invert', response: { ...defaultRouteResponse(), invert: true, min: 0.1, max: 0.9 } }, 'g_inv'),
      on({ src: 'AN·ENERGY', curve: 'energy', target: 'Resolume Arena', addr: '/g/int', argType: 'i' }, 'g_int'),
      on({ src: 'PHASE·BAR', curve: 'phase:bar', target: 'TouchDesigner', addr: '/g/phasebar' }, 'g_bar'),
      on({ src: 'RT·energy', curve: 'rt:energy', target: 'Unreal Engine', addr: '/g/rt' }, 'g_rt'),
      on({ src: 'KEY·Track 1', curve: 'kf:kt1', target: 'TouchDesigner', addr: '/g/kf' }, 'g_kf'),
      on({ src: 'AN·BASS', curve: 'bass', target: 'Notch', addr: 'MIDI CC 20 · ch 2', kind: 'MIDI' }, 'g_cc'),
      on({ src: 'AN·DRUM ENERGY', curve: 'density', target: 'Lighting rig', addr: 'Art-Net U1 · Ch 1', kind: 'DMX' }, 'g_dmx'),
    ];
    setMappings(routes);
    cap.out.push(`ROUTES ${routes.map((m) => `${m.id}:${m.kind}:${m.addr}`).join(' | ')}`);

    let ms = 1000;
    const perf = vi.spyOn(performance, 'now').mockImplementation(() => ms);
    try {
      useTransport.setState({ playing: false });
      routingTick(0, false);                                        // the stream is stopped: the play starts one
      seekTo(0);
      play();
      for (let k = 0; k < 600; k++) {
        cap.frame = k;
        ms = 1000 + (k * 1000) / 60;
        usePerform.setState({ blackout: k >= 240 && k < 360 });     // BLACKOUT from 4 s to 6 s
        const t = useTransport.getState().playing ? (ms - 1000) / 1000 : 0;
        const r = collectOutputs(t, frameIndex(t), { natOsc: true, blackout: usePerform.getState().blackout, at: ms });
        const text = JSON.stringify(r);
        cap.out.push(k % 60 === 0 || k === 240 || k === 359 || k === 360
          ? `@${k} CO t=${num(t)} ${fnv(text)} ${r.packets.map(pkt).join(' ')} | dests ${r.dests.join(',')} | shown ${r.shown.map((s) => `${s.addr}=${s.type ?? ''}${num(s.v)}${s.dmx != null ? `/${s.dmx}` : ''}`).join(' ')} | midi ${r.midi.map((b) => b.join('.')).join(' ')} | dmx ${r.dmx.map((f) => `u${f.universe}[${f.data.join(',')}]`).join(' ')} | rt ${r.rtLast} | prov ${JSON.stringify(r.provenance)}`
          : `@${k} CO ${fnv(text)}`);
        routingTick(t, true);
        routeRateTick(ms);
      }
      cap.frame = 600;
      ms = 1000 + 10_000;
      usePerform.setState({ blackout: false });
      panic();
      stopRateTimer();
    } finally {
      perf.mockRestore();
      stopRateTimer();
    }
    cap.out.push(`MON ${oscMonitor.join(' | ')}`);
    cap.out.push(`VALUES ${[...routeValues].map(([id, v]) => `${id}=${num(v)}`).join(' ')}`);
    cap.out.push(`SENDS ${[...routeSends].map(([id, s]) => `${id}=${s.count}@${num(s.at)}`).join(' ')}`);
    expect(E.songId).toBe(song.id);
    await expect(cap.out.join('\n') + '\n').toMatchFileSnapshot('./__golden__/routing-0.41.3.txt');
  });
});
