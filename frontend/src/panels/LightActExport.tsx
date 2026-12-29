/**
 * LIGHTACT BRIDGE — the whole show into one LightAct project [0.20.0].
 *
 * Left: every song of the set list (the ones without lanes greyed), each with the timeline it goes into (found by
 * name, yours to change on the right) and what its check says. Right: the bindings of the song you
 * click — its lanes → the controls of its timeline — read from the project, so the song need not
 * be the one that is open. EXPORT ALL bakes every ready song and hands the helper ONE bundle: one
 * backup, one new project, all or nothing. A song can still go out alone.
 */
import { useEffect } from 'react';
import { bakedMoods, batchSongs, openLightActExport, prepareAll, refreshChecks, selectSong, setSongSkipped, songHasLanes, songContext, useLightAct, watchLightActProject, type SongSession } from '@/engine/lightactStore';
import { useKeyframes } from '@/engine/keyframes';
import { useMoods } from '@/engine/moods';
import { useApp } from '@/store/app';
import { LightActExportBody } from '@/shell/LightActExportDialog';
import { showRetime, showTimelines, useLightActTimelines } from '@/engine/lightactTimelinesStore';
import { LightActTimelinesView } from './LightActTimelines';
import { LightActRetimeView } from './LightActRetime';

type SongState = 'ready' | 'notes' | 'blocked' | 'unmapped' | 'nothing' | 'pending';

function stateOf(session: SongSession | undefined, hasLanes: boolean): { state: SongState; text: string; title: string } {
  if (!hasLanes) return { state: 'nothing', text: 'NO LANES', title: 'this song has no keyframe lane with keys and no parameter' };
  if (!session?.check) return { state: 'pending', text: '…', title: 'not read yet' };
  const c = session.check;
  const live = c.rows.filter((r) => !r.row.excluded).length;
  const errors = c.issues.filter((i) => i.severity === 'error');
  if (!c.breadcrumb) return { state: 'unmapped', text: 'NO TIMELINE', title: 'no timeline of the LightAct project carries this song\'s name — pick one on the right' };
  if (errors.length) return { state: live ? 'blocked' : 'unmapped', text: live ? 'BLOCKED' : 'NO BINDINGS', title: errors.map((i) => i.message).join('\n') };
  const notes = c.issues.length;
  return { state: notes ? 'notes' : 'ready', text: `${live} BINDING${live === 1 ? '' : 'S'}`, title: notes ? c.issues.map((i) => `! ${i.message}`).join('\n') : 'ready' };
}

/**
 * The moods an export would bake in, said before anything is exported [0.23.1]: what goes out is what StruKture plays,
 * and a mood fader left up (a MIDI fader after a rehearsal) reshapes every song's curves. Nothing when no mood is up.
 * Its own component: a fader ridden live re-renders this line, not the panel — and it keeps every song's check saying
 * the same (refreshChecks), so the rows' notes and the dialog's warnings follow the fader too. The count is EXPORT
 * ALL's; the song in view that only THIS SONG ONLY can take is a clause of its own — the two exports are alternatives.
 */
export function BakedMoodsLine() {
  const moods = useMoods((m) => m.moods);
  const s = useLightAct();
  useEffect(() => { refreshChecks(); }, [moods]);
  const baked = bakedMoods(s, moods);
  if (!baked.length) return null;
  const lanes = (n: number) => `${n} lane${n === 1 ? '' : 's'}`;
  const each = baked.map((b) => {
    const all = b.songs.length ? `${lanes(b.lanes)} in ${b.songs.length === 1 ? b.songs[0] : `${b.songs.length} songs`}` : '';
    if (!b.alone) return `${b.name} ${b.amount} — ${all}`;
    const alone = `THIS SONG ONLY: ${b.alone.song}, ${lanes(b.alone.lanes)}`;
    return `${b.name} ${b.amount} — ${all ? `EXPORT ALL: ${all}; ${alone}` : alone}`;
  });
  const title = (b: (typeof baked)[number]) => [b.songs.length ? b.songs.join(', ') : '', b.alone ? `THIS SONG ONLY — ${b.alone.song}` : ''].filter(Boolean).join(' · ');
  return (
    <div className="la-note warn" title={baked.map((b) => `${b.name} at ${b.amount}: ${title(b)}`).join('\n')}>
      MOODS UP · baked into the export: {each.join(' · ')}. What goes out is what StruKture plays now — pull a fader to 0 to export the keys alone.
    </div>
  );
}

export function LightActExportCaption() {
  const s = useLightAct();
  const n = batchSongs(s).length;
  return <>{s.catalog ? `${s.catalog.project_path?.replace(/^.*[\\/]/, '') ?? 'project'} · ${n} song${n === 1 ? '' : 's'} ready` : 'choose a saved LightAct project'}</>;
}

export function LightActExportPanel() {
  const s = useLightAct();
  const songs = useApp((a) => a.songs);
  const activeId = useApp((a) => a.songs[a.activeSong]?.id);
  const kfRev = useKeyframes((k) => k.rev);
  // the panel is the export: opening it reads the song's last project; it is not reset by docking it elsewhere
  useEffect(() => { if (!useLightAct.getState().exportOpen) openLightActExport(); }, []);
  // LightAct saving the project again, or a newer copy of the show (a timeline renamed, a layer added): said, with one
  // button to read it [0.25.2]
  useEffect(() => watchLightActProject(), []);
  // the lanes or the parameters changed while the panel is open — a COLOUR stated where the refusal said, a lane
  // deleted, an undo, in this song or another: every song's check is made again [0.23.1], so THIS SONG ONLY, EXPORT
  // ALL and the song list say what is true now (the moods' line does the same for the faders)
  useEffect(() => { refreshChecks(); }, [kfRev]);
  useEffect(() => { if (s.catalog) void prepareAll(); }, [s.catalog, songs.length]);
  const view = songContext()?.id ?? null;
  const running = !!s.send.step || (!!s.job && ['evaluating', 'validating', 'backing_up', 'writing_copy'].includes(s.job.state));
  const sessions: Record<string, SongSession> = { ...s.sessions, ...(view ? { [view]: { preset: s.preset, parked: s.parked, reports: s.reports, hints: s.hints, healed: s.healed, carried: s.carried, check: s.check } } : {}) };
  // every song of the set list is listed, in its order [0.56.0]: a song without lanes is greyed and stays out of EXPORT
  // ALL, but it can be clicked — its timeline shows on the right, and CREATE LANES gives it its first lanes [0.59.2]
  const laned = new Set(songs.filter((x) => songHasLanes(x.id)).map((x) => x.id));
  const rest = songs.length - laned.size;
  const timelines = useLightActTimelines((t) => t.open);
  const retime = useLightActTimelines((t) => t.mode === 'retime');
  // CREATE TIMELINES (and TIMECODE & ORDER [0.59.12]) take the whole panel: every song of the set list, not only the ones with lanes
  if (timelines) return <div className="lx-box"><div className="lx">{retime ? <LightActRetimeView /> : <LightActTimelinesView />}</div></div>;
  return (
    <div className="lx-box"><div className="lx">
      <div className="lx-songs">
        <div className="lx-h">SONGS <em>{laned.size} with lanes{rest ? ` · ${rest} without` : ''}</em></div>
        <div className={`cbtn cyan lx-create${running ? ' off' : ''}`} data-help-title="Create timelines" data-help="One LightAct timeline per song of the set list, its sections as cues at their exact times. Shows the whole plan — what is made, what is updated, every cue — before anything is written." onClick={() => { if (!running) showTimelines(true); }}>CREATE TIMELINES…</div>
        <div className={`cbtn cyan lx-create${running ? ' off' : ''}`} data-help-title="Timecode & order" data-help="The set list re-ordered or its TC offsets changed: each song's timeline gets its song's TC offset as its Start TC, and LightAct's timelines go in set-list order — the last song on top. Nothing else of the project changes, sections you made yourself included. Shows the whole plan before anything is written." onClick={() => { if (!running) showRetime(true); }}>TIMECODE &amp; ORDER…</div>
        <BakedMoodsLine />
        <div className="lx-list">
          {songs.map((song) => {
            const lanes = laned.has(song.id);
            const st = stateOf(sessions[song.id], lanes);
            const carried = sessions[song.id]?.carried;
            const skipped = s.skipped.includes(song.id);
            const exportable = st.state === 'ready' || st.state === 'notes';
            return (
              <div key={song.id} className={`lx-song${view === song.id ? ' on' : ''}${skipped ? ' skip' : ''}${lanes ? '' : ' none'}`} onClick={() => { if (!running) void selectSong(song.id); }} title={`${song.name}${song.id === activeId ? ' · the song that is open' : ''}\n${st.title}${carried ? `\n${carried.rows} binding${carried.rows === 1 ? '' : 's'} carried over from ${carried.from.replace(/^.*[\\/]/, '')}` : ''}`}>
                <input type="checkbox" checked={exportable && !skipped} disabled={!exportable || running} title={exportable ? 'part of EXPORT ALL' : 'not ready: see the song\'s bindings'} onClick={(e) => e.stopPropagation()} onChange={(e) => setSongSkipped(song.id, !e.target.checked)} />
                <div className="lx-name">{song.name}{song.id === activeId && <i> ●</i>}</div>
                <div className="lx-to">{sessions[song.id]?.check?.breadcrumb ? `→ ${sessions[song.id]!.check!.breadcrumb.replace(/^.*› /, '')}` : ''}</div>
                <div className={`lx-state ${st.state}`}>{st.text}</div>
              </div>
            );
          })}
          {!songs.length && <div className="la-empty">The set list has no songs.</div>}
        </div>
        <div className="la-hint">Click a song for its bindings — it need not be the one that is open. Each song goes into the timeline that carries its name; change it on the right. The tick says whether EXPORT ALL takes it; a song with NO LANES is greyed — open it and CREATE LANES makes its lanes from LightAct's params.</div>
      </div>
      <LightActExportBody />
    </div></div>
  );
}
