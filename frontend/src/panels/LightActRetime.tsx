/**
 * LIGHTACT BRIDGE › TIMECODE & ORDER [0.59.12] — the set list re-ordered and its TC offsets changed, reflected in LightAct
 * and nothing else: each song's timeline gets the song's TC offset as its Start TC (its other synced sections move with
 * it), and each group's timelines are put in set-list order — the LAST song on top by default. The whole plan is on screen
 * before anything is written: per song its timeline and Start TC now → then, per group its timelines as they are and as
 * they will be. One button writes it: a verified backup, then a new project beside the original.
 */
import { readProject, revealArtifact, useLightAct } from '@/engine/lightactStore';
import { cancelTimelines, currentRetimePlan, openTimelinesCopy, readTimelinesCopy, runRetime, setOrderTop, setTimelineChoice, showRetime, showTimelines, TIMELINES_RUNNING, useLightActTimelines } from '@/engine/lightactTimelinesStore';
import type { OrderTop, SongRetimePlan } from '@/engine/lightactRetime';
import type { TimelineChoice } from '@/engine/lightactTimelines';
import { useSettings } from '@/settings/settings';
import { fpsRational } from '@/time/smpte';
import { useApp } from '@/store/app';

const ACTION_TEXT: Record<SongRetimePlan['action'], string> = { retime: 'MOVE TC', set: 'SET TC', keep: 'KEEP', skip: 'SKIP', blocked: 'BLOCKED' };
const STATE_TEXT: Record<string, string> = { validating: 'CHECKING', backing_up: 'BACKING UP', writing_copy: 'WRITING THE COPY', complete: 'PROJECT COPY CREATED', failed: 'NOT WRITTEN', stale: 'STALE — REFRESHED', cancelled: 'CANCELLED', recovery_required: 'RECOVERY NEEDED' };
const TOPS: { top: OrderTop; label: string; help: string }[] = [
  { top: 'last', label: 'LAST SONG ON TOP', help: 'Each group\'s timelines in set-list order, the LAST song at the top and the first at the bottom — to follow the show as it builds up. Timelines that are no song\'s stay below them, in the order they had.' },
  { top: 'first', label: 'FIRST SONG ON TOP', help: 'Each group\'s timelines in set-list order, the first song at the top. Timelines that are no song\'s stay below them, in the order they had.' },
  { top: 'off', label: 'KEEP THE ORDER', help: 'Leave LightAct\'s order of timelines as it is: only their Start TCs move.' },
];

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function LightActRetimeView() {
  const la = useLightAct();
  const t = useLightActTimelines();
  useApp((a) => a.songs);
  const fps = fpsRational(useSettings((s) => s.set.fps)).nominal;
  const catalog = la.catalog;
  const plan = currentRetimePlan();
  const running = !!t.job && TIMELINES_RUNNING.includes(t.job.state);
  const result = t.retimeResult;
  const canWrite = !!plan && plan.writable && (plan.retimes + plan.reorders) > 0 && !running;
  const timelines = catalog?.groups.flatMap((g) => g.timelines.map((x) => ({ id: x.id, label: `${catalog.groups.length > 1 ? `${g.name || g.id} › ` : ''}${x.name || x.id}` }))) ?? [];
  /** 7200.5 → 02:00:00:15 at the project's rate */
  const tc = (s: number | null) => {
    if (s === null) return 'none';
    const whole = Math.floor(s + 1e-9);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${p(Math.floor(whole / 3600))}:${p(Math.floor((whole % 3600) / 60))}:${p(whole % 60)}:${p(Math.round((s - whole) * fps))}`;
  };
  const line = (p: SongRetimePlan) => {
    if (p.action === 'skip' || p.action === 'blocked') return `${p.timelineName ? `"${p.timelineName}" · ` : ''}${p.reason ?? ''}`;
    const also = p.alsoMoves.length ? ` · ${p.alsoMoves.length === 1 ? `"${p.alsoMoves[0]}" moves` : `${p.alsoMoves.length} later sections move`} with it` : '';
    return `"${p.timelineName}" · Start TC ${p.action === 'keep' ? `${p.tcOffset || tc(p.toSeconds)} — already` : `${tc(p.fromSeconds)} → ${p.tcOffset || tc(p.toSeconds)}`}${also}`;
  };

  return (
    <div className="la-body">
      <div className="la-modal wide inpanel">
        <div className="la-head">
          <div className="la-title">TIMECODE &amp; ORDER</div>
          <div className="la-sub">the set list's TC offsets as its timelines' Start TCs, and its order as LightAct's — nothing else of the project changes · a verified backup, then a new project beside the original</div>
        </div>
        <div className="la-bar">
          <div className={`cbtn${running ? ' off' : ''}`} data-help="Back to the bindings of the songs' lanes — EXPORT ALL, THIS SONG ONLY." onClick={() => { if (!running) showRetime(false); }}>← BINDINGS</div>
          <div className={`cbtn${running ? ' off' : ''}`} data-help="CREATE TIMELINES: make the timelines songs do not have yet, and write their sections." onClick={() => { if (!running) showTimelines(true); }}>CREATE TIMELINES…</div>
          {catalog
            ? <div className="la-file" title={`${catalog.project_path}\nSHA-256 ${catalog.project_sha256}`}>{catalog.project_path?.replace(/^.*[\\/]/, '')} · LightAct {catalog.lightact_version} · saved {catalog.project_mtime?.replace('T', ' ').slice(0, 19) ?? '?'}</div>
            : <div className={`cbtn cyan${la.busy ? ' off' : ''}`} data-help="Pick a saved LightAct project (.la). It is only read." onClick={() => { if (!la.busy) void readProject(); }}>{la.busy === 'inspecting' ? 'READING…' : 'CHOOSE A SAVED PROJECT (.la)…'}</div>}
          {catalog && <div className={`cbtn${la.busy || running ? ' off' : ''}`} title="read the saved file again — do this after saving in LightAct" onClick={() => { if (!la.busy && !running && catalog.project_path) void readProject(catalog.project_path); }}>↻ REFRESH</div>}
        </div>
        {la.error && <div className="la-note err">{la.error}</div>}
        {plan && !plan.writable && <div className="la-note warn">{plan.formatNote ?? 'LightAct\'s timeline format is not measured for this project\'s build.'} The plan below is what would be written.</div>}
        {plan && (
          <>
            <div className="la-sec">
              <div className="la-h">ORDER <em className="lt-count">{plan.top === 'off' ? 'left as it is' : `${plural(plan.reorders, 'group')} to re-order`}</em></div>
              <div className="lt-tops">
                {TOPS.map((o) => (
                  <div key={o.top} className={`tc-follow${plan.top === o.top ? ' on' : ''}${running ? ' off' : ''}`} data-help-title={o.label} data-help={o.help} onClick={() => { if (!running) setOrderTop(o.top); }}>{o.label}</div>
                ))}
              </div>
              {plan.groups.map((g) => (
                <div key={g.groupId} className="lt-order">
                  <div className="lt-order-h">{g.group || `Group ${g.groupId}`} {g.changes ? '' : <em>· already in this order</em>}</div>
                  <div className="lt-order-cols">
                    <ol className="lt-order-list was">{g.before.map((x) => <li key={x.id}>{x.name || x.id}</li>)}</ol>
                    <span className="lt-order-arrow">→</span>
                    <ol className="lt-order-list">{g.after.map((x) => <li key={x.id} className={x.song ? 'song' : ''}>{x.name || x.id}{x.song && x.song !== x.name ? <em> · {x.song}</em> : null}</li>)}</ol>
                  </div>
                </div>
              ))}
              {plan.top !== 'off' && !plan.groups.length && <div className="la-hint">No song has a timeline in this project yet — CREATE TIMELINES makes them.</div>}
              <div className="la-hint">Top to bottom, as LightAct lists them. Only the order changes — every timeline stays as it is — and a group's NEXT / PREV go by it.</div>
            </div>
            <div className="la-sec">
              <div className="la-h">START TC <em className="lt-count">{plural(plan.retimes, 'timeline')} to move</em></div>
              <div className="lt-list">
                {plan.songs.map((p) => {
                  const choice = t.choices[p.songId] ?? 'auto';
                  return (
                    <div key={p.songId} className={`lt-song ${p.action}`}>
                      <div className="lt-row" title={p.song}>
                        <span className="lt-name">{p.song}</span>
                        <select className="lt-pick" value={String(choice)} disabled={running} onClick={(e) => e.stopPropagation()}
                          onChange={(e) => { const v = e.target.value; setTimelineChoice(p.songId, (v === 'auto' || v === 'new' || v === 'skip' ? v : Number(v)) as TimelineChoice); }}>
                          <option value="auto">AUTO{choice === 'auto' && p.timelineName ? ` → ${p.timelineName}` : ''}</option>
                          {timelines.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                          <option value="skip">SKIP</option>
                        </select>
                        <span className={`lt-act ${p.action}`}>{ACTION_TEXT[p.action]}</span>
                        <span className="lt-sum">{line(p)}</span>
                      </div>
                      {p.notes.map((n, i) => <div key={i} className="la-hint warn">{n}</div>)}
                    </div>
                  );
                })}
                {!plan.songs.length && <div className="la-empty">The set list has no songs.</div>}
              </div>
              <div className="la-hint">A timeline's Start TC is on its first section (LightAct › the section's synced start). It moves to the song's TC offset; another section with a Start TC of its own moves by the same amount, so it keeps its place. Sections, layers, tracks and keys are not touched — sections you made yourself are fine here. A song with no timeline yet: CREATE TIMELINES.</div>
            </div>
          </>
        )}
        {!catalog && <div className="la-empty">Choose the saved LightAct project of the show: the plan shows each song's timeline with its Start TC now and then, and each group's order, before anything is written.</div>}

        {t.job && (
          <div className="la-sec">
            <div className="la-h">{STATE_TEXT[t.job.state] ?? t.job.state.toUpperCase()}</div>
            {running && <div className="la-prog"><div style={{ width: `${Math.round(t.job.progress * 100)}%` }} /></div>}
            <div className={`la-line${t.job.state === 'failed' || t.job.state === 'recovery_required' ? ' err' : ''}`}>{t.job.message}</div>
            {result?.artifacts && result.state === 'complete' && (
              <div className="la-result">
                <div className="la-line"><b>{plural(result.changes.filter((c) => c.kind === 'timeline').length, 'Start TC')}</b> moved · {plural(result.changes.filter((c) => c.kind === 'order').length, 'group')} put in order · {result.asPlanned ? 'the copy holds exactly the plan' : 'NOT AS PLANNED'}</div>
                {result.changes.map((c) => c.kind === 'timeline'
                  ? <div key={`t${c.timeline_id}`} className="la-hint">{c.song} → "{c.name}" · Start TC {tc(c.tc_from_seconds)} → {tc(c.tc_start_seconds)}{c.moved.length > 1 ? ` · ${c.moved.length - 1} later section${c.moved.length === 2 ? '' : 's'} moved with it` : ''}</div>
                  : <div key={`g${c.group_id}`} className="la-hint">{c.group || `Group ${c.group_id}`} · top to bottom: {c.names.join(', ')}</div>)}
                <div className="la-path" title="click to show the file" onClick={() => void revealArtifact(result.artifacts!.outputPath)}>NEW PROJECT · {result.artifacts.outputPath}</div>
                <div className="la-path" title="click to show the file" onClick={() => void revealArtifact(result.artifacts!.backupPath)}>BACKUP · {result.artifacts.backupPath}</div>
                <div className="la-path" title="click to show the file" onClick={() => void revealArtifact(result.artifacts!.reportPath)}>RECEIPT · {result.artifacts.reportPath}</div>
                <div className="la-hint">Open it in LightAct, check the order of the timelines and a Start TC against the clock, and save it there once. Then READ IT here, so the next plan works from it.</div>
              </div>
            )}
          </div>
        )}

        <div className="la-foot">
          <div className="la-hint">{plan ? (plan.writable ? `${plural(plan.retimes, 'Start TC')} · ${plural(plan.reorders, 'group')} re-ordered — one backup, one new project; if one cannot be written, nothing is` : 'nothing can be written yet — see the note above') : 'choose a saved project'}</div>
          {running
            ? <div className="cbtn" title="stops before the next file is published; a backup that was already written is kept" onClick={cancelTimelines}>CANCEL</div>
            : <>
                {result?.state === 'complete' && <div className="cbtn cyan" title="starts LightAct on the new project. Nothing is closed and nothing plays until you press play there." onClick={() => void openTimelinesCopy()}>OPEN COPY IN LIGHTACT</div>}
                {result?.state === 'complete' && <div className="cbtn" data-help="Read the new project into this panel, so the next plan works from what was written." onClick={() => void readTimelinesCopy()}>READ IT</div>}
                <div className={`cbtn pink${canWrite ? '' : ' off'}`} data-help={plan?.writable ? 'Write every Start TC and the order of the plan: a verified backup first, then a new project beside the original. Nothing else of the project changes.' : 'LightAct\'s timeline format is not measured for this project yet: nothing can be written.'}
                  onClick={() => { if (canWrite) void runRetime(); }}>WRITE TIMECODE &amp; ORDER{plan ? ` · ${plan.retimes + plan.reorders}` : ''}</div>
              </>}
        </div>
      </div>
    </div>
  );
}
