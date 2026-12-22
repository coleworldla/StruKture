import { E } from '@/engine/state';
import { panic, songMeta, toggleBlackout, usePerform } from '@/engine/perform';
import { useSections } from '@/engine/sections';
import { seekTo } from '@/engine/clock';
import { registerRef } from '@/engine/tick';
import { useCommitFrame } from '@/shell/commitFrame';
import { useApp, useActiveSong } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { fmt } from '@/time/smpte';
import { standbyBlackoutHelp, standbyPanicHelp, standbySongHelp } from '@/engine/standbyPolicy';
import { useLiveHost, useStandby } from '@/shell/StandbyGuard';
import { fillerSpecOf, useFillers } from '@/engine/fillers';
import { backToSong, startFiller } from '@/engine/fillerEdits';
import { FILLER_SONG_TARGET, midiBind, midiCtx, useMidi } from '@/engine/midi';

/** One ref callback per frame-loop key, made the first time the key is asked for and kept: React then calls it only when
 *  its element mounts, unmounts or changes (never dropped on null — the next render would make a new one, and the swap
 *  would register the element again). Keyed rows (a route's meter, a plugin lane) share this. */
const refCbs = new Map<string, (el: HTMLElement | null) => void>();
export function refFor(key: Parameters<typeof registerRef>[0]): (el: HTMLElement | null) => void {
  let cb = refCbs.get(key);
  if (!cb) { cb = (el) => registerRef(key, el); refCbs.set(key, cb); }
  return cb;
}
const BEATS = [0, 1, 2, 3] as const;

/**
 * FILLERS [0.58.0]: a button per filler of the set list (lit while it runs, ★ the DEFAULT) and SONG — back from a filler
 * to the song before it. A click punts; right-click learns a MIDI button (shift-right-click unbinds). Shown once the set
 * list has a filler.
 */
function FillerStrip() {
  const songs = useApp((s) => s.songs);
  const learning = useApp((s) => s.midiLearn);
  const running = useFillers((s) => s.running);
  useMidi((s) => s.rev);
  const standby = useStandby();
  const liveHost = useLiveHost();
  const list = songs.filter((s) => s.filler);
  if (!list.length) return null;
  const tag = (t: string) => (learning === t ? ' MIDI…' : midiBind(t) ? ` · ${midiBind(t)}` : '');
  const disabled = standby ? { 'aria-disabled': true, 'data-help-disabled': standbySongHelp(liveHost) } : {};
  return (
    <div className="pf-fillers">
      <div className="pf-slbl">FILLERS</div>
      {list.map((f) => {
        const on = running === f.id;
        const t = `filler:${f.id}`;
        return (
          <div key={f.id} className={`pf-btn pf-filler${on ? ' on' : ''}${learning === t ? ' learn' : ''}`} {...disabled}
            data-help-title={`FILLER · ${f.name}`}
            data-help={`${on ? `${f.name} is running — a click does nothing; ↩ SONG goes back to the song.` : `Start ${f.name} now (punt): the song stops, its routes and loops send on the live beat, its MOODS and TRANSPORT cue go out.`} Right-click to learn a MIDI button for it; shift-right-click unbinds.${f.filler?.isDefault ? ' ★ = the DEFAULT filler (DECK SYNC falls back to it).' : ''}`}
            onClick={standby || on ? undefined : () => { void startFiller(f.id, 'ui'); }} onContextMenu={midiCtx(t)}>
            {f.filler?.isDefault ? '★ ' : ''}{f.name}{tag(t)}
          </div>
        );
      })}
      <div className={`pf-btn${learning === FILLER_SONG_TARGET ? ' learn' : ''}`}
        data-help-title="Back to the song" data-help="Go back from the running filler to the song that was playing before it (or the set list's first song). With DECK SYNC FOLLOW on, FOLLOW then follows the deck again. Right-click to learn a MIDI button for it; shift-right-click unbinds."
        aria-disabled={standby || !running ? true : undefined}
        data-help-disabled={standby ? standbySongHelp(liveHost) : !running ? 'No filler is running — ↩ SONG goes back from a running filler to the song before it. Right-click still learns its MIDI button.' : undefined}
        onClick={standby || !running ? undefined : () => { void backToSong('ui'); }} onContextMenu={midiCtx(FILLER_SONG_TARGET)}>
        ↩ SONG{tag(FILLER_SONG_TARGET)}
      </div>
    </div>
  );
}

export function PerformPanel() {
  const ready = useApp((s) => s.ready);
  const secIdx = useApp((s) => s.secIdx);
  const analysisRev = useApp((s) => s.analysisRev);
  const secRev = useSections((s) => s.rev);
  const song = useActiveSong();
  const blackout = usePerform((s) => s.blackout);
  const fps = useSettings((s) => s.set.fps);
  const standby = useStandby();
  const liveHost = useLiveHost();
  // every commit keeps the full frame it had, but the playhead crossing into the next section while playing (the frame
  // loop sets secIdx: NOW / NEXT / the CUE QUEUE highlight are DOM, no drawer reads secIdx — and while playing the spectrum
  // and LYRICS draw every frame anyway, LIVE too while it runs); a paused seek across a section moved the playhead, so it keeps it
  useCommitFrame([ready, analysisRev, secRev, song, blackout, fps], [secIdx]);
  const A = ready ? E.A : null;
  const sec = A ? A.sections[Math.max(0, secIdx)] : null;
  const nextSec = A && secIdx < A.sections.length - 1 ? A.sections[secIdx + 1] : null;
  const liveColor = sec ? sec.color : '#575d6d';
  // FILLER [0.58.0]: the running filler's loop and the beat it follows
  const run = { running: useFillers((s) => s.running), bar: useFillers((s) => s.bar), source: useFillers((s) => s.source), label: useFillers((s) => s.label), bpm: useFillers((s) => s.bpm) };
  const filler = song?.filler && run.running === song.id ? fillerSpecOf(song) : null;
  // the active entry is a filler — running, or the set list's active row after PANIC stopped it: no playhead to move
  const fillerActive = !!run.running || !!song?.filler;
  const metaHelp = !song?.filler ? {} : {
    'data-help-title': `FILLER · ${song.name}`,
    'data-help': filler
      ? `${song.name} runs on ${run.source === 'free' ? `its own BPM, ${run.bpm.toFixed(1)} — there is no live beat: no followed deck, Ableton Link, ESSENTIA or capture tempo` : `${run.label}'s beat, ${run.bpm.toFixed(1)} BPM`}; the bar is its place in its ${filler.bars}-bar loop. ↩ SONG goes back to the song.`
      : `${song.name} is the set list's active entry but is not running (PANIC stops a filler). A click on it — in SET LIST, SET TRACKER or FILLERS below — starts it again; PLAY does not.`,
  };

  return (
    <div className="pf-body">
      <div className="pf-main">
        <div className="pf-song">
          <div className="pf-songname">{song?.filler && <span className="pf-fbadge">FILLER</span>}{song ? song.name : '—'}</div>
          <div className="pf-songmeta" {...metaHelp}>{filler ? `bar ${run.bar + 1}/${filler.bars} · ${run.source === 'free' ? `its own ${run.bpm.toFixed(1)} BPM` : `${run.label} · ${run.bpm.toFixed(1)} BPM`}` : song?.filler ? 'filler · not running' : songMeta(A, ready)}</div>
        </div>
        <div className="pf-clock">
          <span className="pf-time" ref={refFor('pf_time')}>0:00.00</span>
          <span className="pf-smpte" ref={refFor('pf_smpte')}>00:00:00:00</span>
          <span className="pf-fps">SMPTE {fps}</span>
        </div>
        <div className="pf-lbl">NOW</div>
        <div className="pf-now" style={{ color: liveColor }}>{sec ? sec.name : '—'}</div>
        <div className="pf-prog"><div ref={refFor('secprog')} style={{ background: liveColor }} /></div>
        <div className="pf-stats">
          <div><div className="pf-slbl">NEXT</div><div className="pf-sval">{nextSec ? nextSec.name : 'END'}</div></div>
          <div><div className="pf-slbl">IN</div><div className="pf-sval"><span ref={refFor('nextin')}>—</span> <span className="pf-unit">BARS</span></div></div>
          <div><div className="pf-slbl">PHRASE</div><div className="pf-sval"><span ref={refFor('phrnum')}>—</span></div></div>
          <div><div className="pf-slbl">BEAT</div><div className="pf-beats">{BEATS.map((i) => <div key={i} ref={refFor(`pf_b${i}`)} />)}</div></div>
        </div>
        <div className="pf-lastrow">
          <div className="pf-last">LAST EVENT&nbsp;<span ref={refFor('lastev')}>—</span></div>
          <div style={{ flex: 1 }} />
          {/* BACKUP [0.43.0]: a STANDBY sends nothing — BLACKOUT and PANIC are the LIVE computer's (no PANIC forwarding yet) */}
          <div className={`pf-btn blackout${blackout ? ' on' : ''}`} title="hold every OSC / MIDI output at zero" onClick={standby ? undefined : toggleBlackout}
            {...(standby ? { 'aria-disabled': true, 'data-help-disabled': standbyBlackoutHelp(liveHost) } : {})}>{blackout ? '■ BLACKOUT' : 'BLACKOUT'}</div>
          <div className="pf-btn panic" data-help-title="PANIC"
            data-help="Stop the transport, zero every route, release every OVERRIDE and send MIDI all-notes-off. When a DJ deck, the live input or a plugin still streams, BLACKOUT goes on too and holds the zeros: release it to send again. A running FILLER stops too — its stop cue goes out and its MOODS faders go back — and DECK SYNC FOLLOW then holds: it starts and brings back nothing until the deck plays another track, or you start a song or a filler."
            onClick={standby ? undefined : panic}
            {...(standby ? { 'aria-disabled': true, 'data-help-disabled': standbyPanicHelp(liveHost) } : {})}>PANIC</div>
        </div>
        <FillerStrip />
      </div>
      <div className="pf-rail">
        <div className="pf-raillbl">CUE QUEUE</div>
        {(A ? A.sections : []).map((s, i) => {
          const active = i === secIdx;
          return (
            <div key={i} className={`pf-cue${active ? ' on' : ''}`} style={{ borderLeftColor: s.color }}
              data-help-title={`${String(i + 1).padStart(2, '0')} ${s.name} · ${fmt(s.start).slice(0, -3)}`}
              data-help={fillerActive
                ? 'A FILLER plays on the live beat and has no playhead to move: a click here is ignored, with a LOG line. Its loop is the LOOP bars in its ⋯.'
                : `Jump the playhead to section ${i + 1}, ${s.name}, at ${fmt(s.start).slice(0, -3)}. Playback carries on from there if it is running; paused, only the playhead moves.`}
              onClick={() => seekTo(s.start)}>
              <div className="pf-cuenum" style={{ color: active ? '#ff4d8f' : '#575d6d' }}>{String(i + 1).padStart(2, '0')}</div>
              <div className="pf-cuename" style={{ color: active ? '#e8eaf0' : '#a8aec0' }}>{s.name}</div>
              <div className="pf-cuetime">{fmt(s.start).slice(0, -3)}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
