/**
 * LIGHTACT BRIDGE › TIMELINES — CREATE TIMELINES: one LightAct timeline per song of the set list, the song's sections
 * as its sections (LightAct's cues: back to back, each from its start to the next), the song's TC offset as the first
 * one's Start TC. The whole plan is on screen before anything is written: per song, the timeline it goes into (found by
 * its bindings or its name; yours to change), whether that timeline is made or updated, and every section — added,
 * changed, kept, removed, LightAct's default one taken over; a timeline with sections made by hand is BLOCKED and they
 * are listed. One button writes it all: a verified backup, then a new project beside the original.
 *
 * NEW TIMELINES FROM [0.60.0]: a new timeline is a copy of the project's template timeline (AUTO: the one named Template)
 * — its tracks and layers with every node, clip and setting — or LightAct's blank one.
 */
import { readProject, revealArtifact, useLightAct } from '@/engine/lightactStore';
import { cancelTimelines, currentTimelinesPlan, expandTimelineSong, openTimelinesCopy, readTimelinesCopy, runCreateTimelines, setTimelineChoice, setTimelineGroup, setTimelineTemplate, showTimelines, TIMELINES_RUNNING, useLightActTimelines } from '@/engine/lightactTimelinesStore';
import { cueClock, type SongTimelinePlan, type TimelineChoice } from '@/engine/lightactTimelines';
import { useKeyframes } from '@/engine/keyframes';
import { useSections } from '@/engine/sections';
import { useApp } from '@/store/app';

const ACTION_TEXT: Record<SongTimelinePlan['action'], string> = { create: 'CREATE', update: 'UPDATE', skip: 'SKIP', blocked: 'BLOCKED' };
const CUE_TEXT = { add: '+ ADD', update: '⇄ CHANGE', keep: '= KEEP' } as const;
const STATE_TEXT: Record<string, string> = { validating: 'CHECKING', backing_up: 'BACKING UP', writing_copy: 'WRITING THE COPY', complete: 'PROJECT COPY CREATED', failed: 'NOT WRITTEN', stale: 'STALE — REFRESHED', cancelled: 'CANCELLED', recovery_required: 'RECOVERY NEEDED' };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function summary(p: SongTimelinePlan): string {
  if (p.action === 'skip' || p.action === 'blocked') return p.reason ?? '';
  const n = (a: string) => p.cues.filter((c) => c.action === a).length;
  const length = p.lengthSeconds !== null ? `${cueClock(p.lengthSeconds)} · ` : '';
  const tc = p.tcStartSeconds > 0 ? ` · Start TC ${p.tcOffset || `${p.tcStartSeconds} s`}` : '';
  if (p.action === 'create') return `${p.template ? `copy of "${p.template.name}" · ` : ''}${length}${plural(p.cues.length, 'section')}${tc}`;
  const parts = [n('add') && `${n('add')} added`, n('update') && `${n('update')} changed`, n('keep') && `${n('keep')} kept`, p.removed.length && `${p.removed.length} removed`].filter(Boolean);
  return `${length}${parts.length ? parts.join(' · ') : 'nothing to change'}${p.cues.some((c) => c.adopt) ? ' · takes over LightAct\'s default Section 1' : ''}${tc}`;
}

/** Every section line of a song in time order: what is written (start → end), what is removed, the sections made by hand, the song sections left out. */
function cueRows(p: SongTimelinePlan): { key: string; kind: string; label: string; seconds: number; end?: number; name: string; note?: string }[] {
  const rows = [
    ...p.cues.map((c, i) => ({ key: `c${i}`, kind: c.action, label: c.adopt ? '⇄ TAKE OVER' : CUE_TEXT[c.action], seconds: c.seconds, end: c.end, name: c.name,
      note: [c.adopt ? 'LightAct\'s default Section 1, made StruKture\'s' : c.was ? `was ${c.was.name}, ${cueClock(c.was.seconds)} → ${cueClock(c.was.seconds + c.was.length)}` : '', i === 0 && p.tcStartSeconds > 0 ? `Start TC ${p.tcOffset || `${p.tcStartSeconds} s`}` : ''].filter(Boolean).join(' · ') || undefined })),
    ...p.removed.map((c) => ({ key: `r${c.id}`, kind: 'remove', label: '− REMOVE', seconds: c.seconds, end: c.seconds + c.length, name: c.name, note: 'StruKture\'s — no song section asks for it any more' })),
    ...p.handCues.map((c) => ({ key: `h${c.id}`, kind: 'hand', label: 'MADE BY HAND', seconds: c.seconds, end: c.seconds + c.length, name: c.name, note: 'never changed — this is why the timeline is blocked' })),
    ...p.dropped.map((c, i) => ({ key: `d${i}`, kind: 'drop', label: 'NOT WRITTEN', seconds: c.seconds, name: c.name, note: c.why })),
  ];
  return rows.sort((a, b) => a.seconds - b.seconds);
}

const WHY_TEXT: Record<SongTimelinePlan['why'], string> = { binding: 'the timeline its bindings go to', name: 'the timeline that carries its name', choice: 'picked here', new: 'no timeline carries it yet' };

export function LightActTimelinesView() {
  const la = useLightAct();
  const t = useLightActTimelines();
  // what the plan is made of: the set list, its analyses, its sections (a section renamed with the panel open), the lanes
  useApp((a) => a.songs);
  useApp((a) => a.analysisRev);
  useSections((x) => x.rev);
  useKeyframes((k) => k.rev);
  const catalog = la.catalog;
  const plan = currentTimelinesPlan();
  const running = !!t.job && TIMELINES_RUNNING.includes(t.job.state);
  const result = t.result;
  const timelines = catalog?.groups.flatMap((g) => g.timelines.map((x) => ({ id: x.id, label: `${catalog.groups.length > 1 ? `${g.name || g.id} › ` : ''}${x.name || x.id}` }))) ?? [];
  const canWrite = !!plan && plan.writable && (plan.creates + plan.updates) > 0 && !running;
  // NEW TIMELINES FROM: every timeline of the project, with its layers; one that cannot be copied says why and is not offered
  const templates = (catalog?.timelines ?? []).map((x) => ({ id: x.timeline_id, problem: x.template_problem ?? null,
    label: `${(catalog?.groups.length ?? 0) > 1 ? `${x.group || x.group_id} › ` : ''}${x.name || x.timeline_id} · ${plural(x.layers?.length ?? 0, 'layer')}${x.template_problem ? ` — cannot be copied: ${x.template_problem}` : ''}` }));
  const from = t.template === 'auto' ? (plan?.template ? String(plan.template.id) : 'blank') : String(t.template);
  const tpl = plan?.template ?? null;

  return (
    <div className="la-body">
      <div className="la-modal wide inpanel">
        <div className="la-head">
          <div className="la-title">CREATE TIMELINES</div>
          <div className="la-sub">one LightAct timeline per song of the set list, its sections as cues · a verified backup, then a new project beside the original · the show file itself is never written</div>
        </div>
        <div className="la-bar">
          <div className={`cbtn${running ? ' off' : ''}`} data-help="Back to the bindings of the songs' lanes — EXPORT ALL, THIS SONG ONLY." onClick={() => { if (!running) showTimelines(false); }}>← BINDINGS</div>
          {catalog
            ? <div className="la-file" title={`${catalog.project_path}\nSHA-256 ${catalog.project_sha256}`}>{catalog.project_path?.replace(/^.*[\\/]/, '')} · LightAct {catalog.lightact_version} · saved {catalog.project_mtime?.replace('T', ' ').slice(0, 19) ?? '?'}</div>
            : <div className={`cbtn cyan${la.busy ? ' off' : ''}`} data-help="Pick a saved LightAct project (.la). It is only read." onClick={() => { if (!la.busy) void readProject(); }}>{la.busy === 'inspecting' ? 'READING…' : 'CHOOSE A SAVED PROJECT (.la)…'}</div>}
          {catalog && <div className={`cbtn${la.busy || running ? ' off' : ''}`} title="read the saved file again — do this after saving in LightAct" onClick={() => { if (!la.busy && !running && catalog.project_path) void readProject(catalog.project_path); }}>↻ REFRESH</div>}
        </div>
        {la.error && <div className="la-note err">{la.error}</div>}
        {plan && !plan.writable && (
          <div className="la-note warn" title={catalog?.timeline_format?.evidence ?? undefined}>
            {plan.formatNote ?? `Timelines and cues were measured in LightAct ${catalog?.timeline_format?.builds.join(', ') || '—'}; this project was saved by ${catalog?.lightact_version ?? 'another build'}.`} The plan below is what would be written.
          </div>
        )}
        {plan && (
          <>
            <div className="la-sec">
              <div className="la-h">NEW TIMELINES FROM</div>
              <div className="la-dest">
                <select className="lt-group lt-template" value={from} disabled={running}
                  data-help="What a new timeline is made from. A timeline of the project (your Template) is copied: its tracks, its layers with every node, clip, variable and setting, the layer connections between them — with the song's name, length, sections and Start TC. Or LightAct's blank timeline, three empty tracks. The template itself is never changed. A new timeline stands on Stop when the project opens: LightAct draws every timeline that is on Pause."
                  onChange={(e) => setTimelineTemplate(e.target.value === 'blank' ? 'blank' : Number(e.target.value))}>
                  {templates.map((x) => <option key={x.id} value={x.id} disabled={!!x.problem}>{x.label}</option>)}
                  <option value="blank">LIGHTACT&apos;S BLANK TIMELINE · 3 empty tracks</option>
                </select>
                <span className="la-hint">{tpl
                  ? `a copy of "${tpl.name}": its ${plural(tpl.layers.length, 'layer')}${tpl.layers.length ? ` (${tpl.layers.slice(0, 6).map((l) => l.name || '?').join(', ')}${tpl.layers.length > 6 ? ', …' : ''})` : ''} on ${plural(tpl.tracks, 'track')}, with every node, clip and setting · a layer as long as the template becomes as long as the song · "${tpl.name}" itself is never changed`
                  : 'a new timeline is LightAct\'s blank one: three empty tracks, no layers'}</span>
              </div>
              {plan.templateNote && <div className="la-note warn">{plan.templateNote}</div>}
              {plan.templateProblem && <div className="la-note err">NEW TIMELINES FROM: {plan.templateProblem} — pick another, or LightAct&apos;s blank timeline. No new timeline is made until then.</div>}
            </div>
            <div className="la-sec">
              <div className="la-h">WHERE NEW TIMELINES GO</div>
              <div className="la-dest">
                <select className="lt-group" value={plan.groupId ?? 0} disabled={running} onChange={(e) => setTimelineGroup(Number(e.target.value) || null)}>
                  {!catalog!.groups.length && <option value={0}>no timeline group in this project</option>}
                  {catalog!.groups.map((g) => <option key={g.id} value={g.id}>{g.name || g.id} · {plural(g.timelines.length, 'timeline')}</option>)}
                </select>
                <span className="la-hint">a new timeline is named like its song (the _TC_ tail dropped) and is as long as the song{tpl ? ` — by default into "${tpl.name}"'s group` : ''}; a timeline that already carries a song is updated, never made twice</span>
              </div>
            </div>
            <div className="la-sec">
              <div className="la-h">SONGS <em className="lt-count">{plan.creates} to create · {plan.updates} to update · {plural(plan.cueWrites, 'section')} to write</em></div>
              <div className="lt-list">
                {plan.songs.map((p) => {
                  const choice = t.choices[p.songId] ?? 'auto';
                  const open = t.expanded === p.songId;
                  return (
                    <div key={p.songId} className={`lt-song ${p.action}`}>
                      <div className="lt-row" onClick={() => expandTimelineSong(p.songId)} title={p.action === 'create' || p.action === 'update' ? `${p.song} · ${WHY_TEXT[p.why]}` : p.song}>
                        <span className="lt-caret">{open ? '▾' : '▸'}</span>
                        <span className="lt-name">{p.song}</span>
                        <select className="lt-pick" value={String(choice)} disabled={running} onClick={(e) => e.stopPropagation()}
                          onChange={(e) => { const v = e.target.value; setTimelineChoice(p.songId, (v === 'auto' || v === 'new' || v === 'skip' ? v : Number(v)) as TimelineChoice); }}>
                          <option value="auto">AUTO{p.action === 'update' && choice === 'auto' ? ` → ${p.timelineName}` : p.action === 'create' && choice === 'auto' ? ' → new' : ''}</option>
                          <option value="new">NEW TIMELINE</option>
                          {timelines.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                          <option value="skip">SKIP</option>
                        </select>
                        <span className={`lt-act ${p.action}`}>{ACTION_TEXT[p.action]}</span>
                        <span className="lt-sum">{p.action === 'create' || p.action === 'update' ? `"${p.timelineName}" · ` : ''}{summary(p)}</span>
                      </div>
                      {open && (
                        <div className="lt-cues">
                          {cueRows(p).map((r) => (
                            <div key={r.key} className={`lt-cue ${r.kind}`}>
                              <span className="lt-ca">{r.label}</span><span className="lt-t">{cueClock(r.seconds)}{r.end !== undefined ? ` → ${cueClock(r.end)}` : ''}</span><span className="lt-cn">{r.name}</span>
                              {r.note && <span className="lt-was">{r.note}</span>}
                            </div>
                          ))}
                          {p.notes.map((n, i) => <div key={`n${i}`} className="la-hint warn">{n}</div>)}
                          {!p.cues.length && !p.removed.length && !p.handCues.length && !p.dropped.length && <div className="la-hint">{p.action === 'skip' || p.action === 'blocked' ? p.reason : 'no cues'}</div>}
                        </div>
                      )}
                    </div>
                  );
                })}
                {!plan.songs.length && <div className="la-empty">The set list has no songs.</div>}
              </div>
              <div className="la-hint">LightAct's cues are its timeline sections, and they run back to back: each of the song's sections becomes one, from its start (seconds from the song's start) to where the next one starts — a song whose first section starts later gets a START section before it. The song's TC offset is the first section's Start TC. Only sections StruKture made are ever changed or removed (it marks them in their Notes), and LightAct's untouched default Section 1 is taken over; a timeline with sections made by hand is BLOCKED — they would have to move. The result says how exactly LightAct holds each time.</div>
            </div>
          </>
        )}
        {!catalog && <div className="la-empty">Choose the saved LightAct project of the show: the plan shows, per song, the timeline it gets and its cues, before anything is written.</div>}

        {t.job && (
          <div className="la-sec">
            <div className="la-h">{STATE_TEXT[t.job.state] ?? t.job.state.toUpperCase()}</div>
            {running && <div className="la-prog"><div style={{ width: `${Math.round(t.job.progress * 100)}%` }} /></div>}
            <div className={`la-line${t.job.state === 'failed' || t.job.state === 'recovery_required' ? ' err' : ''}`}>{t.job.message}</div>
            {result?.artifacts && result.state === 'complete' && (
              <div className="la-result">
                <div className="la-line">
                  <b>{plural(result.timelines.filter((x) => x.action === 'create').length, 'timeline')}</b> made · {result.timelines.filter((x) => x.action === 'update').length} updated · {plural(result.timelines.reduce((n, x) => n + x.cues.filter((c) => c.action !== 'keep').length + x.removed.length, 0), 'section')} written · every section within {(result.maxErrorSeconds * 1e6).toFixed(1)} µs of the song section's start, as LightAct holds the time · {result.asPlanned ? 'the copy holds exactly the plan' : 'NOT AS PLANNED'}
                </div>
                {result.timelines.map((x) => <div key={x.timeline_id} className="la-hint">{x.song} → "{x.name}" · {x.action === 'create' ? `new${x.template_name !== undefined ? ` · a copy of "${x.template_name}", ${plural(x.layers?.length ?? 0, 'layer')}` : ''} · ${cueClock(x.length_seconds)} · ${plural(x.cues.length, 'section')}` : `${x.cues.filter((c) => c.action === 'add').length} added · ${x.cues.filter((c) => c.action === 'update').length} changed · ${x.cues.filter((c) => c.action === 'keep').length} kept · ${x.removed.length} removed${x.adopted !== null ? ' · LightAct\'s default Section 1 taken over' : ''}`}{x.tc_start_seconds > 0 ? ` · Start TC ${x.tc_start_seconds} s` : ''}</div>)}
                <div className="la-path" title="click to show the file" onClick={() => void revealArtifact(result.artifacts!.outputPath)}>NEW PROJECT · {result.artifacts.outputPath}</div>
                <div className="la-path" title="click to show the file" onClick={() => void revealArtifact(result.artifacts!.backupPath)}>BACKUP · {result.artifacts.backupPath}</div>
                <div className="la-path" title="click to show the file" onClick={() => void revealArtifact(result.artifacts!.reportPath)}>RECEIPT · {result.artifacts.reportPath}</div>
                <div className="la-hint">Open it in LightAct, check the timelines and their sections (and a Start TC against the clock), and save it there once. Then READ IT here, so the next plan — and the bindings — work from it.</div>
              </div>
            )}
          </div>
        )}

        <div className="la-foot">
          <div className="la-hint">{plan ? (plan.writable ? `${plan.creates} new timeline${plan.creates === 1 ? '' : 's'} · ${plan.updates} updated · ${plural(plan.cueWrites, 'section')} — one backup, one new project; if one song cannot be written, nothing is` : 'nothing can be written yet — see the note above') : 'choose a saved project'}</div>
          {running
            ? <div className="cbtn" title="stops before the next file is published; a backup that was already written is kept" onClick={cancelTimelines}>CANCEL</div>
            : <>
                {result?.state === 'complete' && <div className="cbtn cyan" title="starts LightAct on the new project. Nothing is closed and nothing plays until you press play there." onClick={() => void openTimelinesCopy()}>OPEN COPY IN LIGHTACT</div>}
                {result?.state === 'complete' && <div className="cbtn" data-help="Read the new project into this panel, so the plan and the bindings work from what was written." onClick={() => void readTimelinesCopy()}>READ IT</div>}
                <div className={`cbtn pink${canWrite ? '' : ' off'}`} data-help={plan?.writable ? 'Write every timeline and section of the plan: a verified backup first, then a new project beside the original. Sections you made by hand are never touched.' : 'LightAct\'s timeline format is not measured for this project yet: nothing can be written.'}
                  onClick={() => { if (canWrite) void runCreateTimelines(); }}>CREATE TIMELINES{plan ? ` · ${plan.creates + plan.updates}` : ''}</div>
              </>}
        </div>
      </div>
    </div>
  );
}
