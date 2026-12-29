import { Fragment, useEffect, useState } from 'react';
import { addMapping, addResolume, compiledGateOf, DEFAULT_TARGETS, destFor, parseDmxAddr, parseMidiAddr, removeMapping, resetMappingAddress, routeActive, routeArgType, routeIntsOf, routeKindChoice, routeSourceMissing, routeSources, setRouteArgType, setRouteGate, setRouteKind, setRouteResponse, setRouteScope, updateMapping, useRouting, type Mapping, type RouteKindChoice } from '@/engine/routing';
import { intText } from '@/engine/routeInts';
import { groupPath, laneFlaggedBy } from '@/engine/kfGroups';
import { artnetPortAddress, artnetPortLabel, artnetTarget, artnetUniverseCount } from '@/engine/artnet';
import { useNotes } from '@/engine/notes';
import { useKeyframes } from '@/engine/keyframes';
import { useBands } from '@/engine/bands';
import { useApp } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { wsSize, wsX, wsY } from '@/shell/wsRef';
import { refFor } from './Perform';
import { useCommitFrame } from '@/shell/commitFrame';
import { RouteResponseEditor } from './RouteResponseEditor';
import { RouteDuplicateEditor } from './RouteDuplicateEditor';
import { gateChipState, RouteGateEditor } from './RouteGateEditor';
import { RouteOverrideStrip, RouteReadout } from './RouteOverride';
import { responseShapeName } from '@/engine/routeResponse';
import { useViewFocus } from '@/engine/viewFocus';
import { routeOverrideOf, useRouteOverrides } from '@/engine/routeOverride';
import { midiStarted, useMidi } from '@/engine/midi';
import { noteName, parseMidiNoteAddr } from '@/engine/noteOut';
import type { CompiledGate } from '@/engine/routeGate';

export const KIND_HELP = 'How this route leaves: OSC, MIDI CC (a controller value 0–127 at every send), MIDI NOTE (one note per GATE opening, velocity from the value) or DMX (an Art-Net channel).';

/**
 * Where a MIDI route's messages go — Settings › MIDI › Output device — and why nothing goes [0.42.0]. A CC route still goes
 * to the first port while the output is None (as it always has — now said on the row); a MIDI NOTE route never does.
 * What the settings and the GATE alone decide is said before Web MIDI has started: the port list waits for it, and a CC
 * route sends through ROUTING's own MIDI access all the while.
 */
function midiDest(m: Mapping, cg: CompiledGate | null, outputs: string[], midiOut: string) {
  const none = !midiOut || midiOut === 'None';
  const connected = !none && outputs.includes(midiOut);
  const started = midiStarted();
  if (routeKindChoice(m) === 'MIDI NOTE') {
    const n = parseMidiNoteAddr(m.addr);
    if (!n) return <div className="rt-dest warn" title='a MIDI NOTE address reads "MIDI NOTE 36 · ch 10" — note 0–127, channel 1–16; nothing is sent until it does · ↺ picks the next free note'>→ MIDI NOTE — address not understood</div>;
    if (none) return <div className="rt-dest warn" title="Settings › MIDI › Output device — notes never go to a port you did not choose">→ MIDI output is None — no note is sent (Settings › MIDI)</div>;
    if (cg && !cg.trigger) return <div className="rt-dest warn" title={cg.problem ?? 'nothing opens its GATE'}>→ needs a GATE — a MIDI NOTE route plays one note per GATE opening</div>;
    if (!started) return <div className="rt-dest" title={`Web MIDI opens ahead of the first note, as soon as this route is on in the song that plays — then this row says whether ${midiOut} is connected`}>→ {midiOut} · MIDI opens ahead of the first note</div>;
    if (!connected) return <div className="rt-dest warn" title="connect it, or pick the port the instrument or desk listens on in Settings › MIDI › Output device">→ {midiOut} is not connected — no note is sent</div>;
    return <div className="rt-dest" title={`note ${n.note} on channel ${n.ch + 1} to ${midiOut} — note-on as the GATE opens, note-off as it closes`}>→ {noteName(n.note)} ({n.note}) · ch {n.ch + 1} · {midiOut}</div>;
  }
  if (!parseMidiAddr(m.addr)) return <div className="rt-dest warn" title='a MIDI CC address reads "MIDI CC 74 · ch 1" · ↺ picks the next free CC'>→ no CC in this address — nothing is sent</div>;
  if (none) return <div className="rt-dest warn" title="Settings › MIDI › Output device — pick the port this route is for">→ the first MIDI output{started ? ` (${outputs[0] ?? 'none connected'})` : ''} — Settings › MIDI › Output device is None</div>;
  if (!started) return <div className="rt-dest" title={`Settings › MIDI › Output device. StruKture lists the MIDI ports once Settings › MIDI or the MIDI panel opens, or SHOW CHECK's START MIDI is pressed — until then this row cannot tell whether ${midiOut} is connected (while it is not, a CC goes to the first port)`}>→ {midiOut} · its port is checked once MIDI starts</div>;
  if (!connected) return <div className="rt-dest warn" title="Settings › MIDI › Output device">→ {outputs[0] ?? 'no MIDI output'} — {midiOut} is not connected</div>;
  return <div className="rt-dest" title="Settings › MIDI › Output device">→ {midiOut}</div>;
}

export function RoutingCaption() {
  const dests = useSettings((s) => s.set.dests);
  const ms = useSettings((s) => s.set.oscMs);
  const d = dests.find((x) => x.on) ?? dests[0];
  return <>{d ? `OSC ${d.host}:${d.port} · ${ms}ms` : 'OSC · no destination'}</>;
}

export function RoutingExtras() {
  const srcQ = useApp((s) => s.srcQ);
  const setSrcQ = useApp((s) => s.setSrcQ);
  const song = useApp((s) => s.songs[s.activeSong]);
  useNotes((s) => s.rev); useKeyframes((s) => s.rev); useBands((s) => s.rev);
  const all = routeSources();
  const q = srcQ.trim().toLowerCase();
  const hits = q ? `${all.filter((o) => o.name.toLowerCase().includes(q)).length} / ${all.length}` : `${all.length} sources`;
  return (
    <>
      <div className="rt-search" title={`Filter the source lists — type e.g. 'rt', 'note', 'band', 'key'. ${hits}`}>
        <span className="rt-searchico">⌕</span>
        <input value={srcQ} onChange={(e) => setSrcQ(e.target.value)} placeholder="find source…" spellCheck={false} />
        <span className="rt-searchx" data-help-title="Clear source search" data-help="Empty the source search. A route’s source picker then opens listing every source instead of starting from this text." onClick={() => setSrcQ('')}>✕</span>
      </div>
      <div className="cbtn cyan" data-help={`Add five OSC routes for Resolume Arena — ENERGY → master, KICK → layer 1 opacity, BASS → layer 2 scale, BRIGHTNESS → exposure effect, HIGH → layer 3 strobe rate. They belong to ${song ? song.name : 'every song (none loaded)'}; an address already routed is skipped.`} onClick={() => addResolume()}>⚡ RESOLUME</div>
      <div className="cbtn pink" title={song ? `adds a route for ${song.name} only — the SONG / ALL chip on the row frees it for every song` : 'adds a route for every song (no song loaded)'} onClick={() => addMapping()}>+ ROUTE</div>
    </>
  );
}

/**
 * ROUTING is per song [0.17.35]: a route pinned to a song (SONG) sends only while that song
 * is active and hides while another plays; ALL routes send for every song. New routes pin
 * to the active song, so a show does not stream one song's mappings through the next.
 */
export function RoutingPanel() {
  const mappings = useRouting((s) => s.mappings);
  const srcPick = useApp((s) => s.srcPick);
  const setSrcPick = useApp((s) => s.setSrcPick);
  const song = useApp((s) => s.songs[s.activeSong]);
  const songId = song?.id ?? null;
  const [responseId, setResponseId] = useState<string | null>(null);
  const [gateId, setGateId] = useState<string | null>(null);
  const [dupId, setDupId] = useState<string | null>(null);
  useEffect(() => { if (responseId !== null) setResponseId(null); if (gateId !== null) setGateId(null); if (dupId !== null) setDupId(null); }, [songId]);
  // one editor under the rows at a time: RESPONSE, GATE or DUPLICATE — opening one closes the other two
  const openEditor = (which: 'response' | 'gate' | 'dup', id: string) => {
    setResponseId(which === 'response' && responseId !== id ? id : null);
    setGateId(which === 'gate' && gateId !== id ? id : null);
    setDupId(which === 'dup' && dupId !== id ? id : null);
  };
  // LIVE OVERRIDE [0.42.0]: a row re-renders as its OVERRIDE is set, changed or released (never saved, never on the route)
  const ovRev = useRouteOverrides((s) => s.rev);
  // a MIDI row says where it goes: Settings › MIDI › Output device, and the ports connected now
  const midiOuts = useMidi((s) => s.outputs);
  const midiOut = useSettings((s) => s.set.midiOut);
  // a row says when its source is gone, so it follows the lanes, tracks and bands as they come and go
  const notesRev = useNotes((s) => s.rev); const kfRev = useKeyframes((s) => s.rev); const bandsRev = useBands((s) => s.rev);
  const dests = useSettings((s) => s.set.dests);
  // a DMX row shows the ART-NET DMX OUT host it goes to
  const dmxHost = useSettings((s) => s.set.dmxHost);
  const dmxPort = useSettings((s) => s.set.dmxPort);
  const universes = artnetUniverseCount({ dmxUniverses: useSettings((s) => s.set.dmxUniverses) });
  // every commit keeps the full frame it had (useCommitFrame), but the source picker opening or closing (srcPick: the pink
  // border on the row and the picker overlay are DOM — no drawer reads it; the pick itself edits the route, and that marks
  // the frame dirty)
  // a model's `show {route}` / FOLLOW THE MODEL on a route write: that row flashes and scrolls into view [0.31.0]
  const routeFocus = useViewFocus((s) => s.route);
  // a new object each time, so the same row asked for twice flashes twice
  const [flash, setFlash] = useState<{ id: string } | null>(null);
  useEffect(() => {
    if (!routeFocus) return;
    useViewFocus.setState({ route: null });                  // taken: ROUTING opened later does not flash an old row
    setFlash({ id: routeFocus.id });
  }, [routeFocus]);
  useEffect(() => {
    if (!flash) return;
    document.querySelector(`[data-route-id="${flash.id.replace(/["\\]/g, '')}"]`)?.scrollIntoView?.({ block: 'nearest' });
    const t = setTimeout(() => setFlash(null), 2400);
    return () => clearTimeout(t);
  }, [flash]);
  // (the GATE editor opening or closing and an OVERRIDE's rev are DOM too — the meters are the frame loop's)
  useCommitFrame([mappings, setSrcPick, song, notesRev, kfRev, bandsRev, dests, dmxHost, dmxPort, universes, midiOuts, midiOut], [srcPick, responseId, gateId, dupId, flash, routeFocus, ovRev]);
  // every destination from Settings › OSC & NETWORK is a target (a route to a destination named
  // 'strukture_origin' could not be made before 0.17.39 — the list had the presets only, and a
  // target with no destination of its name falls back to the first enabled destination)
  const targets = [...new Set([...dests.map((d) => d.name.trim()).filter(Boolean), ...DEFAULT_TARGETS, ...mappings.map((m) => m.target)])];
  const shown = mappings.filter((m) => routeActive(m, songId));
  const hidden = mappings.length - shown.length;
  return (
    <>
      <div className="rt-list">
        {shown.map((m) => {
          const gone = routeSourceMissing(m.curve);
          // [0.49.0] its lane sits in a MUTEd KEYFRAMES group: it sends nothing until that group is unmuted
          const mutedBy = !gone && m.curve.startsWith('kf:') ? laneFlaggedBy(m.curve.slice(3), 'muted') : undefined;
          // BEAT GATES [0.42.0]: the gate it plays (its own, an ON· source's or a MIDI NOTE route's own), and an OVERRIDE on it
          const cg = compiledGateOf(m);
          const chip = gateChipState(m, cg);
          const ovr = routeOverrideOf(m.id);
          const kind = routeKindChoice(m);
          return (
          <Fragment key={m.id}><div className={`rt-row${flash?.id === m.id ? ' rt-focus' : ''}`} data-route-id={m.id} style={{ opacity: m.on ? 1 : 0.45 }}>
            <div className={`mini-toggle${m.on ? ' on' : ''}`} onClick={() => updateMapping(m.id, { on: !m.on })}><div /></div>
            <div className="rt-srccol">
              <div className="cl-dot" style={{ background: m.color }} />
              <div className={`rt-pick${gone ? ' gone' : ''}`} title={gone ? `${m.src} is no longer there (a deleted lane, track or band) — this route sends nothing until it has a source · click to pick one: the picker can keep ${m.addr}` : 'click to search sources'} style={{ borderColor: srcPick && srcPick.id === m.id ? '#ff4d8f' : gone ? '#ffc94d' : '#262a35' }}
                onClick={(e) => {
                  e.stopPropagation();
                  const ws = wsSize();
                  const r = e.currentTarget.getBoundingClientRect();
                  setSrcPick({ id: m.id, x: Math.min(ws.w - 260, wsX(r.left)), y: Math.min(ws.h - 345, wsY(r.bottom) + 4) });   // the picker's height, with its address line
                }}>
                <span className="rt-pickname">{m.src}</span>{gone && <span className="rt-gone">MISSING</span>}
                {mutedBy && <span className="rt-gone rt-muted" data-help-title="MUTED" data-help={`This route reads a KEYFRAMES lane in ${groupPath(mutedBy.id)}, which is MUTED: nothing is sent on it (the receiver keeps its last value) until that group is unmuted — its M button in KEYFRAMES, or its dialog.`}>MUTED</span>}
                <span className="rt-pickarrow">▾</span>
              </div>
            </div>
            <RouteReadout m={m} cg={cg} ovr={ovr} />
            <button className={`rt-response-chip${m.response?.enabled ? ' on' : ''}`} title={m.response ? `RESPONSE ${responseShapeName(m.response.shape)}${m.response.enabled ? '' : ' · disabled'}` : 'Shape live output, set MIN/MAX, invert or add an input dead zone'} aria-expanded={responseId === m.id} onClick={() => openEditor('response', m.id)}>RESPONSE{m.response?.enabled ? ' ●' : ''}</button>
            <button className={`rt-gate-chip${chip.cls ? ` ${chip.cls}` : ''}`} aria-expanded={gateId === m.id} data-help-title="GATE" data-help={chip.help} onClick={() => openEditor('gate', m.id)}>{chip.label}</button>
            <div className="rt-arrow">→</div>
            <div className="rt-target">
              <select value={m.target} onChange={(e) => updateMapping(m.id, { target: e.target.value })}>
                {targets.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
              <div className="rt-addr">
                <input value={m.addr} spellCheck={false} onChange={(e) => updateMapping(m.id, { addr: e.target.value })} />
                <div className="rt-auto" title={m.kind === 'OSC' ? 'auto-name: /strukture/<destination>/<source>, with /<song> before the source while the route is SONG' : kind === 'MIDI NOTE' ? 'auto-name: its own note while no other route takes it, else the next free MIDI NOTE from 36 on its channel' : m.kind === 'MIDI' ? 'auto-name: next free MIDI CC on its channel' : 'auto-name: next free Art-Net channel on universe 1'} onClick={() => resetMappingAddress(m.id)}>↺</div>
              </div>
              {m.kind === 'MIDI' && <div className="rt-destline">{midiDest(m, cg, midiOuts, midiOut)}</div>}
              {m.kind === 'DMX' && (
                <div className="rt-destline">
                  {(() => {
                    // where the channel lands: the universe (one of Settings' U1 … U<n>), the Port-Address a receiver asks for, the ART-NET DMX OUT host
                    const p = parseDmxAddr(m.addr);
                    const t = artnetTarget({ dmxHost, dmxPort });
                    if (!p || p.ch < 1 || p.ch > 512) return <div className="rt-dest warn" title='a DMX address reads "Art-Net U1 · Ch 1" — universe 1 and up, channel 1–512 · ↺ picks the next free channel'>→ no channel 1–512 in this address — nothing is sent</div>;
                    const beyond = p.universe > universes;
                    const pick = (
                      <select className="rt-univ" value={p.universe} title={`the universe this channel goes out on — Settings › OSC & NETWORK › ART-NET DMX OUT sends U1 … U${universes}`}
                        onChange={(e) => updateMapping(m.id, { addr: `Art-Net U${e.target.value} · Ch ${p.ch}` })}>
                        {Array.from({ length: universes }, (_, i) => <option key={i + 1} value={i + 1}>U{i + 1}</option>)}
                        {beyond && <option value={p.universe}>U{p.universe} · not sent</option>}
                      </select>
                    );
                    if (beyond) return <>{pick}<div className="rt-dest warn" title="raise Universes in Settings › OSC & NETWORK › ART-NET DMX OUT, or pick a universe that goes out">→ U{p.universe} is not sent — Settings sends {universes} universe{universes === 1 ? '' : 's'}</div></>;
                    if (t.problem) return <>{pick}<div className="rt-dest warn" title="Settings › OSC & NETWORK › ART-NET DMX OUT">→ Art-Net host: {t.problem}</div></>;
                    return <>{pick}<div className="rt-dest" title={`ArtDmx to ${t.host}:${t.port} — a receiver set to net : subnet : universe ${artnetPortLabel(artnetPortAddress(p.universe))} reads it on channel ${p.ch} (0–255) · host, port and universes in Settings › OSC & NETWORK › ART-NET DMX OUT`}>→ Art-Net {artnetPortLabel(artnetPortAddress(p.universe))} · {t.host}</div></>;
                  })()}
                </div>
              )}
              {m.kind === 'OSC' && (
                <div className="rt-destline">
                  {/* the OSC type the value leaves as — a choice on the row, never a side effect of the value being whole */}
                  <div className={`rt-argt${routeArgType(m) === 'i' ? ' int' : ''}`}
                    title={routeArgType(m) === 'i'
                      ? routeIntsOf(m) ? `sent as an OSC int32: the lane's 0–1 as the control's own whole numbers, ${intText(routeIntsOf(m))} — read from the LightAct project when it was LINKed · click: FLOAT` : 'sent as an OSC int32: the 0–1 value rounded to 0 or 1 (below 0.5 → 0, from 0.5 → 1) · click: FLOAT'
                      : 'sent as an OSC float32, 0.0–1.0 — an exact 0 or 1 is still a float · click: INT (the value rounded to 0 or 1, as an OSC int32)'}
                    onClick={() => setRouteArgType(m.id, routeArgType(m) === 'i' ? 'f' : 'i')}>
                    {routeArgType(m) === 'i' ? (routeIntsOf(m) ? `INT ${intText(routeIntsOf(m))}` : 'INT') : 'FLOAT'}
                  </div>
                  {(() => {
                    const d = destFor(m.target);
                    if (!d) return <div className="rt-dest warn" title="no enabled destination in Settings › OSC & NETWORK — nothing is sent">→ no enabled destination</div>;
                    return d.byName
                      ? <div className="rt-dest" title={`sent to the destination "${d.name}"`}>→ {d.host}:{d.port}</div>
                      : <div className="rt-dest warn" title={`no enabled destination is named like "${m.target}", so this route goes to the first enabled one, "${d.name}" — pick that destination as the target, or switch the right one on in Settings › OSC & NETWORK`}>→ {d.name} {d.host}:{d.port} · no "{m.target}" destination</div>;
                  })()}
                </div>
              )}
            </div>
            {/* a route pinned to a FILLER [0.58.0] reads FILLER: it sends while that filler runs */}
            <div className={`rt-scope${m.songId ? ' song' : ''}${songId ? '' : ' off'}`}
              title={m.songId ? `sends while ${song?.name || 'this song'} is ${song?.filler ? 'running' : 'active'} only · click: every song` : songId ? `sends for every song · click: ${song?.name || 'this song'} only` : 'sends for every song (load a song to pin a route to it)'}
              onClick={() => { if (songId || m.songId) setRouteScope(m.id, m.songId ? null : songId); }}>
              {m.songId ? (song?.filler && m.songId === song.id ? 'FILLER' : 'SONG') : 'ALL'}
            </div>
            <select className="rt-kind" value={kind} data-help-title="Route kind" data-help={KIND_HELP} style={{ color: m.on ? '#8a90a0' : '#575d6d', borderColor: m.on ? '#8a90a0' : '#575d6d' }} onChange={(e) => setRouteKind(m.id, e.target.value as RouteKindChoice)}>
              <option value="OSC">OSC</option><option value="MIDI CC">MIDI CC</option><option value="MIDI NOTE">MIDI NOTE</option><option value="DMX">DMX</option>
            </select>
            <div className="rt-acts">
              <div className={`rt-dup${dupId === m.id ? ' on' : ''}`} title={m.kind === 'DMX' ? `duplicate this route for more fixtures — copies and a channel step (the fixture footprint) from ${m.addr}` : `duplicate this route (${m.src} → ${m.addr})`} aria-expanded={dupId === m.id} onClick={() => openEditor('dup', m.id)}>⧉</div>
              <div className="rt-del" title={`remove this route (${m.src} → ${m.addr})`} onClick={() => removeMapping(m.id)}>✕</div>
            </div>
          </div>{responseId === m.id && <RouteResponseEditor routeId={m.id} initial={m.response} onApply={r => setRouteResponse(m.id, r)} onCancel={() => setResponseId(null)} />}
          {gateId === m.id && <RouteGateEditor route={m} initial={m.gate} onApply={(g) => setRouteGate(m.id, g)} onCancel={() => setGateId(null)} />}
          {dupId === m.id && <RouteDuplicateEditor routeId={m.id} onDone={() => setDupId(null)} />}
          {ovr != null && <RouteOverrideStrip m={m} ovr={ovr} />}</Fragment>
        ); })}
        {!shown.length && (
          <div className="rt-empty">
            {song ? `no routes for ${song.name}` : 'no routes for every song'} — + ROUTE adds one{hidden ? ` · ${hidden} route${hidden === 1 ? '' : 's'} belong${hidden === 1 ? 's' : ''} to other songs` : ''}
          </div>
        )}
      </div>
      <div className="rt-mon">MON&nbsp;<span ref={refFor('oscmon')}>idle</span>
        {hidden > 0 && <em className="rt-foot" title="routes pinned to other songs or fillers: a song's show and send while it is active, a FILLER's while it runs">{hidden} on other song{hidden === 1 ? '' : 's'}</em>}
      </div>
    </>
  );
}
