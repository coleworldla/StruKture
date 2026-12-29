/**
 * OSC COMMANDS — one copyable list of OSC addresses, the SOURCE dropdown picking
 * whose: everything StruKture sends, one transport app (LightAct, Notch,
 * TouchDesigner …: its transport commands per song, its cues, the routes and
 * lanes aimed at it), or Resolume Arena's own addresses read from its
 * webserver (READ ARENA, with → ROUTE to link one). Every line: click the
 * address or COPY to copy it; COPY ALL takes the filtered list.
 */
import { useEffect, useMemo, useState } from 'react';
import { appDestinationIndex, OSC_SOURCE_ARENA, OSC_SOURCE_INCOMING, OSC_SOURCE_LIGHTACT, OSC_SOURCE_OUTGOING, oscCommands, oscCommandsText, oscSources, refreshOscCommands, setOscSource, sourceApp, sourceMatches, useOscCommandsView, type OscCommand, type OscCommandGroup } from '@/engine/oscCommands';
import { clearOutgoing, filterOutgoing, formatOutgoingArgs, formatRouteProvenance, OUTGOING_STALE_MS, outgoingHosts, pruneOutgoing, setOutgoingAutoPrune, useOscOutgoing } from '@/engine/oscOutgoing';
import { detectNetworks, interfaceName, useOscViewer } from '@/engine/oscViewerStore';
import { ago, clearIncoming, filterIncoming, formatArgs, hostOf, INCOMING_STALE_MS, incomingHosts, pruneIncoming, refreshMyAddresses, setIncomingAutoPrune, setIncomingHostFilter, setIncomingOn, setIncomingPort, useOscIncoming } from '@/engine/oscIncoming';
import { oscInRate } from '@/engine/oscIn';
import { copyText, fetchResolumeComposition, oscValueHint, resolumeHostFromSettings, setResolumeTarget, useResolume, type ResolumeParam } from '@/engine/resolume';
import { addMappingTo, addRoutes, defaultTarget, destFor, useRouting } from '@/engine/routing';
import { planOscLinks, routesForLinks, type OscLinkRow } from '@/engine/lightactOsc';
import { intText } from '@/engine/routeInts';
import { oscLinkSongs, readOscProject, useLightActOsc } from '@/engine/lightactStore';
import { useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import { log } from '@/log/log';
import { useStandby } from '@/shell/StandbyGuard';

// ---------- shared ----------

function useCommands(): OscCommand[] {
  const routingRev = useRouting((s) => s.rev);
  const set = useSettings((s) => s.set);
  const refreshRev = useOscCommandsView((s) => s.refreshRev);
  const songs = useApp((s) => s.songs);
  const active = useApp((s) => s.activeSong);
  return useMemo(() => oscCommands({ songId: songs[active]?.id ?? null }), [songs, active, routingRev, set, refreshRev]);
}

function useSourced(): { source: string; cmds: OscCommand[] } {
  const source = useOscCommandsView((s) => s.source);
  const apps = useSettings((s) => s.set.transportApps);
  const all = useCommands();
  const cmds = useMemo(() => all.filter((c) => sourceMatches(c, source, apps || [])), [all, source, apps]);
  return { source, cmds };
}

function useFlash(): [string, (key: string) => void] {
  const [flash, setFlash] = useState('');
  return [flash, (key: string) => { setFlash(key); window.setTimeout(() => setFlash((f) => (f === key ? '' : f)), 900); }];
}

function SourceSelect() {
  const source = useOscCommandsView((s) => s.source);
  const apps = useSettings((s) => s.set.transportApps);
  return (
    <>
      <label>SOURCE</label>
      <select className="rz-src" value={source} title="whose addresses to list" onChange={(e) => setOscSource(e.target.value)}>
        {oscSources(apps || []).map((o) => <option key={o.v} value={o.v}>{o.name}</option>)}
      </select>
    </>
  );
}

export function OscCommandsCaption() {
  const { source, cmds } = useSourced();
  const comp = useResolume((s) => s.comp);
  const busy = useResolume((s) => s.busy);
  useResolume((s) => s.rev);
  const inc = useOscIncoming();
  const out = useOscOutgoing();
  const standby = useStandby();
  if (source === OSC_SOURCE_ARENA) {
    if (busy) return <>reading Arena…</>;
    return <>{comp ? `Arena ${comp.host}:${comp.port} · ${comp.layers} layers · ${comp.clips} clips · ${comp.params.length} addresses` : 'Arena webserver · not read yet'}</>;
  }
  if (source === OSC_SOURCE_OUTGOING) {
    // BACKUP [0.43.0]: a STANDBY's outputs are held — what it lists is what it would send
    if (standby) return <>HELD · STANDBY — what this computer would send{out.lines.length ? ` · ${out.lines.length} address${out.lines.length === 1 ? '' : 'es'}` : ''}</>;
    return <>{out.lines.length ? `${out.lines.length} address${out.lines.length === 1 ? '' : 'es'} leaving · ${out.total} messages sent` : 'nothing sent yet · press play'}</>;
  }
  if (source === OSC_SOURCE_INCOMING) {
    return <>{inc.on ? `listening on UDP ${inc.port} · ${inc.addresses.length} address${inc.addresses.length === 1 ? '' : 'es'} · ${inc.total} messages` : inc.error ? `⚠ ${inc.error}` : 'incoming · off'}</>;
  }
  return <>{cmds.length} addresses · {cmds.filter((c) => c.on).length} sending now</>;
}

export function OscCommandsExtras() {
  const { source, cmds } = useSourced();
  const busy = useResolume((s) => s.busy);
  const comp = useResolume((s) => s.comp);
  const inc = useOscIncoming();
  const out = useOscOutgoing();
  const [flash, flashFor] = useFlash();
  if (source === OSC_SOURCE_ARENA) {
    return <div className="cbtn cyan" title={comp ? 'read the composition from Arena again — GET /api/v1/composition' : 'GET http://<Arena>:<port>/api/v1/composition — Arena › Preferences › Webserver must be on'} onClick={() => { if (!busy) void fetchResolumeComposition(); }}>{busy ? '… READING' : comp ? '↻ REFRESH' : '⚡ READ ARENA'}</div>;
  }
  if (source === OSC_SOURCE_LIGHTACT) return <LightActProjectExtras />;
  if (source === OSC_SOURCE_OUTGOING) {
    return (
      <>
        <div className="cbtn" title={`drop every line not sent for ${OUTGOING_STALE_MS / 1000} s — what is still streaming stays`} onClick={() => { const n = pruneOutgoing(); log('info', 'routing', n ? `OUTGOING refreshed · ${n} old line${n === 1 ? '' : 's'} dropped` : 'OUTGOING refreshed · nothing older than 10 s'); }}>↻ REFRESH</div>
        <div className={`cbtn cyan${flash ? ' on' : ''}`} title="copy every address this machine has sent, one per line" onClick={() => {
          const text = [...new Set(out.lines.map((l) => l.address))].join('\n');
          void copyText(text).then((ok) => { if (ok) { flashFor('all'); log('info', 'routing', `${out.lines.length} outgoing addresses copied`); } else log('warn', 'routing', 'clipboard unavailable'); });
        }}>{flash ? '✓ COPIED' : '⧉ COPY ALL'}</div>
      </>
    );
  }
  if (source === OSC_SOURCE_INCOMING) {
    return (
      <>
        <div className={`cbtn${inc.on ? ' on' : ''}`} title={inc.on ? `listening on UDP ${inc.port} · click to stop` : `open UDP ${inc.port} for what other devices send · click to listen`} onClick={() => { void setIncomingOn(!inc.on); }}>{inc.on ? '● LISTENING' : '○ LISTEN'}</div>
        <div className="cbtn" title={`drop every line not heard for ${INCOMING_STALE_MS / 1000} s — what the other device is still sending stays`} onClick={() => { const n = pruneIncoming(); log('info', 'routing', n ? `INCOMING refreshed · ${n} old line${n === 1 ? '' : 's'} dropped` : 'INCOMING refreshed · nothing older than 10 s'); }}>↻ REFRESH</div>
        <div className={`cbtn cyan${flash ? ' on' : ''}`} title="copy every address heard, one per line" onClick={() => {
          void copyText(inc.addresses.map((a) => a.address).join('\n')).then((ok) => { if (ok) { flashFor('all'); log('info', 'routing', `${inc.addresses.length} incoming addresses copied`); } else log('warn', 'routing', 'clipboard unavailable'); });
        }}>{flash ? '✓ COPIED' : '⧉ COPY ALL'}</div>
      </>
    );
  }
  return (
    <>
      <div className="cbtn" title="rebuild the list from the routes, apps and destinations as they are right now" onClick={() => { refreshOscCommands(); log('info', 'routing', 'OSC COMMANDS refreshed'); }}>↻ REFRESH</div>
      <div className={`cbtn cyan${flash ? ' on' : ''}`} title="copy every address of this source, one per line" onClick={() => {
        void copyText(oscCommandsText(cmds)).then((ok) => { if (ok) { flashFor('all'); log('info', 'routing', `${cmds.length} OSC addresses copied`); } else log('warn', 'routing', 'clipboard unavailable'); });
      }}>{flash ? '✓ COPIED' : '⧉ COPY ALL'}</div>
    </>
  );
}

export function OscCommandsPanel() {
  const source = useOscCommandsView((s) => s.source);
  if (source === OSC_SOURCE_LIGHTACT) return <LightActProjectView />;
  return source === OSC_SOURCE_ARENA ? <ArenaView /> : source === OSC_SOURCE_INCOMING ? <IncomingView /> : source === OSC_SOURCE_OUTGOING ? <OutgoingView /> : <CommandsView />;
}

// ---------- what this machine is sending right now ----------

/**
 * OUTGOING: every packet that left this machine — routes and realtime lanes while the song plays
 * or live capture runs, transport commands when a button is pressed — one line per address and
 * destination, live value, count, age, COPY. This is the list to copy into LightAct or any media
 * server: it is what the other machine receives.
 */
function OutgoingView() {
  const out = useOscOutgoing();
  const [q, setQ] = useState('');
  const [toFilter, setToFilter] = useState('');
  const [flash, flashFor] = useFlash();
  const [, tick] = useState(0);
  useEffect(() => { const t = window.setInterval(() => tick((n) => n + 1), 1000); return () => window.clearInterval(t); }, []);
  const now = performance.now();
  const rows = filterOutgoing(out.lines, toFilter, q);
  const hosts = outgoingHosts(out.lines);
  const copy = async (text: string, key: string) => { if (await copyText(text)) { flashFor(key); log('info', 'routing', `${text} copied`); } else log('warn', 'routing', 'clipboard unavailable'); };
  // BACKUP [0.43.0]: a view of what leaves this computer — filtering and copying it edits nothing, so a STANDBY uses it whole
  return (
    <div data-standby-ok="" style={{ display: 'contents' }}>
      <div className="rz-bar">
        <SourceSelect />
        <input className="rz-q" value={q} placeholder="filter addresses…" spellCheck={false} onChange={(e) => setQ(e.target.value)} />
        <div className="rz-btn" title={`drop every line not sent for ${OUTGOING_STALE_MS / 1000} s — what is still streaming stays`} onClick={() => { const n = pruneOutgoing(); log('info', 'routing', n ? `OUTGOING refreshed · ${n} old line${n === 1 ? '' : 's'} dropped` : 'OUTGOING refreshed · nothing older than 10 s'); }}>↻ REFRESH</div>
        <div className={`rz-chip${out.autoPrune ? ' on' : ''}`} title={out.autoPrune ? `lines not sent for ${OUTGOING_STALE_MS / 1000} s drop by themselves · click to keep everything` : `click: lines not sent for ${OUTGOING_STALE_MS / 1000} s drop by themselves`} onClick={() => setOutgoingAutoPrune(!out.autoPrune)}>AUTO {OUTGOING_STALE_MS / 1000} s</div>
        <div className="rz-btn" title="forget every line" onClick={() => clearOutgoing()}>CLEAR</div>
        <div className="rz-status">{out.lines.length ? `${rows.length}${rows.length !== out.lines.length ? ` of ${out.lines.length}` : ''} addresses · ${out.total} messages sent since launch · dim = not sent in the last 3 s` : 'nothing has left yet — routes stream while the song plays or live capture runs, transport commands go out when you press play / pause / stop'}</div>
      </div>
      {hosts.length > 0 && (
        <div className="rz-chips">
          <div className={`rz-chip${!toFilter ? ' on' : ''}`} title="every destination" onClick={() => setToFilter('')}>ALL DESTINATIONS</div>
          {hosts.map((h) => <div key={h.host} className={`rz-chip${toFilter === h.host ? ' on' : ''}`} title={`${h.count} message${h.count === 1 ? '' : 's'} to ${h.host} · click to show only this destination`} onClick={() => setToFilter(toFilter === h.host ? '' : h.host)}>→ {h.host} {h.count}</div>)}
        </div>
      )}
      <div className="rz-list">
        {!rows.length && (
          <div className="rz-empty">
            {out.lines.length
              ? 'Nothing matches the filter.'
              : <>Nothing has left this machine yet. Press <b>play</b> — ROUTING routes and the realtime lanes stream while a song plays or live capture runs — or a transport button, and every address that goes out lists here with the value it carried and where it went. Click an address or <b>COPY</b> to paste it into LightAct or any media server.</>}
          </div>
        )}
        {rows.map((l) => {
          const key = `${l.host}:${l.port}|${l.address}`;
          return (
            <div key={key} className="rz-row" style={{ opacity: now - l.lastAt < 3000 ? 1 : 0.55 }}>
              <div className="rz-addr" title={`${l.address}\nclick to copy`} onClick={() => { void copy(l.address, key); }}>{l.address}</div>
              <div className="rz-meta">
                <div className="rz-lbl" title={`${formatOutgoingArgs(l.args)}\nthe OSC type tag, then the value: f = float32, i = int32, T / F = true / false, s = string`}>{formatOutgoingArgs(l.args)}</div>
                {l.provenance && <div className="rz-hint" title="Captured with this packet — later route changes do not change this record">{formatRouteProvenance(l.provenance)}</div>}
                <div className="rz-hint">→ {l.host}:{l.port} · {l.kind} · {l.count} message{l.count === 1 ? '' : 's'} · last {ago(now, l.lastAt)}</div>
              </div>
              <div className={`rz-btn${flash === key ? ' done' : ''}`} onClick={() => { void copy(l.address, key); }}>{flash === key ? '✓' : 'COPY'}</div>
              <div />
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------- what other devices send to StruKture ----------

/**
 * INCOMING: this machine's address and the port, for the other device's OSC sender (LightAct:
 * an OSC Sender device with IP + port), then one line per address heard with its last value.
 */
function IncomingView() {
  const inc = useOscIncoming();
  const [q, setQ] = useState('');
  const [portText, setPortText] = useState(String(inc.port));
  const [flash, flashFor] = useFlash();
  const [, tick] = useState(0);
  const networks = useOscViewer((s) => s.networks);
  useEffect(() => { setPortText(String(inc.port)); }, [inc.port]);
  useEffect(() => { void refreshMyAddresses(); void detectNetworks(); const t = window.setInterval(() => tick((n) => n + 1), 1000); return () => window.clearInterval(t); }, []);
  const now = performance.now();
  const needle = q.trim().toLowerCase();
  const rows = filterIncoming(inc.addresses, inc.hostFilter, needle);
  const hosts = incomingHosts(inc.addresses);
  const commitPort = () => { const n = Number(portText); if (Number.isFinite(n) && n >= 1024 && n <= 65535 && n !== inc.port) void setIncomingPort(n); else setPortText(String(inc.port)); };
  const copy = async (text: string, key: string) => { if (await copyText(text)) { flashFor(key); log('info', 'routing', `${text} copied`); } else log('warn', 'routing', 'clipboard unavailable'); };
  const rate = oscInRate(now);
  return (
    <>
      <div className="rz-bar">
        <SourceSelect />
        <label>PORT</label>
        <input className="rz-port" value={portText} spellCheck={false} title="the UDP port StruKture listens on — type the same port into the other device's OSC sender (Enter applies)" onChange={(e) => setPortText(e.target.value.replace(/[^0-9]/g, '').slice(0, 5))} onBlur={commitPort} onKeyDown={(e) => { if (e.key === 'Enter') { commitPort(); (e.target as HTMLInputElement).blur(); } }} />
        <div className={`rz-chip${inc.on ? ' on' : ''}`} title={inc.on ? 'listening · click to stop' : 'click to listen'} onClick={() => { void setIncomingOn(!inc.on); }}>{inc.on ? 'LISTENING' : 'OFF'}</div>
        <label>FROM</label>
        <input className="rz-host" value={inc.hostFilter} placeholder="any sender · type an IP" spellCheck={false} title="only messages from this sender: the LightAct machine's IP (a prefix like 192.168.2. works too); empty = every sender" onChange={(e) => setIncomingHostFilter(e.target.value)} />
        <input className="rz-q" value={q} placeholder="filter addresses…" spellCheck={false} onChange={(e) => setQ(e.target.value)} />
        <div className="rz-btn" title={`drop every line not heard for ${INCOMING_STALE_MS / 1000} s — what is still being sent stays`} onClick={() => { const n = pruneIncoming(); log('info', 'routing', n ? `INCOMING refreshed · ${n} old line${n === 1 ? '' : 's'} dropped` : 'INCOMING refreshed · nothing older than 10 s'); }}>↻ REFRESH</div>
        <div className={`rz-chip${inc.autoPrune ? ' on' : ''}`} title={inc.autoPrune ? `lines not heard for ${INCOMING_STALE_MS / 1000} s drop by themselves · click to keep everything` : `click: lines not heard for ${INCOMING_STALE_MS / 1000} s drop by themselves`} onClick={() => setIncomingAutoPrune(!inc.autoPrune)}>AUTO {INCOMING_STALE_MS / 1000} s</div>
        <div className="rz-btn" title="forget every address heard so far" onClick={() => clearIncoming()}>CLEAR</div>
        <div className="rz-status" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', whiteSpace: 'normal' }}>
          <span>SEND TO</span>
          {inc.myAddresses.length
            ? inc.myAddresses.map((ip) => { const nm = interfaceName(ip, networks); return <div key={ip} className={`rz-btn${flash === `ip:${ip}` ? ' done' : ''}`} title={`this machine's address on ${nm || 'that network'} · click to copy address:port`} onClick={() => { void copy(`${ip}:${inc.port}`, `ip:${ip}`); }}>{flash === `ip:${ip}` ? '✓ COPIED' : `${nm ? `${nm} ` : ''}${ip}:${inc.port}`}</div>; })
            : <span>{`<this machine>:${inc.port}`} (the desktop app lists its addresses)</span>}
          <span>{inc.error ? `· ⚠ ${inc.error}` : inc.on ? `· listening · ${inc.total} messages${rate ? ` · ${rate}/s` : ''}` : '· off — LISTEN opens the port'}</span>
        </div>
      </div>
      {hosts.length > 0 && (
        <div className="rz-chips">
          <div className={`rz-chip${!inc.hostFilter ? ' on' : ''}`} title="every sender" onClick={() => setIncomingHostFilter('')}>ALL SENDERS</div>
          {hosts.map((h) => <div key={h.host} className={`rz-chip${inc.hostFilter === h.host ? ' on' : ''}`} title={`${h.count} message${h.count === 1 ? '' : 's'} from ${h.host} · click to show only this sender`} onClick={() => setIncomingHostFilter(inc.hostFilter === h.host ? '' : h.host)}>{h.host} {h.count}</div>)}
        </div>
      )}
      <div className="rz-list">
        {!rows.length && (
          <div className="rz-empty">
            {inc.on
              ? <>Listening on UDP <code>{inc.port}</code>. In the other program point an OSC sender at this machine — LightAct: an <b>OSC Sender</b> device with the address above and port <code>{inc.port}</code>, then a Send OSC node per variable — and every address that arrives lists here with its last value.{needle ? ' Nothing matches the filter.' : ''}</>
              : <>INCOMING shows what <b>other devices send to this machine</b>. Press <b>LISTEN</b> (or the LISTENING chip) to open UDP <code>{inc.port}</code>, then give the other device's OSC sender this machine's address and that port; what it sends lists here with COPY on each line. To see what <b>this machine sends</b>, pick <b>OUTGOING</b> in SOURCE — and to read this machine's traffic on another StruKture, switch on Settings › OSC &amp; NETWORK › <b>Mirror every outgoing message</b> pointed at that StruKture's INCOMING.</>}
          </div>
        )}
        {rows.map((a) => {
          const key = `${a.from}|${a.address}`;
          return (
            <div key={key} className="rz-row" style={{ opacity: now - a.lastAt < 3000 ? 1 : 0.65 }}>
              <div className="rz-addr" title={`${a.address}\nclick to copy`} onClick={() => { void copy(a.address, key); }}>{a.address}</div>
              <div className="rz-meta">
                <div className="rz-lbl" title={formatArgs(a.args)}>{formatArgs(a.args)}</div>
                <div className="rz-hint">{a.count} message{a.count === 1 ? '' : 's'} · last {ago(now, a.lastAt)}{a.from ? ` · from ${hostOf(a.from)}` : ''}</div>
              </div>
              <div className={`rz-btn${flash === key ? ' done' : ''}`} onClick={() => { void copy(a.address, key); }}>{flash === key ? '✓' : 'COPY'}</div>
              <div />
            </div>
          );
        })}
      </div>
    </>
  );
}

// ---------- what StruKture sends ----------

/**
 * Where an app's commands go, editable here so the port can be matched to what the app listens on
 * without a trip to Settings: the transport row's host / port (Settings › TRANSPORT) and the
 * destination the routes aimed at it use (Settings › OSC & NETWORK). Both are project settings.
 */
function AppTargets({ source }: { source: string }) {
  const set = useSettings((s) => s.set);
  const store = useSettings.getState();
  const app = sourceApp(source, set.transportApps || []);
  if (!app) return null;
  const di = appDestinationIndex(app.name, set.dests);
  const dest = di >= 0 ? set.dests[di] : null;
  const num = (v: string) => v.replace(/[^0-9]/g, '').slice(0, 5);
  return (
    <div className="rz-bar rz-targets">
      <label>TRANSPORT →</label>
      <input className="rz-host" value={app.host} spellCheck={false} title={`the machine ${app.name} runs on (Settings › TRANSPORT)`} onChange={(e) => store.updateTransportApp(app.id, { host: e.target.value })} />
      <label>:</label>
      <input className="rz-port" value={app.port} spellCheck={false} title={`the UDP port ${app.name} listens on for OSC (Settings › TRANSPORT)`} onChange={(e) => store.updateTransportApp(app.id, { port: num(e.target.value) })} />
      <div className={`rz-chip${app.on ? ' on' : ''}`} title={app.on ? 'transport commands are sent to this app · click to switch it off' : 'this app is off in Settings › TRANSPORT · click to switch it on'} onClick={() => store.updateTransportApp(app.id, { on: !app.on })}>{app.on ? 'ON' : 'OFF'}</div>
      <label>ROUTES →</label>
      {dest ? (
        <>
          <span className="rz-destname" title={`the Settings › OSC & NETWORK destination the routes aimed at ${app.name} use`}>{dest.name}</span>
          <input className="rz-host" value={dest.host} spellCheck={false} title="destination host (Settings › OSC & NETWORK)" onChange={(e) => store.updateDest(di, { host: e.target.value })} />
          <label>:</label>
          <input className="rz-port" value={dest.port} spellCheck={false} title="the UDP port the routes are sent to — match it to the port the app listens on" onChange={(e) => store.updateDest(di, { port: num(e.target.value) })} />
          <div className={`rz-chip${dest.on ? ' on' : ''}`} title={dest.on ? 'routes are sent to this destination · click to switch it off' : 'this destination is off in Settings › OSC & NETWORK · click to switch it on'} onClick={() => store.updateDest(di, { on: !dest.on })}>{dest.on ? 'ON' : 'OFF'}</div>
          {(dest.host !== app.host || dest.port !== app.port) && (
            <div className="rz-btn" title="give the routes' destination the transport row's host and port" onClick={() => store.updateDest(di, { host: app.host, port: app.port })}>= TRANSPORT</div>
          )}
        </>
      ) : (
        <>
          <span className="rz-destname">no destination named after {app.name}</span>
          <div className="rz-btn" title={`add a Settings › OSC & NETWORK destination "${app.name}" at ${app.host}:${app.port}, so routes can target it`} onClick={() => {
            store.addDest();
            const i = useSettings.getState().set.dests.length - 1;
            store.updateDest(i, { name: app.name, host: app.host, port: app.port, on: true });
            log('info', 'routing', `destination ${app.name} added at ${app.host}:${app.port}`);
          }}>+ ADD DESTINATION</div>
        </>
      )}
    </div>
  );
}

type Group = 'all' | OscCommandGroup;
const GROUPS: [Group, string][] = [['all', 'ALL'], ['route', 'ROUTES'], ['transport', 'TRANSPORT'], ['cue', 'CUES'], ['realtime', 'REALTIME']];

function CommandsView() {
  const { source, cmds } = useSourced();
  const song = useApp((s) => s.songs[s.activeSong]);
  const [q, setQ] = useState('');
  const [group, setGroup] = useState<Group>('all');
  const [onlyOn, setOnlyOn] = useState(false);
  const [flash, flashFor] = useFlash();
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return cmds.filter((c) => (group === 'all' || c.group === group) && (!onlyOn || c.on)
      && (!needle || c.address.toLowerCase().includes(needle) || c.label.toLowerCase().includes(needle) || c.song.toLowerCase().includes(needle) || c.host.includes(needle)));
  }, [cmds, q, group, onlyOn]);
  const counts = useMemo(() => { const n: Record<string, number> = {}; for (const c of cmds) n[c.group] = (n[c.group] || 0) + 1; return n; }, [cmds]);
  const copyOne = async (c: OscCommand, key: string) => { if (await copyText(c.address)) { flashFor(key); log('info', 'routing', `${c.address} copied`); } else log('warn', 'routing', 'clipboard unavailable'); };
  const copyAll = async () => {
    const text = oscCommandsText(filtered);
    if (!text) return;
    if (await copyText(text)) { flashFor('all'); log('info', 'routing', `${filtered.length} OSC addresses copied`); } else log('warn', 'routing', 'clipboard unavailable');
  };
  return (
    <>
      <div className="rz-bar">
        <SourceSelect />
        <input className="rz-q" value={q} placeholder="filter addresses, apps, songs…" spellCheck={false} onChange={(e) => setQ(e.target.value)} />
        <div className={`rz-chip${onlyOn ? ' on' : ''}`} title="only what sends right now: routes on and in scope, apps on and not chasing, lanes published" onClick={() => setOnlyOn((v) => !v)}>SENDING NOW</div>
        <div className="rz-btn" title="rebuild the list from the routes, apps and destinations as they are right now" onClick={() => { refreshOscCommands(); log('info', 'routing', 'OSC COMMANDS refreshed'); }}>↻ REFRESH</div>
        <div className={`rz-btn${flash === 'all' ? ' done' : ''}`} title="copy every listed address, one per line" onClick={() => { void copyAll(); }}>{flash === 'all' ? '✓ COPIED' : `COPY ALL (${filtered.length})`}</div>
        <div className="rz-status">
          {filtered.length}{filtered.length !== cmds.length ? ` of ${cmds.length}` : ''} addresses{song ? ` · per-song addresses resolved for ${song.name}` : ' · no song loaded: per-song addresses show their templates'} · dim = not sending now
        </div>
      </div>
      <AppTargets source={source} />
      <div className="rz-chips">
        {GROUPS.map(([g, name]) => <div key={g} className={`rz-chip${group === g ? ' on' : ''}`} onClick={() => setGroup(g)}>{name}{g !== 'all' && counts[g] ? ` ${counts[g]}` : ''}</div>)}
      </div>
      <div className="rz-list">
        {!filtered.length && (
          <div className="rz-empty">
            {source === 'all'
              ? <>Nothing here yet — routes come from ROUTING, transport commands from Settings › TRANSPORT (switch an app on), the realtime lanes from Settings › OSC &amp; NETWORK.</>
              : <>Nothing is aimed at this app yet — its transport commands appear once its row in Settings › TRANSPORT has addresses, routes once a ROUTING route targets it.</>}
          </div>
        )}
        {filtered.map((c, i) => {
          const key = `${c.group}|${c.address}|${c.host}|${c.song}|${i}`;
          return (
            <div key={key} className="rz-row" style={{ opacity: c.on ? 1 : 0.55 }}>
              <div className="rz-addr" title={`${c.address}\nclick to copy`} onClick={() => { void copyOne(c, key); }}>{c.address}</div>
              <div className="rz-meta">
                <div className="rz-lbl" title={`${c.label} · ${c.song}`}>{c.label}{c.song !== 'every song' ? ` · ${c.song}` : ''}{c.on ? '' : ' · OFF'}</div>
                <div className="rz-hint" title={c.hint}>{c.kind !== 'OSC' ? `${c.kind} · ` : ''}{c.hint}{c.host ? ` → ${c.host}:${c.port}` : c.kind === 'OSC' ? ' → no destination' : ''}</div>
              </div>
              <div className={`rz-btn${flash === key ? ' done' : ''}`} onClick={() => { void copyOne(c, key); }}>{flash === key ? '✓' : 'COPY'}</div>
              <div />
            </div>
          );
        })}
      </div>
    </>
  );
}

// ---------- Resolume Arena's own addresses ----------

type ArenaGroup = 'all' | 'composition' | 'layers' | 'clips' | 'columns' | 'triggers';
const ARENA_GROUPS: [ArenaGroup, string][] = [['all', 'ALL'], ['composition', 'COMPOSITION'], ['layers', 'LAYERS'], ['clips', 'CLIPS'], ['columns', 'COLUMNS'], ['triggers', 'TRIGGERS']];
const SHOW_MAX = 400;

export function paramGroup(p: ResolumeParam): Exclude<ArenaGroup, 'all'> {
  if (p.synthetic) return 'triggers';
  if (p.address.includes('/clips/')) return 'clips';
  if (p.address.includes('/layers/')) return 'layers';
  if (p.address.includes('/columns/')) return 'columns';
  return 'composition';
}

function ArenaView() {
  const st = useResolume();
  const mappings = useRouting((s) => s.mappings);
  const song = useApp((s) => s.songs[s.activeSong]);
  const [q, setQ] = useState('');
  const [group, setGroup] = useState<ArenaGroup>('all');
  const [flash, flashFor] = useFlash();
  const settingsHost = resolumeHostFromSettings();
  const routed = useMemo(() => new Set(mappings.filter((m) => m.kind === 'OSC').map((m) => m.addr)), [mappings]);
  const params = st.comp?.params ?? [];
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return params.filter((p) => (group === 'all' || paramGroup(p) === group) && (!needle || p.address.toLowerCase().includes(needle) || p.label.toLowerCase().includes(needle) || p.type.toLowerCase().includes(needle)));
  }, [params, q, group]);
  const counts = useMemo(() => { const c: Record<string, number> = {}; for (const p of params) { const g = paramGroup(p); c[g] = (c[g] || 0) + 1; } return c; }, [params]);
  const shown = filtered.slice(0, SHOW_MAX);
  const copyOne = async (p: ResolumeParam) => { if (await copyText(p.address)) { flashFor(p.address); log('info', 'routing', `${p.address} copied`); } else log('warn', 'routing', 'clipboard unavailable'); };
  const copyAll = async () => {
    const text = filtered.map((p) => p.address).join('\n');
    if (!text) return;
    if (await copyText(text)) { flashFor('all'); log('info', 'routing', `${filtered.length} Resolume addresses copied`); } else log('warn', 'routing', 'clipboard unavailable');
  };
  const route = (p: ResolumeParam) => { addMappingTo('Resolume Arena', p.address); flashFor(`route:${p.address}`); };
  return (
    <>
      <div className="rz-bar">
        <SourceSelect />
        <label>HOST</label>
        <input className="rz-host" value={st.host} placeholder={settingsHost || 'Arena machine IP'} spellCheck={false} title="the machine Arena runs on; empty = the Resolume destination in Settings › OSC & NETWORK" onChange={(e) => setResolumeTarget({ host: e.target.value })} />
        <label>PORT</label>
        <input className="rz-port" value={st.port} spellCheck={false} title="Arena › Preferences › Webserver port (8080 by default)" onChange={(e) => setResolumeTarget({ port: e.target.value })} />
        <input className="rz-q" value={q} placeholder="filter addresses…" spellCheck={false} onChange={(e) => setQ(e.target.value)} />
        <div className={`rz-btn${flash === 'all' ? ' done' : ''}`} title="copy every listed address, one per line" onClick={() => { void copyAll(); }}>{flash === 'all' ? '✓ COPIED' : `COPY ALL (${filtered.length})`}</div>
        <div className={`rz-status${st.error ? ' err' : ''}`}>
          {st.error ? `⚠ ${st.error}` : st.comp ? `${st.comp.name ? `"${st.comp.name}" · ` : ''}read ${new Date(st.comp.fetchedAt).toLocaleTimeString()} · ${filtered.length}${filtered.length !== params.length ? ` of ${params.length}` : ''} addresses${song ? ` · → ROUTE adds a route for ${song.name}` : ''}` : 'READ ARENA lists the composition'}
        </div>
      </div>
      {params.length > 0 && (
        <div className="rz-chips">
          {ARENA_GROUPS.map(([g, name]) => <div key={g} className={`rz-chip${group === g ? ' on' : ''}`} onClick={() => setGroup(g)}>{name}{g !== 'all' && counts[g] ? ` ${counts[g]}` : ''}</div>)}
        </div>
      )}
      <div className="rz-list">
        {!st.comp && !st.busy && (
          <div className="rz-empty">
            <b>Resolume Arena › Preferences › Webserver</b>: switch it on (port <code>8080</code>). Enter the Arena machine above (or leave it empty to use the Resolume destination from Settings › OSC &amp; NETWORK) and press <b>READ ARENA</b>.<br />
            Every parameter Arena publishes comes back as the OSC address it listens on — <code>/composition/layers/1/video/opacity</code>, clip <code>connect</code>, column <code>connect</code>, effect parameters — with what to send next to it. Click an address to copy it, <b>→ ROUTE</b> adds a ROUTING route to it for the active song, <b>COPY ALL</b> takes the whole filtered list.<br />
            Arena needs OSC input on as well (Preferences › OSC, the port the Resolume destination sends to).
          </div>
        )}
        {shown.map((p) => {
          const isRouted = routed.has(p.address);
          return (
            <div key={p.address} className={`rz-row${isRouted ? ' routed' : ''}`}>
              <div className="rz-addr" title={`${p.address}\nclick to copy`} onClick={() => { void copyOne(p); }}>{p.address}</div>
              <div className="rz-meta">
                <div className="rz-lbl" title={p.label}>{p.label}</div>
                <div className="rz-hint" title={p.type}>{oscValueHint(p)}{p.value !== undefined && p.value !== null && typeof p.value !== 'object' ? ` · now ${typeof p.value === 'number' ? Math.round(p.value * 1000) / 1000 : String(p.value)}` : ''}</div>
              </div>
              <div className={`rz-btn${flash === p.address ? ' done' : ''}`} onClick={() => { void copyOne(p); }}>{flash === p.address ? '✓' : 'COPY'}</div>
              <div className={`rz-btn${flash === `route:${p.address}` || isRouted ? ' done' : ''}`} title={isRouted ? 'a route to this address exists — → ROUTE adds another' : `add a ROUTING route to this address${song ? ` for ${song.name}` : ''}; pick its source in ROUTING`} onClick={() => route(p)}>{isRouted ? '✓ ROUTED' : '→ ROUTE'}</div>
            </div>
          );
        })}
        {filtered.length > SHOW_MAX && <div className="rz-more">{filtered.length - SHOW_MAX} more — narrow the filter or pick a group</div>}
      </div>
    </>
  );
}

// ---------- LightAct project: its OSC IN list, linked to the lanes by name ----------

/** The destination a LightAct route goes to: the enabled one named like LightAct, else what + ROUTE would use. */
function lightactTarget(): string {
  const d = useSettings.getState().set.dests.find((x) => x.on && /light\s*act/i.test(x.name));
  return d ? d.name.trim() : /light\s*act/i.test(defaultTarget()) ? defaultTarget() : 'LightAct';
}

function LightActProjectExtras() {
  const st = useLightActOsc();
  return (
    <>
      <div className="cbtn" title="pick a saved LightAct project (.la) — its OSC IN list is read from the file; LightAct need not be running" onClick={() => { if (!st.busy) void readOscProject({ ask: true }); }}>PROJECT…</div>
      <div className="cbtn cyan" title={st.catalog ? 'read the same project again — after you added addresses in LightAct\'s OSC IN window and SAVED there' : 'read the project the LIGHTACT BRIDGE panel is on, or pick one'} onClick={() => { if (!st.busy) void readOscProject(); }}>{st.busy ? '… READING' : st.catalog ? '↻ REFRESH' : 'READ PROJECT'}</div>
    </>
  );
}

const LINK_STATUS: Record<OscLinkRow['status'], [string, string]> = {
  linked: ['✓ ROUTED', 'a route already sends to this address for that song'],
  ready: ['READY', 'a lane of that song carries this control\'s name (or is bound to it in LIGHTACT BRIDGE) — LINK makes the route'],
  'no-lane': ['NO LANE', 'no lane of that song is named like this control — name a lane after it, or press → ROUTE and pick the source in ROUTING'],
  'no-song': ['NO SONG', 'no song of the set list carries this timeline\'s name'],
  global: ['GLOBAL', 'a global variable or a viewport object: not part of a timeline — → ROUTE makes a route for the active song'],
};

function LightActProjectView() {
  const st = useLightActOsc();
  const mappings = useRouting((s) => s.mappings);
  const songs = useApp((s) => s.songs);
  const active = useApp((s) => s.songs[s.activeSong]);
  const [q, setQ] = useState('');
  const [flash, flashFor] = useFlash();
  // (the set list's lanes are read when the list, the routes or the project change — cheap, and never stale after an edit)
  const rows = useMemo(() => planOscLinks(st.catalog, oscLinkSongs(st.catalog), mappings), [st.catalog, st.readAt, mappings, songs]);
  const needle = q.trim().toLowerCase();
  const filtered = rows.filter((r) => !needle || [r.entry.address, r.entry.timeline, r.entry.layer, r.entry.variable, r.song?.name, r.lane?.name].some((x) => (x ?? '').toLowerCase().includes(needle)));
  const ready = filtered.filter((r) => r.status === 'ready');
  const target = lightactTarget();
  const dest = destFor(target);
  const link = (list: OscLinkRow[]) => { const made = addRoutes(routesForLinks(list, target)); if (made.length) flashFor(list.length === 1 ? `link:${list[0].entry.address}` : 'all'); };
  const copyOne = async (address: string) => { if (await copyText(address)) { flashFor(address); log('info', 'routing', `${address} copied`); } else log('warn', 'routing', 'clipboard unavailable'); };
  let lastTimeline = '';
  return (
    <>
      <div className="rz-bar">
        <SourceSelect />
        <input className="rz-q" value={q} placeholder="filter by address, timeline, control, song or lane…" spellCheck={false} onChange={(e) => setQ(e.target.value)} />
        <div className={`rz-btn${flash === 'all' ? ' done' : ''}${ready.length ? '' : ' off'}`} title={ready.length ? `make a route for each READY line: the lane → LightAct's own address, for that song only, to ${dest ? `${dest.name} (${dest.host}:${dest.port})` : target}` : 'no line is READY — every address has a route, or no lane carries its control\'s name'} onClick={() => { if (ready.length) link(ready); }}>{flash === 'all' ? '✓ LINKED' : `LINK ALL (${ready.length})`}</div>
        <div className={`rz-status${st.error ? ' err' : ''}`}>
          {st.error ? `⚠ ${st.error}` : st.catalog
            ? `${(st.catalog.project_path ?? '').split('/').pop()} · saved ${st.catalog.project_mtime ? new Date(st.catalog.project_mtime).toLocaleString() : '?'} · ${rows.length} address${rows.length === 1 ? '' : 'es'} · routes go to ${dest ? `${dest.name} ${dest.host}:${dest.port}` : `${target} — no such destination in Settings › OSC & NETWORK`}`
            : 'READ PROJECT lists the addresses LightAct listens on'}
        </div>
      </div>
      <div className="rz-list">
        {!st.catalog && !st.busy && (
          <div className="rz-empty">
            LightAct keeps its <b>OSC IN</b> list in the project file, so StruKture reads the very addresses LightAct listens on — <code>/la/lv/Strata/Notch/bloomamt</code> — instead of inventing its own.<br />
            In LightAct: add the controls you want to its <b>OSC IN</b> window, <b>save</b> the project. Here: <b>READ PROJECT</b>. Each address comes back with its timeline, layer and control; the song is the one that carries the timeline's name, the lane the one named like the control (<code>bloom_amt</code> ↔ bloom_amt, <code>Notch_opacity</code> ↔ Notch › Opacity) or already bound to it in LIGHTACT BRIDGE.<br />
            <b>LINK ALL</b> makes a ROUTING route for every READY line — that lane, to that address, for that song only. Nothing is sent that LightAct does not already expect.
          </div>
        )}
        {st.catalog && !rows.length && <div className="rz-empty">This project's OSC IN list is empty. In LightAct, open a layer's variables, send the ones you want to <b>OSC IN</b>, save the project, and press <b>↻ REFRESH</b> here.</div>}
        {filtered.slice(0, SHOW_MAX).map((r) => {
          const head = (r.entry.timeline ?? 'Global variables and viewport objects') !== lastTimeline;
          lastTimeline = r.entry.timeline ?? 'Global variables and viewport objects';
          const [chip, why] = LINK_STATUS[r.status];
          return (
            <div key={`${r.entry.address}_${r.entry.variable_id}_${r.entry.component}`}>
              {head && <div className="rz-more" style={{ textAlign: 'left' }}>{lastTimeline}{r.song ? ` → ${r.song.name}` : r.entry.timeline ? ' → no song of this name' : ''}</div>}
              <div className={`rz-row${r.status === 'linked' ? ' routed' : ''}`}>
                <div className="rz-addr" title={`${r.entry.address}\nclick to copy`} onClick={() => { void copyOne(r.entry.address); }}>{r.entry.address}</div>
                <div className="rz-meta">
                  <div className="rz-lbl" title={`${r.entry.layer ?? ''} › ${r.entry.variable_group ?? ''} › ${r.entry.variable ?? ''}`}>{r.entry.layer ? `${r.entry.layer} › ${r.entry.variable}` : r.entry.label || 'not on a layer'}{r.lane ? ` ← ${r.lane.name}${r.by === 'binding' ? ' (bound in EXPORT)' : ''}` : ''}</div>
                  <div className="rz-hint" title={why}>{r.argType === 'i' ? `int ${intText(r.ints)}` : 'float 0–1'}{typeof r.entry.current_value === 'number' ? ` · now ${Math.round(r.entry.current_value * 1000) / 1000}` : ''}{r.route ? ` · ${r.route.src}` : ''}</div>
                </div>
                <div className={`rz-btn${flash === r.entry.address ? ' done' : ''}`} onClick={() => { void copyOne(r.entry.address); }}>{flash === r.entry.address ? '✓' : 'COPY'}</div>
                {r.status === 'ready'
                  ? <div className={`rz-btn${flash === `link:${r.entry.address}` ? ' done' : ''}`} title={`${r.lane!.name} → ${r.entry.address} · for ${r.song!.name} only`} onClick={() => link([r])}>LINK</div>
                  : r.status === 'linked'
                    ? <div className="rz-btn done" title={why}>{chip}</div>
                    : <div className={`rz-btn${flash === `route:${r.entry.address}` ? ' done' : ''}`} title={`${why} · adds a route to this address for ${r.song?.name ?? active?.name ?? 'the active song'}; pick its source in ROUTING`} onClick={() => { addMappingTo(target, r.entry.address, r.song?.id ?? undefined); flashFor(`route:${r.entry.address}`); }}>{chip} · → ROUTE</div>}
              </div>
            </div>
          );
        })}
        {filtered.length > SHOW_MAX && <div className="rz-more">{filtered.length - SHOW_MAX} more — narrow the filter</div>}
      </div>
    </>
  );
}
