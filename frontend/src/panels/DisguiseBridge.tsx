/**
 * DISGUISE BRIDGE [0.50.0]: StruKture's lanes into disguise Designer — CONNECT to Designer's web API, pick the song's
 * track, LINK lanes to layer fields (a VALUE onto a range, or a CHOICE between an enum's options or resources), play
 * them LIVE over OSC expressions, let Designer's transport FOLLOW, BAKE them as Designer's own keys on a copy of the
 * track, and install the StruKture Link plugin. The rules are in engine/disguiseBridge.ts, the actions in
 * engine/disguiseStore.ts.
 */
import { useMemo, useState } from 'react';
import { useKeyframes } from '@/engine/keyframes';
import { E } from '@/engine/state';
import { versionLabel } from '@/engine/disguiseApi';
import { COPY_SUFFIX, defaultChoices, isBindableField, isChoiceField, isCopyTrack, songBpmOf, suggestFields, tempoNote, type D3Field, type D3Layer, type ResolvedBinding } from '@/engine/disguiseBridge';
import { fmtRangeNumber, notchNorm } from '@/engine/notchBridge';
import {
  bakeDisguise, bakeIsStale, connectDisguise, createDisguiseLanes, disconnectDisguise, disguiseBindings, disguiseLine, disguiseRecord, disguiseSong, installDisguisePlugin,
  linkLane, openDisguisePlugin, refreshDisguise, setBindingChoices, setBindingRange, setDisguiseFilter, setDisguiseFollow, setDisguisePicking, setDisguiseSettings, setSongTrack, setStartBeat,
  songTrackPath, startDisguiseLive, stopDisguiseLive, unlinkLane, useDisguise, type DisguiseFollow,
} from '@/engine/disguiseStore';
import { invoke, isNative } from '@/bridge/juce';
import './disguiseBridge.css';

const revealPath = (path: string) => { if (path && isNative()) void invoke('revealPath', [path]).catch(() => undefined); };
const run = (p: Promise<unknown>) => { void p.catch((e) => useDisguise.setState({ error: (e as Error).message })); };

export function DisguiseBridgeCaption() {
  const connected = useDisguise((s) => s.connected);
  const live = useDisguise((s) => (s.live ? ' · LIVE' : s.liveWaiting ? ' · LIVE waits' : ''));
  const busy = useDisguise((s) => s.busy);
  const p = useDisguise((s) => s.progress);
  if (busy === 'bake') return <span className="pcap small">BAKE {p?.pct ?? 0} %{live}</span>;
  return <span className="pcap small">{connected ? `Designer connected${live}` : 'lanes → disguise Designer · live · follow · bake'}</span>;
}

function StatusStrip() {
  const s = useDisguise();
  useKeyframes((k) => k.rev);
  const l = disguiseLine(s);
  const song = disguiseSong();
  return (
    <div className="dg-strip">
      <span className={`dg-dot dg-${l.tone}`} />
      <span className="dg-strip-text" data-help-title="Designer" data-help="What StruKture last heard from Designer: its version and licence, the open project, and its transport (the track it is on, playing or stopped, and where). Not connected: CONNECT below, with Designer open on this or another computer.">{l.text}</span>
      <span className="dg-strip-song" data-help-title="The song" data-help="The active song: its lanes, its tempo map and its length are what LINK, LIVE, FOLLOW and BAKE use. Switch songs in the set list.">{song ? `♪ ${song.name}` : 'no song open'}</span>
    </div>
  );
}

function ConnectSection() {
  const s = useDisguise();
  const [host, setHost] = useState(s.host);
  const [port, setPort] = useState(String(s.port));
  return (
    <div className="dg-sec">
      <div className="dg-row">
        <span className="dg-h">DESIGNER</span>
        <input className="dg-input" value={host} onChange={(e) => setHost(e.target.value)} onBlur={() => setDisguiseSettings({ host })} data-help-title="HOST" data-help="The computer Designer runs on: 127.0.0.1 for this one, else its address on the show network. StruKture talks to Designer's web API there." />
        <input className="dg-num" value={port} onChange={(e) => setPort(e.target.value)} onBlur={() => { const n = Math.round(Number(port)); if (n > 0 && n < 65536) setDisguiseSettings({ port: n }); else setPort(String(s.port)); }} data-help-title="PORT" data-help="Designer's web API port — 80 unless your Designer was set up otherwise." />
        {!s.connected
          ? <button className="dg-btn pink" disabled={s.busy === 'connect'} onClick={() => { setDisguiseSettings({ host, port: Math.round(Number(port)) || 80 }); run(connectDisguise()); }} data-help-title="CONNECT" data-help="Talk to Designer: read its project and tracks, and register StruKture's helper in it (a small Python module Designer keeps until it is restarted). From then StruKture checks in every 2 seconds (twice a second while StruKture Link is open in Designer), and connects again by itself the next time StruKture starts.">CONNECT</button>
          : <>
            <button className="dg-btn" disabled={!!s.busy} onClick={() => run(refreshDisguise())} data-help-title="REFRESH" data-help="Read Designer's tracks again, and the song's track with its layers and fields — after you added a layer or a field in Designer.">REFRESH</button>
            <button className="dg-btn" onClick={disconnectDisguise} data-help-title="DISCONNECT" data-help="Stop talking to Designer (it keeps what was baked). StruKture no longer connects at start until you CONNECT again.">DISCONNECT</button>
          </>}
        {s.connected && <span className="dg-dim">{versionLabel(s.status)} · project {s.hello?.project ?? '?'} · {s.hello?.tracks.length ?? 0} tracks</span>}
      </div>
    </div>
  );
}

function TrackSection() {
  const s = useDisguise();
  useKeyframes((k) => k.rev);
  const song = disguiseSong();
  const rec = disguiseRecord();
  const where = songTrackPath(s);
  const tracks = (s.hello?.tracks ?? []).filter((t) => !isCopyTrack(t));
  const [start, setStart] = useState('');
  if (!s.connected) return null;
  return (
    <div className="dg-sec">
      <div className="dg-row">
        <span className="dg-h">TRACK</span>
        <select className="dg-select" value={rec?.track?.path ?? ''} disabled={!song} onChange={(e) => run(setSongTrack(e.target.value || null))} data-help-title="TRACK" data-help="The Designer track this song plays on. By default the one named like the song; pick another here. BAKE copies this track and keys the copy; LIVE drives this track's fields.">
          <option value="">{where && !rec?.track ? `matched by name: ${where.name}` : 'match by name'}</option>
          {tracks.map((t) => <option key={t.path} value={t.path}>{t.name}</option>)}
        </select>
        <label className="dg-opt" data-help-title="START AT" data-help="The beat of the Designer track the song’s 0 s sits on (0 = the track’s start). Keys and FOLLOW are placed from here, in the track’s own BPM.">START AT
          <input className="dg-num" type="number" min={0} step={1} disabled={!song} value={start !== '' ? start : String(rec?.startBeat ?? 0)} onChange={(e) => setStart(e.target.value)} onBlur={() => { if (start !== '') { setStartBeat(Number(start) || 0); setStart(''); } }} data-help-title="START AT" data-help="The beat of the Designer track the song’s 0 s sits on (0 = the track’s start)." /> beat</label>
        {s.track && <span className="dg-dim" data-help-title="THE TRACK'S BPM" data-help="Designer's own tempo for this track. StruKture places keys and FOLLOW by time — the song's seconds turned into this track's beats — so they play on time at any BPM. Only Designer's beat grid and bars follow this number: give the track the song's BPM in Designer for them to match the music, then BAKE again.">{s.track.bpm} BPM · {fmtRangeNumber(s.track.lengthSec)} s · {s.track.layerList.length} layers</span>}
        {s.track && !s.track.steadyBpm && <span className="dg-warn">its tempo changes — BAKE needs one BPM</span>}
        {s.track && song && tempoNote(s.track.bpm, songBpmOf(song.beatDur)) && <span className="dg-note">{tempoNote(s.track.bpm, songBpmOf(song.beatDur))}</span>}
        {!where && song && <span className="dg-warn">no track named like {song.name} — pick one</span>}
      </div>
    </div>
  );
}

function FieldPicker({ laneId, laneName }: { laneId: string; laneName: string }) {
  const track = useDisguise((s) => s.track);
  const filter = useDisguise((s) => s.filter);
  const q = notchNorm(filter);
  const sugg = useMemo(() => (track ? new Set(suggestFields(laneName, track).filter((x) => x.score >= 2).map((x) => `${x.layer.name}|${x.field.name}`)) : new Set<string>()), [track, laneName]);
  if (!track) return <div className="dg-picker"><span className="dg-dim">REFRESH to read the track’s layers.</span></div>;
  const layers = track.layerList.map((l) => ({ l, fields: l.fields.filter((f) => isBindableField(f) && (!q || notchNorm(l.name).includes(q) || notchNorm(f.name).includes(q) || notchNorm(f.label).includes(q))) })).filter((x) => x.fields.length);
  return (
    <div className="dg-picker">
      <div className="dg-row">
        <input className="dg-input" style={{ flex: '1 1 160px' }} autoFocus placeholder="search layers and fields" value={filter} onChange={(e) => setDisguiseFilter(e.target.value)} data-help-title="Search" data-help="Letters a layer's or a field's name contains." />
        <button className="dg-btn small" onClick={() => setDisguisePicking(null)} data-help-title="CLOSE" data-help="Close the list without linking.">CLOSE</button>
      </div>
      <div className="dg-pick-list">
        {layers.map(({ l, fields }) => (
          <div key={l.uid || l.name}>
            <div className="dg-pick-layer">{l.name} · {l.module}</div>
            {fields.map((f) => (
              <div key={f.name} className={`dg-pick${sugg.has(`${l.name}|${f.name}`) ? ' suggested' : ''}`} onClick={() => { try { linkLane(laneId, l.name, f.name); } catch (e) { useDisguise.setState({ error: (e as Error).message }); } }}
                data-help-title={`${l.name} › ${f.label}`} data-help={`LINK the lane to this field: ${isChoiceField(f) ? `a CHOICE between its ${(f.options ?? []).length} ${f.kind === 'enum' ? 'options' : `${f.resourceType ?? 'resource'}s`}` : `a VALUE on ${f.range ? `its range ${f.range.min}..${f.range.max}` : '0..1 (Designer gives no range for it)'}`}${f.expression ? ` — it has an expression now (${f.expression})` : ''}.`}>
                <span className="dg-pick-name">{f.label}{f.label !== f.name ? ` (${f.name})` : ''}</span>
                <span className="dg-chip">{f.kind === 'float' ? 'VALUE' : 'CHOICE'}</span>
                <span className="dg-dim">{f.kind === 'float' ? (f.range ? `${f.range.min}..${f.range.max}` : '0..1?') : `${(f.options ?? []).length} options`}</span>
                {f.expression && <span className="dg-chip warn">EXPR</span>}
              </div>
            ))}
          </div>
        ))}
        {!layers.length && <span className="dg-dim">No field matches.</span>}
      </div>
    </div>
  );
}

function ChoiceEditor({ row }: { row: ResolvedBinding }) {
  if (!row.field) return null;
  const all = defaultChoices(row.field);
  const on = new Set((row.binding.choices ?? []).map((c) => String(c.value)));
  const toggle = (v: string) => {
    const next = all.filter((c) => (String(c.value) === v ? !on.has(v) : on.has(String(c.value))));
    setBindingChoices(row.lane.id, next);
  };
  return (
    <div className="dg-choices">
      {all.slice(0, 64).map((c) => (
        <label key={String(c.value)} className="dg-opt" data-help-title={c.label} data-help="Tick the options the lane picks between: its 0…1 is cut into as many equal bands as are ticked, in this order.">
          <input type="checkbox" checked={on.has(String(c.value))} onChange={() => toggle(String(c.value))} data-help-title={c.label} data-help="Include this option in the lane's choice." /> {c.label}
        </label>
      ))}
    </div>
  );
}

function BindingRow({ row, open }: { row: ResolvedBinding; open: boolean }) {
  const [lo, setLo] = useState<string | null>(null);
  const [hi, setHi] = useState<string | null>(null);
  const [edit, setEdit] = useState(false);
  const b = row.binding;
  return (
    <>
      <div className={`dg-bind${row.problem ? ' bad' : ' bound'}`}>
        <span className="dg-lane" title={row.lane.name}>{row.lane.name || row.lane.id}</span>
        <span className="dg-arrow">→</span>
        <span className="dg-target" title={`${b.layer} › ${b.field}`}>{b.layer} › {row.field?.label ?? b.field}</span>
        <span className="dg-chip" data-help-title={row.from === 'name' ? 'BY NAME' : 'LINKED'} data-help={row.from === 'name' ? 'The lane binds by its name (“Layer › field [lo..hi]”). Change its range here and it is saved as a LINK.' : 'Saved by LINK — it wins over the lane’s name.'}>{row.from === 'name' ? 'NAME' : 'LINK'}</span>
        {b.kind === 'value'
          ? <span className="dg-range">
            <input className="dg-num dg-rng" value={lo ?? fmtRangeNumber(b.lo)} onChange={(e) => setLo(e.target.value)} onBlur={() => { if (lo !== null) { setBindingRange(row.lane.id, Number(lo), b.hi); setLo(null); } }} data-help-title="LO" data-help="The field's value when the lane is at 0." />
            ..
            <input className="dg-num dg-rng" value={hi ?? fmtRangeNumber(b.hi)} onChange={(e) => setHi(e.target.value)} onBlur={() => { if (hi !== null) { setBindingRange(row.lane.id, b.lo, Number(hi)); setHi(null); } }} data-help-title="HI" data-help="The field's value when the lane is at 1 (below LO runs the field backwards)." />
          </span>
          : <button className="dg-btn small" onClick={() => setEdit(!edit)} data-help-title="CHOICE" data-help="The options this lane picks between — 0…1 cut into equal bands, one per option. Click to pick which.">{(b.choices ?? []).length} OPTIONS</button>}
        {row.problem && <span className="dg-warn" title={row.problem}>{row.problem}</span>}
        <button className="dg-btn small" onClick={() => setDisguisePicking(open ? null : row.lane.id)} data-help-title="LINK…" data-help="Bind this lane to another field of the track.">LINK…</button>
        {row.from === 'saved' && <button className="dg-btn small" onClick={() => unlinkLane(row.lane.id)} data-help-title="UNLINK" data-help="Forget this link (a lane named “Layer › field” then binds by its name again).">✕</button>}
      </div>
      {edit && b.kind === 'choice' && <ChoiceEditor row={row} />}
      {open && <FieldPicker laneId={row.lane.id} laneName={row.lane.name} />}
    </>
  );
}

function BindingsSection() {
  const s = useDisguise();
  useKeyframes((k) => k.rev);
  const r = disguiseBindings(s);
  const bound = new Set(r.rows.map((x) => x.lane.id));
  const free = E.kfTracks.filter((t) => !bound.has(t.id));
  const [creating, setCreating] = useState(false);
  if (!s.connected) return null;
  return (
    <div className="dg-sec">
      <div className="dg-row">
        <span className="dg-h">BINDINGS</span>
        <span className="dg-dim">{r.rows.length} lane{r.rows.length === 1 ? '' : 's'} drive{r.rows.length === 1 ? 's' : ''} {s.track?.name ?? 'the track'}</span>
        <button className="dg-btn small" disabled={!s.track} onClick={() => setCreating(!creating)} data-help-title="CREATE LANES" data-help="Make a KEYFRAMES lane for a field: named “Layer › field [lo..hi]” so it binds by its name, one key at the field’s value. One undo step.">CREATE LANES…</button>
      </div>
      {creating && s.track && <CreateLanes layers={s.track.layerList} onDone={() => setCreating(false)} />}
      <div className="dg-binds">
        {r.rows.map((row) => <BindingRow key={row.lane.id} row={row} open={s.picking === row.lane.id} />)}
        {free.map((t) => (
          <div key={t.id}>
            <div className="dg-bind">
              <span className="dg-lane" title={t.name}>{t.name || t.id}</span>
              <span className="dg-dim">not linked</span>
              <button className="dg-btn small" disabled={!s.track} onClick={() => setDisguisePicking(s.picking === t.id ? null : t.id)} data-help-title="LINK…" data-help="Bind this lane to a field of the song's Designer track: a number field takes a VALUE, an enum or a resource field a CHOICE.">LINK…</button>
            </div>
            {s.picking === t.id && <FieldPicker laneId={t.id} laneName={t.name} />}
          </div>
        ))}
        {!E.kfTracks.length && <span className="dg-dim">The song has no KEYFRAMES lanes yet — CREATE LANES, or add lanes in KEYFRAMES.</span>}
      </div>
    </div>
  );
}

function CreateLanes({ layers, onDone }: { layers: D3Layer[]; onDone: () => void }) {
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const list: { layer: D3Layer; field: D3Field }[] = layers.flatMap((l) => l.fields.filter(isBindableField).map((f) => ({ layer: l, field: f })));
  const chosen = list.filter((x) => picked[`${x.layer.name}|${x.field.name}`]);
  return (
    <div className="dg-picker">
      <div className="dg-pick-list">
        {layers.map((l) => (
          <div key={l.uid || l.name}>
            <div className="dg-pick-layer">{l.name}</div>
            {l.fields.filter(isBindableField).map((f) => (
              <label key={f.name} className="dg-pick" data-help-title={`${l.name} › ${f.label}`} data-help="Tick to make a lane for this field.">
                <input type="checkbox" checked={!!picked[`${l.name}|${f.name}`]} onChange={(e) => setPicked({ ...picked, [`${l.name}|${f.name}`]: e.target.checked })} data-help-title={f.label} data-help="Make a lane for this field." />
                <span className="dg-pick-name">{f.label}</span><span className="dg-chip">{f.kind === 'float' ? 'VALUE' : 'CHOICE'}</span>
              </label>
            ))}
          </div>
        ))}
      </div>
      <div className="dg-row">
        <button className="dg-btn pink" disabled={!chosen.length} onClick={() => { try { createDisguiseLanes(chosen); onDone(); } catch (e) { useDisguise.setState({ error: (e as Error).message }); } }} data-help-title="CREATE" data-help="Make the ticked lanes in the active song (one undo step).">CREATE {chosen.length || ''}</button>
        <button className="dg-btn small" onClick={onDone} data-help-title="CANCEL" data-help="Close without making lanes.">CANCEL</button>
      </div>
    </div>
  );
}

function LiveFollowSection() {
  const s = useDisguise();
  const [osc, setOsc] = useState<string | null>(null);
  if (!s.connected) return null;
  const follow = (m: DisguiseFollow) => setDisguiseFollow(m);
  return (
    <div className="dg-sec">
      <div className="dg-row">
        <span className="dg-h">LIVE</span>
        <button className={`dg-btn${s.live || s.liveWaiting ? ' on' : ''}`} disabled={s.busy === 'live'} onClick={() => run(s.live || s.liveWaiting ? stopDisguiseLive() : startDisguiseLive())} data-help-title="LIVE" data-help="Each linked number field follows its lane while StruKture plays: the field gets the expression “lo + span * osc:strukture.<lane>” (Designer’s name for the OSC address /strukture/<lane>), and a route per lane sends the lane to Designer's OSC device (set up on the port beside this, added and started when missing). Designer plays a layer only between its start and end, so stretch the layer over the whole song. OFF puts the old expressions back. A CHOICE is baked, not live. LIVE goes with the song in view: on one that cannot run it (a FILLER, no Designer track, no number field linked) the old expressions go back and it reads LIVE WAITS until a song that can — press it to switch LIVE off.">{s.live ? 'LIVE ON' : s.liveWaiting ? 'LIVE WAITS' : 'LIVE OFF'}</button>
        <label className="dg-opt" data-help-title="OSC PORT" data-help="The port Designer's OSC device receives on. LIVE sends there, through the ROUTING destination “Disguise Bridge”.">OSC PORT
          <input className="dg-num" value={osc ?? String(s.oscPort)} onChange={(e) => setOsc(e.target.value)} onBlur={() => { const n = Math.round(Number(osc)); if (osc !== null && n > 0 && n < 65536) setDisguiseSettings({ oscPort: n }); setOsc(null); }} data-help-title="OSC PORT" data-help="Designer's OSC device receive port (7401 in a new project)." /></label>
        {s.liveWaiting ? <span className="dg-dim">waits for a song that can run it — {s.liveWaiting}</span> : s.osc && <span className={s.osc.receiving ? 'dg-ok-text' : 'dg-dim'}>{s.osc.name ?? 'OSC device'} · {s.osc.receiving ? 'receiving' : 'not receiving yet'}</span>}
      </div>
      <div className="dg-row">
        <span className="dg-h">FOLLOW</span>
        <span className="dg-seg">
          <button className={`dg-btn${s.follow === 'off' ? ' on' : ''}`} onClick={() => follow('off')} data-help-title="FOLLOW OFF" data-help="Designer's transport is its own.">OFF</button>
          <button className={`dg-btn${s.follow === 'api' ? ' on' : ''}`} onClick={() => follow('api')} data-help-title="FOLLOW API" data-help="Designer's transport follows StruKture's through its web API: the song's track (its baked copy when there is one and PLAY THE COPY is on), play, stop, seek, from START AT. Good for rehearsal; at a show let Designer chase timecode.">API</button>
          <button className={`dg-btn${s.follow === 'timecode' ? ' on' : ''}`} onClick={() => follow('timecode')} data-help-title="FOLLOW TIMECODE" data-help="The bridge leaves the transport alone: Designer chases StruKture's TIMECODE OUT (LTC or MTC — set its transport to chase that timecode).">TIMECODE</button>
        </span>
        <label className="dg-opt" data-help-title="PLAY THE COPY" data-help="FOLLOW API puts Designer on the song's baked copy (“<track> - StruKture”) when there is one, else on the song's own track.">
          <input type="checkbox" checked={s.followCopy} onChange={(e) => setDisguiseSettings({ followCopy: e.target.checked })} data-help-title="PLAY THE COPY" data-help="Follow the baked copy when there is one." /> PLAY THE COPY</label>
      </div>
    </div>
  );
}

function BakeSection() {
  const s = useDisguise();
  useKeyframes((k) => k.rev);
  const rec = disguiseRecord();
  const where = songTrackPath(s);
  const stale = bakeIsStale(s);
  const rows = disguiseBindings(s).rows.filter((x) => !x.problem);
  if (!s.connected) return null;
  const rep = s.lastBake;
  return (
    <div className="dg-sec">
      <div className="dg-row">
        <span className="dg-h">BAKE</span>
        <button className="dg-btn pink" disabled={!!s.busy || !where || !rows.length} onClick={() => run(bakeDisguise())}
          data-help-title="BAKE" data-help="The linked lanes as Designer's own keys on a copy of the song's track — “<track> - StruKture”, replaced on every BAKE; the track itself is never written. Every lane is checked against what StruKture plays first (within 0.01 % of the field's range; steps land on their exact time; smooth stretches become Designer cubic keys where Designer's own curve matches), and every field is read back through Designer after. A dense lane takes a few seconds: the keys go in parts that fit Designer's one-second limit. A Designer still on the last bake's copy is moved onto the new one. Designer saves the project itself."
          data-help-disabled={s.busy ? 'The bridge is busy — wait for it.' : !where ? 'Pick the song’s Designer track first.' : 'LINK a lane to a field first.'}>BAKE INTO {where ? `${where.name}${COPY_SUFFIX}` : 'A COPY'}</button>
        {rec?.bake && <span className={stale ? 'dg-warn' : 'dg-dim'}>{stale ? 'the lanes changed since the last bake — BAKE again' : `baked ${new Date(rec.bake.at).toLocaleString()} · ${rec.bake.keys} keys in ${rec.bake.fields} field${rec.bake.fields === 1 ? '' : 's'}`}</span>}
      </div>
      {s.busy === 'bake' && s.progress && (
        <div className="dg-busy">
          <div className="dg-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={s.progress.pct}><div style={{ width: `${s.progress.pct}%` }} /></div>
          <span className="dg-pct">{s.progress.pct} %</span>
          <span className="dg-dim">{s.progress.text}</span>
        </div>
      )}
      {rep && s.busy !== 'bake' && (
        <div className={`dg-report${rep.ok ? '' : ' bad'}`}>
          {rep.lines.map((l, i) => <span key={i} className={i ? 'dg-report-line' : ''}>{l}</span>)}
        </div>
      )}
    </div>
  );
}

function PluginSection() {
  const s = useDisguise();
  return (
    <div className="dg-sec">
      <div className="dg-row">
        <span className="dg-h">PLUGIN</span>
        <button className="dg-btn" disabled={s.busy === 'plugin'} onClick={() => run(installDisguisePlugin())} data-help-title="INSTALL STRUKTURE LINK" data-help="Put the StruKture Link plugin into Designer's d3 Projects › common › plugins — every project then shows it in Designer's plugin launcher, and no project file is changed. In Designer it shows the song and its bindings, and its LIVE, FOLLOW and BAKE buttons ask StruKture to act (StruKture must be connected).">INSTALL STRUKTURE LINK</button>
        <button className="dg-btn" disabled={!s.connected || s.busy === 'plugin'} onClick={() => run(openDisguisePlugin())} data-help-title="OPEN IN DESIGNER" data-help="Open StruKture Link in a window of Designer's own, now — installed (or brought up to date) first when Designer runs on this computer. Designer's plugin launcher lists a newly installed plugin only after the project is opened again; this button does not wait for that. Needs CONNECT.">OPEN IN DESIGNER</button>
        <label className="dg-opt" data-help-title="INSTALL ON CONNECT" data-help="With Designer on this computer, CONNECT puts StruKture Link into Designer's plugins when it is missing and brings it up to date after a StruKture update — only a file that changed is written, and the LOG says so. Untick it to keep the plugins folder as you left it. A Designer on another computer is not touched: INSTALL STRUKTURE LINK writes the folder here to copy over.">
          <input type="checkbox" checked={s.autoPlugin} onChange={(e) => setDisguiseSettings({ autoPlugin: e.target.checked })} data-help-title="INSTALL ON CONNECT" data-help="CONNECT installs or updates StruKture Link in a Designer on this computer." /> INSTALL ON CONNECT</label>
        {s.pluginPath && <button className="dg-btn small" onClick={() => revealPath(s.pluginPath)} data-help-title="SHOW FOLDER" data-help="Show the plugin's folder in Explorer.">SHOW FOLDER</button>}
        <span className="dg-dim">{s.pluginPath ? `installed in ${s.pluginPath}` : 'a StruKture window inside Designer'}</span>
        {s.pluginActionAt > 0 && <span className="dg-note">last asked {new Date(s.pluginActionAt).toLocaleTimeString()}</span>}
      </div>
    </div>
  );
}

export function DisguiseBridgePanel() {
  const error = useDisguise((s) => s.error);
  const busy = useDisguise((s) => s.busy);
  return (
    <div className="dg-body">
      <StatusStrip />
      <ConnectSection />
      <TrackSection />
      <BindingsSection />
      <LiveFollowSection />
      <BakeSection />
      <PluginSection />
      {error && busy !== 'bake' && <div className="dg-error">{error}</div>}
      <div className="dg-help">1 CONNECT with Designer open · 2 the song's TRACK (matched by name) · 3 LINK lanes to fields, or CREATE LANES · 4 LIVE and FOLLOW to rehearse · 5 BAKE into “&lt;track&gt; - StruKture” and save in Designer. The song's own track is never written by BAKE.</div>
    </div>
  );
}
