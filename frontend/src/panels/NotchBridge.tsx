/**
 * NOTCH BRIDGE [0.34.0]: StruKture's lanes into a Notch project, with nothing to install and no command line —
 * choose the project and its composition, CREATE LANES for the properties to animate, drag the StruKture Link node
 * in once, PREPARE a working copy, TEST LIVE against the music, BAKE native keyframes into a copy and RENDER it with
 * the song's audio. The rules are in engine/notchBridge.ts, the actions in engine/notchStore.ts.
 */
import { useEffect, useMemo, useState } from 'react';
import { useKeyframes } from '@/engine/keyframes';
import { E } from '@/engine/state';
import { basename } from '@/persist/fs';
import { NOTCH_CODECS, fmtRangeNumber, notchNorm, suggestedRange, type NotchBinding, type NotchNode, type NotchProperty } from '@/engine/notchBridge';
import {
  answerConfirm, bakeNotch, bakedPath, cancelNotchJob, chooseComposition, createPickedLanes, currentComposition, currentNodes, inspectNotch, linkLine, notchAvailable, notchBindings, notchSong,
  pickKey, pickNotchProject, prepareNotch, progressLine, renderNotch, renderPath, revealNotchOutput, saveNotchAsset, setNotchFilter, setNotchSettings, setPickedRange, startNotchLive, stopNotchLive, togglePicked, useNotch, workPath,
  type NotchAction, type NotchReport,
} from '@/engine/notchStore';
import { checkNotchOsc, exportNotchOsc, isThisComputer, notchIsHere, notchOscLanesKey, previewNotchOsc, setNotchOscLanes, useNotchOsc } from '@/engine/notchOscStore';
import { useRouting } from '@/engine/routing';
import { useProject } from '@/engine/projectStore';
import { useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import { useTransport } from '@/engine/clock';
import { invoke, isNative } from '@/bridge/juce';
import './notchBridge.css';

const run = (p: Promise<unknown>) => { void p.catch((e) => useNotch.setState({ error: (e as Error).message })); };
const UNLINK_HELP = 'In the baked copy, also unlink modifiers that drive a baked property (they could override the keys). Off: they stay linked and BAKE reports them.';
const AUDIO_HELP = 'Add the song’s audio to the movie (a song that carries timecode on one side gives only its music side).';
const ALPHA_HELP = 'Render with an alpha channel, for the codecs that carry one (a movie without alpha ignores it).';
const LANES_HELP = 'KEYFRAMES lanes without an OSC route go to Notch too: the button gives each one that has keys, in every song of the set list, a route of its own in ROUTING, where you can switch it off or take it out. The number is how many there are now. Off: only the routes in ROUTING go, and the ones it made before stay there. The show keeps this switch.';
const fmtSec = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;

export function NotchBridgeCaption() {
  const live = useNotch((s) => s.live);
  const link = useNotch((s) => s.link);
  const busy = useNotch((s) => s.busy);
  const p = useNotch((s) => s.progress);
  const l = linkLine(link, live);
  // a job running shows in the header too, so a long RENDER can be watched with the panel scrolled or small
  if (busy) return <span className="pcap small">{busy.toUpperCase()} {progressLine(p, Date.now()).pct} %{live ? ' · LIVE' : ''}</span>;
  return <span className="pcap small">{live ? (l.tone === 'ok' ? 'LIVE · Notch connected' : l.tone === 'wait' ? 'LIVE · waiting for Notch' : 'LIVE · link down') : 'lanes → Notch · prepare · test live · bake · render'}</span>;
}

function StatusStrip() {
  const live = useNotch((s) => s.live);
  const link = useNotch((s) => s.link);
  useKeyframes((s) => s.rev);
  const l = linkLine(link, live);
  const song = notchSong();
  const avail = notchAvailable();
  return (
    <div className="nb-strip">
      <span className={`nb-dot nb-${l.tone}`} />
      <span className="nb-strip-live" data-help-title="The live link" data-help="TEST LIVE’s state: off; waiting for Notch (the StruKture Link node has not reported in the last 3 seconds — open the _WORK copy in Notch Builder and play it once); or what the node in Notch last reported: its composition, the lanes it applies, its frame rate and how far its playhead is from StruKture’s.">{l.text}</span>
      <span className="nb-strip-song" data-help-title="The song" data-help="The active song: its lanes, its tempo map and its length are what PREPARE, TEST LIVE, BAKE and RENDER use. Switch songs in the set list.">{song ? `♪ ${song.name}` : 'no song open'}</span>
      {!avail.ok && <span className="nb-warn">{avail.reason}</span>}
    </div>
  );
}

/** CREATE NOTCH PROJECT: the whole show's OSC as receivers in a Notch project — apart from the steps below, which animate a project you have. */
function OscSection() {
  const busy = useNotch((s) => s.busy);
  const report = useNotch((s) => s.reports.osc);
  const { rev, dfx } = useNotchOsc();
  const routes = useRouting((s) => s.rev);
  const path = useProject((s) => s.path);
  const loading = useProject((s) => s.loading);
  const songs = useApp((s) => s.songs);
  const dests = useSettings((s) => s.set.dests);
  const natOsc = useSettings((s) => s.set.natOsc);
  const own = useSettings((s) => s.set.notchOsc);
  const lanes = useKeyframes(notchOscLanesKey);           // not every key that moves: a lane's name, and its first key
  useEffect(() => { void checkNotchOsc(); }, [path]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const p = useMemo(() => previewNotchOsc(), [rev, dfx, routes, path, loading, songs, dests, natOsc, own, lanes]);
  const here = isThisComputer(p.host);
  const label = p.project ? 'UPDATE NOTCH PROJECT' : 'CREATE NOTCH PROJECT';
  return (
    <div className="nb-sec">
      <div className="nb-row">
        <span className="nb-h">OSC → NOTCH</span>
        <button className="nb-btn pink" disabled={!!busy || !!p.problem} onClick={() => run(exportNotchOsc())} data-help-title={label}
          data-help={p.project
            ? `Writes the show's OSC messages to the list beside ${basename(p.project)}. The project itself is never written: open in Notch it follows within seconds, closed it catches up when you open it. New messages get a receiver, a renamed one (a lane renamed in KEYFRAMES too) keeps its connections, and one no longer sent is marked “(not sent)”. Save it in Notch.`
            : 'Makes a Notch project with one receiver for every OSC message of the show — named, addressed and on the right port — and a moving meter for each, in a folder “Notch OSC” beside the show. Routes that go to other apps get a copy to Notch, INT ones as a FLOAT 0 or 1: Notch reads an INT as 0. KEYFRAMES lanes without a route get one, while ALSO SEND … LANES is ticked. Open it in Notch Builder, stay there until the meters are all made, and save it once.'}
          data-help-disabled={busy ? 'The NOTCH BRIDGE is busy with another step — wait for it, or CANCEL it.' : p.problem}>{label}</button>
        <span className="nb-dim" data-help-title="The messages" data-help="How many OSC messages the project gets, where they go — your Notch destination in Settings › OSC & NETWORK; its port is the one Notch listens on — and how many routes the button copies to Notch in ROUTING, or changes from INT, which Notch reads as 0, to FLOAT. “Left out” counts the sources whose routes to Notch you took out of ROUTING: make one there to bring it back. MIDI and DMX routes and the transport commands are not part of it.">{p.messages} message{p.messages === 1 ? '' : 's'} → {here ? 'this computer, port ' : `${p.host}:`}{p.port || '?'}{p.copies ? ` · copies ${p.copies} route${p.copies === 1 ? '' : 's'} to Notch` : ''}{p.setToFloat ? ` · sets ${p.setToFloat} INT route${p.setToFloat === 1 ? '' : 's'} to FLOAT` : ''}{p.leftOut ? ` · ${p.leftOut} left out` : ''}</span>
        <label className="nb-opt" data-help-title="ALSO SEND … LANES" data-help={LANES_HELP}><input type="checkbox" checked={p.sendLanes} disabled={!!busy} onChange={(e) => setNotchOscLanes(e.target.checked)} data-help-title="ALSO SEND … LANES" data-help={LANES_HELP} data-help-disabled="The NOTCH BRIDGE is busy with another step — wait for it, or CANCEL it." />{p.lanes ? ` also send ${p.lanes} lane${p.lanes === 1 ? '' : 's'}` : ' also send new lanes'}</label>
        {!here && <button className="nb-btn" onClick={notchIsHere} data-help-title="THIS COMPUTER" data-help={`StruKture sends Notch's messages to ${p.host}, another computer. Press this when Notch runs here: it sets the Notch destination's address to 127.0.0.1 (Settings › OSC & NETWORK).`}>THIS COMPUTER</button>}
        {p.project && <span className="nb-path" title={p.project}>{basename(p.project)}</span>}
        {p.problem && <span className="nb-warn">{p.problem}</span>}
      </div>
      <Report r={report?.show === path ? report : undefined} />
    </div>
  );
}

function ProjectSection() {
  const project = useNotch((s) => s.project);
  const composition = useNotch((s) => s.composition);
  const inspect = useNotch((s) => s.inspect);
  const busy = useNotch((s) => s.busy);
  const comp = currentComposition(useNotch.getState());
  return (
    <div className="nb-sec">
      <div className="nb-row">
        <span className="nb-h">PROJECT</span>
        <span className="nb-path" title={project}>{project ? basename(project) : 'no Notch project chosen'}</span>
        <button className="nb-btn" disabled={!!busy} onClick={() => run(pickNotchProject())} data-help-title="CHOOSE…" data-help="Choose the Notch project (.dfx) to animate. StruKture reads its compositions, nodes and number properties — it never writes this file: PREPARE and BAKE write copies beside it.">CHOOSE…</button>
        <button className="nb-btn" disabled={!project || !!busy} onClick={() => run(inspectNotch())} data-help-title="RE-READ" data-help="Read the project again — after you saved it in Notch (a node added, renamed or exposed, the StruKture Link node dragged in).">RE-READ</button>
        {inspect?.build && <span className="nb-dim">Notch {inspect.build}</span>}
      </div>
      {inspect && (
        <div className="nb-row">
          <span className="nb-h">COMPOSITION</span>
          <select className="nb-select" value={comp?.name ?? composition} disabled={!!busy} onChange={(e) => run(chooseComposition(e.target.value))} data-help-title="COMPOSITION" data-help="The composition (Notch layer) the lanes drive, BAKE writes and RENDER renders. Its nodes and properties are listed below.">
            {!comp && <option value="">choose…</option>}
            {inspect.compositions.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
          </select>
          {comp && <span className="nb-dim">{fmtSec(comp.lengthSeconds)} long · {comp.nodes} nodes</span>}
          {comp?.root && <span className={comp.root.opaque ? 'nb-ok' : 'nb-warn'} data-help-title="Root opacity" data-help="Whether the composition renders opaque: the Root’s Background Colour alpha and its Composition Alpha both at 1. PREPARE and BAKE make their copies opaque; the source stays as it is.">{comp.root.opaque ? 'opaque' : 'not opaque — PREPARE and BAKE make their copies opaque'}</span>}
          {comp && <span className={comp.linkNodes.length ? 'nb-ok' : 'nb-warn'} data-help-title="StruKture Link node" data-help="The node TEST LIVE talks to. SAVE NOTCH ASSET, drag StruKture Link.js into this composition’s Nodegraph, name the node “StruKture Link” and save the project — once per project.">{comp.linkNodes.length ? `link node: ${comp.linkNodes.join(', ')}` : 'no StruKture Link node yet'}</span>}
        </div>
      )}
    </div>
  );
}

/** Exposed properties first (with their published Min / Max), then the rest in the project's order. */
const exposedFirst = (props: readonly NotchProperty[]) => [...props.filter((p) => p.exposed), ...props.filter((p) => !p.exposed)];

function RangeInput({ value, onCommit, help }: { value: number; onCommit: (v: number) => void; help: string }) {
  const [text, setText] = useState(fmtRangeNumber(value));
  const commit = () => { const v = Number(text); if (text.trim() !== '' && Number.isFinite(v)) onCommit(v); else setText(fmtRangeNumber(value)); };
  return <input className="nb-num nb-rng" value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} data-help-title="Range" data-help={help} />;
}

function PropertyRow({ node, p, binding }: { node: NotchNode; p: NotchProperty; binding?: NotchBinding }) {
  const key = pickKey(node, p);
  const pick = useNotch((s) => s.picked[key]);
  const picked = !!pick;
  const { lo, hi, from } = suggestedRange(p);
  const usable = p.channels === 1;
  return (
    <div className={`nb-prop${binding ? ' bound' : ''}${usable ? '' : ' off'}`}>
      <input type="checkbox" checked={picked} disabled={!usable || !!binding} onChange={() => togglePicked(node, p)} data-help-title="Pick for CREATE LANES" data-help={binding ? `A lane drives it already: ${binding.lane}.` : usable ? 'Tick the properties to animate, then CREATE LANES: one KEYFRAMES lane each, named for the property and its range, with one key at its saved value.' : `${p.channels} channels — a lane drives a one-channel number.`} />
      <span className="nb-pname">{p.ambiguous ? <><span className="nb-dim">{p.group} › </span>{p.name}</> : p.name}</span>
      <span className="nb-pval" title="the value saved in the project">{p.channels === 1 ? Number.parseFloat(p.value).toFixed(3) : `${p.channels} ch`}</span>
      {pick
        ? <span className="nb-prange edit">
            <RangeInput value={pick.lo} onCommit={(v) => setPickedRange(key, { lo: v })} help="The property’s value when the lane is at 0 — it goes into the lane’s name as [lo..hi]. Higher than the other end runs the property backwards." />..
            <RangeInput value={pick.hi} onCommit={(v) => setPickedRange(key, { hi: v })} help="The property’s value when the lane is at 1." />
          </span>
        : <span className="nb-prange" title={`the range CREATE LANES gives it: ${from}`}>{fmtRangeNumber(lo)}..{fmtRangeNumber(hi)}</span>}
      {p.exposed && <span className="nb-chip exp" data-help-title="Exposed" data-help={`Exposed in the Notch project${p.exposed.label ? ` as “${p.exposed.label}”` : ''}: its published Min / Max is the lane’s default range.`}>◉ {p.exposed.label || 'exposed'}</span>}
      {p.keys > 0 && <span className="nb-chip warn" data-help-title="Keys in the project" data-help="This property has keyframes in the Notch project. Notch plays them over a live value, so PREPARE clears them in the _WORK copy (on linked properties only); BAKE replaces them with the lane’s.">{p.keys} keys</span>}
      {p.drivenBy.length > 0 && <span className="nb-chip warn" data-help-title="Driven by a modifier" data-help={`Linked into this property: ${p.drivenBy.join(', ')}. A modifier can override the lane — BAKE reports it, and with UNLINK DRIVERS on it unlinks it in the baked copy.`}>⇠ {p.drivenBy.join(', ')}</span>}
      {binding && <span className="nb-lane" title={binding.lane}>◆ {binding.lane}</span>}
    </div>
  );
}

function PropertiesSection() {
  const inspect = useNotch((s) => s.inspect);
  const composition = useNotch((s) => s.composition);
  const filter = useNotch((s) => s.filter);
  const picked = useNotch((s) => s.picked);
  const busy = useNotch((s) => s.busy);
  const kfRev = useKeyframes((s) => s.rev);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [created, setCreated] = useState('');
  const nodes = useMemo(() => currentNodes(useNotch.getState()), [inspect, composition]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const resolved = useMemo(() => notchBindings(useNotch.getState(), E.kfTracks), [inspect, composition, kfRev]);
  const byProp = useMemo(() => new Map(resolved.bindings.map((b) => [`${b.node}|${b.group}|${b.property}`, b])), [resolved]);
  const q = notchNorm(filter);
  const shown = useMemo(() => {
    const list = nodes.map((n) => {
      const nodeHit = !q || notchNorm(n.node).includes(q);
      const props = exposedFirst(n.properties.filter((p) => nodeHit || notchNorm(p.name).includes(q) || notchNorm(p.group).includes(q) || notchNorm(p.exposed?.label).includes(q)));
      return { n, props };
    }).filter((x) => x.props.length);
    // nodes with exposed properties first: those are the ones a project's author meant to be driven
    return [...list.filter((x) => x.props.some((p) => p.exposed)), ...list.filter((x) => !x.props.some((p) => p.exposed))];
  }, [nodes, q]);
  const nPicked = Object.keys(picked).length;
  if (!inspect || !nodes.length) return <div className="nb-sec nb-dim">{inspect ? 'choose the composition above — its nodes and number properties show here' : 'choose a Notch project to list its nodes and properties'}</div>;
  return (
    <div className="nb-sec nb-props-sec">
      <div className="nb-row">
        <span className="nb-h">PROPERTIES</span>
        <input className="nb-search" placeholder="search nodes and properties" value={filter} onChange={(e) => setNotchFilter(e.target.value)} data-help-title="Search" data-help="Narrow the list to nodes and properties whose names contain these letters." />
        <button className="nb-btn pink" disabled={!nPicked || !!busy || !E.songId} onClick={() => { try { const r = createPickedLanes(); setCreated(`${r.created.length} lane${r.created.length === 1 ? '' : 's'} created${r.skipped.length ? ` · ${r.skipped.length} skipped (${r.skipped.map((s) => s.why).join('; ')})` : ''}`); } catch (e) { setCreated((e as Error).message); } }}
          data-help-title="CREATE LANES" data-help="One KEYFRAMES lane for each ticked property, named “Node › Property [lo..hi]” (the group too when the node has two properties of that name) — the name is the link, the range maps the lane’s 0…1 onto the property. Each starts with one key at the property’s saved value. One undo step (Ctrl+Z takes them all back).">CREATE LANES{nPicked ? ` (${nPicked})` : ''}</button>
        <span className="nb-dim">{resolved.bindings.length} linked</span>
        {created && <span className="nb-note">{created}</span>}
      </div>
      <div className="nb-props">
        {shown.map(({ n, props }) => {
          const nBound = props.filter((p) => byProp.has(`${n.node}|${p.group}|${p.name}`)).length;
          const isOpen = open[n.guid] ?? (!!q || nBound > 0 || nodes.length <= 6);
          return (
            <div key={n.guid} className="nb-node">
              <div className="nb-node-head" onClick={() => setOpen({ ...open, [n.guid]: !isOpen })}>
                <span className="nb-caret">{isOpen ? '▾' : '▸'}</span>
                <span className="nb-node-name">{n.node}</span>
                {!n.visible && <span className="nb-chip">bypassed</span>}
                <span className="nb-dim">{props.length} propert{props.length === 1 ? 'y' : 'ies'}{nBound ? ` · ${nBound} linked` : ''}</span>
              </div>
              {isOpen && props.map((p) => <PropertyRow key={`${p.group}|${p.name}`} node={n} p={p} binding={byProp.get(`${n.node}|${p.group}|${p.name}`)} />)}
            </div>
          );
        })}
      </div>
      {(resolved.unmatched.length > 0 || resolved.problems.length > 0) && (
        <div className="nb-issues" data-help-title="Lanes that link nothing" data-help="Lanes whose names read as “Node › Property” but name no node of this composition, or a property it does not have as one number. Rename the lane (or the node in Notch), then RE-READ.">
          {resolved.unmatched.map((u) => <div key={u} className="nb-warn">no node for “{u}”</div>)}
          {resolved.problems.map((p) => <div key={p} className="nb-warn">{p}</div>)}
        </div>
      )}
    </div>
  );
}

function Report({ r }: { r?: NotchReport }) {
  if (!r) return null;
  return (
    <div className={`nb-report${r.ok ? '' : ' bad'}`}>
      {r.lines.map((l, i) => <div key={i} className={i ? 'nb-report-line' : 'nb-report-head'}>{l}</div>)}
      {r.ok && r.out && <button className="nb-btn small" onClick={() => revealNotchOutput(r.out!)} data-help-title="OPEN FOLDER" data-help="Show the file in Explorer.">OPEN FOLDER</button>}
    </div>
  );
}

function Step({ n, title, help, busyAs, children, report }: { n: number; title: React.ReactNode; help: string; busyAs?: NotchAction; children?: React.ReactNode; report?: NotchReport }) {
  const busy = useNotch((s) => s.busy);
  return (
    <div className={`nb-step${busy && busy === busyAs ? ' running' : ''}`}>
      <div className="nb-step-head"><span className="nb-step-n">{n}</span><span className="nb-step-title" data-help-title={typeof title === 'string' ? title : undefined} data-help={help}>{title}</span>{children}</div>
      <Report r={report} />
    </div>
  );
}

function StepsSection() {
  const s = useNotch();
  const [assetNote, setAssetNote] = useState('');
  useKeyframes((x) => x.rev);
  const ready = !!s.project && currentNodes(s).length > 0;
  const bound = ready ? notchBindings(s).bindings.length : 0;
  const song = notchSong();
  const idle = !s.busy;
  const noRender = s.render.toSec != null && s.render.toSec <= s.render.fromSec;
  const loopA = useTransport((t) => t.loopA), loopB = useTransport((t) => t.loopB);
  const loop: [number, number] | null = loopA !== null && loopB !== null && loopB > loopA ? [Math.round(loopA * 1000) / 1000, Math.round(loopB * 1000) / 1000] : null;
  return (
    <div className="nb-sec">
      <Step n={1} title="SAVE NOTCH ASSET…" help="Saves StruKture Link.js. In Notch Builder: drag it into the composition’s Nodegraph (it becomes a Javascript node), name the node “StruKture Link”, save the project. Once per project — the node fetches its live code from StruKture, so it never needs updating.">
        <button className="nb-btn" disabled={!isNative()} onClick={() => run(saveNotchAsset().then((r) => setAssetNote(r.ok ? `saved ${r.path} — drag it into the composition’s Nodegraph, name the node “StruKture Link”, save the project, RE-READ` : r.error ?? '')))} data-help-title="SAVE NOTCH ASSET…" data-help="Choose where to save StruKture Link.js (beside the project is a good place).">SAVE…</button>
        {assetNote && <span className="nb-note">{assetNote}</span>}
      </Step>
      <Step n={2} title="PREPARE" busyAs="prepare" report={s.reports.prepare} help={`Writes ${s.project ? basename(workPath(s.project)) : '<project>_WORK.dfx'} beside the project: as long as the song, opaque, with no keys on the linked properties (Notch plays keys over the live values) and the StruKture Link node’s script refreshed. Open that copy in Notch Builder for TEST LIVE.`}>
        <button className="nb-btn" disabled={!idle || !ready || !song} onClick={() => run(prepareNotch())} data-help-title="PREPARE"
          data-help="Write the _WORK copy beside the project for TEST LIVE: as long as the song, opaque, with no keys on the linked properties. The source project is never written; an existing copy is replaced only after you say so."
          data-help-disabled={!idle ? 'The NOTCH BRIDGE is busy with another step — wait for it, or CANCEL it.' : !ready ? 'Choose the Notch project and its composition first.' : 'Open a song with its analysis first — the copy is as long as the song.'}>PREPARE</button>
        <span className="nb-dim">{bound} linked lane{bound === 1 ? '' : 's'}</span>
      </Step>
      <Step n={3} title="TEST LIVE" help="The live link on 127.0.0.1:47910: Notch follows StruKture’s play, pause and seek, and plays the lanes as you edit them (within half a second). Turn it off when you are done — BAKE does not need it.">
        <div className={`mini-toggle${s.live ? ' on' : ''}`} onClick={() => run(s.live ? stopNotchLive() : startNotchLive())} data-help-title="TEST LIVE" data-help="On: StruKture serves the lanes and its playhead to the StruKture Link node in Notch. Off: nothing is served."><div /></div>
        <span className="nb-dim">{s.live ? 'on' : 'off'}</span>
      </Step>
      <Step n={4} title="BAKE" busyAs="bake" report={s.reports.bake} help={`Writes ${s.project ? basename(bakedPath(s.project)) : '<project>_BAKED.dfx'}: every linked lane as native Notch keyframes (each StruKture segment exactly, the moods that are up included), the composition as long as the song and opaque, the StruKture Link node switched off. Read back and checked at every frame. PRECISION says how closely the keys follow a fast move.`}>
        <button className="nb-btn" disabled={!idle || !ready || !song || !bound} onClick={() => run(bakeNotch())} data-help-title="BAKE"
          data-help="Write the _BAKED copy: every linked lane as native Notch keyframes at FPS and PRECISION, read back and checked at every frame. The report says the worst difference from what StruKture plays."
          data-help-disabled={!idle ? 'The NOTCH BRIDGE is busy with another step — wait for it, or CANCEL it.' : !ready ? 'Choose the Notch project and its composition first.' : !song ? 'Open a song with its analysis first — BAKE writes its lanes.' : 'No lane of this song links a property yet: CREATE LANES, or name a lane “Node › Property”.'}>BAKE</button>
        <label className="nb-opt" data-help-title="FRAME RATE" data-help="The composition’s frame rate. BAKE places steps and cuts between frames at this rate, and RENDER renders at it — keep them the same as the show’s.">FPS <input className="nb-num" type="number" min={1} max={240} value={s.fps} onChange={(e) => setNotchSettings({ fps: Math.max(1, Math.min(240, Number(e.target.value) || 30)) })} /></label>
        <label className="nb-opt" data-help-title="PRECISION" data-help="How closely BAKE’s keys follow a fast move. STANDARD rounds a key to Notch’s tick when that moves no frame by more than 0.2 % of the range — the fewest keys, as every bake before 0.41.0. FINE does so only below a millionth of the range and brackets every other steep key with two keys — for dense lanes such as kicks and strobes, at up to about twice the keys. The report shows the worst difference either way.">PRECISION <select className="nb-select" value={s.precision} onChange={(e) => setNotchSettings({ precision: e.target.value === 'fine' ? 'fine' : 'standard' })}><option value="standard">STANDARD</option><option value="fine">FINE</option></select></label>
        <label className="nb-opt" data-help-title="UNLINK DRIVERS" data-help={UNLINK_HELP}><input type="checkbox" checked={s.detachDrivers} onChange={(e) => setNotchSettings({ detachDrivers: e.target.checked })} data-help-title="UNLINK DRIVERS" data-help={UNLINK_HELP} /> UNLINK DRIVERS</label>
      </Step>
      <Step n={5} title="RENDER" busyAs="render" report={s.reports.render} help={`Renders ${s.project ? basename(bakedPath(s.project)) : 'the baked copy'} with NotchRenderNodeCLI (a Notch licence that renders headless) to ${s.project ? basename(renderPath(s)) : '<project>_BAKED.mp4'}: an opacity probe first, then the video, then the song’s audio from the range’s start, then stills checked for black or frozen frames.`}>
        <button className="nb-btn" disabled={!idle || !ready || !song || noRender} onClick={() => run(renderNotch())} data-help-title="RENDER"
          data-help="Render the _BAKED copy with NotchRenderNodeCLI at FPS: an opacity probe, the video, the song’s audio from the range’s start, then stills checked. BAKE first; a long render shows its frame here and CANCEL stops it."
          data-help-disabled={!idle ? 'The NOTCH BRIDGE is busy with another step — wait for it, or CANCEL it.' : !ready ? 'Choose the Notch project and its composition first.' : !song ? 'Open a song first — RENDER takes its length and its audio.' : 'The range is empty: TO must be after FROM.'}>RENDER</button>
        <select className="nb-select" value={s.render.codec} onChange={(e) => setNotchSettings({ render: { codec: e.target.value as typeof s.render.codec } })} data-help-title="CODEC" data-help="What NotchRenderNodeCLI writes. Sequences go into a folder beside the project; movies get the song’s audio.">
          {NOTCH_CODECS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
        <label className="nb-opt" data-help-title="SIZE" data-help="The render’s width and height in pixels.">
          <input className="nb-num" type="number" value={s.render.width} onChange={(e) => setNotchSettings({ render: { width: Math.max(16, Number(e.target.value) || 1920) } })} />×
          <input className="nb-num" type="number" value={s.render.height} onChange={(e) => setNotchSettings({ render: { height: Math.max(16, Number(e.target.value) || 1080) } })} />
        </label>
        <button className="nb-btn small" onClick={() => setNotchSettings({ render: { fromSec: 0, toSec: null } })} data-help-title="SONG" data-help="Render the whole song.">SONG</button>
        <button className="nb-btn small" disabled={!loop} onClick={() => { if (loop) setNotchSettings({ render: { fromSec: loop[0], toSec: loop[1] } }); }} data-help-title="LOOP" data-help="Render the transport’s loop (set its A and B in the transport bar first).">LOOP</button>
        <label className="nb-opt" data-help-title="FROM / TO" data-help="The part of the song to render, in seconds (TO empty = the song’s end). The audio starts where the render does.">FROM <input className="nb-num" type="number" min={0} value={s.render.fromSec} onChange={(e) => setNotchSettings({ render: { fromSec: Math.max(0, Number(e.target.value) || 0) } })} />
          TO <input className="nb-num" type="number" min={0} placeholder={song ? song.durationSec.toFixed(1) : 'end'} value={s.render.toSec ?? ''} onChange={(e) => setNotchSettings({ render: { toSec: e.target.value === '' ? null : Math.max(0, Number(e.target.value)) } })} /></label>
        <label className="nb-opt" data-help-title="AUDIO" data-help={AUDIO_HELP}><input type="checkbox" checked={s.render.audio} onChange={(e) => setNotchSettings({ render: { audio: e.target.checked } })} data-help-title="AUDIO" data-help={AUDIO_HELP} /> AUDIO</label>
        <label className="nb-opt" data-help-title="ALPHA" data-help={ALPHA_HELP}><input type="checkbox" checked={s.render.alpha} onChange={(e) => setNotchSettings({ render: { alpha: e.target.checked } })} data-help-title="ALPHA" data-help={ALPHA_HELP} /> ALPHA</label>
      </Step>
      <div className="nb-row nb-cli">
        <span className="nb-h">RENDER NODE</span>
        <span className="nb-path" title={s.cli}>{s.cli || 'the newest Notch install (Program Files › Notch …)'}</span>
        <button className="nb-btn small" onClick={() => { if (isNative()) void invoke<string>('pickFile', ['NotchRenderNodeCLI.exe', '*.exe', s.cli]).then((p) => { if (p) setNotchSettings({ cli: p }); }).catch(() => undefined); }} data-help-title="RENDER NODE" data-help="NotchRenderNodeCLI.exe, when the newest Notch install is not the one to render with.">CHOOSE…</button>
        {s.cli && <button className="nb-btn small" onClick={() => setNotchSettings({ cli: '' })}>RESET</button>}
      </div>
    </div>
  );
}

function BusyBar() {
  const busy = useNotch((s) => s.busy);
  const p = useNotch((s) => s.progress);
  const confirm = useNotch((s) => s.confirm);
  const error = useNotch((s) => s.error);
  const line = progressLine(p, Date.now());
  return (
    <>
      {busy && (
        <div className="nb-busy">
          <span className="nb-h">{busy.toUpperCase()}</span>
          <div className="nb-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={line.pct}><div style={{ width: `${line.pct}%` }} /></div>
          <span className="nb-pct">{line.pct} %</span>
          <span className="nb-dim" data-help-title="Progress" data-help="RENDER: the share of the range's frames rendered, the frame, the time so far and about how long is left (from the pace since the first frame). Before and after the frames: the opacity probe, the song's audio and the stills check.">{line.text.replace(/^\d+ % · /, '')}</span>
          <button className="nb-btn small" onClick={cancelNotchJob} data-help-title="CANCEL" data-help="Stop the job. A render stops NotchRenderNodeCLI and keeps nothing half-written as the output.">CANCEL</button>
        </div>
      )}
      {confirm && (
        <div className="nb-confirm">
          <span>{basename(confirm.path)} exists — replace it?</span>
          <button className="nb-btn pink small" onClick={() => answerConfirm(true)}>REPLACE</button>
          <button className="nb-btn small" onClick={() => answerConfirm(false)}>KEEP IT</button>
        </div>
      )}
      {error && !busy && <div className="nb-error">{error}</div>}
    </>
  );
}

export function NotchBridgePanel() {
  return (
    <div className="nb-body">
      <StatusStrip />
      <OscSection />
      <ProjectSection />
      <PropertiesSection />
      <BusyBar />
      <StepsSection />
      <div className="nb-help">1 SAVE NOTCH ASSET → drag it into the composition, name it “StruKture Link”, save · 2 PREPARE → open the _WORK copy in Notch · 3 TEST LIVE and play · 4 BAKE · 5 RENDER. The project you chose is never written.</div>
    </div>
  );
}
