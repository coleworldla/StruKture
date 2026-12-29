/**
 * LIGHTACT BRIDGE over MCP [0.59.4]: a model does what the panel does — read a saved LightAct project, list its params
 * under track and layer (CREATE LANES' list), make lanes from them, bind lanes to params (a value, or a CHOICE between
 * a Mapping's objects or a Blend mode's modes), and export — through the same store (lightactStore.ts), so every call
 * shows in the panel and the LOG, and with FOLLOW THE MODEL the LIGHTACT BRIDGE panel opens on it. A project is only
 * ever read: an export writes a NEW project beside it, after a verified backup, never the show file itself.
 */
import type { McpTool } from './mcp';
import { E } from './state';
import { notchNorm } from './notchBridge';
import type { LightActParam } from './lightactStore';
import type { LaCatalog, LaReferenceOption, LaVariable } from './lightactTypes';

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
const str = (description: string) => ({ type: 'string', description });
const num = (description: string) => ({ type: 'number', description });
const bool = (description: string) => ({ type: 'boolean', description });
const names = { type: 'array', items: { type: 'string' }, description: 'CHOICE: option names in band order (band 0 = the lane at 0); default every option' };

function only(a: Record<string, unknown>, keys: string[]): void {
  for (const k of Object.keys(a)) if (!keys.includes(k)) throw new Error(`unknown argument: ${k}`);
}

type Store = typeof import('./lightactStore');

/** The panel open on the ACTIVE song (lanes are made in the song that is open), its project read — the one passed, or the one it already has. */
async function ready(project?: unknown): Promise<Store> {
  const st = await import('./lightactStore');
  if (!E.songId) throw new Error('open a song first — LightAct lanes and bindings are a song\'s');
  if (!st.useLightAct.getState().exportOpen) st.openLightActExport();
  if (st.useLightAct.getState().songId !== E.songId) await st.selectSong(E.songId);
  const want = typeof project === 'string' && project.trim() ? project.trim() : '';
  const s = st.useLightAct.getState();
  if (want) await st.readProject(want);
  else if (!s.catalog && s.preset?.projectPath) await st.readProject(s.preset.projectPath);
  const now = st.useLightAct.getState();
  if (!now.catalog) throw new Error(now.error ? `the project was not read — ${now.error}` : 'LIGHTACT BRIDGE has no project yet — pass project: the path of a SAVED LightAct project (.la)');
  return st;
}

/** Pick the song's timeline: by id, "Group › Timeline" or a timeline name (letters and digits). */
async function chooseTimeline(st: Store, want: unknown): Promise<void> {
  if (want === undefined || want === null || want === '') return;
  const s = st.useLightAct.getState();
  const all = (s.catalog as LaCatalog).groups.flatMap((g) => g.timelines.map((t) => ({ g, t })));
  const w = String(want).trim();
  const hits = all.filter(({ g, t }) => String(t.id) === w || `${g.name} › ${t.name}` === w || t.name === w);
  const loose = hits.length ? hits : all.filter(({ t }) => notchNorm(t.name) === notchNorm(w));
  if (loose.length !== 1) throw new Error(loose.length ? `several timelines are called "${w}" — pass its id (lightact_inspect lists them)` : `no timeline "${w}" in the project — lightact_inspect lists them`);
  const base = s.preset?.destination ?? { groupId: 0, timelineId: 0, trackId: 0, layerId: 0 };
  await st.chooseDestination({ ...base, groupId: loose[0].g.id, timelineId: loose[0].t.id });
}

/** A lane of the active song by id or name (letters and digits). */
function findLane(want: string): { id: string; name: string } {
  const exact = E.kfTracks.find((t) => t.id === want || t.name === want || t.name.trim() === want.trim());
  if (exact) return exact;
  const loose = E.kfTracks.filter((t) => notchNorm(t.name) === notchNorm(want));
  if (loose.length === 1) return loose[0];
  throw new Error(`no lane "${want}" in the active song${loose.length > 1 ? ' (several match — pass its id)' : ''}`);
}

/**
 * A param of the song's timeline: { id } — or { param, layer? }: the param as "Name", "Group › Name" or its lane name
 * "Layer › Name"; the layer as its name, "T3" or "Track 3". One match, or an error that says why. One value of a colour,
 * a position or a size goes by its own name, "Colour R" [0.71.0].
 */
function findParam(st: Store, want: Record<string, unknown>): LightActParam {
  const whole = st.lightActParams();
  const params = [...whole, ...whole.flatMap(st.lightActValues)];
  if (typeof want.id === 'number' || (typeof want.id === 'string' && /^\d+$/.test(want.id))) {
    const p = params.find((x) => x.v.id === Number(want.id));
    if (!p) throw new Error(`no param ${String(want.id)} on the song's timeline`);
    return p;
  }
  const what = String(want.param ?? '').trim();
  if (!what) throw new Error('name a param: { layer, param } or { id }');
  const layer = typeof want.layer === 'string' ? want.layer.trim() : '';
  const track = /^(?:t|track)\s*(\d{1,3})$/i.exec(layer);
  const onLayer = (p: LightActParam) => !layer || (track ? p.tl.trackNumber === Number(track[1]) : p.tl.layer.name.trim() === layer || notchNorm(p.tl.layer.name) === notchNorm(layer) || p.tl.label === layer);
  const named = (p: LightActParam, loose: boolean) => {
    const eq = (a: string) => (loose ? notchNorm(a) === notchNorm(what) : a.trim() === what);
    return eq(p.v.name) || eq(`${p.v.variable_group_name} › ${p.v.name}`) || eq(p.name);
  };
  const strict = params.filter((p) => onLayer(p) && named(p, false));
  const hits = strict.length ? strict : params.filter((p) => onLayer(p) && named(p, true));
  if (hits.length === 1) return hits[0];
  if (!hits.length) throw new Error(`no param "${what}"${layer ? ` on ${layer}` : ''} — lightact_inspect lists them`);
  throw new Error(`"${what}" is on ${hits.length} layers (${hits.slice(0, 4).map((p) => p.name).join(', ')}${hits.length > 4 ? ', …' : ''}) — add layer, or pass id`);
}

/** CHOICE names → the param's options, in the order given. */
function pickChoices(p: LightActParam, list: unknown): LaReferenceOption[] | null {
  if (!Array.isArray(list)) return null;
  if (!p.choice) throw new Error(`${p.name} is a value, not a CHOICE — choices are for a Mapping, a Blend mode, …`);
  return list.map((c) => {
    const s = String(c);
    const hit = p.choice!.find((o) => o.name === s || String(o.id) === s) ?? p.choice!.find((o) => notchNorm(o.name) === notchNorm(s));
    if (!hit) throw new Error(`${p.name} has no option "${s}" — it has ${p.choice!.map((o) => o.name).join(', ')}`);
    return hit;
  });
}

const valueOf = (v: LaVariable) => (typeof v.current_value === 'number' ? v.current_value : null);

/** One param as a model reads it. */
function paramView(p: LightActParam) {
  const now = p.choice?.find((o) => o.id === p.v.reference?.current);
  const range = p.v.range;
  return {
    id: p.v.id, param: `${p.v.variable_group_name ? `${p.v.variable_group_name} › ` : ''}${p.v.name}`, laneName: p.name,
    kind: p.choice ? 'choice' : p.v.component_of?.kind ?? 'value',
    ...(p.choice ? { options: p.choice.map((o) => o.name), now: now?.name ?? null }
      : p.v.component_of ? { values: p.parts.map((x) => ({ id: x.v.id, name: x.v.name, value: valueOf(x.v), lane: x.lane })) } : { value: valueOf(p.v) }),
    ...(range ? { range: { min: range.min, max: range.max, ...(range.whole ? { wholeNumbers: true } : {}) } } : {}),
    ...(p.keys ? { keysInLightAct: p.keys } : {}),
    lane: p.lane, canMakeLane: !p.why && !p.lane, ...(p.why ? { why: p.why } : {}),
  };
}

/** Where the panel stands, for the active song. */
async function status(st: Store) {
  const { useApp } = await import('@/store/app');
  const songName = (id: string) => useApp.getState().songs.find((x) => x.id === id)?.name ?? id;
  const s = st.useLightAct.getState();
  const c = st.songContext();
  const cat = s.catalog;
  const where = cat && s.preset ? cat.groups.find((g) => g.id === s.preset!.destination.groupId)?.timelines.find((t) => t.id === s.preset!.destination.timelineId) : undefined;
  const group = cat && s.preset ? cat.groups.find((g) => g.id === s.preset!.destination.groupId) : undefined;
  const lanes = c?.tracks ?? [];
  const errors = s.check?.issues.filter((i) => i.severity === 'error') ?? [];
  const warnings = s.check?.issues.filter((i) => i.severity === 'warning') ?? [];
  const params = cat ? st.lightActParams() : [];
  return {
    helper: s.helper ? (s.helper.ok ? 'ready' : s.helper.reason) : 'not checked yet',
    project: cat ? { path: cat.project_path, lightact: cat.lightact_version, saved: cat.project_mtime ?? null, savedAgainSince: s.saved ? { copy: s.saved.copy, name: s.saved.name } : null } : null,
    song: c ? { id: c.id, name: c.song.name, open: c.active, beatsKnown: !!c.timing } : null,
    timeline: where ? { id: where.id, name: where.name, path: `${group?.name ?? ''} › ${where.name}` } : null,
    timelines: cat ? cat.groups.flatMap((g) => g.timelines.map((t) => ({ id: t.id, path: `${g.name} › ${t.name}` }))) : [],
    params: cat ? { total: params.length, canTakeALane: params.filter((p) => !p.why).length, withALane: params.filter((p) => p.lane).length } : null,
    bindings: (s.check?.rows ?? []).map((r) => ({
      lane: lanes.find((t) => t.id === r.row.sourceTrackId)?.name ?? r.row.sourceTrackId,
      param: `${r.layerLabel ? `${r.layerLabel} · ` : ''}${r.variable?.variable_group_name ? `${r.variable.variable_group_name} › ` : ''}${r.variable?.name ?? r.row.variableName}`,
      id: r.row.variableId, verdict: r.verdict, ...(r.row.choices?.length ? { choices: r.row.choices.map((o) => o.name) } : {}), ...(r.row.excluded ? { excluded: true } : {}), says: r.text,
    })),
    ready: s.check ? s.check.ok : false,
    inTheWay: errors.map((i) => i.message),
    notes: warnings.map((i) => i.message),
    exportAll: st.batchSongs(s).map((x) => songName(x.id)),
    busy: s.busy || null,
    job: s.job ? { state: s.job.state, message: s.job.message } : null,
    error: s.error || null,
    hint: !cat ? 'lightact_inspect { project: "<path to a saved .la>" } reads one' : !where ? 'lightact_inspect { timeline } picks the song\'s timeline' : 'lightact_inspect lists the params; lightact_create_lanes makes lanes from them; lightact_export writes a new project',
  };
}
export const LIGHTACT_TOOLS: McpTool[] = [
  {
    name: 'lightact_status',
    description: 'The LIGHTACT BRIDGE for the active song as it stands: the saved LightAct project it reads (path, LightAct version, when it was saved, whether LightAct saved it again since — then lightact_inspect reads it again), the song and whether it is open, its timeline and every timeline of the project, how many params there are and how many can take a lane / have one, each binding (lane → layer · group › param, its verdict, a CHOICE\'s options in band order, what it says), whether this song is ready to export and what is in the way, the songs EXPORT ALL would take, and the last export. Read it before and after the other lightact_ tools.',
    inputSchema: obj({}),
    run: async (a) => {
      only(a, []);
      const st = await import('./lightactStore');
      if (E.songId && st.useLightAct.getState().exportOpen && st.useLightAct.getState().songId !== E.songId) await st.selectSong(E.songId);
      return status(st);
    },
  },
  {
    name: 'lightact_inspect',
    description: 'Read a SAVED LightAct project (only read — LightAct\'s unsaved changes are not in it) and list the active song\'s timeline as LIGHTACT BRIDGE › CREATE LANES does: each track › layer › param with its id, the lane name CREATE LANES gives it ("Layer › Param"), its kind — value (a number; range says its min and max in LightAct when they are not 0…1, and a lane\'s 0…1 is a share of that range), color or vector (values: R G B, A where it has one, or X Y …, each with its own id, a lane for each), choice (a Mapping\'s mapping objects, a Blend mode\'s modes, a switch\'s Off and On …: its options and the one in use) —, its saved value in LightAct\'s own units, the keys LightAct plays on it, the lane that drives it, and why it cannot take a lane (a layer\'s own start and length, a text, a picture, a number LightAct gives no range). project: the .la path (default the one the panel has); timeline: the song\'s timeline (id, "Group › Timeline" or name; default the one named like the song, or the one picked before); filter: letters a track, layer or param contains ("t3", "strobe", "opacity"); all: also list the params that cannot take a lane.',
    inputSchema: obj({ project: str('path of a saved LightAct project (.la)'), timeline: str('the song\'s timeline: id, "Group › Timeline" or name'), filter: str('only tracks / layers / params whose names contain this'), all: bool('also list the params that cannot take a lane') }),
    run: async (a) => {
      only(a, ['project', 'timeline', 'filter', 'all']);
      const st = await ready(a.project);
      await chooseTimeline(st, a.timeline);
      const s = st.useLightAct.getState();
      const cat = s.catalog as LaCatalog;
      const g = s.preset ? cat.groups.find((x) => x.id === s.preset!.destination.groupId) : undefined;
      const t = g?.timelines.find((x) => x.id === s.preset!.destination.timelineId);
      if (!t) return { project: cat.project_path, timeline: null, timelines: cat.groups.flatMap((x) => x.timelines.map((y) => ({ id: y.id, path: `${x.name} › ${y.name}` }))), hint: 'no timeline of the project carries the song\'s name: pass timeline (an id or a name from timelines)' };
      const q = notchNorm(typeof a.filter === 'string' ? a.filter : '');
      const tq = /^t(?:rack)?(\d{1,3})$/.exec(q);
      const params = st.lightActParams().filter((p) => (a.all === true || !p.why || !!q) && (!q || (tq ? p.tl.trackNumber === Number(tq[1]) : [p.tl.trackName, p.tl.layer.name, p.v.variable_group_name, p.v.name, String(p.v.id)].some((x) => notchNorm(x).includes(q)))));
      const tracks: { track: number; name: string; layers: { layer: string; id: number; params: ReturnType<typeof paramView>[] }[] }[] = [];
      for (const p of params) {
        let tr = tracks.find((x) => x.track === p.tl.trackNumber);
        if (!tr) tracks.push((tr = { track: p.tl.trackNumber, name: p.tl.trackName, layers: [] }));
        let ly = tr.layers.find((x) => x.id === p.tl.layer.id);
        if (!ly) tr.layers.push((ly = { layer: p.tl.layer.name.trim() || p.tl.label, id: p.tl.layer.id, params: [] }));
        ly.params.push(paramView(p));
      }
      const every = st.lightActParams();
      return {
        project: cat.project_path, timeline: { id: t.id, path: `${g!.name} › ${t.name}` }, song: st.songContext()?.song.name ?? null,
        counts: { params: every.length, canTakeALane: every.filter((p) => !p.why).length, withALane: every.filter((p) => p.lane).length, listed: params.length },
        tracks,
        hint: 'lightact_create_lanes { create: [{ layer, param }] } makes lanes ("Layer › Param", bound); a choice param takes choices: [option names]',
      };
    },
  },
  {
    name: 'lightact_create_lanes',
    description: 'LIGHTACT BRIDGE › CREATE LANES and BINDINGS for the active song (it must be the open song). create: [{ layer, param } | { id }, choices?] makes a KEYFRAMES lane per param, named "Layer › Param", bound to it so the export writes it back there — a value param starts with the keys LightAct plays on it, else its saved value, both as 0…1 of its range; a color makes one parameter with the color strip on and a lane each for R, G, B (and A), one of its values alone goes by its name ("Colour R"); a choice param (a Mapping, a Blend mode, a switch …) becomes a CHOICE lane, its 0…1 cut into one band per option (every option, or choices: option names in band order), sitting on the one in use — all in ONE undo step. links: [{ lane (id or name), layer?, param | id, choices? }] binds lanes the song has to params (a param takes one lane: one another lane holds moves). unlink: lane ids or names whose bindings go. layer: a layer name, "T3" or "Track 3"; param: "Name", "Group › Name" or the lane name "Layer › Name". project / timeline as lightact_inspect. The project is only read.',
    inputSchema: obj({
      create: { type: 'array', items: obj({ layer: str('layer name, "T3" or "Track 3"'), param: str('"Name", "Group › Name" or "Layer › Name"'), id: num('the param\'s id (lightact_inspect)'), choices: names }) },
      links: { type: 'array', items: obj({ lane: str('lane id or name'), layer: str('layer name, "T3" or "Track 3"'), param: str('"Name", "Group › Name" or "Layer › Name"'), id: num('the param\'s id'), choices: names }, ['lane']) },
      unlink: { type: 'array', items: { type: 'string' }, description: 'lane ids or names whose bindings go' },
      project: str('path of a saved LightAct project (.la)'),
      timeline: str('the song\'s timeline: id, "Group › Timeline" or name'),
    }),
    run: async (a) => {
      only(a, ['create', 'links', 'unlink', 'project', 'timeline']);
      const st = await ready(a.project);
      await chooseTimeline(st, a.timeline);
      if (!st.useLightAct.getState().preset || !st.lightActParams().length) throw new Error('the song has no timeline in this project — pass timeline (lightact_inspect lists them)');
      if (!st.songContext()?.active) throw new Error('lanes are made and bound in the song that is open — open the song first');
      const created: string[] = [], linked: string[] = [], unlinked: string[] = [], problems: string[] = [];
      const rowOf = (lane: string, id: number) => st.useLightAct.getState().preset?.rows.find((r) => r.sourceTrackId === lane && r.variableId === id);
      for (const raw of Array.isArray(a.unlink) ? a.unlink : []) {
        try {
          const lane = findLane(String(raw));
          const rows = (st.useLightAct.getState().preset?.rows ?? []).filter((r) => r.sourceTrackId === lane.id);
          if (!rows.length) throw new Error(`${lane.name} is not bound`);
          for (const r of rows) st.unbindRow(r.id);
          unlinked.push(`${lane.name} (${rows.map((r) => r.variableName).join(', ')})`);
        } catch (e) { problems.push((e as Error).message); }
      }
      for (const l of Array.isArray(a.links) ? a.links as Record<string, unknown>[] : []) {
        try {
          const lane = findLane(String(l.lane));
          const p = findParam(st, l);
          if (p.why) throw new Error(`${p.name} cannot take a lane: ${p.why}`);
          if (p.parts.length > 1) { const n = p.parts.map((x) => x.v.name); throw new Error(`${p.name} holds ${n.length} values and a lane drives one: name ${n.slice(0, -1).join(', ')} or ${n[n.length - 1]}`); }
          const choices = pickChoices(p, l.choices);
          st.bindRow(lane.id, p.v.id);
          const row = rowOf(lane.id, p.v.id);
          if (!row) throw new Error(`${lane.name} was not bound to ${p.name}`);
          if (p.choice) st.setRowChoices(row.id, (choices ?? p.choice).map((o) => ({ id: o.id, name: o.name })));
          linked.push(`${lane.name} → ${p.name}${p.choice ? ` (a choice of ${(choices ?? p.choice).length})` : ''}`);
        } catch (e) { problems.push((e as Error).message); }
      }
      const want: { p: LightActParam; choices: LaReferenceOption[] | null }[] = [];
      for (const c of Array.isArray(a.create) ? a.create as Record<string, unknown>[] : []) {
        try {
          const p = findParam(st, c);
          if (p.why) throw new Error(`${p.name} cannot take a lane: ${p.why}`);
          if (p.lane) throw new Error(`${p.name}: ${p.lane} drives it already (a param takes one lane — links moves it)`);
          want.push({ p, choices: pickChoices(p, c.choices) });
        } catch (e) { problems.push((e as Error).message); }
      }
      if (want.length) {
        const before = new Set(E.kfTracks.map((t) => t.id));
        await st.createLightActLanes(want.map((w) => w.p.v.id));
        for (const t of E.kfTracks.filter((x) => !before.has(x.id))) {
          const row = st.useLightAct.getState().preset?.rows.find((r) => r.sourceTrackId === t.id);
          const w = row ? want.find((x) => x.p.parts.some((y) => y.v.id === row.variableId)) : undefined;
          if (row && w?.choices) st.setRowChoices(row.id, w.choices.map((o) => ({ id: o.id, name: o.name })));
          created.push(t.name);
        }
        const made = new Set(E.kfTracks.filter((x) => !before.has(x.id)).map((t) => st.useLightAct.getState().preset?.rows.find((r) => r.sourceTrackId === t.id)?.variableId));
        for (const w of want) if (!w.p.parts.some((x) => made.has(x.v.id))) problems.push(`${w.p.name}: no lane made — the LOG says why`);
      }
      const view = await status(st);
      return { created, linked, unlinked, problems, bindings: view.bindings, ready: view.ready, inTheWay: view.inTheWay };
    },
  },
  {
    name: 'lightact_export',
    description: 'EXPORT TO LIGHTACT as the panel\'s buttons do: song (default) = THIS SONG ONLY — the active song\'s bound lanes as native curves; all = EXPORT ALL — every ready song of the set list into its own timeline, one bundle; package = PACKAGE ONLY — stage and validate, write no project. An export first writes a verified backup, then a NEW project beside the saved one (the show file itself is never written); every curve is audited against playback as written and after one LightAct Save. Returns the job\'s state and its report: keys, controls, the largest error, the new project, the backup and the report paths — or what stopped it.',
    inputSchema: obj({ what: { type: 'string', enum: ['song', 'all', 'package'], description: 'song (default), all or package' } }),
    run: async (a) => {
      only(a, ['what']);
      const st = await ready();
      const what = a.what === undefined ? 'song' : String(a.what);
      if (!['song', 'all', 'package'].includes(what)) throw new Error('what is song, all or package');
      const s = st.useLightAct.getState();
      if (s.send.step) throw new Error('SEND TO OPEN LIGHTACT is running — wait for it');
      if (s.job && ['evaluating', 'validating', 'backing_up', 'writing_copy'].includes(s.job.state)) throw new Error(`an export is running (${s.job.message}) — wait for it`);
      if (what === 'all') {
        if (!st.batchSongs(s).length) throw new Error('no song is ready for EXPORT ALL — a song needs a timeline, a binding and nothing in the way (lightact_status)');
        await st.runExportAll();
        const b = st.useLightAct.getState().batch;
        return { state: st.useLightAct.getState().job?.state ?? null, message: st.useLightAct.getState().job?.message ?? null, ...(b ? { songs: b.songs.map((x) => ({ song: x.song, controls: x.audits.length, keys: x.nativeKeys, notExported: x.check.unboundLanes.map((l) => l.label) })), keys: b.nativeKeys, auditPassed: b.auditPassed, newProject: b.artifacts?.outputPath ?? null, backup: b.artifacts?.backupPath ?? null, report: b.artifacts?.provenancePath ?? null, error: b.error?.message ?? null } : {}) };
      }
      if (!s.check?.ok) throw new Error(`this song cannot go out yet: ${(s.check?.issues.filter((i) => i.severity === 'error') ?? []).map((i) => i.message).join(' · ') || 'it has no timeline or no binding'}`);
      await st.runExport(what === 'package' ? 'package' : 'export');
      const r = st.useLightAct.getState().result;
      const job = st.useLightAct.getState().job;
      return {
        state: job?.state ?? null, message: job?.message ?? null,
        ...(r ? { controls: r.audits.length, keys: r.nativeKeys, largestErrorAsWritten: Math.max(0, ...r.audits.map((x) => x.maxErrorAsWritten)), largestErrorAfterOneSave: Math.max(0, ...r.audits.map((x) => x.maxErrorAfterOneSave)), auditPassed: r.auditPassed, newProject: r.artifacts?.outputPath ?? null, backup: r.artifacts?.backupPath ?? null, report: r.artifacts?.provenancePath ?? null, notExported: r.check.unboundLanes.map((l) => l.label), error: r.error?.message ?? null } : {}),
      };
    },
  },
];
