import { useEffect, useRef, useState } from 'react';
import { E, allSongData } from '@/engine/state';
import { useApp, type Song } from '@/store/app';
import { useKeyframes, visibleRangeLanes } from '@/engine/keyframes';
import { activeKfRange, selectedKeys, useKfSelection } from '@/engine/drawKf';
import { ownerOfTrack } from '@/engine/parameterGroups';
// (PLAYHEAD is where a running FILLER is in its loop, as KEYFRAMES draws it [0.58.0])
import { engineNow as now, runningFillerId, useFillers } from '@/engine/fillers';
import { secondsToBeat } from '@/engine/tempoMap';
import { insertDiv, snapToGrid } from '@/engine/kfSnap';
import { kfGridDiv } from '@/engine/kfView';
import { MIN_SPAN_BEATS } from '@/engine/kfGen/span';
import { familyOf } from '@/engine/kfGen/anchors';
import { sampleKeysSorted } from '@/engine/parameterEvaluation';
import { onReuseChanged } from '@/engine/reuseTransactions';
import { getReuseLibrary, loadDeviceReuseLibrary, serializeReuseLibrary, useReuseLibrary } from '@/engine/reuseLibraryStore';
import { applyPreparedMove, applyPreparedSnapshot, copyReuseEntry, deleteReuseEntry, deleteSnapshot, importReuseLibrary, prepareMoveForSong, prepareSnapshotForSong, renameReuseEntry, renameSnapshot, saveMoveToLibrary, takeSnapshot, type CostedMovePlan, type CostedSnapshotPlan, type ReuseActionResult } from '@/engine/reuseLibraryActions';
import { applyTemplatePlan, prepareTemplate, saveSongTemplate, type TemplatePreparedPlan } from '@/engine/songTemplateStore';
import type { MoveCaptureSource, MovePlacement } from '@/engine/movesLibrary';
import { REUSE_FILE_BYTES, type LaneSnapshot, type ReuseLibraryScope, type SavedMove } from '@/engine/reuseTypes';
import { beginMoveDrag } from '@/shell/moveDrag';
import { MOVE_PRESET_CATEGORIES, getMovePreset, movePresetAccuracy, movePresetMatches, movePresets } from '@/engine/movePresets';
import { ReuseCostPreview, useReuseGhost } from './ReusePreview';
import { invoke, isNative } from '@/bridge/juce';
import { fs } from '@/persist/fs';
import { usePrefs } from '@/persist/prefs';
import { useViewFocus, type LibraryFocus } from '@/engine/viewFocus';
import './reuseLibrary.css';

type Tab = 'moves' | 'snapshots' | 'templates';
type Preview = { kind: 'move'; value: CostedMovePlan } | { kind: 'snapshot'; value: CostedSnapshotPlan } | { kind: 'template'; value: TemplatePreparedPlan };
function MoveThumbnail({ move }: { move: SavedMove }) {
  const length = move.clip.frame.to;
  return <svg viewBox="0 0 180 44" aria-label={`${move.clip.lanes.length} ${move.clip.lanes.length === 1 ? 'lane' : 'lanes'}, ${length} ${length === 1 ? 'beat' : 'beats'}`}>
    {move.clip.lanes.slice(0, 4).map((lane) => lane.clip && <polyline key={lane.id} fill="none" stroke={lane.color || 'currentColor'} strokeWidth="1.5" points={Array.from({ length: 65 }, (_, i) => `${i * 180 / 64},${42 - Math.max(0, Math.min(1, sampleKeysSorted(lane.clip!.keys, i * length / 64))) * 40}`).join(' ')} />)}
  </svg>;
}

/**
 * FILLER [0.58.0]: a copy the running filler's loop cuts short — a move longer than the room left in the loop, or
 * REPEAT's last copy — does not play whole: the loop starts again there, mid-move. The preview says so, as a warning of
 * the plan (so the placement's LOG line says it too). A song's own end is left as it was.
 */
function withLoopCut(p: CostedMovePlan, len: number): CostedMovePlan {
  const end = E.A?.totalBeats ?? 0;
  if (!(end > 0) || runningFillerId() !== p.plan.songId) return p;
  const cut = p.plan.placements.find((x) => x.to - x.at < len - 1e-6 && (x.to > end - 1e-6 || x.readFrom > 1e-6));
  if (!cut) return p;
  const plays = Math.round((cut.to - cut.at) * 1000) / 1000;
  return { ...p, plan: { ...p.plan, warnings: [...p.plan.warnings, `Cut by the loop: only ${plays} of the move’s ${len} ${len === 1 ? 'beat' : 'beats'} ${plays > 1 ? 'play' : 'plays'} before the loop starts again.`] } };
}

/**
 * PLAYHEAD's beat. FILLER [0.58.0]: on the running filler it is its place in its loop — and a place SNAP takes to the
 * loop's very end (less than MIN_SPAN_BEATS before it) is the loop's start, where it wraps: the move goes there instead
 * of being refused for want of room "in the song".
 */
function playheadBeat(songId: string): number {
  if (!E.A) return 0;
  const beat = secondsToBeat(E.A, now());
  if (runningFillerId() !== songId) return beat;
  const end = E.A.totalBeats;
  const at = useApp.getState().kfSnap ? snapToGrid(E.A, beat, insertDiv(kfGridDiv()), end) : beat;
  return end - at < MIN_SPAN_BEATS ? 0 : beat;
}

/** FILLER [0.58.0]: the set list's active row when it is a filler the engine does not hold (PANIC stopped it), else null. */
function stoppedFillerRow(): Song | null {
  const { songs, activeSong } = useApp.getState(), row = songs[activeSong];
  return row?.filler && E.songId !== row.id ? row : null;
}
const startFirst = (row: Pick<Song, 'name'>) => `"${row.name}" is stopped — start it first (click it in the SET LIST): a FILLER’s lanes are in KEYFRAMES only while it runs.`;

export function LibraryPanel() {
  const keyframesRev = useKeyframes((s) => s.rev);
  useKfSelection((s) => s.rev); useReuseLibrary((s) => s.rev);
  const active = useApp((s) => s.activeSong), songs = useApp((s) => s.songs), laneId = useApp((s) => s.kfSel);
  const songId = songs[active]?.id ?? E.songId;
  // FILLER [0.58.0]: a filler PANIC stopped stays the set list's active row with its lanes out of KEYFRAMES — nothing is
  // previewed or placed on them until it runs again, as a drag onto KEYFRAMES refuses; a start or a stop clears a preview
  const running = useFillers((s) => s.running), stoppedFiller = stoppedFillerRow();
  const [tab, setTab] = useState<Tab>('moves'), [collection, setCollection] = useState<ReuseLibraryScope | 'builtin'>('builtin');
  const builtIn = tab === 'moves' && collection === 'builtin', scope: ReuseLibraryScope = collection === 'device' ? 'device' : 'project';
  const [category, setCategory] = useState('ALL'), [presetTargets, setPresetTargets] = useState<Record<string, string>>({});
  const [query, setQuery] = useState(''), [name, setName] = useState(''), [selected, setSelected] = useState(''), [rename, setRename] = useState('');
  const [source, setSource] = useState<'range' | 'selection' | 'parameter'>('range'), [snapshotScope, setSnapshotScope] = useState<'lane' | 'parameter' | 'song'>('lane');
  const [groupChoice, setGroupChoice] = useState(''), [destination, setDestination] = useState<'playhead' | 'section' | 'family'>('playhead');
  const [section, setSection] = useState(0), [family, setFamily] = useState(''), [fit, setFit] = useState<'once' | 'repeat'>('once'), [align, setAlign] = useState<'same' | 'end'>('same');
  const [includeKeys, setIncludeKeys] = useState(false), [overwrite, setOverwrite] = useState(false), [target, setTarget] = useState('current');
  const [preview, setPreview] = useState<Preview | null>(null), [allowed, setAllowed] = useState(false), [message, setMessage] = useState('');
  const [, refresh] = useState(0), file = useRef<HTMLInputElement>(null);
  const previewElement = useRef<HTMLElement>(null);
  const selectionElement = useRef<HTMLElement>(null);
  const groups = E.paramGroups, groupId = groups.some((g) => g.id === groupChoice) ? groupChoice : ownerOfTrack(laneId || '')?.group.id ?? groups[0]?.id ?? '';
  const snapshots = songId ? allSongData().get(songId)?.reuse?.snapshots ?? [] : [];
  const library = getReuseLibrary(scope), items = tab === 'moves' ? builtIn ? movePresets().map((p) => p.move) : library.moves : tab === 'templates' ? library.templates : snapshots;
  // a built-in preset: get_moves' own test (category, and its name, description or manimgx name in any spelling) [0.58.0]
  const filteredItems = items.filter((i) => {
    const preset = builtIn ? getMovePreset(i.id) : undefined;
    return preset ? movePresetMatches(preset, category, query) : i.name.toLowerCase().includes(query.trim().toLowerCase());
  });
  const item = items.find((i) => i.id === selected);
  const preset = builtIn && item ? getMovePreset(item.id) : undefined;
  const selectedMove = tab === 'moves' && item ? item as SavedMove : undefined;
  const sections = E.A?.sections ?? [], families = [...new Set(sections.map((s) => familyOf(s.name)).filter(Boolean))];
  const selectedFamily = families.includes(family) ? family : families[0] ?? '';
  // the SECTION picked while this entry has it, else its first: a song's CHORUS 2 is no index of a FILLER's one LOOP [0.58.0]
  const sectionIndex = section < sections.length ? section : 0;
  const clear = () => { setPreview(null); setAllowed(false); };
  const report = (r: ReuseActionResult) => { clear(); setMessage(r.error || [r.changed ? 'Saved.' : 'No changes.', ...(r.warnings ?? []), ...(r.dropped?.length ? [`Oldest saved work dropped: ${r.dropped.join(', ')}`] : [])].join(' ')); refresh((n) => n + 1); };
  useEffect(() => { const r = loadDeviceReuseLibrary(); if (!r.ok) setMessage(r.error || 'Device library could not be read'); }, []);
  useEffect(() => onReuseChanged(() => { clear(); refresh((n) => n + 1); }), []);
  // a model's save_move / update_move / delete_move (FOLLOW THE MODEL) or `show {move}`: its tab and collection, the entry selected
  const focus = useViewFocus((s) => s.library), wanted = useRef<LibraryFocus | null>(null);
  // a new song, tab or collection starts clean, or on the entry a model asked for there. Declared BEFORE the focus effect
  // [0.58.0]: on mount both run, and a focus that came before the panel opened (show {move} of a built-in preset, the
  // panel's own tab and collection) must be the last write — it used to be cleared by this reset straight after
  useEffect(() => {
    const w = wanted.current, hit = !!w && w.tab === tab && w.collection === collection;
    if (hit) wanted.current = null;
    clear(); setSelected(hit ? w!.id ?? '' : ''); setMessage(''); setQuery('');
  }, [songId, tab, collection]);
  useEffect(() => {
    if (!focus) return;
    useViewFocus.setState({ library: null });                // taken: the panel opened later starts where the user left it
    setCategory('ALL');                                      // a built-in preset the model points at shows, whatever category was picked
    if (focus.tab === tab && focus.collection === collection) { clear(); setSelected(focus.id ?? ''); setQuery(''); return; }
    wanted.current = focus; setTab(focus.tab); setCollection(focus.collection);
  }, [focus]);
  useEffect(() => { setPresetTargets({}); }, [selected, songId]);
  useEffect(() => { setRename(item?.name ?? ''); }, [item?.id, item?.name]);
  useEffect(() => { clear(); }, [destination, sectionIndex, selectedFamily, fit, align, includeKeys, overwrite, target, presetTargets, laneId, running]);
  useEffect(() => { clear(); }, [keyframesRev]);
  useReuseGhost(preview?.kind === 'move' || preview?.kind === 'snapshot' ? preview.value : null);
  useEffect(() => { if (preview) previewElement.current?.scrollIntoView?.({ block: 'nearest' }); }, [preview]);
  useEffect(() => { if (selected) selectionElement.current?.scrollIntoView?.({ block: 'nearest' }); }, [selected]);
  const capture = () => {
    if (!songId) { setMessage('Load a song first.'); return; }
    if (tab === 'templates') { report(saveSongTemplate(songId, { name, includeKeys, scope })); return; }
    if (tab === 'snapshots') {
      const s: LaneSnapshot['scope'] = snapshotScope === 'song' ? { kind: 'song' } : snapshotScope === 'parameter' ? { kind: 'parameter', groupId } : { kind: 'lane', trackId: laneId || '' };
      const r = takeSnapshot(songId, s, name); report(r); if (r.snapshot) setSelected(r.snapshot.id); return;
    }
    let captureSource: MoveCaptureSource;
    if (source === 'parameter') captureSource = { kind: 'parameter', groupId };
    else if (source === 'selection') {
      const selectedKeysSet = new Set(selectedKeys());
      captureSource = { kind: 'selection', keys: E.kfTracks.flatMap((tr) => tr.keys.flatMap((k, index) => selectedKeysSet.has(k) ? [{ trackId: tr.id, index }] : [])) };
    } else {
      const range = activeKfRange(); if (!range) { setMessage('Choose a range in KEYFRAMES first.'); return; }
      captureSource = { kind: 'range', from: range.from, to: range.to, trackIds: visibleRangeLanes().map((t) => t.id) };
    }
    const r = saveMoveToLibrary(songId, captureSource, name, scope); report(r); if (r.move) setSelected(r.move.id);
  };
  const prepare = () => {
    clear(); setMessage(''); if (!songId || !item) return;
    const stopped = tab !== 'templates' ? stoppedFillerRow() : null;
    if (stopped) { setMessage(startFirst(stopped)); return; }
    try {
      if (tab === 'moves') {
        const placement: MovePlacement = destination === 'playhead' ? { kind: 'playhead', beat: playheadBeat(songId) }
          : destination === 'section' ? { kind: 'section', sectionIndex, fit, align } : { kind: 'family', family: selectedFamily, fit, align };
        if (selectedMove) {
          placement.trackMap = Object.fromEntries(selectedMove.clip.lanes.flatMap((lane) => {
            const dest = presetTargets[lane.id] || (preset && selectedMove.clip.lanes.length === 1 ? laneId : '');
            return dest ? [[lane.id, dest]] : [];
          }));
        }
        const p = prepareMoveForSong(songId, item as SavedMove, placement);
        if ('refused' in p) setMessage(p.refused); else setPreview({ kind: 'move', value: withLoopCut(p, (item as SavedMove).clip.frame.to) });
      } else if (tab === 'snapshots') {
        const p = prepareSnapshotForSong(songId, snapshots.find((s) => s.id === item.id)!);
        if ('refused' in p) setMessage(p.refused); else setPreview({ kind: 'snapshot', value: p });
      } else setPreview({ kind: 'template', value: prepareTemplate(library.templates.find((t) => t.id === item.id)!, target === 'set' ? songs.map((s) => s.id) : [target === 'current' ? songId : target], { includeKeys, overwrite: includeKeys && overwrite }) });
    } catch (e) { setMessage((e as Error).message); }
  };
  const apply = () => {
    if (!preview) return;
    const stopped = preview.kind !== 'template' ? stoppedFillerRow() : null;
    if (stopped) { clear(); setMessage(startFirst(stopped)); return; }
    report(preview.kind === 'move' ? applyPreparedMove(preview.value, { allowOverLimit: allowed }) : preview.kind === 'snapshot' ? applyPreparedSnapshot(preview.value, { allowOverLimit: allowed }) : applyTemplatePlan(preview.value, { allowOverLimit: allowed }));
  };
  const importText = (text: string, into: ReuseLibraryScope) => report(importReuseLibrary(text, into));
  const keepPreset = (into: ReuseLibraryScope) => {
    if (!preset) return;
    const result = importReuseLibrary(JSON.stringify({ schema: 1, moves: [preset.move], templates: [] }), into);
    report(result);
    if (!result.error) setCollection(into);
  };
  const importFile = async () => {
    if (!isNative()) { file.current?.click(); return; }
    const into = scope;
    try { const path = await invoke<string>('pickFile', ['Import library', '*.json', usePrefs.getState().home]); if (path) { if ((await fs().stat(path)).size > REUSE_FILE_BYTES) { setMessage('Library exceeds 32 MiB'); return; } importText(await fs().readText(path), into); } } catch (e) { setMessage((e as Error).message); }
  };
  const exportFile = async () => {
    try {
      const text = serializeReuseLibrary(scope), filename = `StruKture-${scope}-library.json`;
      if (isNative()) { const path = await invoke<string>('pickSaveFile', ['Export library', '*.json', usePrefs.getState().home, filename]); if (path) { await fs().writeText(path, text); setMessage('Library exported.'); } }
      else { const url = URL.createObjectURL(new Blob([text], { type: 'application/json' })); const a = document.createElement('a'); a.href = url; a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
    } catch (e) { setMessage((e as Error).message); }
  };
  return <div className="reuse-library">
    <div className="reuse-head">
    <div className="reuse-tabs" role="tablist" aria-label="Library kind">{(['moves', 'snapshots', 'templates'] as const).map((t) => <button key={t} role="tab" aria-selected={tab === t} data-help={t === 'moves' ? 'Browse built-in presets or save and reuse keyframe phrases.' : t === 'snapshots' ? 'Save a restore point for a lane, parameter or whole song before experimenting.' : 'Reuse a song’s lane layout, routes and optional keys across your set.'} onClick={() => setTab(t)}>{t.toUpperCase()}</button>)}</div>
    {tab !== 'snapshots' ? <><div className="reuse-row reuse-toolbar"><select aria-label="Library scope" value={builtIn ? 'builtin' : scope} data-help="BUILT-IN contains the factory moves. PROJECT travels with this show. THIS COMPUTER keeps your own moves available across shows." onChange={(e) => setCollection(e.target.value as typeof collection)}>{tab === 'moves' && <option value="builtin">BUILT-IN PRESETS</option>}<option value="project">PROJECT</option><option value="device">THIS COMPUTER</option></select>{!builtIn && <><button className="cbtn" data-help="Import a saved move/template JSON collection into the selected library. Existing entries are preserved." onClick={importFile}>IMPORT LIBRARY</button><button className="cbtn" data-help="Export this collection’s moves and templates as a portable JSON file without audio." onClick={exportFile}>EXPORT LIBRARY</button></>}</div>
      <p className="reuse-muted">{builtIn ? `${movePresets().length} ready-to-use moves. Pick a preset, choose its lanes, then preview.` : scope === 'project' ? 'Travels with this project.' : 'Saved on this computer. Copy entries to PROJECT to share them.'}</p>
      <input ref={file} hidden type="file" accept=".json,application/json" aria-label="Import library file" onChange={async (e) => { const f = e.target.files?.[0], into = scope; e.target.value = ''; if (!f) return; if (f.size > REUSE_FILE_BYTES) { setMessage('Library exceeds 32 MiB'); return; } try { importText(await f.text(), into); } catch (err) { setMessage((err as Error).message); } }} /></> : <p className="reuse-muted">This song · {snapshots.length}/20 snapshots. Taking number 21 drops the oldest and reports its name.</p>}
    </div>
    <div className="reuse-scroll">
    {!builtIn && <section className="reuse-block" aria-label="Capture saved work">
    <div className="reuse-cap">{tab === 'snapshots' ? 'CAPTURE STATE' : tab === 'moves' ? 'CAPTURE A MOVE' : 'CAPTURE SONG SETUP'}</div>
    <div className="reuse-row reuse-capture"><input aria-label="Saved work name" placeholder={tab === 'snapshots' ? 'Snapshot name' : tab === 'moves' ? 'Move name' : 'Template name'} value={name} onChange={(e) => setName(e.target.value)} />
      {tab === 'moves' && <select aria-label="Move capture source" value={source} onChange={(e) => setSource(e.target.value as typeof source)}><option value="range">RANGE</option><option value="selection">SELECTED KEYS</option><option value="parameter">PARAMETER</option></select>}
      {tab === 'snapshots' && <select aria-label="Snapshot scope" value={snapshotScope} onChange={(e) => setSnapshotScope(e.target.value as typeof snapshotScope)}><option value="lane">LANE</option><option value="parameter">PARAMETER</option><option value="song">ALL SONG LANES</option></select>}
      <button className="cbtn cyan" disabled={!songId || !name.trim()} data-help-disabled={!songId ? 'Open a song before saving work.' : !name.trim() ? 'Enter a name above first.' : undefined} data-help={tab === 'moves' ? 'Capture the chosen range, selected keys or parameter as a reusable phrase in this collection.' : tab === 'snapshots' ? 'Save the chosen keyframe state as a named restore point. The song keeps its latest 20 snapshots.' : 'Save this song’s lanes, groups and routes. WITH KEYS also includes its authored keyframes.'} onClick={capture}>{tab === 'moves' ? 'SAVE MOVE' : tab === 'snapshots' ? 'TAKE SNAPSHOT' : 'SAVE TEMPLATE'}</button></div>
    {((tab === 'moves' && source === 'parameter') || (tab === 'snapshots' && snapshotScope === 'parameter')) && <select aria-label="Capture parameter" value={groupId} onChange={(e) => setGroupChoice(e.target.value)}>{groups.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}</select>}
    {tab === 'snapshots' && snapshotScope === 'lane' && <p className="reuse-muted">Selected lane: {E.kfTracks.find((t) => t.id === laneId)?.name || 'Select a lane in KEYFRAMES'}</p>}
    {tab === 'templates' && <label><input type="checkbox" checked={includeKeys} onChange={(e) => { setIncludeKeys(e.target.checked); if (!e.target.checked) setOverwrite(false); }} /> WITH KEYS</label>}
    </section>}
    <section className="reuse-block reuse-browser" aria-label="Saved work">
    <div className="reuse-section-head"><span className="reuse-cap">{builtIn ? 'BUILT-IN MOVES' : `SAVED ${tab.toUpperCase()}`}</span><span className="reuse-count">{query || (builtIn && category !== 'ALL') ? `${filteredItems.length} / ${items.length}` : items.length}</span></div>
    {builtIn && <select aria-label="Preset category" value={category} data-help="Filter the factory collection by the kind of motion or phrase you want." onChange={(e) => setCategory(e.target.value)}><option value="ALL">ALL CATEGORIES</option>{MOVE_PRESET_CATEGORIES.map((c) => <option key={c} value={c}>{c.toUpperCase()}</option>)}</select>}
    <input aria-label="Search library" placeholder={`Search ${tab}`} value={query} onChange={(e) => setQuery(e.target.value)} />
    <div className={`reuse-list${builtIn ? ' reuse-preset-list' : ''}`}>{filteredItems.map((i) => <button className="reuse-entry" key={i.id} aria-pressed={selected === i.id} data-help-title={i.name} data-help={builtIn ? `${getMovePreset(i.id)?.description} Select to choose destination lanes and preview, or drag onto KEYFRAMES.` : tab === 'moves' ? 'Select this saved phrase to preview its placement, or drag it onto an expanded KEYFRAMES lane.' : tab === 'snapshots' ? 'Select this restore point, then COMPARE to see what restoring it would change.' : 'Select this song setup, choose a destination and preview its changes before applying.'} onClick={() => { clear(); setSelected(i.id); }} onPointerDown={(e) => { if (tab === 'moves') beginMoveDrag(i as SavedMove, e, selected === i.id && (i as SavedMove).clip.lanes.length > 1 ? presetTargets : undefined); }}>
      {tab === 'moves' && <MoveThumbnail move={i as SavedMove} />}<b>{i.name}</b><small>{tab === 'moves' ? `${(i as SavedMove).clip.frame.to} ${(i as SavedMove).clip.frame.to === 1 ? 'beat' : 'beats'} · ${(i as SavedMove).clip.lanes.length} ${(i as SavedMove).clip.lanes.length === 1 ? 'lane' : 'lanes'}` : `${new Date(i.createdAt).toLocaleString()}`}</small></button>)}</div>
    {!filteredItems.length && <div className="reuse-empty"><b>{items.length ? 'NO MATCHES' : `NO SAVED ${tab.toUpperCase()}`}</b><p>{items.length ? 'Try another name.' : tab === 'moves' ? 'Choose a range or keys in KEYFRAMES, then save a move above.' : tab === 'snapshots' ? 'Capture a lane, parameter or song before experimenting.' : 'Save this song’s lanes and routing to reuse in another song.'}</p></div>}
    </section>
    {item && <section ref={selectionElement} className="reuse-block" aria-label="Selected saved work"><div className="reuse-cap">{tab === 'moves' ? 'SELECTED MOVE' : tab === 'snapshots' ? 'SELECTED SNAPSHOT' : 'SELECTED TEMPLATE'}</div>
      {preset ? <><div className="reuse-preset-name">{preset.move.name}</div><p className="reuse-preset-description">{preset.description}</p>
        {preset.source && <p className="reuse-muted reuse-preset-source" data-help-title="FROM MANIMGX" data-help={`manimgx’s ${preset.source.kind} ${preset.source.name}, as keys: ${preset.source.within === 0 ? 'they play its curve exactly' : `they play its curve within ${Number((preset.source.within * 100).toPrecision(2))}% of the lane (${preset.source.within}) everywhere in the move`}. The keys are ordinary keys once placed: edit, stretch or invert them in KEYFRAMES.`}>manimgx · {preset.source.name} · {movePresetAccuracy(preset.source)}</p>}
        <div className="reuse-row"><button className="cbtn" data-help="Save an editable copy of this built-in move in the current project’s collection." onClick={() => keepPreset('project')}>KEEP IN PROJECT</button><button className="cbtn" data-help="Save an editable copy in THIS COMPUTER so you can rename it or export it with other saved moves." onClick={() => keepPreset('device')}>KEEP ON THIS COMPUTER</button></div></> : <><div className="reuse-row"><input aria-label="Rename saved work" value={rename} onChange={(e) => setRename(e.target.value)} /><button className="cbtn" disabled={!rename.trim()} data-help="Change this saved entry’s name. Previously placed keys keep their current shape." onClick={() => report(tab === 'snapshots' ? renameSnapshot(songId!, item.id, rename) : renameReuseEntry(scope, tab === 'moves' ? 'move' : 'template', item.id, rename))}>RENAME</button><button className="cbtn danger" data-help="Remove this entry from the current collection. Keys you already placed in songs stay as they are." onClick={() => report(tab === 'snapshots' ? deleteSnapshot(songId!, item.id) : deleteReuseEntry(scope, tab === 'moves' ? 'move' : 'template', item.id))}>DELETE</button></div>
      {tab !== 'snapshots' && <div className="reuse-row"><button className="cbtn" data-help="Copy this entry into the other collection while keeping the original." onClick={() => report(copyReuseEntry(scope, tab === 'moves' ? 'move' : 'template', item.id, scope === 'project' ? 'device' : 'project'))}>COPY TO {scope === 'project' ? 'THIS COMPUTER' : 'PROJECT'}</button></div>}</>}
      {selectedMove && <><div className="reuse-cap">DESTINATION LANES</div>{selectedMove.clip.lanes.map((lane) => <label className="reuse-lane-map" key={lane.id}><span>{selectedMove.clip.lanes.length === 1 ? 'TARGET' : lane.name}</span><select aria-label={`Target for ${lane.name}`} value={presetTargets[lane.id] || (preset && selectedMove.clip.lanes.length === 1 ? laneId ?? '' : '')} data-help={`Choose the existing keyframe lane that receives ${lane.name}. Preview reports any unmatched lanes; no lanes are created automatically.`} onChange={(e) => setPresetTargets((current) => ({ ...current, [lane.id]: e.target.value }))}><option value="">{preset && selectedMove.clip.lanes.length === 1 ? 'SELECT A LANE' : `AUTO — ${lane.name}`}</option>{E.kfTracks.map((tr, index) => <option key={tr.id} value={tr.id}>{tr.name || `Lane ${index + 1}`}</option>)}</select></label>)}{!E.kfTracks.length && <p className="reuse-muted">{stoppedFiller ? startFirst(stoppedFiller) : 'Add a lane in KEYFRAMES to place this preset.'}</p>}</>}
      {tab === 'moves' && <><div className="reuse-row"><select aria-label="Move destination" value={destination} onChange={(e) => setDestination(e.target.value as typeof destination)}><option value="playhead">PLAYHEAD</option><option value="section">SECTION</option><option value="family">EVERY FAMILY</option></select>
        {destination === 'section' && <select aria-label="Destination section" value={sectionIndex} onChange={(e) => setSection(Number(e.target.value))}>{sections.map((s, i) => <option key={i} value={i}>{s.name || `Section ${i + 1}`}</option>)}</select>}
        {destination === 'family' && <select aria-label="Section family" value={selectedFamily} onChange={(e) => setFamily(e.target.value)}>{families.map((f) => <option key={f}>{f}</option>)}</select>}</div>
        {destination !== 'playhead' && <div className="reuse-row"><select aria-label="Move repetition" value={fit} onChange={(e) => setFit(e.target.value as typeof fit)}><option value="once">ONCE</option><option value="repeat">REPEAT</option></select><select aria-label="Move alignment" value={align} onChange={(e) => setAlign(e.target.value as typeof align)}><option value="same">SAME PLACE</option><option value="end">END</option></select></div>}</>}
      {tab === 'templates' && <><select aria-label="Template destinations" value={target} onChange={(e) => setTarget(e.target.value)}><option value="current">CURRENT SONG</option><option value="set">ENTIRE SET</option>{songs.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select><label><input type="checkbox" checked={overwrite} disabled={!includeKeys} onChange={(e) => setOverwrite(e.target.checked)} /> OVERWRITE KEYED LANES</label><p className="reuse-muted">Existing keys are protected unless WITH KEYS and OVERWRITE KEYED LANES are both checked.</p></>}
    </section>}
    {preview && <section ref={previewElement} className="reuse-block reuse-preview" aria-label="Placement preview"><ReuseCostPreview cost={preview.value.cost} allowed={allowed} onAllow={setAllowed} />
      {preview.kind === 'move' && <><p>{preview.value.plan.writes.length} {preview.value.plan.writes.length === 1 ? 'lane' : 'lanes'} · {preview.value.plan.placements.length} {preview.value.plan.placements.length === 1 ? 'placement' : 'placements'}</p>{preview.value.plan.unplaced.map((l) => <p key={l.id}>Unplaced: {l.name} — {l.reason}</p>)}{preview.value.plan.warnings.map((w) => <p key={w}>{w}</p>)}</>}
      {preview.kind === 'snapshot' && <><p>{preview.value.plan.changed.length} changed · {preview.value.plan.added.length} added · {preview.value.plan.removed.length} removed</p><ul>{preview.value.plan.changed.map((l) => <li key={l.id}>{l.name} — {l.fields.join(', ')}</li>)}{preview.value.plan.added.map((l) => <li key={l.id}>Add: {l.name}</li>)}{preview.value.plan.removed.map((l) => <li key={l.id}>Remove: {l.name}</li>)}{preview.value.plan.skipped.map((l) => <li key={l.id}>Skip: {l.name} — {l.reason}</li>)}</ul></>}
      {preview.kind === 'template' && <><p>{preview.value.songs.filter((s) => s.changed).length} songs changed · {preview.value.writtenKeys} keys</p>{[...preview.value.skipped, ...preview.value.warnings].map((w, i) => <p key={i}>{w}</p>)}</>}
    </section>}
    </div>
    {message && <p className="reuse-message" role="status">{message}</p>}
    <div className="reuse-foot">
      <span className="reuse-muted">{preview ? 'Apply in one undo step.' : item ? 'Preview before applying.' : 'Select saved work to preview.'}</span>
      {preview ? <><button className="cbtn" data-help="Discard the preview and its ghost without changing any keys." onClick={clear}>CANCEL</button><button className="cbtn pink" data-help="Commit exactly the reviewed changes as editable keys in one undo step." data-help-disabled="Review and acknowledge the export-limit estimate before applying." disabled={preview.value.cost.overLimit && !allowed} onClick={apply}>{preview.kind === 'move' ? 'PLACE MOVE' : preview.kind === 'snapshot' ? 'RESTORE' : 'APPLY TEMPLATE'}</button></> : item && <button className="cbtn cyan" data-help="Show the proposed keyframe writes, unmatched lanes and estimated export cost. This does not change the song." data-help-disabled="Open a song before preparing a preview." onClick={prepare} disabled={!songId}>{tab === 'snapshots' ? 'COMPARE' : 'PREVIEW'}</button>}
    </div>
  </div>;
}
