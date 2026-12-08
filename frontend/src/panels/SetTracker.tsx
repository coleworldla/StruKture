/**
 * SET TRACKER — the set list against the show clock: which song is playing
 * (with its progress), which is next and when, what is done, what has no TC
 * offset yet. Reads the same TC ranges FOLLOW uses. Click a row to make that
 * song active by hand.
 */
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { now, useTransport } from '@/engine/clock';
import { clockAfter, fmtSpan, setRemainingSec, trackerRows, trackerSummary, type TrackerRow } from '@/engine/setTracker';
import { followable } from '@/engine/tcFollow';
import { effectiveEngine, useTimecode } from '@/engine/timecode';
import { useApp } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { useFillers } from '@/engine/fillers';
import { LtcMeter } from './LtcMeter';

const COLORS: Record<TrackerRow['status'], string> = {
  done: '#575d6d', playing: '#6ee7b7', active: '#7dd8ff', next: '#ffc94d', queued: '#8a90a0', unset: '#575d6d', missing: '#f36f7c',
  filler: '#8a90a0', filling: '#b48cff',
};
const LABELS: Record<TrackerRow['status'], string> = {
  done: 'DONE', playing: 'PLAYING', active: 'ACTIVE', next: 'NEXT', queued: 'QUEUED', unset: 'NO TC', missing: 'NO AUDIO',
  filler: 'FILLER', filling: 'RUNNING',
};

/** A FILLER row's hover card [0.58.0]: its own title (not the row's text run together) and what a click does — or not. */
function fillerRowHelp(r: TrackerRow): { 'data-help-title': string; 'data-help': string; style?: CSSProperties } {
  return r.status === 'filling'
    ? { 'data-help-title': `FILLER · ${r.name}`, 'data-help': `${r.name} is running — its routes and loops send on the live beat. A click here does nothing; click a song to go back to it (or PERFORM › ↩ SONG).`, style: { cursor: 'default' } }
    : { 'data-help-title': `FILLER · ${r.name}`, 'data-help': `Click to start ${r.name} now (punt): the song stops, its routes and loops send on the live beat. A FILLER has no TC offset — the incoming timecode never starts it.` };
}

type ShowClock = { sec: number | null; tc: string; state: 'locked' | 'stopped' | 'none'; slot: number };

/** The followed engine's show clock: seconds + timecode string while locked, the frozen value while stopped. */
function showClock(): ShowClock {
  const { engines, native } = useTimecode.getState();
  for (let i = 0; i < 4; i++) {
    const en = engines[i] ? effectiveEngine(engines[i]) : undefined;
    const st = native[i];
    if (!en || !st || !followable(en)) continue;
    if (st.inputLocked) return { sec: st.currentSec, tc: st.timecode, state: 'locked', slot: i };
    if (st.sourceState === 'stopped') return { sec: st.currentSec, tc: st.timecode, state: 'stopped', slot: i };
  }
  return { sec: null, tc: '', state: 'none', slot: -1 };
}

/** the rows read the clock on the tracker's own 250 ms tick (no subscription to the 50 ms poll) */
function useShowClock(): ShowClock {
  useSettings((s) => s.set.tcAutoPlay);
  return showClock();
}

const CLOCK_FG: Record<ShowClock['state'], string> = { locked: '#6ee7b7', stopped: '#ffc94d', none: '#575d6d' };

/**
 * The clock digits re-render whenever a poll changed the visible timecode (every frame while
 * locked), so they never trail the LTC meter below them; the rows stay on the 250 ms tick.
 */
function ShowClockDigits() {
  useTimecode((s) => s.rev);
  useSettings((s) => s.set.tcAutoPlay);
  const c = showClock();
  return <div className="trk-tc" style={{ color: CLOCK_FG[c.state] }}>{c.tc || '--:--:--:--'}</div>;
}

function useTick(ms: number): number {
  const [n, setN] = useState(0);
  useEffect(() => { const id = setInterval(() => setN((v) => v + 1), ms); return () => clearInterval(id); }, [ms]);
  return n;
}

function useRows(): { rows: TrackerRow[]; clock: ReturnType<typeof useShowClock> } {
  const songs = useApp((s) => s.songs);
  const activeSong = useApp((s) => s.activeSong);
  const playing = useTransport((s) => s.playing);
  const fpsSel = useSettings((s) => s.set.fps);
  const tick = useTick(250);
  const clock = useShowClock();
  const running = useFillers((s) => s.running);
  const rows = useMemo(() => trackerRows({
    songs: songs.map((s) => ({ name: s.name, tcOffset: s.tcOffset, dur: s.dur, missing: s.missing, filler: !!s.filler })),
    showSec: clock.sec, fpsSel, activeSong, playing, pos: now(), fillerRunning: running ? songs.findIndex((s) => s.id === running) : -1,
  }), [songs, activeSong, playing, fpsSel, clock.sec, tick, running]);
  return { rows, clock };
}

export function SetTrackerCaption() {
  const { rows } = useRows();
  return <span>{trackerSummary(rows)}</span>;
}

export function SetTrackerPanel() {
  const { rows, clock } = useRows();
  const activate = (i: number) => { void import('@/engine/songs').then((m) => m.activateSong(i)); };
  // a running FILLER [0.58.0] is what plays now (the song before it is no longer the active entry)
  const playingRow = rows.find((r) => r.status === 'filling') ?? rows.find((r) => r.status === 'playing') ?? rows.find((r) => r.status === 'active') ?? null;
  const nextRow = rows.find((r) => r.status === 'next') ?? null;
  const done = rows.filter((r) => r.status === 'done').length;
  const total = rows.filter((r) => r.status !== 'missing' && r.status !== 'filler' && r.status !== 'filling').length;
  // the set's own clocks [0.59.0]: the time of day, how much of the set is left, and when it ends at this pace
  const left = setRemainingSec(rows);
  const nowDate = new Date();
  const tod = `${String(nowDate.getHours()).padStart(2, '0')}:${String(nowDate.getMinutes()).padStart(2, '0')}:${String(nowDate.getSeconds()).padStart(2, '0')}`;
  return (
    <div className="trk-body">
      <div className="trk-head">
        <div className="trk-clock">
          <div className="trk-lbl">{clock.state === 'locked' ? `INCOMING TIMECODE · ENG ${clock.slot + 1}` : clock.state === 'stopped' ? `TIMECODE STOPPED · ENG ${clock.slot + 1}` : 'NO INCOMING TIMECODE'}</div>
          <ShowClockDigits />
          <LtcMeter compact />
        </div>
        <div className="trk-now">
          <div className="trk-lbl">{playingRow ? (playingRow.status === 'filling' ? 'FILLER RUNNING' : playingRow.status === 'playing' ? 'PLAYING' : 'ACTIVE') : 'NOTHING PLAYING'}</div>
          <div className="trk-nowname">{playingRow ? playingRow.name : '—'}</div>
          <div className="trk-bar"><div style={{ width: `${Math.round((playingRow?.progress ?? 0) * 100)}%`, background: playingRow ? COLORS[playingRow.status] : '#262a35' }} /></div>
          <div className="trk-times">
            <span>{playingRow && playingRow.local != null ? fmtSpan(playingRow.local) : '0:00'}</span>
            <span>{playingRow && playingRow.dur != null && playingRow.local != null ? `-${fmtSpan(Math.max(0, playingRow.dur - playingRow.local))}` : playingRow?.dur != null ? fmtSpan(playingRow.dur) : '—'}</span>
          </div>
        </div>
        <div className="trk-next">
          <div className="trk-lbl">NEXT</div>
          <div className="trk-nextname">{nextRow ? nextRow.name : '—'}</div>
          <div className="trk-nextin">{nextRow && nextRow.startsIn != null ? `in ${fmtSpan(nextRow.startsIn)} · ${nextRow.tc}` : clock.state === 'none' ? 'timecode picks the next song' : 'end of set'}</div>
          <div className="trk-count">{done} / {total} DONE</div>
        </div>
        <div className="trk-set" data-help-title="Set clocks"
          data-help="The time of day on this computer; how much of the set is left — what remains of the song that plays plus every song after it in the set list (fillers and songs with no audio have no length to count); and the time the set ends if it runs straight through from here.">
          <div className="trk-lbl">TIME</div>
          <div className="trk-tod">{tod}</div>
          <div className="trk-nextin">{left == null ? 'no song lengths yet' : `${fmtSpan(left)} LEFT · SET ENDS ${clockAfter(left, nowDate)}`}</div>
        </div>
      </div>
      <div className="trk-list">
        {rows.map((r) => (
          // a FILLER [0.58.0] has no TC: a click starts it (punt); on the running one it does nothing, as in SET LIST
          <div key={r.i} className={`trk-row trk-${r.status}`} onClick={r.status === 'filling' ? undefined : () => activate(r.i)}
            {...(r.status === 'filler' || r.status === 'filling' ? fillerRowHelp(r) : { title: r.status === 'unset' ? 'no TC offset: ⋯ › Set TC offset in the set list lets the timecode start it' : `${r.tc} · click to make it the active song` })}>
            <div className="trk-num">{String(r.i + 1).padStart(2, '0')}</div>
            <div className="trk-name">{r.name}</div>
            <div className="trk-tcoff">{r.status === 'unset' || r.status === 'filler' || r.status === 'filling' ? '—' : r.tc}</div>
            <div className="trk-status" style={{ color: COLORS[r.status], borderColor: COLORS[r.status] }}>{LABELS[r.status]}{r.status === 'next' && r.startsIn != null ? ` ${fmtSpan(r.startsIn)}` : ''}</div>
            <div className="trk-mini"><div style={{ width: `${Math.round((r.progress ?? 0) * 100)}%`, background: COLORS[r.status] }} /></div>
          </div>
        ))}
        {rows.length === 0 && <div className="trk-empty">No songs in the set list yet — add songs and give each a TC offset (⋯ › Set TC offset) so the incoming timecode can start them.</div>}
      </div>
    </div>
  );
}
