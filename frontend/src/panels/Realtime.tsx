import { useEffect, type MouseEvent as ReactMouseEvent } from 'react';
import { refreshRtDevices, rtGain, rtModelText, rtSourceOpts, rtStatus, RT_LANES, setRtGain, setRtSource, toggleRealtimeCapture, useRealtime } from '@/engine/realtime';
import { useTransport } from '@/engine/clock';
import { isNative } from '@/bridge/juce';
import { analyzerPlugins, fullKey, useAnalyzers } from '@/engine/analyzers';
import { usePrefs } from '@/persist/prefs';
import { routeMenuSources } from '@/engine/routeFrom';
import { openRouteMenu } from '@/shell/routeMenuStore';
import { refFor } from './Perform';
import { useCommitFrame } from '@/shell/commitFrame';

const ROUTE_IT = 'Right-click to make an OSC, MIDI CC, MIDI NOTE or DMX route from it.';

/**
 * Right-click a lane or a dot: the route menu for its sources [0.42.0]. Not on the gain field — a text field keeps its own
 * menu (copy, paste) — X16.
 */
function routeMenu(keys: string[]) {
  return (e: ReactMouseEvent<HTMLElement>) => {
    if (e.target instanceof Element && e.target.closest('input,textarea,select')) return;
    openRouteMenu(e, routeMenuSources(keys).sources, 'REALTIME');
  };
}

/** the dots under the lanes: what each shows, the sources it offers */
const DOTS: { ref: `rt_${string}`; label: string; keys: string[]; help: string; tight?: boolean; at?: string }[] = [
  { ref: 'rt_onset', label: 'onsetEvent', at: '@0.45', keys: ['rt:onset'], help: `Lit while the onset lane is at 0.45 or more — a new sound starting. RT·onset in ROUTING. ${ROUTE_IT}` },
  { ref: 'rt_drums', label: 'drumsEvent', at: '@0.55', keys: ['rt:drumsLikelihood'], help: `Lit while the drumsLikelihood lane is at 0.55 or more — drums playing. RT·drumsLikelihood in ROUTING. ${ROUTE_IT}` },
  { ref: 'rt_bp', label: 'beat', tight: true, keys: ['on:beat', 'phase:beat'], help: 'Lights on each beat of the song\'s BPM / BEAT GRID. Right-click to make a route from ON·BEAT (a GATE opening on every beat) or PHASE·BEAT (0–1 through each beat).' },
  { ref: 'rt_brp', label: 'bar', tight: true, keys: ['on:bar', 'phase:bar'], help: 'Lights on each bar of the song\'s BPM / BEAT GRID. Right-click to make a route from ON·BAR (a GATE opening on every bar) or PHASE·BAR (0–1 through each bar).' },
  { ref: 'rt_php', label: 'phrase', tight: true, keys: ['on:phrase'], help: 'Lights on each phrase. Right-click to make a route from ON·PHRASE — a GATE opening every 8 bars, counted from bar 1 of the song.' },
];

export function RealtimeCaption() {
  useRealtime((s) => s.rev);
  useTransport((s) => s.playing);
  const st = rtStatus();
  return <span className="rt-status" style={{ color: st.fg }}><span className="rt-statusdot" style={{ background: st.fg }} />{st.text}</span>;
}

export function RealtimePanel() {
  const source = useRealtime((s) => s.source);
  const capturing = useRealtime((s) => s.capturing);
  useRealtime((s) => s.rev);
  // (a gain edit bumps rev with it — read to tell that commit apart, never a render of its own)
  const gains = useRealtime((s) => s.gains);
  // external analyzer plugins (Settings › PLUGINS) add their own lane block below the native lanes while on
  const anRev = useAnalyzers((s) => s.rev);
  const prefsRev = usePrefs((s) => s.rev);
  const plugins = analyzerPlugins().filter((p) => p.enabled());
  const native = isNative();
  // every commit keeps the full frame it had (useCommitFrame), but a per-lane gain typed or stepped in its field: the gain
  // scales the OSC out only — no drawer reads useRealtime — so the keystroke repaints nothing. A rev bump of its own (the
  // device list, a capture that failed) changes no input and no gain, so it keeps its frame, as a source or capture change does.
  useCommitFrame([source, capturing, anRev, prefsRev, native], [gains]);

  useEffect(() => { if (native) void refreshRtDevices(); }, [native]);

  return (
    <>
      <div className="rt-cap">
        <div className="rt-caplbl">CAPTURE</div>
        <select className="rt-capsel" value={source} onChange={(e) => setRtSource(e.target.value)}>
          {rtSourceOpts().map((o) => <option key={o.v} value={o.v}>{o.name}</option>)}
        </select>
        {native && (
          <div className={`rt-arm${capturing ? ' on' : ''}`} title={capturing ? 'stop the native capture' : 'start the native realtime analyzer on this source'}
            data-help-title={capturing ? 'Stop capture' : 'Start capture'}
            data-help={capturing
              ? 'Stop the native capture. The lanes below fall back to the loaded song\'s analysis while it plays, and LTC (audio in) timecode and LIVE ANALYSIS lose their input — both read this capture.'
              : 'Start the native realtime analyzer on the source picked to the left. Its levels drive the lanes below and the RT· routing sources (each lane also sent as /strukture/realtime/<lane> while Settings › OSC & NETWORK › Publish all realtime lanes is on); LTC (audio in) timecode is decoded from this capture too.'}
            onClick={toggleRealtimeCapture}>
            {capturing ? '■ STOP' : '● CAPTURE'}
          </div>
        )}
        <div className="rt-model">{rtModelText()}</div>
      </div>
      <div className="rt-lanes">
        {RT_LANES.map(([k, color]) => (
          <div key={k} className="rt-lane" title={`/strukture/realtime/${k}`} onContextMenu={routeMenu([`rt:${k}`])}
            data-help-title={`RT·${k}`} data-help={`The live ${k} level, 0–1 — RT·${k} in ROUTING, and /strukture/realtime/${k} while Settings › OSC & NETWORK › Publish all realtime lanes is on. ${ROUTE_IT}`}>
            <div className="rt-lname">{k}</div>
            <div className="rt-meter"><div ref={refFor(`rtm_${k}`)} style={{ background: color }} /></div>
            <div className="rt-val" ref={refFor(`rtv_${k}`)}>0.00</div>
            <input className="rt-gain" type="number" min={0} max={4} step={0.1} value={rtGain(k)} title="per-lane OSC gain"
              onChange={(e) => { const v = parseFloat(e.target.value); if (!Number.isNaN(v)) setRtGain(k, v); }} />
          </div>
        ))}
        <div className="rt-foot">
          {DOTS.map((d) => (
            <div key={d.ref} className={`rt-ev${d.tight ? ' tight' : ''}`} onContextMenu={routeMenu(d.keys)} data-help-title={d.label} data-help={d.help}>
              <div className="rt-evdot" ref={refFor(d.ref)} />{d.label}{d.at && <> <span>{d.at}</span></>}
            </div>
          ))}
          <div style={{ flex: 1 }} />
          <div className="rt-osc" ref={refFor('rt_osc')}>OSC streaming · {RT_LANES.length} lanes</div>
        </div>
        {plugins.map((p) => (
          <div key={p.id} className="rt-plug">
            <div className="rt-plughd">
              <span className="rt-plugname">{p.name.toUpperCase()} PLUGIN</span>
              <span className="rt-plugstat" ref={refFor(`extst_${p.id}`)} style={{ color: p.status().fg }}>{p.status().text}</span>
            </div>
            {p.lanes().map((l) => {
              const k = fullKey(p.id, l.key);
              return (
                <div key={k} className="rt-lane" title={`${l.addr} → ext:${k}`} onContextMenu={routeMenu([`ext:${k}`])}
                  data-help-title={`${p.name.toUpperCase()}·${l.name}`} data-help={`${p.name}'s ${l.name} lane (${l.kind}), 0–1 — ${p.name.toUpperCase()}·${l.name} in ROUTING. ${ROUTE_IT}`}>
                  <div className="rt-lname">{l.name}</div>
                  <div className="rt-meter"><div ref={refFor(`extm_${k}`)} style={{ background: l.color }} /></div>
                  <div className="rt-val" ref={refFor(`extv_${k}`)}>0.00</div>
                  <div className="rt-lkind">{l.kind}</div>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </>
  );
}
