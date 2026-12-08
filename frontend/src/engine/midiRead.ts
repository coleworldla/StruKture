/**
 * Standard MIDI File reader for the REAPER round trip [0.40.0] — the marker and cue-point events of a .mid and the
 * tempo map that places them. Pure (no stores). Notes and controllers are walked over, not kept.
 *
 * What it keeps: FF 06 Marker and FF 07 Cue Point (with their times in seconds), FF 51 Set Tempo from every track,
 * FF 54 SMPTE Offset (reported, never applied); FF 01 / 03 / 05 text events are counted only. The event grammar is the
 * Standard MIDI File 1.0 one (delta-time VLQ, running status for channel messages, F0 / F7 sysex with a VLQ length,
 * meta events FF <type> <VLQ length> <data>; sysex and meta events cancel running status).
 *
 * Unverified (R): which event type REAPER's own File › Export project MIDI writes its markers as. A public note on the
 * REAPER blog (reaper.blog/2021/06/export-midi) says the export "can include tempo map and project markers" and
 * "will not include ... regions"; if those markers are FF 06, a REAPER-made .mid brings them in as section starts.
 */

/** The plain reason a REAPER marker file is refused (the R-lines of the import's LOG). reaper.ts re-exports it. */
export class ReaperFileError extends Error {
  /** 'R1' … 'R18' — the refusal it is (tests and MCP read it) */
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ReaperFileError';
    this.code = code;
  }
}

export interface MidiRead {
  format: 0 | 1;
  tracks: number;
  division: { ppq: number } | { fps: number; tpf: number };
  /** every tempo change, merged over the tracks, in seconds (the default 120 BPM at 0 when the file sets none there) */
  tempos: { sec: number; bpm: number }[];
  /** FF 06 Marker and FF 07 Cue Point events */
  metas: { sec: number; type: number; text: string; track: number }[];
  /** FF 01 Text, FF 03 Track Name and FF 05 Lyric events, counted only */
  textEvents: number;
  /** FF 54 SMPTE Offset as hh:mm:ss:ff — never applied */
  smpteOffset?: string;
  notes: string[];
}

const p2 = (v: number) => String(v).padStart(2, '0');

/** UTF-8 when the bytes are valid UTF-8, else Windows-1252 (an older tool's Latin-1 names) */
function decodeText(bytes: Uint8Array): string {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { /* not UTF-8 */ }
  try { return new TextDecoder('windows-1252').decode(bytes); } catch { /* a runtime without it */ }
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return s;
}

class CutShort extends Error {}

/** Read a .mid's markers, cue points and tempo map. Throws ReaperFileError R7 (not MThd) and R8 (format 2). */
export function readMidi(bytes: Uint8Array): MidiRead {
  const n = bytes.length;
  const ascii = (at: number) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
  const u32 = (at: number) => ((bytes[at] << 24) >>> 0) + (bytes[at + 1] << 16) + (bytes[at + 2] << 8) + bytes[at + 3];
  const u16 = (at: number) => (bytes[at] << 8) | bytes[at + 1];
  if (n < 14 || ascii(0) !== 'MThd') throw new ReaperFileError('R7', 'it is not a MIDI file — it does not start with MThd');
  const hlen = u32(4);
  const fmt = u16(8);
  if (fmt === 2) throw new ReaperFileError('R8', 'it is a format 2 MIDI file (separate patterns), which has no single timeline');
  const div = u16(12);
  const division: MidiRead['division'] = div & 0x8000
    ? { fps: -(((div >> 8) & 0xff) << 24 >> 24), tpf: div & 0xff }
    : { ppq: div & 0x7fff || 480 };
  const notes: string[] = [];
  const tempoTicks: { tick: number; us: number; order: number }[] = [];
  const metaTicks: { tick: number; type: number; text: string; track: number }[] = [];
  let textEvents = 0;
  let smpteOffset: string | undefined;
  let tracks = 0;
  let order = 0;

  let at = 8 + hlen;
  while (at + 8 <= n) {
    const id = ascii(at);
    const len = u32(at + 4);
    const start = at + 8;
    const end = Math.min(n, start + len);
    if (id === 'MTrk') {
      tracks++;
      const track = tracks;
      let p = start;
      let tick = 0;
      let running = 0;
      const byte = () => { if (p >= end) throw new CutShort(); return bytes[p++]; };
      const vlq = () => { let v = 0; for (let k = 0; k < 4; k++) { const b = byte(); v = v * 128 + (b & 0x7f); if (!(b & 0x80)) return v; } throw new CutShort(); };
      try {
        while (p < end) {
          tick += vlq();
          if (p >= end) throw new CutShort();
          let status = bytes[p];
          if (status & 0x80) p++;
          else if (running) status = running;
          else throw new CutShort();
          if (status === 0xff) {
            running = 0;
            const type = byte();
            const l = vlq();
            if (p + l > end) throw new CutShort();
            const data = bytes.subarray(p, p + l);
            p += l;
            if (type === 0x2f) break;
            if (type === 0x51 && l >= 3) tempoTicks.push({ tick, us: (data[0] << 16) | (data[1] << 8) | data[2], order: order++ });
            else if (type === 0x06 || type === 0x07) metaTicks.push({ tick, type, text: decodeText(data), track });
            else if (type === 0x01 || type === 0x03 || type === 0x05) textEvents++;
            else if (type === 0x54 && l >= 4 && smpteOffset === undefined) smpteOffset = `${p2(data[0] & 0x1f)}:${p2(data[1])}:${p2(data[2])}:${p2(data[3])}`;
          } else if (status === 0xf0 || status === 0xf7) {
            running = 0;
            const l = vlq();
            if (p + l > end) throw new CutShort();
            p += l;
          } else if (status >= 0xf0) {
            throw new CutShort();                                    // a system message has no place in a file
          } else {
            running = status;
            const hi = status & 0xf0;
            byte();
            if (hi !== 0xc0 && hi !== 0xd0) byte();
          }
        }
      } catch (e) {
        if (!(e instanceof CutShort)) throw e;
        notes.push(`track ${track} is cut short`);
      }
      if (start + len > n && !notes.includes(`track ${track} is cut short`)) notes.push(`track ${track} is cut short`);
    }
    at = start + len;
  }

  // the tempo map: every track's FF 51 by tick, a later one at the same tick winning; 120 BPM until the first
  const sorted = tempoTicks.sort((a, b) => a.tick - b.tick || a.order - b.order);
  const merged: { tick: number; us: number }[] = [];
  for (const t of sorted) {
    const last = merged[merged.length - 1];
    if (last && last.tick === t.tick) last.us = t.us;
    else merged.push({ tick: t.tick, us: t.us });
  }
  if (!merged.length || merged[0].tick > 0) merged.unshift({ tick: 0, us: 500000 });
  const segs: { tick: number; us: number; sec: number }[] = [];
  const ppq = 'ppq' in division ? division.ppq : 0;
  for (const m of merged) {
    const prev = segs[segs.length - 1];
    segs.push({ ...m, sec: prev ? prev.sec + ((m.tick - prev.tick) * prev.us) / 1e6 / ppq : 0 });
  }
  const secOf = (tick: number): number => {
    if (!('ppq' in division)) {
      const fps = division.fps === 29 ? 29.97 : division.fps;
      return tick / (Math.max(1, fps) * Math.max(1, division.tpf));
    }
    let s = segs[0];
    for (const seg of segs) { if (seg.tick <= tick) s = seg; else break; }
    return s.sec + ((tick - s.tick) * s.us) / 1e6 / ppq;
  };
  const tempos = 'ppq' in division ? segs.map((s) => ({ sec: s.sec, bpm: 60e6 / s.us })) : [];
  if (smpteOffset !== undefined) notes.push(`the file's SMPTE offset ${smpteOffset} was not applied`);
  return {
    format: fmt === 0 ? 0 : 1,
    tracks,
    division,
    tempos,
    metas: metaTicks.sort((a, b) => a.tick - b.tick).map((m) => ({ sec: secOf(m.tick), type: m.type, text: m.text, track: m.track })),
    textEvents,
    ...(smpteOffset !== undefined && { smpteOffset }),
    notes,
  };
}
