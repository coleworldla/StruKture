/**
 * LIGHTACT BRIDGE — the bindings editor of one song: source, destination, bindings, quality, result.
 * It is the right-hand side of the LIGHTACT BRIDGE panel (panels/LightActExport.tsx), which lists the
 * songs of the set list beside it and exports all of them in one go [0.20.0]; until 0.19.4 it was a dialog.
 *
 * The destination is a SAVED .la and a Group › Timeline in it, by native id (names repeat; ids
 * are what is kept): the export writes every layer of that timeline a lane is routed to — one
 * strict package per layer, one transaction, one new project. BINDINGS works like ROUTING: any lane goes to any control the
 * writer can take, found with a searchable picker; every row says what it proves — a Notch
 * identity is evidence on the row, never a lock — and a row follows its control when LightAct
 * re-creates it under a new id. One button stages,
 * validates, backs the project up and writes a new project beside it; opening that copy in
 * LightAct, having played it and having looked at it are three further, separate statements.
 */
import { useRef, useState, type MouseEvent } from 'react';
import { playsKeys } from '@/engine/lightactKeys';
import { batchSongs, bindRow, cancelExport, chooseDestination, clearCarried, keysFromLightAct, markMilestone, openCopy, readProject, revealArtifact, runExport, runExportAll, setExportOption, setLaneExcluded, setRowChoices, songContext, unbindRow, useLightAct } from '@/engine/lightactStore';
import { ControlPicker, PICKER_H, type ControlPickTarget } from './LightActControlPicker';
import { LightActCreateLanes } from './LightActCreateLanes';
import { exportLanes, findTimeline, optionLabel } from '@/engine/lightactExport';
import { useKeyframes } from '@/engine/keyframes';
import { useApp } from '@/store/app';
import { LightActSend } from './LightActSend';
import { openAlready } from '@/engine/lightactSend';
import { useLightactApi } from '@/engine/lightactApiStore';
import type { ExportJobState, LaDestination } from '@/engine/lightactTypes';

const RUNNING: ExportJobState[] = ['evaluating', 'validating', 'backing_up', 'writing_copy'];
const VERDICT_TEXT = { verified: '✓ VERIFIED', wired: '✓ WIRED', custom: '○ CUSTOM', choice: '⇉ CHOICE', remapped: '⇄ REMAPPED', unverified: '? UNPROVEN', error: '✕' } as const;
const STATE_TEXT: Partial<Record<ExportJobState, string>> = { evaluating: 'EVALUATING', validating: 'VALIDATING', backing_up: 'BACKING UP', writing_copy: 'WRITING THE COPY', complete: 'PROJECT COPY CREATED', ready: 'PACKAGE STAGED · IMPORT PENDING', cancelled: 'CANCELLED', failed: 'NOT EXPORTED', stale: 'STALE — REFRESHED', recovery_required: 'RECOVERY NEEDED' };

export function LightActExportBody() {
  const s = useLightAct();
  useKeyframes((k) => k.rev);
  useApp((a) => a.songs);
  // the song in view: the panel's selection — its lanes are its own, it need not be the song that plays
  const ctx = songContext();
  const song = ctx?.song;
  const [pick, setPick] = useState<ControlPickTarget | null>(null);
  const [laneQ, setLaneQ] = useState('');
  const list = useRef<HTMLDivElement | null>(null);

  const { catalog, preset, check, reports, job, result } = s;
  const exporting = !!job && RUNNING.includes(job.state);
  // SEND TO OPEN LIGHTACT reads and exports by itself: until it is done nothing else here may
  const running = exporting || !!s.send.step;
  const d = preset?.destination;
  const group = catalog?.groups.find((g) => g.id === d?.groupId);
  const dest = catalog && preset ? findTimeline(catalog, preset.destination) : null;
  const many = (dest?.layers.length ?? 0) > 1;
  const go = (next: Partial<LaDestination>) => { if (d) void chooseDestination({ ...d, ...next }); };
  const lanes = exportLanes(ctx?.tracks ?? [], ctx?.groups ?? []);
  const ready = batchSongs(s);
  const batch = s.batch;
  const isOpen = useLightactApi((link) => openAlready((result?.artifacts ?? batch?.artifacts)?.outputPath, link));
  const errors = check?.issues.filter((i) => i.severity === 'error') ?? [];
  const warnings = check?.issues.filter((i) => i.severity === 'warning') ?? [];
  const general = [...errors, ...warnings].filter((i) => !i.rowId && !i.trackId);
  const laneName = (trackId: string) => lanes.find((l) => l.track.id === trackId)?.label ?? trackId;
  // the picker opens under whatever was clicked — above it when there is no room below
  const openPick = (e: MouseEvent<HTMLElement>, t: Omit<ControlPickTarget, 'x' | 'y'>) => { if (running) return; const r = e.currentTarget.getBoundingClientRect(); const below = r.bottom + 4; setPick({ ...t, x: r.left, y: below + PICKER_H > window.innerHeight ? Math.max(8, r.top - PICKER_H - 4) : below }); };
  const followed = s.healed.filter((n) => n.how !== 'dropped');
  // the footer names what is in the way, and a click goes there
  const firstError = errors[0];
  const showIssue = () => { const id = firstError?.trackId; if (id) list.current?.querySelector(`[data-lane="${id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }); };
  const lq = laneQ.trim().toLowerCase();

  return (
    <div className="la-body">
      <div className="la-modal wide inpanel">
        <div className="la-head">
          <div className="la-title">{song ? song.name : 'LIGHTACT BRIDGE'}</div>
          <div className="la-sub">a verified backup, then a new project beside the original · the show file itself is never written</div>
        </div>
        {s.helper && !s.helper.ok && <div className="la-note err">{s.helper.reason}</div>}
        {s.error && s.error !== s.job?.message && <div className="la-note err">{s.error}</div>}
        {!!s.catalog?.null_nodes?.length && (
          <div className="la-note warn" title="LightAct re-creates a reloaded Notch block's variables and leaves the getter nodes of the old ones in the layer's graph: they name no variable, are wired to nothing and carry LightAct's 'no object' id. They do nothing in the show; the export reads past them and leaves them as they are. Deleting them in LightAct (the layer's node graph) tidies the project.">
            LightAct left {s.catalog.null_nodes.reduce((n, x) => n + x.count, 0)} getter nodes that point at nothing in {s.catalog.null_nodes.map((x) => `${x.timeline} › ${x.layer} (${x.count})`).join(', ')} — leftovers of a reloaded Notch block. They are read past and left alone; deleting them in LightAct tidies the graph.
          </div>
        )}

        <div className="la-sec">
          <div className="la-h">SOURCE</div>
          <div className="la-line">{song ? <><b>{song.name}</b>{ctx?.active ? '' : ' (not the song that is open — its lanes are read from the project)'} · {(ctx?.duration ?? 0).toFixed(3)} s of song time from 0 · show offset {song.tcOffset || '00:00:00:00'} stays a separate fact: it is never added to a key</> : 'no song loaded'}</div>
        </div>

        <div className="la-sec">
          <div className="la-h">DESTINATION</div>
          <div className="la-bar">
            <div className={`cbtn cyan${s.busy || running ? ' off' : ''}`}
              data-help={catalog
                ? 'Pick a different saved LightAct project (.la) in a file dialog and read it instead. The file is only read; this song’s bindings saved for that project load with it.'
                : 'Pick a saved LightAct project (.la) in a file dialog and read its groups, timelines and layers — the file is only read, never written. This song’s bindings for it load, or the timeline named like the song is picked.'}
              data-help-disabled="Wait until the current read or export has finished."
              onClick={() => { if (!s.busy && !running) void readProject(); }}>{s.busy === 'inspecting' ? 'READING…' : catalog ? 'ANOTHER PROJECT…' : 'CHOOSE A SAVED PROJECT (.la)…'}</div>
            {catalog && preset && <div className={`cbtn${s.busy || running ? ' off' : ''}`} title="read the saved file again — do this after saving in LightAct" onClick={() => { if (!s.busy && !running) void readProject(preset.projectPath); }}>↻ REFRESH</div>}
            {catalog && <div className="la-file" title={`${catalog.project_path}\nSHA-256 ${catalog.project_sha256}\nsaved ${catalog.project_mtime ?? '?'}`}>{catalog.project_path?.replace(/^.*[\\/]/, '')} · LightAct {catalog.lightact_version} · saved {catalog.project_mtime?.replace('T', ' ').slice(0, 19) ?? '?'}</div>}
          </div>
          {catalog && s.saved && (
            <div className="la-note warn" title={s.saved.path}>
              {s.saved.copy
                ? <>LightAct saved a newer copy of this show — <b>{s.saved.name}</b> ({new Date(s.saved.mtimeMs).toLocaleString()}). This panel reads {catalog.project_path?.replace(/^.*[\\/]/, '')}: what was saved in the copy — a timeline renamed, a layer added — is not in it, and an export from it would leave that out.{' '}</>
                : <>LightAct saved this project again ({new Date(s.saved.mtimeMs).toLocaleString()}) — what changed there, a timeline renamed or a layer added, is not read yet.{' '}</>}
              <span className={`cbtn cyan${s.busy || running ? ' off' : ''}`}
                data-help={s.saved.copy ? `Read ${s.saved.name}, the newer copy LightAct saved, in place of the file this panel shows now.` : 'Read the saved project again, so what LightAct saved there shows here.'}
                onClick={() => { const to = s.saved?.path; if (to && !s.busy && !running) void readProject(to); }}>{s.saved.copy ? 'READ IT' : '↻ REFRESH'}</span>
            </div>
          )}
          {catalog && <div className="la-hint">This is the project as it was last SAVED. Changes LightAct has not saved are not in it: save there — this panel notices the save — then read it.</div>}
          {catalog && preset && (
            <div className="la-dest">
              <select value={d?.groupId ?? 0} onChange={(e) => go({ groupId: Number(e.target.value), timelineId: 0 })}><option value={0}>group…</option>{catalog.groups.map((g) => <option key={g.id} value={g.id}>{g.name || g.id} · {g.id}</option>)}</select>
              <span>›</span>
              <select value={d?.timelineId ?? 0} disabled={!group} onChange={(e) => go({ timelineId: Number(e.target.value) })}><option value={0}>timeline…</option>{group?.timelines.map((t) => <option key={t.id} value={t.id}>{t.name || t.id} · {t.id} · {t.tracks.reduce((k, x) => k + x.layers.length, 0)} layers</option>)}</select>
              <span className="la-hint">every layer of the timeline is a destination — a lane goes to whichever layer has its control</span>
            </div>
          )}
          {dest && (
            <div className="la-layers">
              {dest.layers.map((tl) => {
                const rep = reports[tl.layer.id];
                const n = (preset?.rows ?? []).filter((r) => r.layerId === tl.layer.id).length;
                const can = new Set(tl.layer.variables.filter((v) => v.import_supported || v.reference).map((v) => v.component_of?.variable_id ?? v.id)).size;
                return (
                  <div key={tl.layer.id} className={`la-layer${n ? ' on' : ''}${can ? '' : ' off'}`} title={can ? `${tl.breadcrumb} · layer ${tl.layer.id}` : `${tl.breadcrumb} · layer ${tl.layer.id}\n${tl.layer.start_seconds !== 0 ? `starts at ${tl.layer.start_seconds} s — only a layer that starts at 0 can take curves: nothing is shifted to fit` : 'none of its controls can take curves yet'}`}>
                    <b>{tl.label}</b> · {tl.layer.runtime_duration_seconds.toFixed(3)} s{tl.layer.start_seconds !== 0 ? ` · starts at ${tl.layer.start_seconds} s` : ''} · {can} control{can === 1 ? '' : 's'}
                    {rep?.notch_nodes.map((k) => <span key={k.node_id}> · plays <i>{k.composition_name ?? '?'}</i> of {k.block_path || 'a block'}{k.block_exists ? '' : ' (file not found)'}</span>)}
                    {n > 0 && <em>{n} binding{n === 1 ? '' : 's'}</em>}
                  </div>
                );
              })}
              {s.busy === 'binding' && <div className="la-hint">reading the node graphs of this timeline…</div>}
            </div>
          )}
          {dest && s.parked.length > 0 && <div className="la-hint">{s.parked.length} binding{s.parked.length === 1 ? '' : 's'} on other timelines of this project {s.parked.length === 1 ? 'is' : 'are'} kept — pick that timeline above to work on {s.parked.length === 1 ? 'it' : 'them'}.</div>}
          {[...new Set(Object.values(reports).flatMap((r) => r?.warnings ?? []))].map((w) => <div key={w} className="la-note warn">{w}</div>)}
          {general.map((i) => <div key={i.message} className={`la-note ${i.severity === 'error' ? 'err' : 'warn'}`}>{i.message}</div>)}
        </div>

        {dest && preset && <LightActCreateLanes running={running} />}

        {dest && preset && (
          <div className="la-sec grow">
            <div className="la-h">BINDINGS <em>lane → control, like ROUTING: any lane to any control · one lane may drive several · a control takes one lane</em></div>
            <div className="la-bar">
              <div className="rt-search la-lanesearch" title="narrow the lanes — by lane name or by the control a lane goes to">
                <span className="rt-searchico">⌕</span>
                <input value={laneQ} onChange={(e) => setLaneQ(e.target.value)} placeholder="find lane or control…" spellCheck={false} />
                <span className="rt-searchx" data-help-title="Clear lane search" data-help="Empty the lane search, so every lane of this song shows in BINDINGS again." onClick={() => setLaneQ('')}>✕</span>
              </div>
              <div className="la-hint">a lane's 0–1 is the control's own range in LightAct, its Min to its Max · new lanes from LightAct's params: CREATE LANES above</div>
            </div>
            {s.carried && (
              <div className="la-note ok" title={`from ${s.carried.from}\n\nAn export never writes the project it read: it writes a new file beside it, and saving under another name in LightAct makes one too. The bindings are kept per file, so this song had none for the file that is open. They were brought over and re-pointed at the control of their name (or the Notch property they are proven to feed) in THIS project — every row below says what it proves, exactly as a saved one does.`}>
                {s.carried.rows} binding{s.carried.rows === 1 ? '' : 's'} carried over from {s.carried.from.replace(/^.*[\\/]/, '')} — this song had none for {catalog?.project_path?.replace(/^.*[\\/]/, '') ?? 'this project'}, and every export writes a new file. Each row was re-pointed at the control of its name here and is judged below like any other.
                <span className={`la-accept${running ? ' off' : ''}`} title="drop them and bind this project from nothing — the bindings of the project they came from stay where they are" onClick={() => { if (!running) clearCarried(); }}>START FRESH</span>
              </div>
            )}
            {followed.length > 0 && <div className="la-note ok">{followed.length} binding{followed.length === 1 ? '' : 's'} followed {followed.length === 1 ? 'its control' : 'their controls'} to new ids — LightAct re-creates a layer's controls when its block is reloaded, and what was keyed on the old ones went with them. This export writes the curves onto the new ones.</div>}
            <div className="la-list" ref={list}>
              {lanes.filter((l) => l.intended || preset.rows.some((r) => r.sourceTrackId === l.track.id)).map((lane) => {
                const rows = (check?.rows ?? []).filter((r) => r.row.sourceTrackId === lane.track.id);
                if (lq && !lane.label.toLowerCase().includes(lq) && !rows.some((r) => (r.variable?.name ?? r.row.variableName).toLowerCase().includes(lq))) return null;
                const excluded = preset.excludedTrackIds.includes(lane.track.id);
                const hint = s.hints.find((h) => h.sourceTrackId === lane.track.id);
                const lost = s.healed.find((n) => n.trackId === lane.track.id && n.how === 'dropped');
                return (
                  <div key={lane.track.id} data-lane={lane.track.id} className={`la-lane${excluded ? ' off' : ''}`}>
                    <div className="la-prow">
                      <div className="cl-dot" style={{ background: lane.track.color }} />
                      <div className="la-pname" title={lane.component?.notchBinding ? `made from the Notch property ${lane.component.notchBinding.propertyUniqueId} — shown as evidence on its rows (VERIFIED / REMAPPED); it goes wherever you route it` : 'a plain lane'}>{lane.label}</div>
                      <div className="la-pmeta">{lane.track.keys.length ? `${lane.track.keys.length} keys` : `constant ${(lane.component?.constantValue ?? 0).toFixed(3)}`}{lane.component?.notchBinding ? ' · Notch identity' : ''}</div>
                      {!excluded && rows.length > 0 && <div className={`la-ctl add${running ? ' off' : ''}`} title="one lane may drive several controls: add another" onClick={(e) => openPick(e, { mode: 'bind', trackId: lane.track.id, title: `${lane.label} → another control (fan-out)` })}>+ CONTROL</div>}
                      <label className="la-ex" title="leave this lane out of the export, on purpose — it is listed in the result"><input type="checkbox" data-help-title="Exclude lane"
                        data-help={excluded ? 'Bring this lane back into the export. Its controls are not restored — bind it again.' : 'Leave this lane out of the export on purpose and drop its bindings. The result lists it as left out.'} checked={excluded} disabled={running} onChange={(e) => setLaneExcluded(lane.track.id, e.target.checked)} /> exclude</label>
                    </div>
                    {rows.map((r) => (
                      <div key={r.row.id} className={`la-row ${r.verdict}`}>
                        <span className="la-verdict">{VERDICT_TEXT[r.verdict]}</span>
                        <span className={`la-ctl${running ? ' off' : ''}`} title="click to send this lane to another control — search every layer of the timeline" onClick={(e) => openPick(e, { mode: 'remap', trackId: lane.track.id, rowId: r.row.id, title: `${lane.label} → which control?` })}>
                          <span className="la-ctlname">→ {many && r.layerLabel ? <i>{r.layerLabel} · </i> : null}{r.variable?.variable_group_name ? `${r.variable.variable_group_name} › ` : ''}{r.variable?.name ?? r.row.variableName}</span><span className="la-ctlid">{r.row.variableId}</span><span className="rt-pickarrow">▾</span>
                        </span>
                        <span className="la-rtext" title={r.binding?.evidence}>{r.text}</span>
                        {r.variable && !r.variable.reference && !r.row.choices?.length && r.variable.import_supported && playsKeys(r.variable) && (
                          <span className={`la-ctl la-keys${running || s.busy || !ctx?.active ? ' off' : ''}`} data-help-title="Keys from LightAct"
                            data-help={`${lane.label} takes the curve LightAct plays on ${r.variable.name} — its ${r.variable.lightact_keys!.keys} keys, read from the saved project and placed on this song's beats. Every key the lane has now is replaced, in one undo step: Ctrl+Z puts them back.${ctx?.active ? '' : ' Open this song first (double-click it in the set list): keys are written into the song that is open.'}`}
                            onClick={() => { if (!running && !s.busy && ctx?.active) void keysFromLightAct(r.row.id); }}>{s.busy === 'reading keys' ? 'READING…' : '⇣ KEYS FROM LIGHTACT'}</span>
                        )}
                        <span className="rt-del" title="remove this binding" onClick={() => { if (!running) unbindRow(r.row.id); }}>✕</span>
                      </div>
                    ))}
                    {rows.filter((r) => r.variable?.reference).map((r) => {
                      // a CHOICE row: what the lane switches between, band by band — 0…1 cut into as many equal parts as there are choices
                      const options = r.variable!.reference!.options;
                      const chosen = r.row.choices ?? [];
                      const n = chosen.length;
                      return (
                        <div key={`${r.row.id}_choices`} className="la-choices" title={`${r.variable!.reference!.kind === 'enum' ? `${r.variable!.name} is a numbered choice (${r.variable!.reference!.min}–${r.variable!.reference!.max}): list only the ones you want. ` : ''}the lane's 0…1 is cut into ${n || 'N'} equal bands; the band its value is in says which ${r.variable!.name.toLowerCase()} is on. Two choices: below 0.5 the first, from 0.5 the second. A STEPPED lane switches AT its steps.`}>
                          {chosen.map((c, i) => (
                            <span key={i} className="la-choice">
                              <em>{n > 1 ? `${(i / n).toFixed(2)}–${((i + 1) / n).toFixed(2)}` : '0–1'}</em>
                              <select value={c.id} disabled={running} onChange={(e) => { const o = options.find((x) => x.id === Number(e.target.value)); if (o) setRowChoices(r.row.id, chosen.map((x, k) => (k === i ? o : x))); }}>
                                {options.map((o) => <option key={o.id} value={o.id}>{optionLabel(r.variable!, o)}</option>)}
                                {!options.some((o) => o.id === c.id) && <option value={c.id}>{c.name} (gone)</option>}
                              </select>
                              {n > 1 && <span className="rt-del" title="remove this choice — the bands of the others widen" onClick={() => { if (!running) setRowChoices(r.row.id, chosen.filter((_, k) => k !== i)); }}>✕</span>}
                            </span>
                          ))}
                          <span className={`la-ctl add${running ? ' off' : ''}`} title="add another object for the lane to switch to — it gets the top band" onClick={() => { if (running) return; const next = options.find((o) => !chosen.some((c) => c.id === o.id)) ?? options[0]; if (next) setRowChoices(r.row.id, [...chosen, next]); }}>+ CHOICE</span>
                        </div>
                      );
                    })}
                    {!rows.length && !excluded && (
                      <div className="la-row unbound">
                        <span className="la-verdict">NOT EXPORTED</span>
                        <span className={`la-ctl la-ctl-unset${running ? ' off' : ''}`} data-help-title="Pick a control" data-help={`Search every layer of this timeline for the control ${lane.label} should drive. Until it has one, the lane is left out of the export.`} onClick={(e) => openPick(e, { mode: 'bind', trackId: lane.track.id, title: `${lane.label} → which control?` })}><span className="la-ctlname">→ pick a control…</span><span className="rt-pickarrow">▾</span></span>
                        <span className="la-rtext">{lost ? `its control “${lost.was}” is gone from this layer and none of that name was found` : 'no destination yet — it is left out until it has one'}</span>
                      </div>
                    )}
                    {hint && !excluded && !rows.length && <div className="la-row hint"><span className="la-verdict">SUGGESTION</span><span className="la-rtext">{hint.variable.name} — {hint.why}</span><span className="la-accept" data-help={`Bind ${lane.label} to ${hint.variable.name}, the suggested control. The new row is checked and labelled like any other binding.`} onClick={() => bindRow(lane.track.id, hint.variable.id)}>BIND</span></div>}
                  </div>
                );
              })}
              {!lanes.some((l) => l.intended) && <div className="la-empty">This song has no lane with keys and no parameter yet.</div>}
            </div>
          </div>
        )}

        {dest && preset && (
          <div className="la-sec">
            <div className="la-h">QUALITY</div>
            <div className="la-bar">
              <label className="la-ex" title="the largest difference allowed between a lane and what LightAct plays, on the 0–1 scale — checked as written and again after one native Save">error target <input className="la-num" type="number" step={0.00001} min={0.000001} max={0.01} value={preset.errorTarget} disabled={running} onChange={(e) => setExportOption({ errorTarget: Math.max(1e-6, Math.min(0.01, Number(e.target.value) || 1e-4)) })} /></label>
              <label className="la-ex" title="nothing is trimmed or stretched: when the layer is longer than the song, the lanes keep their last value to the layer end only with this on"><input type="checkbox" data-help-title="Hold to the layer end" data-help="When the LightAct layer is longer than the song, each lane keeps its last value until the layer ends. Off, a longer layer stops the export — nothing is trimmed or stretched to fit." checked={preset.holdToLayerEnd} disabled={running} onChange={(e) => setExportOption({ holdToLayerEnd: e.target.checked })} /> hold the last value to the layer end{check && check.holdSeconds > 1e-6 ? ` (+${check.holdSeconds < 1 ? `${(check.holdSeconds * 1000).toFixed(3)} ms` : `${check.holdSeconds.toFixed(3)} s`})` : ''}</label>
              <label className="la-ex" title="a STEPPED segment (the GENERATOR's random and step shapes make them) jumps from one value to the next. LightAct gets the jump as a straight ramp this long, ending at the step's time — 1 ms is far shorter than a frame. Make it longer for a softer cut">steps become ramps of <input className="la-num" type="number" step={0.5} min={0.1} max={500} value={preset.stepRampMs ?? 1} disabled={running} onChange={(e) => setExportOption({ stepRampMs: Math.max(0.1, Math.min(500, Number(e.target.value) || 1)) })} /> ms</label>
            </div>
            <div className="la-hint">Guaranteed: the exact maximum of |lane − straight lines between LightAct's keys|, as written and after one Save. LightAct can only place a key's time on a grid of a few microseconds, so where a lane moves faster than that grid can follow (a cut drawn as two keys a hair apart, a ramp of a few milliseconds) the same bound holds in time instead: the value is the lane's own, at most 4 ten-millionths of the layer early or late — 0.07 ms on a three-minute layer. Not covered: repeated Saves, LightAct's own arithmetic. A STEPPED jump cannot come under that bound, so it goes out under its own rule: the old value is held, then a straight ramp this short arrives at the new value at the step's time — inside that ramp the value is simply on its way from one to the other. Jumps closer together than the ramp (keys stacked on one beat, a cut a hair after a cut) go out as one jump, arriving at the last.</div>
          </div>
        )}

        {job && (
          <div className="la-sec">
            <div className="la-h">{STATE_TEXT[job.state] ?? job.state.toUpperCase()}</div>
            {exporting && <div className="la-prog"><div style={{ width: `${Math.round(job.progress * 100)}%` }} /></div>}
            <div className={`la-line${job.state === 'failed' || job.state === 'recovery_required' ? ' err' : ''}`}>{job.message}</div>
            {result?.artifacts && (
              <div className="la-result">
                <div className="la-line"><b>{result.nativeKeys.toLocaleString()}</b> keys in {result.audits.length} control{result.audits.length === 1 ? '' : 's'} · baked in {result.bakeMs.toFixed(0)} ms · largest error {Math.max(0, ...result.audits.map((a) => a.maxErrorAsWritten)).toExponential(2)} as written, {Math.max(0, ...result.audits.map((a) => a.maxErrorAfterOneSave)).toExponential(2)} after one Save {result.auditPassed ? '· the keys in the file are the audited ones' : '· AUDIT FAILED'}{result.audits.some((a) => a.steps > 0) ? ` · ${result.audits.reduce((n, a) => n + a.steps, 0)} stepped jump${result.audits.reduce((n, a) => n + a.steps, 0) === 1 ? '' : 's'} as ${(preset?.stepRampMs ?? 1)} ms ramps, the new value within ${(Math.max(0, ...result.audits.map((a) => a.maxStepArrivalError)) * 1e6).toFixed(1)} µs of the step` : ''}{result.audits.some((a) => (a.mergedJumps ?? 0) > 0) ? ` · ${result.audits.reduce((n, a) => n + (a.mergedJumps ?? 0), 0)} jump${result.audits.reduce((n, a) => n + (a.mergedJumps ?? 0), 0) === 1 ? '' : 's'} closer to the next than the ramp went out with it as one` : ''}{result.audits.some((a) => (a.timedChords ?? 0) > 0) ? ` · ${result.audits.reduce((n, a) => n + (a.timedChords ?? 0), 0).toLocaleString()} stretch${result.audits.reduce((n, a) => n + (a.timedChords ?? 0), 0) === 1 ? '' : 'es'} steeper than LightAct's time grid, held within ${(Math.max(0, ...result.audits.map((a) => a.timingSeconds ?? 0)) * 1e6).toFixed(0)} µs in time` : ''}{result.audits.some((a) => (a.keysAfterEnd ?? 0) > 0) ? ` · ${result.audits.filter((a) => (a.keysAfterEnd ?? 0) > 0).map((a) => `${a.lane}: ${a.keysAfterEnd} key${a.keysAfterEnd === 1 ? '' : 's'} after the layer's end left out`).join(' · ')}` : ''}</div>
                <div className="la-path" title="click to show the file" onClick={() => void revealArtifact(result.artifacts!.outputPath)}>NEW PROJECT · {result.artifacts.outputPath}</div>
                <div className="la-path" title="click to show the file" onClick={() => void revealArtifact(result.artifacts!.backupPath)}>BACKUP · {result.artifacts.backupPath}</div>
                <div className="la-path" title="click to show the file" onClick={() => void revealArtifact(result.artifacts!.provenancePath)}>REPORT · {result.artifacts.provenancePath}</div>
                {result.check.excludedLanes.length > 0 && <div className="la-hint">Left out on purpose: {result.check.excludedLanes.map((l) => l.label).join(', ')}.</div>}
                {result.check.unboundLanes.length > 0 && <div className="la-hint warn">Not exported — no destination: {result.check.unboundLanes.map((l) => l.label).join(', ')}.</div>}
                <div className="la-miles">
                  <span className="on">✓ package staged</span><span className="on">✓ project copy created</span>
                  <span className={result.milestones.opened ? 'on' : ''}>{result.milestones.opened ? '✓' : '○'} opened in LightAct</span>
                  <label className={result.milestones.playbackChecked ? 'on' : ''}><input type="checkbox" data-help-title="I played it" data-help="Tick once you have played the new project in LightAct. A note for yourself in this result — it changes nothing in the file." checked={result.milestones.playbackChecked} onChange={(e) => markMilestone('playbackChecked', e.target.checked)} /> I played it</label>
                  <label className={result.milestones.visualResultAccepted ? 'on' : ''}><input type="checkbox" data-help-title="It looks right" data-help="Tick once you have looked at the result in LightAct and it is what you meant. A note for yourself in this result — it changes nothing in the file." checked={result.milestones.visualResultAccepted} onChange={(e) => markMilestone('visualResultAccepted', e.target.checked)} /> it looks right</label>
                </div>
              </div>
            )}
          </div>
        )}

        {batch?.artifacts && (
          <div className="la-sec">
            <div className="la-h">ALL SONGS · {batch.state === 'complete' ? 'PROJECT COPY CREATED' : batch.state.toUpperCase()}</div>
            <div className="la-result">
              <div className="la-line"><b>{batch.nativeKeys.toLocaleString()}</b> keys in {batch.songs.reduce((n, x) => n + x.audits.length, 0)} controls of {batch.songs.length} song{batch.songs.length === 1 ? '' : 's'} · baked in {batch.bakeMs.toFixed(0)} ms {batch.auditPassed ? '· the keys in the file are the audited ones' : '· AUDIT FAILED'}</div>
              {batch.songs.map((x) => <div key={x.songId} className="la-hint">{x.song} → {x.check.breadcrumb} · {x.audits.length} control{x.audits.length === 1 ? '' : 's'} · {x.nativeKeys.toLocaleString()} keys{x.check.unboundLanes.length ? ` · not exported: ${x.check.unboundLanes.map((l) => l.label).join(', ')}` : ''}</div>)}
              <div className="la-path" title="click to show the file" onClick={() => void revealArtifact(batch.artifacts!.outputPath)}>NEW PROJECT · {batch.artifacts.outputPath}</div>
              <div className="la-path" title="click to show the file" onClick={() => void revealArtifact(batch.artifacts!.backupPath)}>BACKUP · {batch.artifacts.backupPath}</div>
              <div className="la-path" title="click to show the file" onClick={() => void revealArtifact(batch.artifacts!.provenancePath)}>REPORT · {batch.artifacts.provenancePath}</div>
            </div>
          </div>
        )}
        {batch && !batch.artifacts && batch.error && <div className="la-note err">{batch.error.message}</div>}

        <div className="la-foot">
          <div className={`la-hint${check && !check.ok ? ' blocked' : ''}`} title={check ? [...errors, ...warnings].map((i) => `${i.severity === 'error' ? '✕' : '!'} ${i.message}`).join('\n') : undefined} onClick={showIssue}>
            {check
              ? check.ok
                ? `ready · ${check.rows.filter((r) => !r.row.excluded).length} binding${check.rows.filter((r) => !r.row.excluded).length === 1 ? '' : 's'}${check.unboundLanes.length ? ` · ${check.unboundLanes.length} lane${check.unboundLanes.length === 1 ? '' : 's'} with no destination left out` : ''}${warnings.length - check.unboundLanes.length > 0 ? ` · ${warnings.length - check.unboundLanes.length} note${warnings.length - check.unboundLanes.length === 1 ? '' : 's'} (hover)` : ''}`
                : <>in the way{errors.length > 1 ? ` (1 of ${errors.length})` : ''}: <b>{firstError?.message}</b></>
              : 'choose a saved project and a layer'}
          </div>
          {exporting
            ? <div className="cbtn" title="stops before the next file is published; a backup that was already written is kept" onClick={cancelExport}>CANCEL</div>
            : running ? null : <>
                {(result?.state === 'complete' || batch?.state === 'complete') && !isOpen && <div className="cbtn cyan" title="starts LightAct on the new project. Nothing is closed and nothing plays until you press play there." onClick={() => void openCopy()}>OPEN COPY IN LIGHTACT</div>}
                <div className={`cbtn${check?.ok ? '' : ' off'}`} title="stage and validate the package only — no project is written: import pending" onClick={() => { if (check?.ok) void runExport('package'); }}>PACKAGE ONLY</div>
                <div className={`cbtn${check?.ok ? '' : ' off'}`} title={check && !check.ok ? errors.map((i) => i.message).join('\n') : 'this song only: a verified backup first, then a new project beside the original'} onClick={() => { if (check?.ok) void runExport('export'); }}>THIS SONG ONLY</div>
                <div className={`cbtn pink${ready.length ? '' : ' off'}`} title={ready.length ? `one export for the show — ${ready.length} song${ready.length === 1 ? '' : 's'}, each into its own timeline: one backup, one new project. If one song cannot be written, nothing is.` : 'no song is ready yet: a song needs a timeline, at least one binding and nothing in the way'} onClick={() => { if (ready.length) void runExportAll(); }}>EXPORT ALL · {ready.length} SONG{ready.length === 1 ? '' : 'S'}</div>
              </>}
          <LightActSend running={running} songs={ready.length} />
        </div>
      </div>
      {pick && dest && preset && (
        <ControlPicker target={pick} layers={dest.layers} reports={reports} rows={preset.rows} laneName={laneName} onClose={() => setPick(null)}
          onPick={(id) => { if (pick.trackId) bindRow(pick.trackId, id, pick.mode === 'remap' ? pick.rowId : undefined); }} />
      )}
    </div>
  );
}
