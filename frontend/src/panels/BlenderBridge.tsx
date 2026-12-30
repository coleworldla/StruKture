/**
 * BLENDER BRIDGE [0.72.0]: Blender on this or another computer follows StruKture — the switch and the connection,
 * TEST LIVE (Blender applies the lanes as StruKture plays them), what each lane drives in the open file, NEW LANES from
 * the scene's own values, and BAKE into Blender keyframes. The same buttons sit in Blender's sidebar (StruKture tab), and
 * what is pressed there is done here (engine/blenderStore.ts). The rules are unrealBridge.ts's, made for Blender by
 * engine/bridgeProduct.ts; the look is unrealBridge.css, as the two panels are the same bridge.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { revealBlenderAddon, useSettings } from '@/settings/settings';
import { useKeyframes } from '@/engine/keyframes';
import { useMoods } from '@/engine/moods';
import { useTransport } from '@/engine/clock';
import { allSongData, E, trackLabel } from '@/engine/state';
import { songChannel } from '@/engine/channel';
import { moodAmount } from '@/engine/lightactExport';
import { fmtRangeNumber, notchNorm } from '@/engine/notchBridge';
import { useViewFocus } from '@/engine/viewFocus';
import { BLENDER, bridgeAvailable } from '@/engine/bridgeProduct';
import { blenderClockDrift, useBlenderLink } from '@/engine/blenderLink';
import { unrealTokenHint, type UnrealBindingRow, type UnrealRow } from '@/engine/unrealProtocol';
import {
  UNREAL_FPS_CHOICES, unrealClock, unrealConnLine, unrealFps, unrealFpsText, unrealLiveLine, unrealPickKey, unrealRefusalText, unrealStampAt, unrealSuggestedRange,
  type UnrealFpsChoice, type UnrealLevelActor, type UnrealLevelProperty,
} from '@/engine/unrealBridge';
import {
  answerBlenderConfirm, bakeBlender, blenderBakeBlocked, blenderBakedSongs, blenderBakePct, blenderLanesByProperty, blenderLiveForMs, blenderMissingLanes, blenderMoodsUp, blenderSceneName, blenderValueNow,
  cancelBlenderBake, copyBlenderToken, createPickedBlenderLanes, inspectBlender, setBlenderBakeSettings, setBlenderBridgeOn, setBlenderFilter, setPickedBlenderRange,
  startBlenderLive, stopBlenderLive, togglePickedBlender, useBlender,
} from '@/engine/blenderStore';
import './unrealBridge.css';

const run = (p: Promise<unknown>) => { void p.catch((e) => useBlender.setState((s) => ({ error: (e as Error).message, rev: s.rev + 1 }))); };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function useActiveSong() {
  useApp((s) => s.activeSong);
  const songs = useApp((s) => s.songs);
  return E.songId ? songs.find((x) => x.id === E.songId) : undefined;
}

/** the file and its scene, as the plugin names them */
const openFile = (p: { project: string; level: string }) => (p.level ? `${p.project} › ${p.level}` : p.project);

// ---------- the caption ----------

export function BlenderBridgeCaption() {
  useBlender((s) => s.rev);
  useBlenderLink((s) => s.rev);
  const pf = usePrefs((s) => s.blenderBridge);
  const b = useBlender.getState();
  const st = useBlenderLink.getState().status;
  let text: string;
  if (!bridgeAvailable(BLENDER).ok) text = 'Blender · runs in the desktop app';
  else if (b.bake) text = `BAKE ${blenderBakePct()} %${b.live ? ' · LIVE' : ''}`;
  else if (!pf.on) text = 'Blender · off — SWITCH ON';
  else if (!st?.running) text = 'Blender · not listening';
  else if (!st.primary) text = `${b.live ? 'LIVE · ' : ''}waiting for Blender`;
  else text = `${b.live ? 'LIVE · ' : ''}${openFile(st.primary)}`;
  return <span className="pcap small">{text}</span>;
}

// ---------- 1. the connection ----------

function openBridgeSettings(): void {
  const app = useApp.getState();
  app.setSettingsTab('blender');
  app.openSettings(true);
}

function SettingsButton() {
  return <button className="ub-btn" onClick={openBridgeSettings} data-help-title="SETTINGS › BLENDER BRIDGE" data-help="Open Settings › BLENDER BRIDGE: the network for a Blender on another computer, the port, the token, and the add-on's folder.">SETTINGS › BLENDER BRIDGE</button>;
}

function Cell({ k, v, help, tone }: { k: string; v: string; help: string; tone?: string }) {
  return (
    <div className="ub-cell" data-help-title={k} data-help={help}>
      <span className="ub-k">{k}</span>
      <span className={`ub-v${tone ? ` ${tone}` : ''}`} title={v}>{v}</span>
    </div>
  );
}

function ConnectionRow({ flash }: { flash: boolean }) {
  useBlenderLink((s) => s.rev);
  const pf = usePrefs((s) => s.blenderBridge);
  const song = useActiveSong();
  const songs = useApp((s) => s.songs);
  const st = useBlenderLink.getState().status;
  const avail = bridgeAvailable(BLENDER);
  const line = unrealConnLine(st, pf, avail, BLENDER);
  const p = st?.primary ?? null;
  const here = st?.interface === '127.0.0.1' || pf.iface === '127.0.0.1';
  let body: React.ReactNode = null;
  if (!avail.ok) body = <div className="ub-sec ub-dim">{avail.reason}</div>;
  else if (!pf.on) body = (
    <div className="ub-row">
      <button className="ub-btn pink" onClick={() => run(setBlenderBridgeOn(true))} data-help-title="SWITCH ON" data-help="Switch the bridge on for the Blender on this computer: with the StruKture Link add-on in Blender it connects by itself, with no code to type. It stays on from then on. For a Blender on another computer, pick its network in Settings › BLENDER BRIDGE.">SWITCH ON</button>
      <SettingsButton />
      <span className="ub-dim">The bridge is off. {pf.iface && pf.iface !== '127.0.0.1' ? 'It will listen on the network you picked' : 'Switched on, it serves the Blender on this computer'}, port {pf.port}.</span>
    </div>
  );
  else if (!st?.running) body = (
    <div className="ub-row">
      <SettingsButton />
      <div className="ub-error">{line.text}</div>
    </div>
  );
  else if (!p) body = (
    <>
      <div className="ub-note">{here
        ? 'Once: 📁 REVEAL ADD-ON shows the zip; in Blender, Edit › Preferences › Get Extensions › the arrow at the top right › Install from Disk… takes it. Then press N in the 3D view and open the StruKture tab. It connects by itself.'
        : `In the other Blender, with the add-on (📁 REVEAL ADD-ON shows the zip to copy there): press N in the 3D view, open the StruKture tab and paste the token under Connection. It finds this computer by itself; when it does not, type the address ${st.addresses.find((a) => a !== '127.0.0.1') ?? '127.0.0.1'}, port ${st.port}.`}</div>
      <div className="ub-row">
        <button className="ub-btn pink" onClick={revealBlenderAddon} data-help-title="📁 REVEAL ADD-ON" data-help="Open the folder with StruKture_Link_Blender.zip, the add-on for Blender 5.2 or newer. Install it once, and again after an update of StruKture that brings a newer one.">📁 REVEAL ADD-ON</button>
        <SettingsButton />
        {!here && <>
          <span className="ub-chip" data-help-title="TOKEN" data-help="This computer's Blender token, its last four characters. Blender on another computer needs the whole token once; COPY TOKEN copies it.">TOKEN {unrealTokenHint(st.token) || '—'}</span>
          <button className="ub-btn" onClick={() => run(copyBlenderToken())} data-help-title="COPY TOKEN" data-help="Copy the token to paste into the StruKture tab of the Blender on the other computer. It stays the same across launches; a Blender on this computer needs none.">COPY TOKEN</button>
        </>}
      </div>
      {st.lastRefused && (
        <div className="ub-warn">Last refused: {st.lastRefused.address} — {unrealRefusalText(st.lastRefused.code, BLENDER)}, {Math.round(st.lastRefused.agoSec)} s ago{st.lastRefused.count > 1 ? ` (${st.lastRefused.count} tries)` : ''}</div>
      )}
    </>
  );
  else {
    const age = p.helloAgoSec ?? Infinity;
    const clock = unrealClock(p, blenderClockDrift());
    const otherSong = p.song && p.song !== E.songId;
    body = (
      <>
        <div className="ub-grid">
          <Cell k="FILE" v={p.project || 'not saved yet'} help="The .blend file Blender has open. StruKture never saves it: that stays yours." />
          <Cell k="SCENE" v={p.level || '—'} help="The scene of that file Blender shows. Lanes drive the objects of this scene, and BAKE writes its keyframes here." />
          <Cell k="BLENDER" v={p.engine || '?'} help="The Blender version on that computer. The add-on needs 5.2 or newer." />
          <Cell k="ADD-ON" v={`StruKture Link ${p.plugin || '?'}`} help="The version of the StruKture Link add-on in that Blender." />
          <Cell k="HEARD" v={Number.isFinite(age) ? `${age < 10 ? age.toFixed(1) : Math.round(age)} s ago` : 'not yet'} tone={age > 3 ? 'wait' : undefined} help="How long ago Blender last answered. It does so every second; a render or a big file load keeps it quiet for a while, and after 3 s it counts as gone." />
          <Cell k="FROM" v={`${p.host} · ${p.address}`} help="The computer Blender runs on, and its address." />
          <Cell k="CLOCK" v={clock.text.replace(/^CLOCK /, '')} tone={clock.tone === 'ok' ? 'ok' : clock.tone === 'bad' ? 'bad' : 'wait'} help="How well the two programs agree on the time, so Blender shows the frame the speakers play. RTT is the best round trip of the last 8 s; drift is how far the match moved in the last minute." />
        </div>
        {(p.fake || st.watchers.length > 0) && (
          <div className="ub-row">
            {p.fake && <span className="ub-chip fake" data-help-title="TEST CLIENT" data-help="This is a test program, not Blender: its bakes are never remembered and SHOW CHECK ignores what it reports.">TEST CLIENT</span>}
            {st.watchers.length > 0 && <span className="ub-chip" data-help-title="WATCHING" data-help="Another Blender connected at the same time: it follows the song and the lanes, but BAKE and NEW LANES always go to the one named above.">+{st.watchers.length} WATCHING</span>}
            {st.watchers.length > 0 && <span className="ub-dim">{st.watchers.map((w) => `${w.host} · ${openFile(w)}`).join(' · ')}</span>}
          </div>
        )}
        {otherSong && <div className="ub-dim">Blender still has the lanes of {songs.find((s) => s.id === p.song)?.name ?? 'another song'}; the active song's arrive in a moment</div>}
      </>
    );
  }
  return (
    <div className={`ub-sec${flash ? ' ub-flash' : ''}`} data-blender-row="connection">
      <div className="ub-strip">
        <span className={`ub-dot ub-${line.tone}`} />
        <span className="ub-strip-text" data-help-title="The connection" data-help="Whether a Blender is connected, and which file and scene it has open. It connects by itself on this computer whenever both programs run, and again after either one was closed.">{avail.ok && !pf.on ? 'BLENDER BRIDGE off' : line.text}</span>
        <span className="ub-strip-song" data-help-title="The song" data-help="The active song: its lanes, tempo and length are what Blender plays and bakes. Switch songs in the set list.">{song ? `♪ ${song.name}` : 'no song open'}</span>
      </div>
      {body}
    </div>
  );
}

// ---------- 2. MOODS UP ----------

function MoodsUp() {
  useMoods((s) => s.rev);
  useKeyframes((s) => s.rev);
  useBlender((s) => s.bindings);
  useBlender((s) => s.inspect);
  const reach = blenderMoodsUp();
  if (!reach.length) return null;
  return (
    <div className="ub-moods" title={reach.map((r) => `${r.mood.name}: ${r.lanes.map((l) => l.label).join(', ')}`).join('\n')} data-help-title="MOODS UP" data-help="Moods that are up change lanes Blender follows: TEST LIVE shows it at once and BAKE writes it into the keyframes. Pull a fader to 0 to bake the lanes alone.">
      MOODS UP · in what Blender plays and bakes: {reach.map((r) => `${r.mood.name} ${moodAmount(r.mood.weight)} — ${plural(r.lanes.length, 'lane')}`).join(' · ')}
    </div>
  );
}

// ---------- 3. TEST LIVE ----------

function LiveRow({ flash }: { flash: boolean }) {
  useBlenderLink((s) => s.rev);
  const live = useBlender((s) => s.live);
  const liveAgain = useBlender((s) => s.liveAgain);
  const st = useBlenderLink.getState().status;
  const ll = unrealLiveLine(st, live, blenderLiveForMs(), BLENDER, blenderMissingLanes().length);
  const can = !!st?.running || live;
  return (
    <div className={`ub-sec${flash ? ' ub-flash' : ''}`} data-blender-row="live">
      <div className="ub-row">
        <span className="ub-h">TEST LIVE</span>
        <div className={`mini-toggle${live ? ' on' : ''}`} role="switch" aria-checked={live} aria-disabled={can ? undefined : 'true'}
          onClick={() => { if (can) run(live ? stopBlenderLive() : startBlenderLive()); }}
          data-help-title="TEST LIVE" data-help="On: the scene in Blender moves with StruKture — play, pause, seek, loops, and every change to a lane at once. Off: every value goes back to what it was. Nothing is keyed and nothing is saved; BAKE does that."
          data-help-disabled={can ? undefined : 'Switch the bridge on first.'}><div /></div>
        <span className="ub-dim">{live ? 'on' : 'off'}</span>
        <span className={`ub-dot ub-${ll.tone}`} />
        <span className="ub-live-line" data-help-title="What Blender reports" data-help="What Blender says once a second while TEST LIVE is on: how many lanes it applies, how many it cannot place, how often it draws, and how far what it showed was from what the speakers played (under one frame is in sync).">{ll.text}</span>
        {liveAgain && !live && (
          <button className="ub-btn pink" onClick={() => run(startBlenderLive())} data-help-title="TEST LIVE AGAIN" data-help="StruKture stopped unexpectedly while TEST LIVE was on. Switch it on again, and Blender follows from here.">TEST LIVE AGAIN</button>
        )}
      </div>
    </div>
  );
}

// ---------- 4. WHAT EACH LANE DRIVES ----------

const STATUS_CHIPS: Record<string, { label: string; cls: string; help: (r: UnrealBindingRow) => string }> = {
  ok: { label: 'OK', cls: 'ok', help: () => 'Blender found the value and the lane drives it.' },
  'no-actor': { label: 'NOT FOUND', cls: 'bad', help: (r) => `This file has nothing this lane can drive${r.note ? `: ${r.note}` : ''}. Rename the object back, open the file that has it, or right-click a value in Blender › Link to a StruKture lane.` },
  problem: { label: 'PROBLEM', cls: 'warn', help: (r) => `Blender found it but cannot drive it: ${r.note || 'the LOG says why'}.` },
  'no-keys': { label: 'NO KEYS', cls: '', help: () => 'The lane has no keys yet, so Blender leaves the value where it is. Draw some in KEYFRAMES.' },
  unbound: { label: 'NOT LINKED', cls: '', help: () => 'Nothing in Blender follows this lane. Right-click a value there › Link to a StruKture lane.' },
};

function BindingsRow({ flash }: { flash: boolean }) {
  useBlenderLink((s) => s.rev);
  useKeyframes((s) => s.rev);
  const bindings = useBlender((s) => s.bindings);
  const song = useActiveSong();
  const [, setTick] = useState(0);
  const st = useBlenderLink.getState().status;
  const rows = bindings && song && bindings.song === song.id ? bindings.rows : null;
  useEffect(() => {
    if (!rows?.length) return;
    const t = setInterval(() => setTick((n) => n + 1), 250);
    return () => clearInterval(t);
  }, [rows?.length]);
  const ageSec = st?.summaries?.bindings?.agoSec ?? (bindings ? (Date.now() - bindings.at) / 1000 : 0);
  let empty = '';
  if (!song) empty = 'open a song: the lanes are the song\'s';
  else if (!st?.primary && !bindings) empty = 'What each lane drives shows here once Blender is connected.';
  else if (!rows) empty = 'waiting for Blender…';
  else if (!rows.length) empty = `No lane of ${song.name} drives anything in this file yet. In Blender, right-click almost any value › New StruKture lane, or pick values under NEW LANES below.`;
  return (
    <div className={`ub-sec${flash ? ' ub-flash' : ''}`} data-blender-row="bindings">
      <div className="ub-row">
        <span className="ub-h" data-help-title="LINKED LANES" data-help="Every lane that drives something in the open file, as Blender reports it: the lane, the value it drives, the range its 0…1 covers there, whether it works, and the value now.">LINKED LANES{rows?.length ? ` · ${rows.length}` : ''}</span>
        {bindings?.fake && <span className="ub-chip fake" data-help-title="TEST CLIENT" data-help="These rows come from a test program, not from Blender: nothing is remembered on the song.">TEST CLIENT</span>}
      </div>
      {empty || !rows ? <div className="ub-dim">{empty}</div> : (
        <table className="ub-table ub-fit">
          <thead><tr><th>LANE</th><th className="ub-c-drives">DRIVES</th><th className="ub-c-range">RANGE</th><th className="ub-c-status">STATUS</th><th className="ub-c-value">VALUE</th><th className="ub-c-blender">BLENDER</th></tr></thead>
          <tbody>
            {rows.map((r) => {
              const i = E.kfTracks.findIndex((t) => t.id === r.laneId);
              const name = i >= 0 ? trackLabel(E.kfTracks[i], i) : r.lane;
              const chip = STATUS_CHIPS[r.status] ?? STATUS_CHIPS.unbound;
              const now = blenderValueNow(r.laneId, r.lo, r.hi, r.integer);
              return (
                <tr key={r.laneId} data-blender-lane={r.laneId}>
                  <td><button className="ub-lane" title={r.target ? `${name} · drives ${r.target}` : name} onClick={() => { void import('@/engine/mcpView').then((m) => m.showInApp({ lane: r.laneId })); }} data-help-title="Show the lane" data-help="Select this lane in KEYFRAMES, where its keys are edited.">{name}</button></td>
                  <td className="ub-c-drives" title={r.target ? `${r.target} · ${fmtRangeNumber(r.lo)}..${fmtRangeNumber(r.hi)}` : undefined}>{r.target || '—'}</td>
                  <td className="ub-c-range">{fmtRangeNumber(r.lo)}..{fmtRangeNumber(r.hi)}</td>
                  <td><span className={`ub-chip ${chip.cls}`} data-help-title={chip.label} data-help={chip.help(r)}>{chip.label}</span></td>
                  <td data-help-title="VALUE" data-help="What the lane is at now, in the value's own units, with the moods that are up.">{now == null ? '—' : r.integer ? String(now) : now.toFixed(3)}</td>
                  <td data-help-title="BLENDER" data-help="What Blender last showed for it, and how old that report is. The same as VALUE while TEST LIVE is on.">{r.value == null ? '—' : r.value.toFixed(3)}{r.value != null && <span className="ub-age"> · {ageSec.toFixed(1)} s ago</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

// ---------- 5. NEW LANES ----------

function RangeInput({ value, onCommit, help }: { value: number; onCommit: (v: number) => void; help: string }) {
  const [text, setText] = useState(fmtRangeNumber(value));
  useEffect(() => { setText(fmtRangeNumber(value)); }, [value]);
  const commit = () => { const v = Number(text); if (text.trim() !== '' && Number.isFinite(v)) onCommit(v); else setText(fmtRangeNumber(value)); };
  return <input className="ub-num ub-rng" value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} data-help-title="Range" data-help={help} />;
}

function PropertyRow({ object, p, lane }: { object: UnrealLevelActor; p: UnrealLevelProperty; lane: string | undefined }) {
  const key = unrealPickKey(object, p);
  const pick = useBlender((s) => s.picked[key]);
  const r = unrealSuggestedRange(p, BLENDER);
  const blocked = lane ? `A lane drives it already: ${lane}.` : p.keyable ? '' : `Blender does not let it be keyed${p.note ? `: ${p.note}` : ''}.`;
  return (
    <div className={`ub-prop${lane ? ' bound' : ''}`}>
      <input type="checkbox" checked={!!pick} disabled={!!blocked} onChange={() => togglePickedBlender(object, p)}
        data-help-title="Pick for NEW LANES" data-help={blocked || 'Tick the values to animate, then NEW LANES: one KEYFRAMES lane each, named for the object and the value, with one key where the value is now.'} data-help-disabled={blocked || undefined} />
      <span className="ub-pname" title={p.path}>{p.component && <span className="ub-dim">{p.component} › </span>}{p.name}</span>
      <span className="ub-pval" title="what Blender has now">{p.value == null ? '—' : `${p.integer ? Math.round(p.value) : Number(p.value.toFixed(3))}${p.units ? ` ${p.units}` : ''}`}</span>
      {pick
        ? <span className="ub-prange edit">
            <RangeInput value={pick.lo} onCommit={(v) => setPickedBlenderRange(key, { lo: v })} help="The value in Blender when the lane is at 0. Higher than the other end runs it backwards." />..
            <RangeInput value={pick.hi} onCommit={(v) => setPickedBlenderRange(key, { hi: v })} help="The value in Blender when the lane is at 1." />
          </span>
        : <span className="ub-prange" title={`the range NEW LANES gives it: ${r.from}`}>{fmtRangeNumber(r.lo)}..{fmtRangeNumber(r.hi)}</span>}
      {p.integer && <span className="ub-chip" data-help-title="WHOLE NUMBER" data-help="Blender takes whole numbers here, so the lane's value is rounded.">WHOLE NUMBER</span>}
      {p.note && <span className="ub-chip warn" data-help-title="Blender's note" data-help={`What the add-on says about this value: ${p.note}`}>NOTE</span>}
      {lane && <span className="ub-plane" title={lane}>◆ {lane}</span>}
    </div>
  );
}

function CreateRow({ flash }: { flash: boolean }) {
  useBlenderLink((s) => s.rev);
  const kfRev = useKeyframes((s) => s.rev);
  const inspect = useBlender((s) => s.inspect);
  const inspecting = useBlender((s) => s.inspecting);
  const filter = useBlender((s) => s.filter);
  const picked = useBlender((s) => s.picked);
  const bindings = useBlender((s) => s.bindings);
  const live = useBlender((s) => s.live);
  const playing = useTransport((s) => s.playing);
  const song = useActiveSong();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [created, setCreated] = useState('');
  const p = useBlenderLink.getState().status?.primary ?? null;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const lanes = useMemo(() => blenderLanesByProperty(), [inspect, bindings, kfRev, song?.id]);
  const q = notchNorm(filter);
  const shown = useMemo(() => {
    const list = (inspect?.actors ?? []).map((a) => {
      const hit = !q || notchNorm(a.label).includes(q);
      return { a, props: a.properties.filter((x) => hit || notchNorm(x.name).includes(q) || notchNorm(x.component).includes(q)) };
    }).filter((x) => x.props.length);
    const bound = (x: (typeof list)[number]) => x.props.some((y) => lanes.has(unrealPickKey(x.a, y)));
    return [...list.filter(bound), ...list.filter((x) => !bound(x))];
  }, [inspect, q, lanes]);
  const readBlocked = !p ? 'Blender is not connected.' : inspecting ? 'Blender is reading its scene…' : live && playing ? 'Stop the transport first: reading a big scene holds Blender for a moment.' : '';
  const nPicked = Object.keys(picked).length;
  const createBlocked = !song ? 'Open a song first: the lanes are the song\'s.' : !nPicked ? 'Tick values first.' : '';
  const values = inspect?.actors.reduce((n, a) => n + a.properties.length, 0) ?? 0;
  const changed = !!inspect && !!p && !!p.levelVersion && !!inspect.levelVersion && p.levelVersion !== inspect.levelVersion;
  let empty = '';
  if (inspecting && !inspect) empty = 'reading the scene…';
  else if (!inspect) empty = p ? 'READ SCENE lists the objects of the open scene and the values that can take a lane.' : 'The scene can be read once Blender is connected.';
  else if (!values) empty = 'This scene has nothing that can take a lane.';
  else if (!shown.length) empty = `no object or value matches “${filter}”`;
  return (
    <div className={`ub-sec${flash ? ' ub-flash' : ''}`} data-blender-row="create">
      <div className="ub-row">
        <span className="ub-h" data-help-title="NEW LANES" data-help="Make lanes for values of the open scene from here. In Blender the same is one right-click on the value › New StruKture lane.">NEW LANES</span>
        <span className="ub-path" title={inspect ? openFile(inspect) : undefined}>{inspect ? openFile(inspect) : 'not read yet'}</span>
        <button className="ub-btn" disabled={!!readBlocked} onClick={() => run(inspectBlender())}
          data-help-title="READ SCENE" data-help="Ask Blender for the objects of its open scene and their values: transforms, lights, cameras, materials, shape keys, modifiers and your own custom properties. Read again after you add or rename something." data-help-disabled={readBlocked || undefined}>READ SCENE</button>
        {inspect && <span className="ub-dim">{plural(inspect.actors.length, 'object')} · {plural(values, 'value')}{inspect.truncated ? ' · more than fits: search in Blender instead' : ''}</span>}
        {changed && <span className="ub-warn">the scene changed in Blender: READ SCENE</span>}
      </div>
      {inspect && values > 0 && (
        <div className="ub-row">
          <input className="ub-search" placeholder="search objects and values" value={filter} onChange={(e) => setBlenderFilter(e.target.value)} data-help-title="Search" data-help="Show only objects and values whose names contain these letters." />
          <button className="ub-btn pink" disabled={!!createBlocked} onClick={() => { try { const r = createPickedBlenderLanes(); setCreated(`${plural(r.created.length, 'lane')} made${r.skipped.length ? ` · ${r.skipped.length} skipped (${r.skipped.map((s) => s.why).join('; ')})` : ''}`); } catch (e) { setCreated((e as Error).message); } }}
            data-help-title="NEW LANES" data-help="One KEYFRAMES lane for each ticked value, named for the object and the value; the numbers in its name are the range. Each starts with one key where the value is now, so nothing jumps. Ctrl+Z takes them all back."
            data-help-disabled={createBlocked || undefined}>NEW LANES{nPicked ? ` (${nPicked})` : ''}</button>
          {created && <span className="ub-note">{created}</span>}
        </div>
      )}
      {empty ? <div className="ub-dim">{empty}</div> : (
        <div className="ub-props">
          {shown.map(({ a, props: list }) => {
            const nBound = list.filter((x) => lanes.has(unrealPickKey(a, x))).length;
            const isOpen = open[a.path] ?? (!!q || nBound > 0 || shown.length <= 4);
            return (
              <div key={a.path}>
                <div className="ub-actor-head" onClick={() => setOpen({ ...open, [a.path]: !isOpen })} data-help-title="Object" data-help="Show or hide the values of this object.">
                  <span className="ub-caret">{isOpen ? '▾' : '▸'}</span>
                  <span className="ub-actor-name">{a.label}</span>
                  {a.hidden && <span className="ub-chip" data-help-title="hidden" data-help="Hidden in Blender: a lane drives it, but nothing shows until it is visible.">hidden</span>}
                  <span className="ub-dim">{plural(list.length, 'value')}{nBound ? ` · ${nBound} linked` : ''}</span>
                </div>
                {isOpen && list.map((x) => <PropertyRow key={`${x.component}|${x.name}`} object={a} p={x} lane={lanes.get(unrealPickKey(a, x))} />)}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ---------- 6. BAKE ----------

const BLOCK_TEXT = (why: string): string => {
  if (/^No (a )?Blender/i.test(why)) return 'Blender is not connected.';
  if (/^open a song/.test(why)) return 'Open a song first.';
  if (/baking already/.test(why)) return 'A bake is running.';
  if (/^stop the transport/.test(why)) return 'Stop the transport first: a bake holds Blender for a moment.';
  if (/binds no lane/.test(why)) return 'No lane of this song drives anything in the open file yet.';
  return why;
};

function BakeRow({ flash }: { flash: boolean }) {
  useBlender((s) => s.rev);
  useBlenderLink((s) => s.rev);
  useKeyframes((s) => s.rev);
  useMoods((s) => s.rev);
  useTransport((s) => s.playing);
  const projectFps = useSettings((s) => s.set.fps);
  const song = useActiveSong();
  const b = useBlender.getState();
  const st = useBlenderLink.getState().status;
  const p = st?.primary ?? null;
  const audioBlocked = !song ? '' : songChannel(song) !== 'stereo'
    ? `${song.name} carries timecode on its ${songChannel(song) === 'left' ? 'right' : 'left'} side, and Blender would play it with the music. Bake without audio and add the music side in Blender.`
    : song.missing || !song.source ? 'The song\'s audio file is missing: Relink audio… first.'
    : !song.fingerprint?.sha256 ? 'The song has no audio fingerprint yet; StruKture sends only the file the song was made from.' : '';
  const includeAudio = b.includeAudio && !audioBlocked;
  const blocked = blenderBakeBlocked(includeAudio);
  const project = unrealFps('project', projectFps);
  const report = song ? b.reports[song.id] : undefined;
  const baked = song ? blenderBakedSongs([song.id])[0] : undefined;
  // the stamp lives on the song's record (saved in the project): read fresh each render
  const stamp = song ? allSongData().get(song.id)?.blender?.bake : undefined;
  const req = b.bake ? st?.requests?.find((r) => r.id === b.bake!.id) : undefined;
  const pct = blenderBakePct();
  const stampLine = baked && stamp ? {
    stale: !!baked.stale,
    text: baked.stale === 'lanes' ? `baked ${baked.at} · the lanes changed since: BAKE again`
      : baked.stale === 'fps' ? `baked ${baked.at} at ${unrealFpsText(stamp.fps)} · TIMECODE runs at ${unrealFpsText(project)} now: BAKE again`
      : `baked ${baked.at} · the lanes have not changed since`,
  } : null;
  const ex = b.confirm?.existing;
  return (
    <div className={`ub-sec${flash ? ' ub-flash' : ''}`} data-blender-row="bake">
      <div className="ub-row">
        <span className="ub-h">BAKE</span>
        <span className="ub-path" data-help-title="Where BAKE writes" data-help="The keyframes go onto the linked values of this scene, in the open file. Nothing is saved: Ctrl+Z in Blender takes the bake back, and saving the file is yours.">into {song ? blenderSceneName(song) : 'the scene'}</span>
        <label className="ub-opt">FPS
          <select className="ub-select" value={b.fps} onChange={(e) => setBlenderBakeSettings({ fps: e.target.value as UnrealFpsChoice })}
            data-help-title="FRAME RATE" data-help="The frame rate BAKE sets in Blender. PROJECT is TIMECODE's rate (Settings › TIMECODE); use the rate the video will run at.">
            {UNREAL_FPS_CHOICES.map((c) => <option key={c} value={c}>{c === 'project' ? `PROJECT · ${unrealFpsText(project)}` : c}</option>)}
          </select>
        </label>
        <label className="ub-opt">START
          <select className="ub-select" value={b.startAt} onChange={(e) => setBlenderBakeSettings({ startAt: e.target.value === 'timecode' ? 'timecode' : 'song' })}
            data-help-title="START" data-help="SONG puts the start of the song on frame 1. TIMECODE puts it on the frame of the song's TC OFFSET, for a render that has to match the show's timecode by frame number.">
            <option value="song">SONG</option>
            <option value="timecode">TIMECODE</option>
          </select>
        </label>
        <label className="ub-opt">
          <input type="checkbox" checked={includeAudio} disabled={!!audioBlocked} onChange={(e) => setBlenderBakeSettings({ includeAudio: e.target.checked })}
            data-help-title="INCLUDE AUDIO" data-help="Put the song into Blender's video sequencer, on time with the keyframes, so playing the timeline there plays the music too. The file is sent once and kept for later bakes, only while the show is stopped."
            data-help-disabled={audioBlocked || undefined} /> INCLUDE AUDIO
        </label>
        <button className="ub-btn pink" disabled={!!blocked} onClick={() => run(bakeBlender({ includeAudio }))}
          data-help-title="BAKE" data-help="Write the linked lanes into Blender as keyframes: a few editable keys, the way the lane has them, checked at every frame, with the timeline set to the song. Keys that are there already are replaced only after you answer REPLACE."
          data-help-disabled={blocked ? BLOCK_TEXT(blocked) : undefined}>BAKE</button>
      </div>
      {b.bake && (
        <div className="ub-busy">
          <span className="ub-h">BAKE</span>
          <div className="ub-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><div style={{ width: `${pct}%` }} /></div>
          <span className="ub-pct">{pct} %</span>
          <span className="ub-dim">{req?.stage || (req?.state === 'sent' ? 'asked, waiting for Blender' : '')}</span>
          <button className="ub-btn small" onClick={() => run(cancelBlenderBake())} data-help-title="CANCEL" data-help="Stop the bake. Blender keeps the keyframes it had.">CANCEL</button>
        </div>
      )}
      {b.confirm && (
        <div className="ub-confirm">
          <span>{b.confirm.message || `${b.confirm.assetPath} has a bake already${ex ? ` — ${ex.songName}, baked ${ex.bakedAt ? unrealStampAt(ex.bakedAt) : 'before'}` : ''}`}. Replace {ex?.editedInSequencer ? 'them' : 'it'}?</span>
          <button className="ub-btn pink small" disabled={!p} onClick={() => run(answerBlenderConfirm(true))} data-help-title="REPLACE" data-help="Write this bake over the keyframes that are there. Only the linked values are touched, and Ctrl+Z in Blender brings the old keys back." data-help-disabled={p ? undefined : 'Blender is not connected.'}>REPLACE</button>
          <button className="ub-btn small" disabled={!p} onClick={() => run(answerBlenderConfirm(false))} data-help-title="KEEP" data-help="Leave the keyframes in Blender as they are; nothing is baked." data-help-disabled={p ? undefined : 'Blender is not connected.'}>KEEP</button>
        </div>
      )}
      {report && (
        <div className={`ub-report${report.ok ? '' : ' bad'}`}>
          {report.lines.map((l, i) => <div key={i} className={i ? 'ub-report-line' : 'ub-report-head'}>{l}</div>)}
          {report.notes.map((n, i) => <div key={`n${i}`} className="ub-report-note" data-help-title="Blender's note" data-help="What the add-on says about this bake.">Blender: {n}</div>)}
        </div>
      )}
      {stampLine && <div className={`ub-stamp${stampLine.stale ? ' stale' : ''}`} data-help-title="Baked lanes" data-help="Whether the lanes changed since this song's last bake. Keys are edited in StruKture; bake again to bring them over. A MOODS fader is not counted.">{stampLine.text}</div>}
      {b.error && !b.bake && <div className="ub-error">{b.error}</div>}
    </div>
  );
}

// ---------- the panel ----------

export function BlenderBridgePanel() {
  const ref = useRef<HTMLDivElement>(null);
  const focus = useViewFocus((s) => s.blender);
  const [flash, setFlash] = useState<{ row: UnrealRow } | null>(null);
  useBlenderLink((s) => s.rev);
  useEffect(() => {
    if (!focus) return;
    useViewFocus.setState({ blender: null });                 // taken: BLENDER BRIDGE opened later does not flash an old row
    setFlash({ row: focus.row });
  }, [focus]);
  useEffect(() => {
    if (!flash) return;
    ref.current?.querySelector(`[data-blender-row="${flash.row}"]`)?.scrollIntoView?.({ block: 'nearest' });
    const t = setTimeout(() => setFlash(null), 2400);
    return () => clearTimeout(t);
  }, [flash]);
  const fl = (row: UnrealRow) => flash?.row === row;
  return (
    <div className="ub-body ub-sized" ref={ref}>
      <ConnectionRow flash={fl('connection')} />
      {bridgeAvailable(BLENDER).ok && (
        <>
          <MoodsUp />
          <LiveRow flash={fl('live')} />
          <BindingsRow flash={fl('bindings')} />
          <CreateRow flash={fl('create')} />
          <BakeRow flash={fl('bake')} />
        </>
      )}
      <div className="ub-help">1 SWITCH ON · 2 in Blender press N in the 3D view › StruKture · 3 right-click a value › New StruKture lane, or NEW LANES here · 4 TEST LIVE and play · 5 BAKE. TEST LIVE changes nothing for good: switched off, every value goes back. BAKE writes keyframes; saving the file stays yours.</div>
    </div>
  );
}
