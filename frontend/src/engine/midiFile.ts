import { secondsToBeat } from './tempoMap';
/**
 * Standard MIDI File (format 1) writer for "Extract MIDI": one track per
 * stream — BASS (pitched notes) plus KICK / SNARE / HAT hits on the drum
 * notes the MIDI panel shows (C1 / D1 / F#1) — on the channels from the MAP chips.
 */
import type { Analysis } from './analysis';
import type { MidiChan } from './midi';

const PPQ = 480;
export const DRUM_NOTES: Record<string, number> = { KICK: 36, SNARE: 38, HAT: 42 };

function vlq(n: number): number[] {
  const out = [n & 0x7f];
  n >>= 7;
  while (n > 0) { out.unshift((n & 0x7f) | 0x80); n >>= 7; }
  return out;
}

function u32(n: number): number[] { return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]; }
function u16(n: number): number[] { return [(n >>> 8) & 255, n & 255]; }

interface Ev { tick: number; bytes: number[] }

function trackChunk(events: Ev[], name: string, tempoUs?: number): number[] {
  const sorted = [...events].sort((a, b) => a.tick - b.tick);
  const body: number[] = [];
  const text = Array.from(new TextEncoder().encode(name));
  body.push(0, 0xff, 0x03, ...vlq(text.length), ...text);
  if (tempoUs) body.push(0, 0xff, 0x51, 3, (tempoUs >>> 16) & 255, (tempoUs >>> 8) & 255, tempoUs & 255);
  let last = 0;
  for (const e of sorted) { body.push(...vlq(Math.max(0, e.tick - last)), ...e.bytes); last = e.tick; }
  body.push(0, 0xff, 0x2f, 0);
  return [0x4d, 0x54, 0x72, 0x6b, ...u32(body.length), ...body];
}

/** Build the SMF bytes for an analysis. Channels are 1-based as shown in the MAP chips. */
export function buildMidiFile(A: Analysis, chans: MidiChan[], name = 'StruKture'): Uint8Array {
  const bpm = Math.max(30, Math.min(300, A.bpm || 120));
  const tick = (sec: number) => Math.round(secondsToBeat(A, sec) * PPQ);
  const ch = (nm: string, d: number) => Math.max(0, Math.min(15, (chans.find((c) => c.name === nm)?.ch ?? d) - 1));
  const tempoEvents = (A.tempoMap || [{ start: 0, bpm }]).map((r) => {
    const us = Math.round(60_000_000 / r.bpm);
    return { tick: tick(r.start), bytes: [0xff, 0x51, 3, (us >>> 16) & 255, (us >>> 8) & 255, us & 255] };
  });
  const tracks: number[][] = [trackChunk(tempoEvents, name)];
  const bassCh = ch('BASS', 2);
  const bass: Ev[] = [];
  for (const nn of A.bassNotes) {
    const t0 = tick(nn.t);
    const t1 = Math.max(t0 + 1, tick(nn.t + nn.dur));
    const note = Math.max(0, Math.min(127, Math.round(nn.midi)));
    bass.push({ tick: t0, bytes: [0x90 | bassCh, note, Math.max(1, Math.min(127, Math.round(nn.vel)))] });
    bass.push({ tick: t1, bytes: [0x80 | bassCh, note, 0] });
  }
  tracks.push(trackChunk(bass, 'BASS'));
  for (const kind of ['KICK', 'SNARE', 'HAT'] as const) {
    const c = ch(kind, kind === 'KICK' ? 10 : kind === 'SNARE' ? 11 : 12);
    const note = DRUM_NOTES[kind];
    const evs: Ev[] = [];
    for (const e of A.events[kind]) {
      const t0 = tick(e.t);
      evs.push({ tick: t0, bytes: [0x90 | c, note, Math.max(1, Math.min(127, Math.round(e.intensity * 127)))] });
      evs.push({ tick: Math.max(t0 + 1, tick(e.t + Math.min(e.dur, 0.25))), bytes: [0x80 | c, note, 0] });
    }
    tracks.push(trackChunk(evs, kind));
  }
  const header = [0x4d, 0x54, 0x68, 0x64, ...u32(6), ...u16(1), ...u16(tracks.length), ...u16(PPQ)];
  return Uint8Array.from([...header, ...tracks.flat()]);
}

/** beats from 0 at time `t` over tempo points (a step at each point, as REAPER's square tempo points play) */
function beatsAt(points: readonly { t: number; bpm: number }[], t: number): number {
  let beats = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const next = points[i + 1]?.t ?? Infinity;
    if (t <= next) return beats + (t - p.t) * p.bpm / 60;
    beats += (next - p.t) * p.bpm / 60;
  }
  return beats;
}

/**
 * The REAPER round trip's .mid [0.40.0]: format 0, one track, 960 ticks a beat — the track name, 4/4 at 0, the tempo
 * points, an FF 06 Marker at each section start and an FF 07 Cue Point at each cue (names UTF-8). Ticks come from the
 * same tempo points, so a reader with this tempo map gives the times back (engine/midiRead.ts). Extract MIDI
 * (buildMidiFile) is unchanged.
 */
export function buildMarkerMidi(o: { name: string; tempo: { t: number; bpm: number }[]; sections: { t: number; name: string }[]; cues: { t: number; name: string }[] }): Uint8Array {
  const ppq = 960;
  const points = (o.tempo.length ? [...o.tempo] : [{ t: 0, bpm: 120 }]).sort((a, b) => a.t - b.t);
  if (points[0].t > 0) points.unshift({ t: 0, bpm: points[0].bpm });
  const tick = (t: number) => Math.max(0, Math.round(beatsAt(points, Math.max(0, t)) * ppq));
  const text = (type: number, s: string) => { const b = Array.from(new TextEncoder().encode(s)); return [0xff, type, ...vlq(b.length), ...b]; };
  const events: Ev[] = [{ tick: 0, bytes: [0xff, 0x58, 4, 4, 2, 0x18, 8] }];
  for (const p of points) {
    const us = Math.max(1, Math.min(0xffffff, Math.round(60_000_000 / p.bpm)));
    events.push({ tick: tick(p.t), bytes: [0xff, 0x51, 3, (us >>> 16) & 255, (us >>> 8) & 255, us & 255] });
  }
  for (const s of o.sections) events.push({ tick: tick(s.t), bytes: text(0x06, s.name) });
  for (const c of o.cues) events.push({ tick: tick(c.t), bytes: text(0x07, c.name) });
  const header = [0x4d, 0x54, 0x68, 0x64, ...u32(6), ...u16(0), ...u16(1), ...u16(ppq)];
  return Uint8Array.from([...header, ...trackChunk(events, o.name)]);
}

export function midiStats(A: Analysis | null): string {
  return A ? `${A.events.KICK.length}K · ${A.events.SNARE.length}S · ${A.events.HAT.length}H · ${A.bassNotes.length} bass` : '';
}
