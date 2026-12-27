/**
 * STAGE DESIGN: EZY Stage Design's lights programmed from KEYFRAMES. LANES makes a lane for what each fixture group does
 * (colour, level, look, speed …) and for any other parameter of its fixtures, and keys its looks and named values; LIVE says what the app on this computer is doing; BAKE plays the
 * finished DMX of the songs from here, without it. The rules are in engine/stageDesignLanes.ts and
 * engine/stageDesignBake.ts, the reading in engine/stageDesignStore.ts.
 */
import { Fragment, useEffect, useMemo, useState } from 'react';
import { useApp } from '@/store/app';
import { setStageDesignPlay, usePrefs } from '@/persist/prefs';
import { useSettings } from '@/settings/settings';
import { ARTNET_MAX_UNIVERSES, artnetUniverseCount } from '@/engine/artnet';
import { now } from '@/engine/clock';
import { E } from '@/engine/state';
import { useKeyframes } from '@/engine/keyframes';
import { bakeOfSong } from '@/engine/stageDesignBake';
import { createParameterLane, createStageLanes, keyStageLook, keyStageParameter, stageGroupOf, stageLaneOf, stageLanes, stageParameterLanes, STAGE_LANES, type StageLane } from '@/engine/stageDesignLanes';
import { songsWithoutBake, useStageDesign, watchStageDesign, type StageGroup, type StageParameter } from '@/engine/stageDesignStore';
import './stageDesign.css';

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const minutes = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
/** 1, 2, 3, 7 → "U1–U3, U7" */
export function universeText(universes: readonly number[]): string {
  const runs: [number, number][] = [];
  for (const u of universes) { const last = runs[runs.length - 1]; if (last && u === last[1] + 1) last[1] = u; else runs.push([u, u]); }
  return runs.map(([a, b]) => (a === b ? `U${a}` : `U${a}–U${b}`)).join(', ');
}
function madeAt(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function StageDesignCaption() {
  const open = useStageDesign((s) => s.link === 'open');
  const play = usePrefs((s) => s.stageDesignPlay);
  return <span className="pcap small">{play ? 'PLAY BAKE on' : 'lanes → fixture groups · live · bake'}{open ? ' · Stage Design is open' : ''}</span>;
}

export function StageDesignPanel() {
  useEffect(() => watchStageDesign(), []);
  return <div className="sd-body"><Live /><Lanes /><Bake /></div>;
}

function Live() {
  const { link, info } = useStageDesign();
  const song = useApp((s) => s.songs[s.activeSong]);
  const other = !!info?.linked && !!song && info.song !== null && info.song !== song.id;
  const tone = link !== 'open' ? 'off' : info?.linked && !other ? 'ok' : 'wait';
  const says = link === 'unknown' ? 'Looking for EZY Stage Design…'
    : !info ? 'EZY Stage Design is not open here, or was never linked: open its Show tab and press StruKture.'
      : [info.project ?? 'no project open', info.linked ? 'follows this playhead' : 'not linked — press StruKture in its Show tab', info.sending ? 'sends DMX' : 'sends no DMX'].join(' · ');
  return (
    <div className="sd-strip">
      <span className={`sd-dot sd-${tone}`} />
      <span className="sd-strip-text" data-help-title="LIVE" data-help="What EZY Stage Design on this computer is doing. Linked, it follows this playhead: it plays its song, and the lanes below, on its own lights, and sends their DMX itself once Send is pressed there. StruKture sends nothing for it.">{says}</span>
      {other && <span className="sd-warn">another song is open there</span>}
      <span className="sd-strip-song" data-help-title="The song" data-help="The active song: the lanes below are its lanes, and the bake is of it. Switch songs in the set list.">{song ? `♪ ${song.name}` : 'no song open'}</span>
    </div>
  );
}

/** The groups Stage Design has open; without it, those the song's lanes already name. */
function useGroups(): StageGroup[] {
  const info = useStageDesign((s) => s.info);
  const rev = useKeyframes((k) => k.rev);
  const song = useApp((s) => s.songs[s.activeSong]?.id);
  return useMemo(() => {
    if (info?.groups.length) return info.groups;
    const names = new Map<string, string>();
    for (const t of E.kfTracks) { const said = stageLaneOf(t.name); if (said && !names.has(stageGroupOf(said.group))) names.set(stageGroupOf(said.group), stageGroupOf(t.name.slice(0, Math.max(t.name.lastIndexOf('›'), t.name.lastIndexOf('>'))).trim())); }
    return [...names.values()].map((name) => ({ name, fixtures: 0, looks: [], parameters: [] }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [info, rev, song]);
}

function Lanes() {
  const groups = useGroups();
  const song = useApp((s) => s.songs[s.activeSong]);
  useKeyframes((k) => k.rev);
  const [error, setError] = useState('');
  const [wide, setWide] = useState<ReadonlySet<string>>(new Set());
  const run = (act: () => void) => { try { act(); setError(''); } catch (e) { setError((e as Error).message); } };
  const fold = (name: string) => setWide((was) => { const s = new Set(was); if (!s.delete(name)) s.add(name); return s; });
  const make = (names: string[], what: StageLane) => run(() => { createStageLanes(names, [what]); });
  return (
    <div className="sd-sec">
      <div className="sd-row"><span className="sd-h">LANES</span><span className="sd-dim">a lane a group, in KEYFRAMES › STAGE DESIGN · an empty lane changes nothing</span></div>
      {!groups.length && <span className="sd-dim">No fixture groups yet: make them in EZY Stage Design’s Control tab, and they are listed here.</span>}
      {groups.length > 0 && (
        <div className="sd-table" role="table">
          <div className="sd-line sd-head">
            <span className="sd-group">every group</span>
            {STAGE_LANES.map(({ what, help }) => <button key={what} className="sd-chip" disabled={!song} onClick={() => make(groups.map((g) => g.name), what)} data-help-title={`${what.toUpperCase()} for every group`} data-help={`Make the lane for every group that has none. ${help}`}>{what.toUpperCase()}</button>)}
          </div>
          {groups.map((g) => (
            <Fragment key={g.name}><div className="sd-line">
              <span className="sd-group" title={g.name}>{g.name}{g.fixtures > 0 && <span className="sd-dim"> · {g.fixtures}</span>}</span>
              {STAGE_LANES.map(({ what, help }) => {
                const lanes = stageLanes(g.name, what), keyed = lanes.some((t) => t.keys.length);
                return <button key={what} className={`sd-chip${lanes.length ? ' there' : ''}${keyed ? ' keyed' : ''}`} disabled={!song || lanes.length > 0} onClick={() => make([g.name], what)}
                  data-help-title={`${g.name} › ${what}`} data-help={`${lanes.length ? (keyed ? 'This lane is in KEYFRAMES and has keys.' : 'This lane is in KEYFRAMES; it says nothing until its first key.') : 'Make this lane, empty.'} ${help}`}>{lanes.length ? (keyed ? '◆' : '◇') : '+'}</button>;
              })}
              {g.looks.length > 0 && (
                <span className="sd-looks">
                  <button className="sd-look" disabled={!song} onClick={() => run(() => keyStageLook(g.name, 0, now(), useApp.getState().kfSnap))} data-help-title="No look" data-help="Key “no look” at the playhead: from there the group does what its song in Stage Design has it do.">0 none</button>
                  {g.looks.map((l) => <button key={l.number} className="sd-look" disabled={!song} onClick={() => run(() => keyStageLook(g.name, l.number, now(), useApp.getState().kfSnap))} data-help-title={`Look ${l.number}: ${l.name}`} data-help="Key this look at the playhead, stepped, on the group’s Look lane (made when it has none). A key already there takes this look. One undo step.">{l.number} {l.name}</button>)}
                </span>
              )}
              {g.parameters.length > 0 && (
                <span className="sd-looks">
                  <button className="sd-look" aria-expanded={wide.has(g.name)} onClick={() => fold(g.name)} data-help-title={`${g.name}: parameters`} data-help="Everything else these fixtures can do: pan, tilt, gobo, prism, focus, strobe and so on, each with a lane of its own. To get lanes with the values a song in EZY Stage Design has now, press Send parameters… there, in the song’s settings.">{wide.has(g.name) ? '▾' : '▸'} PARAMETERS</button>
                </span>
              )}
            </div>
            {wide.has(g.name) && <Parameters group={g} song={!!song} run={run} />}</Fragment>
          ))}
        </div>
      )}
      {error && <div className="sd-error" role="alert">{error}</div>}
    </div>
  );
}

const spanText = ([low, high, unit]: [number, number, string]) => { const n = (v: number) => `${Math.round(v * 100) / 100}${unit && !/^[°%]/.test(unit) ? ' ' : ''}${unit}`; return `0 is ${n(low)}, 1 is ${n(high)}`; };

/** The parameters of a group by kind; the one pressed last shows the values it has names for. */
function Parameters({ group, song, run }: { group: StageGroup; song: boolean; run: (act: () => void) => void }) {
  const [picked, setPicked] = useState('');
  const kinds = useMemo(() => {
    const own = STAGE_LANES.map((l) => l.what.toLowerCase()), found = new Map<string, StageParameter[]>();
    for (const p of group.parameters) if (!own.includes(p.name.toLowerCase())) found.set(p.group, [...(found.get(p.group) ?? []), p]);
    return [...found];
  }, [group.parameters]);
  const one = group.parameters.find((p) => p.name === picked);
  return (
    <div className="sd-params">
      {kinds.map(([kind, list]) => (
        <div key={kind} className="sd-row">
          <span className="sd-h">{kind.toUpperCase()}</span>
          {list.map((p) => {
            const lanes = stageParameterLanes(group.name, p.name), keyed = lanes.some((t) => t.keys.length);
            const says = !lanes.length ? 'Make this lane, empty.' : `${lanes.length > 1 ? `${lanes.length} lanes in KEYFRAMES, for single fixtures` : 'This lane is in KEYFRAMES'}${keyed ? '.' : '; it says nothing until its first key.'}`;
            return <button key={p.name} className={`sd-chip sd-param${lanes.length ? ' there' : ''}${keyed ? ' keyed' : ''}${picked === p.name ? ' picked' : ''}`} disabled={!song} aria-pressed={picked === p.name} onClick={() => { setPicked(p.name); run(() => { createParameterLane(group.name, p.name, p.marks.length > 0); }); }}
              data-help-title={`${group.name} › ${p.name}`} data-help={`${says} 0 to 1 is all the parameter can do.${p.span ? ` ${spanText(p.span)}.` : ''}${p.marks.length ? ' A press also shows the values that have a name.' : ''}`}>{p.name} {lanes.length ? (keyed ? '◆' : '◇') : '+'}</button>;
          })}
        </div>
      ))}
      {one && (one.marks.length > 0 || one.span) && (
        <div className="sd-row">
          <span className="sd-dim">{one.name}{one.span ? `: ${spanText(one.span)}` : ''}</span>
          {one.marks.map(([at, name]) => <button key={at} className="sd-look" disabled={!song} onClick={() => run(() => keyStageParameter(group.name, one.name, at, now(), useApp.getState().kfSnap))} data-help-title={`${one.name}: ${name}`} data-help="Key this value at the playhead, stepped, on the group’s lane, and on the lanes of its single fixtures when it has such. A key already there takes this value. One undo step.">{name}</button>)}
        </div>
      )}
    </div>
  );
}

function Bake() {
  const { bakes, info, problem, ready, scanned } = useStageDesign();
  const play = usePrefs((s) => s.stageDesignPlay);
  const count = useSettings((s) => artnetUniverseCount(s.set));
  const songs = useApp((s) => s.songs);
  const song = useApp((s) => s.songs[s.activeSong]);
  const bake = bakeOfSong(bakes, song)?.manifest;
  const missing = songsWithoutBake(songs, bakes);
  const most = Math.max(0, ...bakes.filter((b) => songs.some((s) => bakeOfSong([b], s))).flatMap((b) => b.manifest.universes));
  const held = bake && [bake.held.lasers > 0 && plural(bake.held.lasers, 'laser'), bake.held.effects > 0 && plural(bake.held.effects, 'flame, spark or CO₂ machine'), bake.held.motors > 0 && plural(bake.held.motors, 'truss motor')].filter(Boolean).join(', ');
  return (
    <div className="sd-sec">
      <div className="sd-row">
        <span className="sd-h">BAKE</span>
        {/* the switch is this computer's: a STANDBY sets its own, so that a takeover goes on with the lights (data-standby-ok) */}
        <button className={`sd-btn${play ? ' on' : ' pink'}`} data-standby-ok="" aria-pressed={play} onClick={() => setStageDesignPlay(!play)} data-help-title="PLAY BAKE" data-help="StruKture sends the DMX that was baked for the song that plays, with EZY Stage Design closed. It goes out with ROUTING’s DMX: to the host, port and universes of Settings › OSC & NETWORK › ART-NET DMX OUT, 40 frames a second at most, dark under BLACKOUT and PANIC, held on a STANDBY. Where a DMX route has the same channel, the higher level counts. The switch belongs to this computer and stays as it is.">PLAY BAKE</button>
        {bake && song && <span className="sd-text">{song.name}: baked {madeAt(bake.made)} · {minutes(bake.seconds)} · {universeText(bake.universes)}{play && ready.includes(song.id) ? ' · ready' : ''}</span>}
        {!bake && scanned && song && <span className="sd-dim">{song.name} is not baked. In EZY Stage Design: the song’s settings › Bake for StruKture…</span>}
      </div>
      {bake && <span className="sd-dim">It plays what the song and its lanes were when it was baked: bake again after a change.{held ? ` Kept at 0 in it: ${held}.` : ''}</span>}
      {play && problem && <div className="sd-error" role="alert">{problem}</div>}
      {play && info?.sending && <div className="sd-row"><span className="sd-warn">⚠ EZY Stage Design sends DMX as well: two senders on one universe make lights flicker. Stop one of them.</span></div>}
      {most > count && (
        <div className="sd-row">
          <span className="sd-warn">⚠ The bakes reach U{most}, and only {universeText(Array.from({ length: count }, (_, i) => i + 1))} go{count === 1 ? 'es' : ''} out.</span>
          {most <= ARTNET_MAX_UNIVERSES
            ? <button className="sd-btn" onClick={() => useSettings.getState().update('dmxUniverses', most)} data-help-title="Universes" data-help="Raise Settings › OSC & NETWORK › ART-NET DMX OUT › Universes to the highest one the bakes of this set list use.">SEND U1–U{most}</button>
            : <span className="sd-dim">StruKture sends {ARTNET_MAX_UNIVERSES} at most.</span>}
        </div>
      )}
      {play && scanned && missing.length > 0 && <span className="sd-warn">No bake for {plural(missing.length, 'song')} of the set list: {missing.slice(0, 6).map((s) => s.name).join(', ')}{missing.length > 6 ? ` and ${missing.length - 6} more` : ''}.</span>}
    </div>
  );
}
