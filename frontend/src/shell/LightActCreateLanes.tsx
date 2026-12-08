/**
 * LIGHTACT BRIDGE › CREATE LANES [0.59.2] — LightAct's own params as UNREAL BRIDGE and DISGUISE BRIDGE list theirs: every
 * control of every layer of the song's timeline, under its track and layer, read from the saved project. Tick the ones
 * to animate, CREATE LANES: one KEYFRAMES lane each, named "Layer › Control", bound to it so EXPORT writes it back, with
 * LightAct's keys where it plays a curve on the control and the saved value where it does not. One undo step.
 *
 * Until 0.59.2 this was ⇣ LANES FROM LIGHTACT (only controls LightAct already played keys on — none in a show keyed from
 * StruKture, so it stayed grey) and + LANE FROM A CONTROL… (one control a click, behind the BINDINGS bar).
 */
import { useState } from 'react';
import { createLightActLanes, lightActParams, songContext, useLightAct, type LightActParam } from '@/engine/lightactStore';
import { useKeyframes } from '@/engine/keyframes';
import { optionLabel } from '@/engine/lightactExport';
import { loadSong } from '@/engine/songs';
import { useApp } from '@/store/app';
import './lightActCreateLanes.css';

interface LayerGroup { key: number; track: number; trackName: string; layer: string; params: LightActParam[] }

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function LightActCreateLanes({ running }: { running: boolean }) {
  const s = useLightAct();
  useKeyframes((k) => k.rev);
  const songs = useApp((a) => a.songs);
  const ctx = songContext();
  const [q, setQ] = useState('');
  const [all, setAll] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [open, setOpen] = useState<Record<number, boolean>>({});
  const [made, setMade] = useState('');
  // read again on every render (a few hundred controls): a lane renamed in KEYFRAMES or a binding moved shows at once
  const params = lightActParams();
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const layers = (() => {
    const out: LayerGroup[] = [];
    for (const p of params) {
      const text = `t${p.tl.trackNumber} ${p.tl.trackName} ${p.tl.layer.name} ${p.v.variable_group_name} ${p.v.name} ${p.v.id} ${p.lane ?? ''}`.toLowerCase();
      // a search looks through every param; the list without one shows what can become a lane (and what has one)
      if (words.length ? !words.every((w) => text.includes(w)) : !all && !!p.why) continue;
      let g = out.find((x) => x.key === p.tl.layer.id);
      if (!g) out.push((g = { key: p.tl.layer.id, track: p.tl.trackNumber, trackName: p.tl.trackName, layer: p.tl.layer.name.trim() || p.tl.label, params: [] }));
      g.params.push(p);
    }
    return out;
  })();
  const usable = params.filter((p) => !p.why);
  const cant = params.length - usable.length;
  const linked = usable.filter((p) => p.lane).length;
  // what is ticked and still can be made (a REFRESH or another lane may have taken one since)
  const chosen = usable.filter((p) => picked.has(p.v.id) && !p.lane);
  const index = ctx ? songs.findIndex((x) => x.id === ctx.id) : -1;
  const blocked = running ? 'Wait for the export to finish.' : s.busy ? 'Wait until LightAct has been read.' : !ctx?.active ? `Lanes are made in the song that is open: OPEN ${ctx?.song.name ?? 'this song'} first.` : !chosen.length ? 'Tick the params to animate first.' : '';
  // from the latest ticks, not this render's: two quick clicks both count
  const toggle = (p: LightActParam) => {
    if (p.why || p.lane) return;
    setPicked((was) => { const next = new Set(was); if (next.has(p.v.id)) next.delete(p.v.id); else next.add(p.v.id); return next; });
  };
  const create = async () => {
    if (blocked) return;
    const n = await createLightActLanes(chosen.map((p) => p.v.id));
    setMade(n ? `${plural(n, 'lane')} made — they are in KEYFRAMES, each bound below` : 'no lane made — the LOG says why');
    if (n) setPicked(new Set());
  };

  if (!params.length) return <div className="la-hint">The timeline's layers have no params.</div>;
  return (
    <div className="la-sec" data-la="create-lanes">
      <div className="la-h">CREATE LANES <em>LightAct's params on this timeline → KEYFRAMES lanes of {ctx?.song.name ?? 'the song'}, each bound to its param</em></div>
      <div className="la-bar">
        <input className="lcl-search" value={q} placeholder="search tracks, layers and params — t3, strobe, opacity…" spellCheck={false} onChange={(e) => setQ(e.target.value)}
          data-help-title="Search params" data-help="Narrow the list to the tracks, layers and params whose names contain these letters — “t3” is Track 3. A search looks through every param, the ones that cannot take a curve too." />
        {ctx && !ctx.active && index >= 0 && (
          <div className={`cbtn cyan${running ? ' off' : ''}`} data-help-title={`Open ${ctx.song.name}`} data-help={`Make ${ctx.song.name} the song that is open — as a click on it in the set list does — so CREATE LANES can make its lanes.`}
            onClick={() => { if (!running) loadSong(index); }}>OPEN {ctx.song.name.toUpperCase()}</div>
        )}
        <div className={`cbtn pink${blocked ? ' off' : ''}`} data-help-title="CREATE LANES"
          data-help={`One KEYFRAMES lane for each ticked param, named “Layer › Param” and bound to it — EXPORT writes it back to that param. A param LightAct plays keys on brings them (on the song's beats); the others start at the value the show has saved. One undo step: Ctrl+Z takes them all back. The project is only read.`}
          data-help-disabled={blocked || undefined} onClick={() => void create()}>{s.busy === 'reading keys' ? 'READING KEYS…' : `CREATE LANES${chosen.length ? ` (${chosen.length})` : ''}`}</div>
        <span className="lcl-dim" title="params of this timeline a lane of this song drives">{linked} of {plural(usable.length, 'param')} with a lane</span>
        {cant > 0 && (
          <label className="lcl-all" data-help-title="Show every param" data-help={`List the ${cant} params the export cannot write a curve to as well — colours, positions, switches, whole numbers and numbers outside 0–1 — each greyed with LightAct's reason.`}>
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} data-help-title="Show every param" data-help="List the params that cannot take a curve too, greyed." /> show {cant} that can't take a curve
          </label>
        )}
        {made && <span className="lcl-made">{made}</span>}
      </div>
      <div className="lcl-list">
        {layers.map((g) => {
          const isOpen = open[g.key] ?? (words.length > 0 || layers.length <= 4 || g.params.some((p) => p.lane || picked.has(p.v.id)));
          const nLane = g.params.filter((p) => p.lane).length;
          return (
            <div key={g.key}>
              <div className="lcl-layer" onClick={() => setOpen({ ...open, [g.key]: !isOpen })} data-help-title={`Track ${g.track} › ${g.layer}`} data-help={`Show or hide the params of ${g.layer}, the layer on ${g.trackName}.`}>
                <span className="lcl-caret">{isOpen ? '▾' : '▸'}</span>
                <span className="lcl-track">T{g.track}</span>
                <span className="lcl-lname">{g.layer}</span>
                <span className="lcl-dim">{plural(g.params.length, 'param')}{nLane ? ` · ${nLane} with a lane` : ''}</span>
              </div>
              {isOpen && g.params.map((p) => {
                const on = picked.has(p.v.id) && !p.lane;
                const now = p.choice?.find((o) => o.id === p.v.reference?.current);
                const value = p.choice ? (now ? optionLabel(p.v, now).replace(`${p.v.name} `, '') : '—') : typeof p.v.current_value === 'number' ? p.v.current_value.toFixed(2) : '—';
                return (
                  <div key={p.v.id} className={`lcl-param${p.lane ? ' bound' : ''}${p.why ? ' off' : ''}`} onClick={() => toggle(p)}
                    title={p.why ? `${p.name}: ${p.why}` : p.lane ? `${p.name}: ${p.lane} drives it — a param takes one lane` : `${p.name} · id ${p.v.id}`}>
                    <input type="checkbox" checked={on} disabled={!!p.why || !!p.lane} onChange={() => toggle(p)} onClick={(e) => e.stopPropagation()}
                      data-help-title="Pick for CREATE LANES" data-help={p.why ? `It cannot take a curve: ${p.why}` : p.lane ? `A lane drives it already: ${p.lane}.` : p.choice ? `Tick it, then CREATE LANES: a CHOICE lane for it, bound to it — its 0…1 cut into one band per option (${p.choice.length}), starting on what it is now. Narrow the options on its row in BINDINGS.` : 'Tick it, then CREATE LANES: a KEYFRAMES lane for it, bound to it.'} />
                    <span className="lcl-pname">{p.v.variable_group_name.trim() && <em>{p.v.variable_group_name.trim()} › </em>}{p.v.name}</span>
                    <span className="lcl-pval" title={p.choice ? 'what it is on now' : 'the value the show has saved'}>{value}</span>
                    {p.keys > 0 && !p.why && <span className="lcl-chip keys" title={`LightAct plays ${p.keys} keys on it: its lane takes them`}>{p.keys} KEYS</span>}
                    {p.choice && !p.why && <span className="lcl-chip choice" title={`a CHOICE between ${p.choice.map((o) => optionLabel(p.v, o)).join(' · ')}`}>CHOICE · {p.choice.length}</span>}
                    {p.why && <span className="lcl-chip no">NO CURVE</span>}
                    {p.why ? <span className="lcl-why">{p.why}</span> : p.lane ? <span className="lcl-plane">◆ {p.lane}</span> : null}
                  </div>
                );
              })}
            </div>
          );
        })}
        {!layers.length && <div className="la-empty">{words.length ? `no track, layer or param matches “${q}”` : 'No param of this timeline can take a curve — tick “show … that can’t take a curve” to see why.'}</div>}
      </div>
    </div>
  );
}
