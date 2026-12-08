/**
 * LTC (audio in) — the native decoder's live state, mirrored from the
 * timecode snapshot's `protocolStates.ltc` (engine/timecode.ts polls it).
 * Kept in its own dependency-free module so Settings can read it without
 * importing the timecode engine (settings.ts must stay free of engine
 * imports at module level — see the TDZ note there).
 */
import { create } from 'zustand';

export interface LtcStatus {
  /** online · offline · error */
  state: string;
  /** why it is not online, or "LTC 30 fps on channel 1" */
  message: string;
  captureActive: boolean;
  device: string;
  inputChannels: number;
  /** 1-based capture input the decoder listens to */
  channel: number;
  frameCount: number;
  measuredFps: number;
  dropFrame: boolean;
  /** native rate key once locked ("30", "29.97DF" …) */
  smpteRate: string;
  /** the show clock as the engine shows it (frame + 1 at its end, advanced to the snapshot; the held frame while stopped) */
  timecode: string;
  /** decoder input level 0..1 */
  level: number;
  lastPacketAgeMs: number | null;
  /** every input is decoded; `channel` is the one with frames (0 until one has them) */
  autoChannel: boolean;
  /** recent level per decoded input (0..1) */
  channelLevels: number[];
}

export const EMPTY_LTC: LtcStatus = {
  state: '', message: '', captureActive: false, device: '', inputChannels: 0, channel: 1, frameCount: 0, measuredFps: 0, dropFrame: false, smpteRate: '', timecode: '', level: 0, lastPacketAgeMs: null, autoChannel: false, channelLevels: [],
};

export const useLtcStatus = create<{ ltc: LtcStatus; rev: number }>(() => ({ ltc: EMPTY_LTC, rev: 0 }));

/** Parse the native `protocolStates.ltc` object (tolerant: older hosts send a stub). */
export function parseLtcStatus(raw: unknown): LtcStatus {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const num = (k: string, d = 0) => { const v = Number(o[k]); return Number.isFinite(v) ? v : d; };
  return {
    state: String(o.state ?? ''),
    message: String(o.message ?? ''),
    captureActive: !!o.captureActive,
    device: String(o.device ?? ''),
    inputChannels: num('inputChannels'),
    channel: Math.max(0, num('channel', 0)),
    frameCount: num('frameCount'),
    measuredFps: num('measuredFps'),
    dropFrame: !!o.dropFrame,
    smpteRate: String(o.smpteRate ?? ''),
    timecode: String(o.timecode ?? ''),
    level: Math.max(0, Math.min(1, num('level'))),
    lastPacketAgeMs: o.lastPacketAgeMs == null ? null : num('lastPacketAgeMs'),
    autoChannel: !!o.autoChannel,
    channelLevels: Array.isArray(o.channelLevels) ? o.channelLevels.map((v) => Math.max(0, Math.min(1, Number(v) || 0))) : [],
  };
}

export function setLtcStatus(ltc: LtcStatus): void {
  const cur = useLtcStatus.getState().ltc;
  if (cur.state === ltc.state && cur.message === ltc.message && cur.timecode === ltc.timecode && cur.captureActive === ltc.captureActive
    && cur.channel === ltc.channel && Math.abs(cur.level - ltc.level) < 0.02 && cur.frameCount === ltc.frameCount) return;
  useLtcStatus.setState((s) => ({ ltc, rev: s.rev + 1 }));
}

/** Rate label for the panel: "30 fps", "29.97 DF", "25 fps". */
export function ltcRateLabel(s: Pick<LtcStatus, 'smpteRate' | 'measuredFps' | 'dropFrame'>): string {
  if (s.smpteRate) return s.smpteRate.endsWith('DF') ? `${s.smpteRate.slice(0, -2)} DF` : `${s.smpteRate} fps`;
  if (s.measuredFps > 0) return `${s.measuredFps.toFixed(2)}${s.dropFrame ? ' DF' : ' fps'}`;
  return '';
}

/**
 * One line for the TIMECODE panel and Settings › TIMECODE:
 * "LTC · ch 2 of 4 · Audio4c · 30 fps · 01:00:12:05 · level 62%" while locked,
 * otherwise the native message ("arm CAPTURE …", "no LTC on channel 2 (silent)").
 */
export function ltcLine(s: LtcStatus): { text: string; fg: string } {
  if (!s.state) return { text: 'LTC · waiting for the host', fg: '#575d6d' };
  const levels = s.channelLevels.length > 1 ? ` · inputs ${s.channelLevels.map((l) => `${Math.round(l * 100)}%`).join(' / ')}` : '';
  const ch = s.autoChannel
    ? (s.channel > 0 ? `input ${s.channel} (auto)` : `listening on ${s.channelLevels.length || s.inputChannels || 'all'} inputs`)
    : `ch ${s.channel}${s.inputChannels ? ` of ${s.inputChannels}` : ''}`;
  if (s.state === 'online') {
    const rate = ltcRateLabel(s);
    const stale = s.lastPacketAgeMs != null && s.lastPacketAgeMs > 500;
    const low = s.level > 0 && s.level < 0.05;
    return {
      text: `LTC · ${ch}${s.device ? ` · ${s.device}` : ''}${rate ? ` · ${rate}` : ''}${s.timecode ? ` · ${s.timecode}` : ''} · level ${Math.round(s.level * 100)}%${low ? ' · LOW LEVEL — raise the timecode feed (aim for 20–50 %)' : ''}${stale ? ' · STOPPED' : ''}${levels}`,
      fg: stale || low ? '#ffc94d' : '#6ee7b7',
    };
  }
  const level = s.captureActive ? ` · level ${Math.round(s.level * 100)}%` : '';
  return { text: `LTC · ${ch} · ${s.message || s.state}${level}${s.channel > 0 ? levels : ''}`, fg: s.state === 'error' ? '#f36f7c' : s.captureActive ? '#ffc94d' : '#8a90a0' };
}
