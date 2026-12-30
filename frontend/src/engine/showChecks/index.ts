/**
 * SHOW CHECK's registry [0.39.0]: every check in AREA_ORDER, and the "Checked:" line of each area — what SHOW CHECK
 * looked at, for the OK block and get_show_check (null = the area is not in use in this show).
 */
import type { ShowArea } from '../showCheckStore';
import type { CheckDef, ShowCtx } from './types';
import { BACKUP_CHECKS } from './backup';
import { PROJECT_CHECKS } from './project';
import { SONGS_CHECKS } from './songs';
import { PLAYBACK_CHECKS } from './playback';
import { TIMECODE_CHECKS } from './timecode';
import { ROUTING_CHECKS } from './routing';
import { OUTPUTS_CHECKS } from './outputs';
import { DECKS_CHECKS } from './decks';
import { INTEGRATIONS_CHECKS } from './integrations';
import { MCP_CHECKS } from './mcp';
import { FILLER_DECKS_CHECKS, FILLER_ROUTING_CHECKS, FILLER_SONGS_CHECKS } from './fillers';
import { plural } from './util';
import { checkedVolume, CPU_MIN_SECONDS, driveName, fmtBytes, fmtMs, HOST_MIN_SAMPLES, HOST_MIN_STREAMED_MS, pct } from './machine';

export type { AsyncNeed, CheckDef, RawFinding, ShowCtx, SliceKey, Skip } from './types';
export { isSkip } from './util';
export { machineReport } from './machine';

// BACKUP first [0.43.0]: which computer is LIVE leads
export const SHOW_CHECKS: readonly CheckDef[] = [
  // FILLER slots [0.58.0]: a line of their own at the end of SONGS, ROUTING and DECKS & LIVE
  ...BACKUP_CHECKS, ...PROJECT_CHECKS, ...SONGS_CHECKS, ...FILLER_SONGS_CHECKS, ...PLAYBACK_CHECKS, ...TIMECODE_CHECKS, ...ROUTING_CHECKS, ...FILLER_ROUTING_CHECKS, ...OUTPUTS_CHECKS,
  ...DECKS_CHECKS, ...FILLER_DECKS_CHECKS, ...INTEGRATIONS_CHECKS, ...MCP_CHECKS,
];

const join = (parts: (string | false | null | undefined | 0)[]): string | null => {
  const out = parts.filter((p): p is string => typeof p === 'string' && p !== '');
  return out.length ? out.join(' · ') : null;
};

/** this computer's readings on an area's line [0.40.0] — only on a line the area already has (an area not in use stays null) */
const plus = (line: string | null, more: string): string | null => (line === null ? null : `${line}${more}`);

/** The "Checked:" line of every area, in AREA_ORDER; an area whose line cannot be built reads as not in use. */
export function AREA_SUMMARIES(c: ShowCtx): { area: ShowArea; what: string | null }[] {
  const vol = checkedVolume(c);
  const load = c.needs.load;
  const m = c.machine;
  const lines: [ShowArea, () => string | null][] = [
    // BACKUP STRUKTURE [0.43.0]: which computer is LIVE, whether the other one would take over, the change the copy is at — no names
    ['BACKUP', () => {
      const b = c.backup;
      if (!c.native || !b.on) return null;
      if (b.role === 'boot') return 'this computer finding the other computer';
      if (b.role === 'ambiguous') return 'this computer not LIVE — it cannot tell who is';
      const word = (r: string) => (r === 'live' ? 'LIVE' : r === 'standby' ? 'STANDBY' : r === 'ambiguous' ? 'NOT LIVE' : r === 'boot' ? 'starting' : 'heard');
      const other = !b.peerHeard ? 'not heard' : b.role === 'live' && b.peerRole === 'standby' ? (b.peerArmed ? 'armed' : 'not armed') : word(b.peerRole);
      const me = b.role === 'live' ? 'LIVE' : `STANDBY, ${b.armed ? 'armed' : 'not armed'}`;
      const copy = b.peerHeard && b.revLive > 0 && b.revCopy >= b.revLive && b.songsMissing === 0 ? ` · in step at change ${b.revLive}` : '';
      return `this computer ${me} · the other computer ${other}${copy}`;
    }],
    ['PROJECT', () => `${c.project.name || 'the show'} · autosave ${c.S.autosave === false ? 'off' : 'on'}${vol ? ` · ${fmtBytes(vol.freeBytes, c.mac)} free on ${driveName(vol, c.mac, false)}` : ''}`],
    ['SONGS', () => {
      // FILLER slots [0.58.0] are counted on their own: no audio to analyse
      const songs = c.songs.list.filter((s) => !s.filler);
      const fillers = c.songs.list.length - songs.length;
      return `${plural(songs.length, 'song')} · ${songs.filter((s) => c.songs.data[s.id]?.analysed || c.library.cached[s.id]).length} analysed${fillers ? ` · ${plural(fillers, 'filler')}` : ''}`;
    }],
    ['PLAYBACK', () => `TEMPO ×${(c.transport.rateV / 100).toFixed(2)} · music → ${c.audio.outSink === 'default' ? 'the system default' : c.audio.musicName || 'the chosen output'}${load && load.seconds >= CPU_MIN_SECONDS ? ` · CPU ${pct(load.avg60)} %` : ''}`],
    ['TIMECODE', () => join([
      c.native && c.tc.mtcOn && `MTC out on ${c.S.mtcOut === c.tc.ownMtcPort ? c.tc.ownMtcName : c.S.mtcOut}`,
      c.native && c.S.anTcOut && `Art-Net timecode to ${c.S.anHost || '(no host)'}`,
      c.S.tcOutOn && `LTC out on ${c.tc.nltc ? c.S.tcOutNative || 'the default output' : c.audio.tcSink === 'default' ? 'the system default' : c.audio.devices.find((d) => d.id === c.audio.tcSink)?.name || 'the chosen device'}`,
      c.tc.chasing && `FOLLOW on ENG ${c.tc.chasers.map((i) => i + 1).join(', ')}`,
    ])],
    ['ROUTING', () => {
      // BEAT GATES and LIVE OVERRIDE [0.42.0]: the gated routes (an ON· source's and a MIDI NOTE route's own GATE too), the overrides standing
      const g = c.routes.userOn.filter((r) => r.gate).length;
      const o = c.routes.all.filter((r) => r.override !== null).length;
      return `${plural(c.routes.userOn.length, 'route')} on${g ? ` · ${g} gated` : ''}${o ? ` · ${o} overridden` : ''}`
        + (c.routes.factoryOn ? ` · ${plural(c.routes.factoryOn, 'example route')} from a new project ${c.routes.factoryOn === 1 ? 'is' : 'are'} not judged — change one and it is` : '');
    }],
    ['OUTPUTS', () => {
      const dests = c.routes.oscTargets.filter((t) => t.dest).length;
      const apps = c.routes.apps.filter((a) => a.on && !a.chase).length;
      const line = join([dests > 0 && `${plural(dests, 'destination')} in use`, apps > 0 && plural(apps, 'transport app'), c.routes.userOn.some((r) => r.kind === 'DMX') && 'DMX on']);
      const n = m.pauses.length;
      return plus(line, (m.streamedMs >= HOST_MIN_STREAMED_MS ? (n ? ` · ${plural(n, 'pause')} while the show ran` : ' · no pauses while the show ran') : '')
        + (m.host.samples >= HOST_MIN_SAMPLES ? ` · the engine answers in ${fmtMs(m.host.medianMs)}` : ''));
    }],
    ['DECKS & LIVE', () => {
      const lost = m.capture.gaps + m.capture.overflows + m.capture.xruns;
      return join([
        c.native && c.ds.on && 'DECK SYNC', c.native && c.ds.mix && 'MIX', c.native && c.lk.on && `LINK ${c.lk.mode.toUpperCase()}`,
        c.native && c.es.listen && 'ESSENTIA LISTEN', c.decks.capture.capturing && (lost > 0 ? `capture (${plural(lost, 'gap')} in the last minute)` : 'capture'),
      ]);
    }],
    ['INTEGRATIONS', () => join([
      c.integrations.arena.arranged.length > 0 && `Arena (${plural(c.integrations.arena.arranged.length, 'song')})`,
      c.integrations.notch.live && 'Notch TEST LIVE',
      // UNREAL BRIDGE [0.41.0]
      c.integrations.unreal.on && 'UNREAL BRIDGE', c.integrations.unreal.live && 'Unreal TEST LIVE',
      c.integrations.unreal.baked.length > 0 && `Unreal bakes (${plural(c.integrations.unreal.baked.length, 'song')})`,
      // BLENDER BRIDGE [0.72.0]
      c.integrations.blender.on && 'BLENDER BRIDGE', c.integrations.blender.live && 'Blender TEST LIVE',
      c.integrations.blender.baked.length > 0 && `Blender bakes (${plural(c.integrations.blender.baked.length, 'song')})`,
      // DISGUISE BRIDGE [0.50.0]
      c.integrations.disguise.connected && 'DISGUISE BRIDGE', c.integrations.disguise.live && 'Designer LIVE',
      c.integrations.disguise.follow === 'api' && 'Designer FOLLOW',
      // TOUCHDESIGNER BRIDGE [Strukture Timeline]
      c.integrations.touchdesigner.connected && 'TOUCHDESIGNER BRIDGE',
      // SHOTZ BRIDGE [0.51.0]
      c.integrations.shotz.on && 'SHOTZ BRIDGE',
      c.integrations.audioSlice.on && 'AudioSlice lanes',
      c.integrations.oscIn.prefOn && `INCOMING ${c.integrations.oscIn.port}`,
    ])],
    ['MCP', () => (c.native && (c.mcp.enabled || c.mcp.envConfigured) ? (c.mcp.running ? `MCP server on port ${c.mcp.port}` : 'MCP server switched on') : null)],
  ];
  return lines.map(([area, line]) => {
    try { return { area, what: line() }; } catch { return { area, what: null }; }
  });
}
