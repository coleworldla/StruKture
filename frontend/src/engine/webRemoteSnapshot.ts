/**
 * WEB REMOTE [0.44.0] — what a paired phone reads: the transport, the set list, the active song's sections and cues, the
 * decks DECK SYNC sees, SHOW CHECK's and BACKUP's chips, BLACKOUT, the incoming timecode and how LightAct stands with the
 * song. Built from the stores as they stand (no MCP call: a phone polling twice a second must not fill the LOG);
 * published to the host only when it changed.
 * It goes to paired phones on the show network only — never to PHONE ALERTS.
 */
import { transportReading } from './transportReading';
import { E } from './state';
import { useApp } from '@/store/app';
import { usePerform } from './perform';
import { useDeckSync, deckSyncConfig } from './deckSync';
import { deckLabel } from './deckMatch';
import { deckPositionNow, deckVisualKey, deckSongId } from './deckWave';
import { visualFor } from './deckVisual';
import { beatState } from './deckPhrases';
import { useShowCheck } from './showCheckStore';
import { useBackup } from './backupStore';
import { isStandbyNow, backupOn } from './backupGate';
import { useTimecode } from './timecode';
import { lockReading, type LockReading } from './lightactSync';
import { skinNow } from '@/theme/skin';

export interface RemoteDeck {
  player: number; label: string; playing: boolean; onAir: boolean; master: boolean; following: boolean;
  bpm: number; pitch: number; positionSec: number; durationSec: number;
  title: string; artist: string; song: string;
  phrase: string; phraseBar: number; phraseBars: number; bar: number; beatInBar: number;
}

export interface RemoteSnapshot {
  v: 1;
  skin: string;
  transport: { playing: boolean; positionSec: number; durationSec: number; rateV: number; songId: string | null; songName: string | null; loading: boolean };
  /** `filler`: a FILLER slot [0.58.0] (no length, no BPM: a double tap starts it) */
  songs: { id: string; name: string; durationSec: number; bpm: number; filler?: true }[];
  active: number;
  sections: { name: string; start: number; end: number }[];
  cues: { id: string; t: number; name: string; dept: string; color: string }[];
  decks: RemoteDeck[];
  showCheck: { verdict: string | null; problems: number; warnings: number } | null;
  backup: { text: string; tone: string } | null;
  standby: boolean;
  blackout: boolean;
  tcIn: { state: 'locked' | 'stopped' | 'none'; tc: string };
  /** how LightAct stands with the song, by STRUKTURE SYNC LOCK [0.72.1]; null: StruKture does not drive it over its API */
  lightact: LockReading | null;
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const finite = (x: unknown, d = 0) => (typeof x === 'number' && Number.isFinite(x) ? x : d);

function decks(): RemoteDeck[] {
  const D = useDeckSync.getState();
  if (!D.snap) return [];
  const on = deckSyncConfig().on;
  const songs = useApp.getState().songs;
  const at = performance.now();
  return (D.snap.decks ?? []).filter((d) => on || d.mix).slice(0, 8).map((d) => {
    const m = D.matches[d.player] ?? null;
    const sid = deckSongId(d, m);
    const pos = deckPositionNow(d, D.snapAt, at);
    const key = deckVisualKey(d, sid);
    const st = beatState(key ? visualFor(key) : null, pos);
    return {
      player: d.player,
      label: deckLabel(d.player),
      playing: !!d.playing, onAir: !!d.onAir, master: !!d.master, following: D.following === d.player,
      bpm: Math.round(finite(d.effectiveBpm) * 10) / 10,
      pitch: Math.round(finite(d.pitchPercent) * 100) / 100,
      positionSec: r3(pos),
      durationSec: r3(finite(d.track?.durationSec || d.trackLengthSec)),
      title: String(d.track?.title ?? ''), artist: String(d.track?.artist ?? ''),
      song: m ? songs[m.i]?.name ?? '' : '',
      phrase: st?.phrase ? st.phrase.label : '',
      phraseBar: st?.phrase ? st.phraseBar : 0,
      phraseBars: st?.phrase ? st.phraseBars : 0,
      bar: st ? st.bar : 0,
      beatInBar: st ? st.beatInBar : finite(d.beatInBar),
    };
  });
}

function tcIn(): RemoteSnapshot['tcIn'] {
  const { native } = useTimecode.getState();
  for (const st of native ?? []) if (st?.inputLocked) return { state: 'locked', tc: String(st.timecode ?? '') };
  for (const st of native ?? []) if (st?.sourceState === 'stopped') return { state: 'stopped', tc: String(st.timecode ?? '') };
  return { state: 'none', tc: '' };
}

export function buildRemoteSnapshot(): RemoteSnapshot {
  const t = transportReading();
  const app = useApp.getState();
  const chip = useShowCheck.getState().chip;
  const b = useBackup.getState();
  return {
    v: 1,
    skin: skinNow(),
    transport: { playing: t.playing, positionSec: r3(t.positionSec), durationSec: r3(t.durationSec), rateV: t.rateV, songId: t.songId, songName: t.songName, loading: t.switching },
    songs: app.songs.slice(0, 200).map((s) => ({ id: s.id, name: s.name, durationSec: r3(finite(s.dur)), bpm: finite(s.bpm), ...(s.filler ? { filler: true as const } : {}) })),
    active: app.activeSong,
    sections: (E.A?.sections ?? []).slice(0, 200).map((s) => ({ name: s.name, start: r3(s.start), end: r3(s.end) })),
    cues: [...E.cues].sort((x, y) => x.t - y.t).slice(0, 300).map((c) => ({ id: c.id, t: r3(c.t), name: c.name, dept: c.dept, color: c.color ?? '' })),
    decks: decks(),
    showCheck: chip ? { verdict: chip.verdict, problems: chip.problems, warnings: chip.warnings } : null,
    backup: backupOn() && b.chip.visible ? { text: b.chip.text, tone: b.chip.tone } : null,
    standby: isStandbyNow(),
    blackout: usePerform.getState().blackout,
    tcIn: tcIn(),
    lightact: lockReading(),
  };
}
