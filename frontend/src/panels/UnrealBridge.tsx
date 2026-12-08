/**
 * UNREAL BRIDGE [0.41.0]: Unreal Engine on this or another computer follows StruKture over the network — the connection
 * and the token, TEST LIVE (Unreal applies the lanes as StruKture plays them), the BINDINGS Unreal reports, CREATE LANES
 * from its level's properties and BAKE into a Level Sequence. The rules are in engine/unrealBridge.ts, the actions in
 * engine/unrealStore.ts, the native glue in engine/unrealLink.ts.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { useSettings } from '@/settings/settings';
import { useKeyframes } from '@/engine/keyframes';
import { useMoods } from '@/engine/moods';
import { useTransport } from '@/engine/clock';
import { allSongData, E, trackLabel } from '@/engine/state';
import { songChannel } from '@/engine/channel';
import { moodAmount } from '@/engine/lightactExport';
import { fmtRangeNumber, notchNorm } from '@/engine/notchBridge';
import { useViewFocus } from '@/engine/viewFocus';
import { unrealClockDrift, useUnrealLink } from '@/engine/unrealLink';
import { unrealBridgeAvailable, unrealTokenHint, type UnrealBindingRow, type UnrealRow } from '@/engine/unrealProtocol';
import {
  UNREAL_FPS_CHOICES, unrealAssetName, unrealClock, unrealConnLine, unrealFps, unrealFpsText, unrealLiveLine, unrealPickKey, unrealRefusalText, unrealStampAt,
  unrealSuggestedRange, unrealWhere, type UnrealFpsChoice, type UnrealLevelActor, type UnrealLevelProperty,
} from '@/engine/unrealBridge';
import {
  answerUnrealConfirm, bakePct, bakeUnreal, cancelUnrealBake, copyUnrealToken, createPickedUnrealLanes, inspectUnreal, openInUnreal, setPickedUnrealRange,
  setUnrealAssetName, setUnrealBakeSettings, setUnrealFilter, startUnrealLive, stopUnrealLive, togglePickedUnreal, unrealAssetFor, unrealBakeBlocked,
  unrealBakedSongs, unrealLanesByProperty, unrealLiveForMs, unrealMoodsUp, unrealValueNow, useUnreal,
} from '@/engine/unrealStore';
import './unrealBridge.css';

const run = (p: Promise<unknown>) => { void p.catch((e) => useUnreal.setState((s) => ({ error: (e as Error).message, rev: s.rev + 1 }))); };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** a transform property as StruKture Link names it (Location Z, Rotation.Yaw, Scale…): what a Stationary actor cannot move */
const UNREAL_TRANSFORM_PROP = /^(location|translation|position|rotation|scale)\b/i;

function useActiveSong() {
  useApp((s) => s.activeSong);
  const songs = useApp((s) => s.songs);
  return E.songId ? songs.find((x) => x.id === E.songId) : undefined;
}

// ---------- the caption ----------

export function UnrealBridgeCaption() {
  useUnreal((s) => s.rev);
  useUnrealLink((s) => s.rev);
  const pf = usePrefs((s) => s.unrealBridge);
  const u = useUnreal.getState();
  const st = useUnrealLink.getState().status;
  const avail = unrealBridgeAvailable();
  let text: string;
  if (!avail.ok) text = 'Unreal Engine · runs in the desktop app';
  else if (u.bake) text = `BAKE ${bakePct()} %${u.live ? ' · LIVE' : ''}`;
  else if (!pf.on) text = 'Unreal Engine · off — Settings › UNREAL BRIDGE';
  else if (!st?.running) text = 'Unreal Engine · not listening';
  else if (!st.primary) text = `${u.live ? 'LIVE · ' : ''}waiting for Unreal on ${unrealWhere(st)}:${st.port}`;
  else text = `${u.live ? 'LIVE · ' : ''}Unreal ${st.primary.host} · ${st.primary.project} › ${st.primary.level}`;
  return <span className="pcap small">{text}</span>;
}

// ---------- 1. the connection ----------

function openBridgeSettings(): void {
  const app = useApp.getState();
  app.setSettingsTab('unreal');
  app.openSettings(true);
}

function SettingsButton() {
  return <button className="ub-btn" onClick={openBridgeSettings} data-help-title="SETTINGS › UNREAL BRIDGE" data-help="Open Settings › UNREAL BRIDGE: pick the show network, switch the bridge on and copy the bridge token.">SETTINGS › UNREAL BRIDGE</button>;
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
  useUnrealLink((s) => s.rev);
  const pf = usePrefs((s) => s.unrealBridge);
  const song = useActiveSong();
  const st = useUnrealLink.getState().status;
  const avail = unrealBridgeAvailable();
  const line = unrealConnLine(st, pf, avail);
  const p = st?.primary ?? null;
  const songs = useApp((s) => s.songs);
  let body: React.ReactNode = null;
  if (!avail.ok) body = <div className="ub-sec ub-dim">{avail.reason}</div>;
  else if (!pf.on) body = (
    <div className="ub-row">
      <SettingsButton />
      <span className="ub-dim">The bridge stays off until you switch it on. It listens on the network you pick, port {pf.port}.</span>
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
      <div className="ub-note">In Unreal: Tools › StruKture Link › UNREAL BRIDGE — under Token, Paste the bridge token; leave Address on auto (or Pick {st.host} under StruKture computers heard, or type {st.addresses[0] ?? '127.0.0.1'}:{st.port}); Connect.</div>
      <div className="ub-row">
        <span className="ub-chip" data-help-title="TOKEN" data-help="This computer's bridge token, its last four characters. StruKture Link needs the whole token once — COPY TOKEN copies it.">TOKEN {unrealTokenHint(st.token) || '—'}</span>
        <button className="ub-btn" onClick={() => run(copyUnrealToken())} data-help-title="COPY TOKEN" data-help="Copy the bridge token to paste into StruKture Link on the Unreal computer. It is this computer's and stays across launches; Settings › UNREAL BRIDGE can make a new one.">COPY TOKEN</button>
      </div>
      {st.lastRefused && (
        <div className="ub-warn">Last refused: {st.lastRefused.address} — {unrealRefusalText(st.lastRefused.code)}, {Math.round(st.lastRefused.agoSec)} s ago{st.lastRefused.count > 1 ? ` (${st.lastRefused.count} tries)` : ''}</div>
      )}
    </>
  );
  else {
    const age = p.helloAgoSec ?? Infinity;
    const clock = unrealClock(p, unrealClockDrift());
    const otherSong = p.song && p.song !== E.songId;
    body = (
      <>
        <div className="ub-grid">
          <Cell k="PROJECT" v={`${p.project} › ${p.level}`} help="What Unreal has open: the project and the level StruKture Link drives." />
          <Cell k="UNREAL" v={p.engine || '?'} help="The Unreal Editor's version on that computer." />
          <Cell k="PLUGIN" v={`StruKture Link ${p.plugin || '?'}`} help="StruKture Link's version — its release notes say which StruKture it needs." />
          <Cell k="HEARD" v={Number.isFinite(age) ? `${age < 10 ? age.toFixed(1) : Math.round(age)} s ago` : 'not yet'} tone={age > 3 ? 'wait' : undefined} help="How long ago Unreal last said hello. It says it once a second; after 3 s of silence the bridge counts it as gone." />
          <Cell k="FROM" v={`${p.host} · ${p.address}`} help="The Unreal computer's name and its address on the show network." />
          <Cell k="BRIDGE" v={`${unrealWhere(st)}:${st.port}${st.beacon?.running ? ` · beacon UDP ${st.beacon.port}` : ''}`} help="The address and port Unreal connects to — type them in StruKture Link when its list does not show this computer." />
          <Cell k="CLOCK" v={clock.text.replace(/^CLOCK /, '')} tone={clock.tone === 'ok' ? 'ok' : clock.tone === 'bad' ? 'bad' : 'wait'} help="How well the bridge maps the Unreal computer's clock onto this one's. RTT: the best round trip of the last 8 s — the mapping is within half of it; under 5 ms on a wired show network, Wi-Fi is slower and jitters. Drift: how far the mapping moved in the last minute — a few ms between two computers is normal, Unreal measures again every second." />
        </div>
        <div className="ub-row">
          {p.fake && <span className="ub-chip fake" data-help-title="TEST CLIENT" data-help="This is unreal_bridge_fake.py, the test client: it checks the network, the token and the protocol. Its bake answers are never stamped and SHOW CHECK ignores what it reports.">TEST CLIENT</span>}
          {st.watchers.length > 0 && (
            <span className="ub-chip" data-help-title="WATCHING" data-help="Another Unreal paired with the same token: it follows the playhead and the lanes, but is never asked to bake or to report its level. A later Unreal set to drive can take over.">+{st.watchers.length} WATCHING</span>
          )}
          {st.watchers.length > 0 && <span className="ub-dim">{st.watchers.map((w) => `${w.host}${w.fake ? ' (TEST CLIENT)' : ''}`).join(' · ')}</span>}
        </div>
        {otherSong && <div className="ub-dim">Unreal still has the lanes of {songs.find((s) => s.id === p.song)?.name ?? 'another song'} — the active song's arrive in a moment</div>}
      </>
    );
  }
  return (
    <div className={`ub-sec${flash ? ' ub-flash' : ''}`} data-unreal-row="connection">
      <div className="ub-strip">
        <span className={`ub-dot ub-${line.tone}`} />
        <span className="ub-strip-text" data-help-title="The connection" data-help="Whether an Unreal is paired with the bridge and what it last said: its computer, project and level, Unreal's and StruKture Link's versions, and how long ago it said hello. It says hello every second; after 3 s of silence it counts as gone.">{line.text}</span>
        <span className="ub-strip-song" data-help-title="The song" data-help="The active song: its lanes, tempo map and length are what Unreal plays and bakes. Switch songs in the set list.">{song ? `♪ ${song.name}` : 'no song open'}</span>
      </div>
      {body}
    </div>
  );
}

// ---------- 2. MOODS UP ----------

function MoodsUp() {
  useMoods((s) => s.rev);
  useKeyframes((s) => s.rev);
  useUnreal((s) => s.bindings);
  useUnreal((s) => s.inspect);
  const reach = unrealMoodsUp();
  if (!reach.length) return null;
  const each = reach.map((r) => `${r.mood.name} ${moodAmount(r.mood.weight)} — ${plural(r.lanes.length, 'lane')}`);
  const title = reach.map((r) => `${r.mood.name}: ${r.lanes.map((l) => l.label).join(', ')}`).join('\n');
  return (
    <div className="ub-moods" title={title} data-help-title="MOODS UP" data-help="Moods that are up reshape lanes Unreal binds: TEST LIVE shows them at once and BAKE writes them in, as StruKture plays them now. Pull a fader to 0 to bake the keys alone.">
      MOODS UP · in what Unreal plays and bakes: {each.join(' · ')}. Unreal gets what StruKture plays now — pull a fader to 0 to bake the keys alone.
    </div>
  );
}

// ---------- 3. TEST LIVE ----------

function LiveRow({ flash }: { flash: boolean }) {
  useUnrealLink((s) => s.rev);
  const live = useUnreal((s) => s.live);
  const liveAgain = useUnreal((s) => s.liveAgain);
  const st = useUnrealLink.getState().status;
  const running = !!st?.running;
  const ll = unrealLiveLine(st, live, unrealLiveForMs());
  const can = running || live;
  return (
    <div className={`ub-sec${flash ? ' ub-flash' : ''}`} data-unreal-row="live">
      <div className="ub-row">
        <span className="ub-h">TEST LIVE</span>
        <div className={`mini-toggle${live ? ' on' : ''}`} role="switch" aria-checked={live} aria-disabled={can ? undefined : 'true'}
          onClick={() => { if (!can) return; run(live ? stopUnrealLive() : startUnrealLive()); }}
          data-help-title="TEST LIVE" data-help="On: Unreal applies the lanes to its actors as StruKture plays them — play, pause, seek, loops and the tempo slider — and shows a KEYFRAMES or MOODS change at once. Off: Unreal lets go and puts the actors back as they were."
          data-help-disabled={can ? undefined : 'Switch the bridge on in Settings › UNREAL BRIDGE first.'}><div /></div>
        <span className="ub-dim">{live ? 'on' : 'off'}</span>
        <span className={`ub-dot ub-${ll.tone}`} />
        <span className="ub-live-line" data-help-title="What Unreal reports" data-help="What Unreal says once a second while TEST LIVE is on: lanes applied, lanes whose actor it cannot find, its frame rate, FEED (how steady the playhead reaches it) and APPLIED (how far what it drew was from what StruKture's speakers played; under one frame is in sync; — for up to about 1.5 s after a play, a seek, a loop wrap or a song change: Unreal reports once a second, and a report within half a second of the jump is not judged — not a fault).">{ll.text}</span>
        {liveAgain && !live && (
          <button className="ub-btn pink" onClick={() => run(startUnrealLive())} data-help-title="TEST LIVE AGAIN" data-help="StruKture stopped unexpectedly while TEST LIVE was on, and Unreal holds its last pose. Switch TEST LIVE on again to follow the playhead from here.">TEST LIVE AGAIN</button>
        )}
      </div>
    </div>
  );
}

// ---------- 4. BINDINGS ----------

const STATUS_CHIPS: Record<string, { label: string; cls: string; help: (r: UnrealBindingRow) => string }> = {
  ok: { label: 'OK', cls: 'ok', help: () => 'Unreal found the actor and its property and applies the lane.' },
  'no-actor': { label: 'NO ACTOR', cls: 'bad', help: () => 'Unreal has no actor of that name in its level: rename the lane to an actor CREATE LANES lists, or open the level that has it.' },
  problem: { label: 'PROBLEM', cls: 'warn', help: (r) => `Unreal found the actor but cannot drive the property: ${r.note || 'see the LOG'}.` },
  'no-keys': { label: 'NO KEYS', cls: '', help: () => 'The lane has no keys and no constant value: Unreal holds the property where it is.' },
  unbound: { label: 'NOT BOUND', cls: '', help: () => 'Unreal knows the lane but binds it to nothing — name it "Actor › Property [lo..hi]" or bind it in StruKture Link.' },
};

function BindingsRow({ flash }: { flash: boolean }) {
  useUnrealLink((s) => s.rev);
  useKeyframes((s) => s.rev);
  const bindings = useUnreal((s) => s.bindings);
  const song = useActiveSong();
  const [, setTick] = useState(0);
  const st = useUnrealLink.getState().status;
  const rows = bindings && song && bindings.song === song.id ? bindings.rows : null;
  useEffect(() => {
    if (!rows?.length) return;
    const t = setInterval(() => setTick((n) => n + 1), 250);
    return () => clearInterval(t);
  }, [rows?.length]);
  // rows sharing a parameter group sit together, in the order their group first appears
  const ordered = useMemo(() => {
    if (!rows) return [];
    const out: UnrealBindingRow[] = [];
    for (const r of rows) {
      if (out.includes(r)) continue;
      if (r.groupId) out.push(...rows.filter((x) => x.groupId === r.groupId));
      else out.push(r);
    }
    return out;
  }, [rows]);
  const ageSec = st?.summaries?.bindings?.agoSec ?? (bindings ? (Date.now() - bindings.at) / 1000 : 0);
  let empty = '';
  if (!song) empty = 'open a song — the lanes are the song\'s';
  else if (!st?.primary && !bindings) empty = 'Unreal reports its bindings here once it is paired.';
  else if (!rows) empty = 'waiting for Unreal\'s bindings…';
  else if (!rows.length) empty = `No lane of ${song.name} names an Unreal actor yet — CREATE LANES below, or name a lane “Actor › Property [lo..hi]”.`;
  return (
    <div className={`ub-sec${flash ? ' ub-flash' : ''}`} data-unreal-row="bindings">
      <div className="ub-row">
        <span className="ub-h" data-help-title="BINDINGS" data-help="Every lane Unreal binds to an actor, as Unreal reports it: the lane, its target (Actor › Property), the range the lane's 0…1 maps onto and where that range comes from, whether it works, and the value now.">BINDINGS{rows?.length ? ` · ${rows.length}` : ''}</span>
        {bindings?.fake && <span className="ub-chip fake" data-help-title="TEST CLIENT" data-help="These bindings come from unreal_bridge_fake.py, the test client: SHOW CHECK ignores them and nothing is remembered on the song.">TEST CLIENT</span>}
      </div>
      {empty ? <div className="ub-dim">{empty}</div> : (
        <table className="ub-table">
          <thead><tr><th>LANE</th><th>UNREAL TARGET</th><th>RANGE</th><th>FROM</th><th>STATUS</th><th>VALUE</th><th>UNREAL</th></tr></thead>
          <tbody>
            {ordered.map((r) => {
              const i = E.kfTracks.findIndex((t) => t.id === r.laneId);
              const name = i >= 0 ? trackLabel(E.kfTracks[i], i) : r.lane;
              const chip = STATUS_CHIPS[r.status] ?? STATUS_CHIPS.unbound;
              const now = unrealValueNow(r.laneId, r.lo, r.hi, r.integer);
              return (
                <tr key={r.laneId} className={r.groupId ? 'grouped' : undefined} data-unreal-lane={r.laneId}>
                  <td>
                    {r.groupId && <span className="ub-chip" data-help-title="Parameter group" data-help="A parameter group (a vector or a colour) Unreal binds as one property.">▣</span>}{' '}
                    <button className="ub-lane" title={name} onClick={() => { void import('@/engine/mcpView').then((m) => m.showInApp({ lane: r.laneId })); }} data-help-title="Show the lane" data-help="Select this lane in KEYFRAMES.">{name}</button>
                  </td>
                  <td title={r.target}>{r.target}</td>
                  <td>{fmtRangeNumber(r.lo)}..{fmtRangeNumber(r.hi)}</td>
                  <td>{r.rangeFrom}</td>
                  <td><span className={`ub-chip ${chip.cls}`} data-help-title={chip.label} data-help={chip.help(r)}>{chip.label}</span></td>
                  <td data-help-title="VALUE" data-help="What StruKture's speakers play now on this lane (the moods that are up included), in the property's own units.">{now == null ? '—' : r.integer ? String(now) : now.toFixed(3)}</td>
                  <td data-help-title="UNREAL" data-help="The value Unreal last applied and how old that report is — the same as VALUE when TEST LIVE is on and in sync.">{r.value == null ? '—' : `${r.value.toFixed(3)} · ${ageSec.toFixed(1)} s ago`}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

// ---------- 5. CREATE LANES ----------

function RangeInput({ value, onCommit, help }: { value: number; onCommit: (v: number) => void; help: string }) {
  const [text, setText] = useState(fmtRangeNumber(value));
  useEffect(() => { setText(fmtRangeNumber(value)); }, [value]);
  const commit = () => { const v = Number(text); if (text.trim() !== '' && Number.isFinite(v)) onCommit(v); else setText(fmtRangeNumber(value)); };
  return <input className="ub-num ub-rng" value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} data-help-title="Range" data-help={help} />;
}

function PropertyRow({ actor, p, lane }: { actor: UnrealLevelActor; p: UnrealLevelProperty; lane: string | undefined }) {
  const key = unrealPickKey(actor, p);
  const pick = useUnreal((s) => s.picked[key]);
  const r = unrealSuggestedRange(p);
  return (
    <div className={`ub-prop${lane ? ' bound' : ''}`}>
      <input type="checkbox" checked={!!pick} disabled={!!lane} onChange={() => togglePickedUnreal(actor, p)}
        data-help-title="Pick for CREATE LANES"
        data-help={lane ? `A lane drives it already: ${lane}.` : 'Tick the properties to animate, then CREATE LANES: one KEYFRAMES lane each, named for the actor, the property and its range, with one key at its current value.'}
        data-help-disabled={lane ? `A lane drives it already: ${lane}.` : undefined} />
      <span className="ub-pname" title={p.path}>{p.ambiguous ? <><span className="ub-dim">{p.component} › </span>{p.name}</> : p.name}</span>
      <span className="ub-pval" title="the value Unreal reports now">{p.value == null ? '—' : `${p.integer ? Math.round(p.value) : Number(p.value.toFixed(3))}${p.units ? ` ${p.units}` : ''}`}</span>
      {pick
        ? <span className="ub-prange edit">
            <RangeInput value={pick.lo} onCommit={(v) => setPickedUnrealRange(key, { lo: v })} help="The property's value when the lane is at 0 — it goes into the lane's name as [lo..hi]. Higher than the other end runs the property backwards." />..
            <RangeInput value={pick.hi} onCommit={(v) => setPickedUnrealRange(key, { hi: v })} help="The property's value when the lane is at 1." />
          </span>
        : <span className="ub-prange" title={`the range CREATE LANES gives it: ${r.from}`}>{fmtRangeNumber(r.lo)}..{fmtRangeNumber(r.hi)}</span>}
      {p.integer && <span className="ub-chip" data-help-title="WHOLE NUMBER" data-help="Unreal sets it as a whole number: the lane's value is rounded there.">WHOLE NUMBER</span>}
      {/* a Static actor changes in no game or render at all; a Stationary one only keeps its place — its light's intensity
          and colour do animate, and what else StruKture Link knows about a property comes as its NOTE */}
      {actor.mobility === 'Static' && <span className="ub-chip warn" data-help-title="STATIC" data-help="Its mobility is Static: it changes in the editor, but not in a game or a render — set it to Movable in its Details panel, then RE-READ.">STATIC</span>}
      {actor.mobility === 'Stationary' && UNREAL_TRANSFORM_PROP.test(p.name) && <span className="ub-chip warn" data-help-title="STATIONARY" data-help="Its mobility is Stationary: its Location, Rotation and Scale move in the editor, but not in a game or a render — set it to Movable in its Details panel, then RE-READ.">STATIONARY</span>}
      {p.note && <span className="ub-chip warn" data-help-title="Unreal's note" data-help={`What StruKture Link says about this property: ${p.note}`}>NOTE</span>}
      {lane && <span className="ub-plane" title={lane}>◆ {lane}</span>}
    </div>
  );
}

function CreateRow({ flash }: { flash: boolean }) {
  useUnrealLink((s) => s.rev);
  const kfRev = useKeyframes((s) => s.rev);
  const inspect = useUnreal((s) => s.inspect);
  const inspecting = useUnreal((s) => s.inspecting);
  const filter = useUnreal((s) => s.filter);
  const picked = useUnreal((s) => s.picked);
  const bindings = useUnreal((s) => s.bindings);
  const live = useUnreal((s) => s.live);
  const playing = useTransport((s) => s.playing);
  const song = useActiveSong();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [created, setCreated] = useState('');
  const st = useUnrealLink.getState().status;
  const p = st?.primary ?? null;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const lanes = useMemo(() => unrealLanesByProperty(), [inspect, bindings, kfRev, song?.id]);
  const q = notchNorm(filter);
  const shown = useMemo(() => {
    const list = (inspect?.actors ?? []).map((a) => {
      const hit = !q || notchNorm(a.label).includes(q) || notchNorm(a.name).includes(q);
      return { a, props: a.properties.filter((x) => hit || notchNorm(x.name).includes(q) || notchNorm(x.component).includes(q)) };
    }).filter((x) => x.props.length);
    const bound = (x: { a: UnrealLevelActor; props: UnrealLevelProperty[] }) => x.props.some((y) => lanes.has(unrealPickKey(x.a, y)));
    return [...list.filter(bound), ...list.filter((x) => !bound(x))];
  }, [inspect, q, lanes]);
  const reReadBlocked = !p ? 'No Unreal drives the panel.' : inspecting ? 'Unreal is reading its level…' : live && playing ? 'Stop the transport first — reading the level stalls Unreal for a moment.' : '';
  const nPicked = Object.keys(picked).length;
  const createBlocked = !song ? 'Open a song first — the lanes are the song\'s.' : !nPicked ? 'Tick properties first.' : '';
  const linked = new Set(lanes.values()).size;
  const props = inspect?.actors.reduce((n, a) => n + a.properties.length, 0) ?? 0;
  const levelChanged = !!inspect && !!p && !!p.levelVersion && !!inspect.levelVersion && p.levelVersion !== inspect.levelVersion;
  let empty = '';
  if (inspecting && !inspect) empty = 'reading the level…';
  else if (!inspect) empty = p ? 'RE-READ asks Unreal for the actors and keyable properties of its open level.' : 'RE-READ asks Unreal for its level once it is paired.';
  else if (!inspect.actors.some((a) => a.properties.length)) empty = 'Unreal\'s level has no actor with a keyable number property.';
  else if (!shown.length) empty = `no actor or property matches “${filter}”`;
  return (
    <div className={`ub-sec${flash ? ' ub-flash' : ''}`} data-unreal-row="create">
      <div className="ub-row">
        <span className="ub-h">LEVEL</span>
        <span className="ub-path" title={inspect ? `${inspect.project} › ${inspect.level}` : undefined}>{inspect ? `${inspect.project} › ${inspect.level}` : 'not read yet'}</span>
        <button className="ub-btn" disabled={!!reReadBlocked} onClick={() => run(inspectUnreal())}
          data-help-title="RE-READ" data-help="Ask Unreal for the actors of its open level and their keyable number properties — after you add, rename or move an actor in Unreal." data-help-disabled={reReadBlocked || undefined}>RE-READ</button>
        {inspect && <span className="ub-dim">{plural(inspect.actors.length, 'actor')} · {plural(props, 'property', 'properties')}{inspect.fake ? ' · from the TEST CLIENT' : ''}</span>}
        {levelChanged && <span className="ub-warn">the level changed in Unreal — RE-READ</span>}
      </div>
      {inspect && inspect.actors.length > 0 && (
        <div className="ub-row">
          <span className="ub-h">PROPERTIES</span>
          <input className="ub-search" placeholder="search actors and properties" value={filter} onChange={(e) => setUnrealFilter(e.target.value)} data-help-title="Search" data-help="Narrow the list to actors, components and properties whose names contain these letters." />
          <button className="ub-btn pink" disabled={!!createBlocked} onClick={() => { try { const r = createPickedUnrealLanes(); setCreated(`${plural(r.created.length, 'lane')} created${r.skipped.length ? ` · ${r.skipped.length} skipped (${r.skipped.map((s) => s.why).join('; ')})` : ''}`); } catch (e) { setCreated((e as Error).message); } }}
            data-help-title="CREATE LANES" data-help="One KEYFRAMES lane for each ticked property, named “Actor › Property [lo..hi]” (“Actor › Component › Property [lo..hi]” when the actor has two properties of that name) — the name is the link, the range maps the lane's 0…1 onto the property. Each starts with one key at the property's current value. One undo step (Ctrl+Z takes them all back)."
            data-help-disabled={createBlocked || undefined}>CREATE LANES{nPicked ? ` (${nPicked})` : ''}</button>
          <span className="ub-dim" data-help-title="Linked" data-help="Lanes of this song that read as one of the level's properties.">{linked} linked</span>
          {created && <span className="ub-note">{created}</span>}
        </div>
      )}
      {empty ? <div className="ub-dim">{empty}</div> : (
        <div className="ub-props">
          {shown.map(({ a, props: list }) => {
            const nBound = list.filter((x) => lanes.has(unrealPickKey(a, x))).length;
            const isOpen = open[a.path] ?? (!!q || nBound > 0 || shown.length <= 6);
            return (
              <div key={a.path}>
                <div className="ub-actor-head" onClick={() => setOpen({ ...open, [a.path]: !isOpen })} data-help-title="Actor" data-help="Show or hide this actor's keyable properties.">
                  <span className="ub-caret">{isOpen ? '▾' : '▸'}</span>
                  <span className="ub-actor-name">{a.label}</span>
                  {a.hidden && <span className="ub-chip" data-help-title="hidden" data-help="Hidden in the level: the lane drives it, but nothing shows until it is visible.">hidden</span>}
                  <span className="ub-dim">{plural(list.length, 'property', 'properties')}{nBound ? ` · ${nBound} linked` : ''}</span>
                </div>
                {isOpen && list.map((x) => <PropertyRow key={`${x.component}|${x.name}`} actor={a} p={x} lane={lanes.get(unrealPickKey(a, x))} />)}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ---------- 6. BAKE ----------

function AssetInput({ value, disabled }: { value: string; disabled: boolean }) {
  const [text, setText] = useState(value);
  useEffect(() => { setText(value); }, [value]);
  const commit = () => { if (text.trim() && text !== value) setUnrealAssetName(text); else setText(value); };
  return <input className="ub-text" value={text} disabled={disabled} spellCheck={false} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
    data-help-title="ASSET" data-help="The Level Sequence's name. StruKture Link puts it in its own folder (its settings say which), and the report says the whole path. Letters, digits, - and _; other characters become _." />;
}

const BLOCK_TEXT = (why: string): string => {
  if (/^No Unreal/.test(why)) return 'No Unreal drives the panel — connect StruKture Link first.';
  if (/^open a song/.test(why)) return 'Open a song first.';
  if (/baking already/.test(why)) return 'A bake is running.';
  if (/^stop the transport/.test(why)) return 'Stop the transport first — a bake stalls Unreal for seconds.';
  if (/^Unreal binds no lane/.test(why)) return 'Unreal reports no lane of this song bound to an actor.';
  return why;
};

function BakeRow({ flash }: { flash: boolean }) {
  useUnreal((s) => s.rev);
  useUnrealLink((s) => s.rev);
  useKeyframes((s) => s.rev);
  useMoods((s) => s.rev);
  useTransport((s) => s.playing);
  const projectFps = useSettings((s) => s.set.fps);
  const song = useActiveSong();
  const u = useUnreal.getState();
  const st = useUnrealLink.getState().status;
  const p = st?.primary ?? null;
  const audioBlocked = !song ? '' : songChannel(song) !== 'stereo'
    ? `${song.name} carries timecode on its ${songChannel(song) === 'left' ? 'right' : 'left'} side — Unreal would play it with the music. Bake without audio and import the music side in Unreal.`
    : song.missing || !song.source ? 'The song\'s audio file is missing — Relink audio… first.'
    : !song.fingerprint?.sha256 ? 'The song has no audio fingerprint yet — StruKture sends only the file the song was made from.' : '';
  const includeAudio = u.includeAudio && !audioBlocked;
  const blocked = unrealBakeBlocked(includeAudio);
  const project = unrealFps('project', projectFps);
  const report = song ? u.reports[song.id] : undefined;
  const baked = song ? unrealBakedSongs([song.id])[0] : undefined;
  // the stamp lives on the song's record (saved in the project): read fresh each render
  const stamp = song ? allSongData().get(song.id)?.unreal?.bake : undefined;
  const req = u.bake ? st?.requests?.find((r) => r.id === u.bake!.id) : undefined;
  const pct = bakePct();
  const moodsNow = useMoods.getState().moods;
  const stampLine = baked && stamp ? (() => {
    let text = baked.stale === 'lanes' ? `baked ${baked.at} · the lanes changed since — BAKE again`
      : baked.stale === 'fps' ? `baked ${baked.at} at ${unrealFpsText(stamp.fps)} · TIMECODE runs at ${unrealFpsText(project)} now — BAKE again`
      : `baked ${baked.at} · the lanes have not changed since`;
    for (const m of stamp.moods) {
      const now = moodsNow.find((x) => x.name === m.name)?.weight ?? 0;
      if (Math.abs(now - m.weight) > 1e-9) text += ` · baked with ${m.name} at ${moodAmount(m.weight)}; it is at ${moodAmount(now)} now`;
    }
    return { text, stale: !!baked.stale };
  })() : null;
  const ex = u.confirm?.existing;
  return (
    <div className={`ub-sec${flash ? ' ub-flash' : ''}`} data-unreal-row="bake">
      <div className="ub-row">
        <span className="ub-h">BAKE</span>
        <label className="ub-opt">ASSET <AssetInput value={song ? unrealAssetFor(song) : unrealAssetName('', 'Song')} disabled={!song} /></label>
        <label className="ub-opt">FPS
          <select className="ub-select" value={u.fps} onChange={(e) => setUnrealBakeSettings({ fps: e.target.value as UnrealFpsChoice })}
            data-help-title="FRAME RATE" data-help="The Level Sequence's frame rate. PROJECT is TIMECODE's rate (Settings › TIMECODE). BAKE places steps and cuts between frames at this rate and checks every frame — use the rate the show runs at.">
            {UNREAL_FPS_CHOICES.map((c) => <option key={c} value={c}>{c === 'project' ? `PROJECT · ${unrealFpsText(project)}` : c}</option>)}
          </select>
        </label>
        <label className="ub-opt">START
          <select className="ub-select" value={u.startAt} onChange={(e) => setUnrealBakeSettings({ startAt: e.target.value === 'timecode' ? 'timecode' : 'song' })}
            data-help-title="START" data-help="Where the Level Sequence's time starts: SONG at 00:00:00:00 on the song's first beat of audio; TIMECODE at the song's TC OFFSET, so it lines up with StruKture's TIMECODE OUT when Unreal chases it.">
            <option value="song">SONG</option>
            <option value="timecode">TIMECODE</option>
          </select>
        </label>
        <label className="ub-opt">
          <input type="checkbox" checked={includeAudio} disabled={!!audioBlocked} onChange={(e) => setUnrealBakeSettings({ includeAudio: e.target.checked })}
            data-help-title="INCLUDE AUDIO" data-help="Put the song's audio file into the Level Sequence as an audio track. StruKture sends the file over the bridge once (Unreal imports it as /Game/StruKture/Audio/<Song>_Audio and keeps it for later bakes), and only while the show is stopped."
            data-help-disabled={audioBlocked || undefined} /> INCLUDE AUDIO
        </label>
        <button className="ub-btn pink" disabled={!!blocked} onClick={() => run(bakeUnreal({ includeAudio }))}
          data-help-title="BAKE" data-help="Ask Unreal to write the Level Sequence: every lane it binds as keys (each StruKture segment exactly, the moods that are up included), checked at every frame. A sequence of that name is replaced only after you answer REPLACE."
          data-help-disabled={blocked ? BLOCK_TEXT(blocked) : undefined}>BAKE</button>
      </div>
      {u.bake && (
        <div className="ub-busy">
          <span className="ub-h">BAKE</span>
          <div className="ub-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><div style={{ width: `${pct}%` }} /></div>
          <span className="ub-pct">{pct} %</span>
          <span className="ub-dim">{req?.stage || (req?.state === 'sent' ? 'asked — waiting for Unreal' : '')}</span>
          <button className="ub-btn small" onClick={() => run(cancelUnrealBake())} data-help-title="CANCEL" data-help="Stop the bake. Unreal keeps nothing half-written.">CANCEL</button>
        </div>
      )}
      {u.confirm && (
        <div className="ub-confirm">
          <span>{u.confirm.assetPath} exists in Unreal{ex ? ` — it holds ${ex.songName} from ${ex.project}, baked ${ex.bakedAt ? unrealStampAt(ex.bakedAt) : 'before'}${ex.editedInSequencer ? ', edited in Sequencer since' : ''}` : ''}. Replace it?</span>
          <button className="ub-btn pink small" disabled={!p} onClick={() => run(answerUnrealConfirm(true))} data-help-title="REPLACE" data-help="Replace that Level Sequence with this bake. StruKture Link keeps the old one as <name>_prev." data-help-disabled={p ? undefined : 'Unreal is not connected.'}>REPLACE</button>
          <button className="ub-btn small" disabled={!p} onClick={() => run(answerUnrealConfirm(false))} data-help-title="KEEP IT" data-help="Keep the Level Sequence Unreal has; nothing is baked." data-help-disabled={p ? undefined : 'Unreal is not connected.'}>KEEP IT</button>
        </div>
      )}
      {report && (
        <div className={`ub-report${report.ok ? '' : ' bad'}`}>
          {report.lines.map((l, i) => <div key={i} className={i ? 'ub-report-line' : 'ub-report-head'}>{l}</div>)}
          {report.notes.length > 0 && (
            <div data-help-title="Unreal's notes" data-help="What Unreal says about the bake — for example a light it cannot animate until it is set to Movable.">
              {report.notes.map((n, i) => <div key={i} className="ub-report-note">Unreal: {n}</div>)}
            </div>
          )}
          {report.ok && p && report.assetPath && (
            <button className="ub-btn small" disabled={u.live && useTransport.getState().playing} onClick={() => run(openInUnreal(report.assetPath))}
              data-help-title="OPEN IN UNREAL" data-help="Ask Unreal to open the baked Level Sequence in Sequencer."
              data-help-disabled={u.live && useTransport.getState().playing ? 'Stop the transport first — opening Sequencer takes over Unreal\'s editor.' : undefined}>OPEN IN UNREAL</button>
          )}
        </div>
      )}
      {stampLine && (
        <div className={`ub-stamp${stampLine.stale ? ' stale' : ''}`} data-help-title="Baked lanes" data-help="Whether the lanes Unreal baked changed since the bake. A MOODS fader is not counted: the bake keeps the moods as they were when it was made.">{stampLine.text}</div>
      )}
      {u.error && !u.bake && <div className="ub-error">{u.error}</div>}
    </div>
  );
}

// ---------- the panel ----------

export function UnrealBridgePanel() {
  const ref = useRef<HTMLDivElement>(null);
  const focus = useViewFocus((s) => s.unreal);
  const [flash, setFlash] = useState<{ row: UnrealRow } | null>(null);
  useUnrealLink((s) => s.rev);
  useEffect(() => {
    if (!focus) return;
    useViewFocus.setState({ unreal: null });                  // taken: UNREAL BRIDGE opened later does not flash an old row
    setFlash({ row: focus.row });
  }, [focus]);
  useEffect(() => {
    if (!flash) return;
    ref.current?.querySelector(`[data-unreal-row="${flash.row}"]`)?.scrollIntoView?.({ block: 'nearest' });
    const t = setTimeout(() => setFlash(null), 2400);
    return () => clearTimeout(t);
  }, [flash]);
  const avail = unrealBridgeAvailable();
  const fl = (row: UnrealRow) => flash?.row === row;
  return (
    <div className="ub-body" ref={ref}>
      <ConnectionRow flash={fl('connection')} />
      {avail.ok && (
        <>
          <MoodsUp />
          <LiveRow flash={fl('live')} />
          <BindingsRow flash={fl('bindings')} />
          <CreateRow flash={fl('create')} />
          <BakeRow flash={fl('bake')} />
        </>
      )}
      <div className="ub-help">1 Settings › UNREAL BRIDGE: pick the show network, switch it on, COPY the token · 2 in Unreal: Tools › StruKture Link › UNREAL BRIDGE, Paste the token, Connect · 3 CREATE LANES · 4 TEST LIVE and play · 5 BAKE. TEST LIVE saves nothing it moves — switch it off and the actors go back; BAKE writes a Level Sequence.</div>
    </div>
  );
}
