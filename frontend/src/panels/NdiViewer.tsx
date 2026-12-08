/**
 * NDI VIEWER [0.18.1] (+ PANEL › NDI VIEWER): a proxy monitor of one NDI source on the network — the
 * media server's output, a camera, a test pattern — small and rate-capped, so the operator can see
 * what is going out and the MCP tools (ndi_sources · ndi_connect · ndi_frame) can review frames.
 * The frames come from the host's loopback frame server; nothing here is full resolution.
 */
import { useEffect, useState } from 'react';
import { configureNdi, connectNdi, disconnectNdi, NDI_RATES, NDI_SIZES, NDI_TOOLS_URL, ndiLine, ndiNextFrameUrl, refreshNdi, useNdi, watchNdi } from '@/engine/ndi';
import { openUrl } from '@/engine/appInfo';
import { isNative } from '@/bridge/juce';

export function NdiViewerPanel() {
  const status = useNdi((s) => s.status);
  const [pick, setPick] = useState('');
  const [src, setSrc] = useState('');
  useEffect(() => watchNdi(), []);
  // frame-accurate delivery [0.18.2]: ask the host for "the frame after N" in a loop — the request
  // returns as soon as the next frame is encoded, so every frame shows once, in order, at the source's
  // pace (30 fps timecode and clips stay 30 distinct frames); a timer-driven reload sampled and skipped
  // framesEncoded restarts with every connection; frameSeq never goes back, so the chain below survives reconnects
  const showing = !!status?.connected && (status?.framesEncoded || 0) > 0;
  const cap = status?.fpsCap || 12;
  const frameBase = status?.frameUrl || '';
  useEffect(() => {
    if (!showing || !frameBase) return;
    let stopped = false;
    let after = 0;
    let current: string | null = null;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const loop = async () => {
      while (!stopped) {
        try {
          const r = await fetch(ndiNextFrameUrl(after), { cache: 'no-store' });
          if (stopped) break;
          if (r.status === 200) {
            after = Number(r.headers.get('X-Frame-Seq') || after + 1);
            const url = URL.createObjectURL(await r.blob());
            if (stopped) { URL.revokeObjectURL(url); break; }
            setSrc(url);
            if (current) URL.revokeObjectURL(current);
            current = url;
          } else {
            await sleep(80);   // 204: no newer frame within the server's second — ask again
          }
        } catch {
          await sleep(300);
        }
      }
      if (current) URL.revokeObjectURL(current);
    };
    void loop();
    return () => { stopped = true; };
  }, [showing, frameBase]);

  if (!isNative()) {
    return <div className="rz-empty"><b>NDI VIEWER</b> runs in the desktop app: it receives an NDI source's preview stream through the NDI runtime and shows it here, small and rate-capped, for a look at what the media server puts out. The MCP tools <code>ndi_sources</code>, <code>ndi_connect</code> and <code>ndi_frame</code> read the same frames.</div>;
  }
  if (status && !status.runtimeLoaded) {
    return (
      <div className="rz-empty">
        <b>NDI runtime not found.</b> The viewer loads NDI's own runtime (Processing.NDI.Lib) from this machine; it comes with <b>NDI Tools</b> (free) or the NDI Runtime installer.
        <div style={{ marginTop: 8, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <div className="cbtn cyan" onClick={() => openUrl(NDI_TOOLS_URL)}>⤴ GET NDI TOOLS</div>
          <div className="cbtn" onClick={() => void refreshNdi()}>↻ TRY AGAIN</div>
        </div>
        {status.runtimeCandidates?.length ? <div style={{ marginTop: 8 }}>Looked in: {status.runtimeCandidates.map((c) => <code key={c} style={{ display: 'block' }}>{c}</code>)}</div> : null}
        {status.error ? <div style={{ marginTop: 6, color: '#ffc94d' }}>{status.error}</div> : null}
      </div>
    );
  }

  const sources = status?.sources ?? [];
  const wanted = status?.wanted || '';
  const names = [...new Set([...sources.map((x) => x.name), ...(wanted ? [wanted] : [])])];
  const selected = pick || wanted || '';
  const connect = () => { const name = selected || sources[0]?.name || ''; if (name) void connectNdi(name); };
  return (
    <>
      <div className="rz-bar">
        <label>SOURCE</label>
        <select value={selected} onChange={(e) => setPick(e.target.value)} title="the NDI sources found on the network (NDI's own discovery; sources on other subnets need NDI Access Manager)">
          <option value="">{sources.length ? '— pick a source —' : status?.started ? '— no NDI source found yet —' : '— scanning —'}</option>
          {names.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
        <div className="cbtn" title="look for sources again" onClick={() => void refreshNdi()}>↻ SCAN</div>
        {wanted && status?.connected
          ? <div className="cbtn" title={`stop receiving ${wanted}`} onClick={() => void disconnectNdi()}>■ DISCONNECT</div>
          : <div className={`cbtn pink${!selected && !sources.length ? ' off' : ''}`} title="receive the picked source on its NDI preview stream" onClick={connect}>▶ CONNECT</div>}
        <div className="ndi-bar-chips">
          <label>STREAM</label>
          <div className={`rz-chip${status?.stream !== 'full' ? ' on' : ''}`} title="the sender's preview stream: its own small rendition (about 640 px) at the source frame rate — cheap on the wire" onClick={() => void configureNdi(status?.maxWidth || 480, cap, 'proxy')}>PROXY</div>
          <div className={`rz-chip${status?.stream === 'full' ? ' on' : ''}`} title="the full stream, downscaled here: sharper, at the cost of the full stream's bandwidth" onClick={() => void configureNdi(status?.maxWidth || 480, cap, 'full')}>FULL</div>
          <label>SIZE</label>
          {NDI_SIZES.map((w) => <div key={w} className={`rz-chip${status?.maxWidth === w ? ' on' : ''}`} title={`longest side of the served frame: ${w} px`} onClick={() => void configureNdi(w, cap)}>{w}</div>)}
          <label>RATE</label>
          {NDI_RATES.map((f) => <div key={f} className={`rz-chip${cap === f ? ' on' : ''}`} title={f >= 30 ? `every frame of a ${f} fps source (a cap at or above the source rate passes them all)` : `encode at most ${f} frames per second`} onClick={() => void configureNdi(status?.maxWidth || 480, f)}>{f} FPS</div>)}
        </div>
      </div>
      <div className="ndi-stage">
        {showing && src
          ? <img className="ndi-frame" src={src} alt="" draggable={false} />
          : <div className="rz-empty">
              {wanted
                ? <><b>{wanted}</b> — {!status?.connected
                    ? 'connecting…'
                    : (status.connections || 0) > 0
                      ? 'connected to the sender, waiting for video. A source that is not rendering sends nothing; NDI Studio Monitor would show the same.'
                      : <>waiting for the sender to accept the connection{status.connectingMs > 1000 ? <> · <b>{Math.round(status.connectingMs / 1000)} s</b></> : null}. Some senders — LightAct among them — keep a receiver that has just disconnected waiting for several seconds; nothing is wrong yet, and pressing CONNECT again only restarts the wait.{status.connectingMs > 20000 ? ' Still nothing after 20 s: check that the source is running and that this machine can reach it.' : ''}</>}
                  {status?.error ? <div style={{ color: '#ffc94d', marginTop: 6 }}>{status.error}</div> : null}</>
                : sources.length
                  ? <>Pick a source and press <b>▶ CONNECT</b>. {sources.length} on the network: {sources.map((x) => x.name).join(' · ')}.</>
                  : <>Looking for NDI sources on the network… LightAct, Resolume, TouchDesigner, OBS and NDI Tools' Test Patterns all appear here once they send. Sources on another subnet need NDI Access Manager on this machine.</>}
            </div>}
        <div className="ndi-meta">
          <span className={status?.receiving ? 'ndi-live' : status?.connected ? 'ndi-stale' : ''}>{status?.receiving ? '● LIVE' : status?.connected ? '○ WAITING' : '○'}</span>
          {' '}{ndiLine(status)}{status?.frameSeq ? ` · frame ${status.frameSeq}` : ''}{status?.jpegBytes ? ` · ${Math.round(status.jpegBytes / 1024)} KB` : ''}
          {status?.switching ? <span className="ndi-stale">{` · switching to ${status.stream === 'full' ? 'FULL' : 'PROXY'} — the picture keeps playing until the new stream delivers${status.connectingMs > 1500 ? ` (${Math.round(status.connectingMs / 1000)} s)` : ''}`}</span> : null}
          {status?.receiving && status.fpsOut < Math.min(cap, status.fps) * 0.7 ? <span className="ndi-stale">{` · serving ${status.fpsOut.toFixed(1)} of ${status.fps.toFixed(1)} fps — a smaller SIZE or a lower RATE eases the encode`}</span> : null}
          {' · '}MCP: ndi_sources · ndi_connect · ndi_frame
        </div>
      </div>
    </>
  );
}

export function NdiCaption() {
  const status = useNdi((s) => s.status);
  useEffect(() => watchNdi(), []);
  return <>{ndiLine(status)}</>;
}
