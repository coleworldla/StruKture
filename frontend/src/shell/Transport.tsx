import { useEffect, useRef } from 'react';
import { closeTempoEditor, openTempoEditor, useTempo } from '@/engine/tempo';
import { TempoEditor } from './TempoEditor';
import { E } from '@/engine/state';
import { duration, scrubStart, setRateV, toggleLoop, togglePlay, transportGuardWhy, useTransport } from '@/engine/clock';
import { activeFillerEntry, fillerHasNoGrid, useFillers } from '@/engine/fillers';
import { markDirty, markTimeDirty, registerDrawer, registerRef } from '@/engine/tick';
import { drawMini } from '@/engine/draw';
import { useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import { fmtShort } from '@/time/smpte';
import { midiBind, midiCtx, midiFg, useMidi } from '@/engine/midi';
import { targetSlug } from '@/engine/routing';
import { standbyTransportHelp } from '@/engine/standbyPolicy';
import { useLiveHost, useStandby } from './StandbyGuard';

/**
 * The readouts the frame loop writes, each handed over by one ref callback made once: an inline `(el) => registerRef(…)`
 * is a new function every render, so React detaches it (null) and attaches the new one — and every registerRef marks
 * every canvas of the app dirty. Opening the BPM editor re-rendered this bar and so repainted every panel on the next
 * frame (~2 s with a 200k-key KEYFRAMES lane on screen).
 */
const refTime = (el: HTMLElement | null) => registerRef('time', el);
const refSmpte = (el: HTMLElement | null) => registerRef('smpte', el);
const refMini = (el: HTMLElement | null) => registerRef('ph_mini', el);
const refTempoBpm = (el: HTMLElement | null) => registerRef('tempo_bpm', el);
const refSecname = (el: HTMLElement | null) => registerRef('secname', el);

export function Transport() {
  // only what mounts the BPM editor: refreshTempo's rev is the editor's own business, not a re-render of this bar
  const tempoOpen = useTempo((s) => s.open);
  const tempoSongId = useTempo((s) => s.songId);
  const tempoRequestRev = useTempo((s) => s.requestRev);
  const tempoRequestedTime = useTempo((s) => s.requestedTime);
  const songId = useApp((s) => s.songs[s.activeSong]?.id);
  const ready = useApp((s) => s.ready);
  const playing = useTransport((s) => s.playing);
  const rateV = useTransport((s) => s.rateV);
  const loopOn = useTransport((s) => s.loopOn);
  const loopA = useTransport((s) => s.loopA);
  const loopB = useTransport((s) => s.loopB);
  const dur = useTransport((s) => s.dur);
  const showSmpte = useSettings((s) => s.set.showSmpte);
  const fps = useSettings((s) => s.set.fps);
  const bpm = useApp((s) => s.songs[s.activeSong]?.bpm ?? null);
  const midiLearn = useApp((s) => s.midiLearn);
  const tapps = useSettings((s) => s.set.transportApps);
  const openSettings = useApp((s) => s.openSettings);
  const setSettingsTab = useApp((s) => s.setSettingsTab);
  const followers = (tapps || []).filter((a) => a.on);
  const midiRev = useMidi((s) => s.rev);
  // BACKUP [0.43.0]: on a STANDBY the LIVE computer drives the transport — ▶, LOOP, the scrub, TEMPO and the grid editor
  // are shown, disabled, and say so (the clock refuses them too)
  const standby = useStandby();
  const liveHost = useLiveHost();
  const held = standby ? { 'aria-disabled': true, 'data-help-disabled': standbyTransportHelp(liveHost) } : {};
  // FILLER [0.58.0]: a filler is the active entry (running, or stopped by PANIC) — ▶ says why PLAY is refused (a click
  // still asks, and the clock's LOG line answers), and the beat grid has nothing to edit: its tempo is its BPM and the
  // live beat. (Re-rendered by the filler's start and end and by the set list's active row; read at render.)
  const fillerRun = useFillers((s) => s.running);
  const fillerRow = useApp((s) => (s.songs[s.activeSong]?.filler ? s.songs[s.activeSong].name : null));
  const filler = fillerRun || fillerRow ? activeFillerEntry() : null;
  const playWhy = !standby && filler ? transportGuardWhy('PLAY') : null;
  const gridWhy = filler ? fillerHasNoGrid(filler.song.name) : null;
  const mini = useRef<HTMLCanvasElement>(null);
  // Every commit of this bar used to hand its readouts over again, and so repaint every canvas on the next frame — a
  // pause, a TEMPO move or an fps change while paused gave the spectrum, the LYRICS word and LIVE their frame at the
  // paused time that way. The stable refs above no longer do it, so a commit asks for that frame itself: every one but
  // those where only the BPM editor's own state changed (opening or closing it repaints nothing).
  const inputs = [songId, ready, playing, rateV, loopOn, loopA, loopB, dur, showSmpte, fps, bpm, midiLearn, tapps, openSettings, setSettingsTab, midiRev, standby];
  const tempoInputs = [tempoOpen, tempoSongId, tempoRequestRev, tempoRequestedTime];
  const last = useRef<{ inputs: unknown[]; tempo: unknown[] } | null>(null);
  useEffect(() => {
    const prev = last.current;
    last.current = { inputs, tempo: tempoInputs };
    const same = (a: unknown[], b: unknown[]) => a.every((v, i) => Object.is(v, b[i]));
    // (the BPM editor opening or closing: the time-driven layers still draw, as the full frame drew them — after a
    // paused seek that frame put the spectrum and the LYRICS word at the new time)
    if (prev && same(inputs, prev.inputs) && !same(tempoInputs, prev.tempo)) { markTimeDirty(); return; }
    markDirty();
  });

  useEffect(() => {
    const cv = mini.current;
    if (!cv) return;
    const draw = () => drawMini(cv);
    registerDrawer('mini', draw);
    const ro = new ResizeObserver(draw);
    ro.observe(cv);
    return () => { registerDrawer('mini', null); ro.disconnect(); };
  }, []);

  // loop points and the loop toggle are drawn into the overview map
  useEffect(() => { markDirty(); }, [loopA, loopB, loopOn]);

  const loopTxt = `${loopA != null ? 'I ' + fmtShort(loopA) : 'I —'} ${loopB != null ? 'O ' + fmtShort(loopB) : 'O —'}`;
  const rateTxt = `×${(rateV / 100).toFixed(2)}${bpm != null ? ' ' + Math.round((bpm * rateV) / 100) : ''}`;

  return (
    <div className={`transport${standby ? ' standby' : ''}`}>
      <div className={`play${playing ? ' on' : ''}`} onClick={standby ? undefined : togglePlay} title="Space" {...held}
        {...(playWhy ? { 'aria-disabled': true, 'data-help-disabled': playWhy } : {})}>{playing ? '❚❚' : '▶'}</div>
      <div className={`loop${loopOn ? ' on' : ''}`} onClick={standby ? undefined : () => { toggleLoop(); }} title="I / O set points · L toggles"
        data-help="Repeat the song between its I and O points — I and O set them, L switches the loop. A FILLER loops its own LOOP bars (its ⋯): while one is the active entry the loop points are refused; they belong to songs." {...held}>
        ↻ LOOP<span className="io">{loopTxt}</span>
      </div>
      <div className="clock"><span ref={refTime}>0:00.00</span><span className="dur"> / {fmtShort(dur)}</span></div>
      {showSmpte && (
        <div className="smpte" title="SMPTE timecode · rate + per-song offset in Settings › Timecode / set list">
          <span className="tc" ref={refSmpte}>00:00:00:00</span>
          <span className="lbl">SMPTE {fps}</span>
        </div>
      )}
      <div className="mini" onPointerDown={standby ? undefined : (e) => scrubStart(e, (px, r) => (px / r.width) * duration())} data-help-title="Scrub"
        data-help={standby ? standbyTransportHelp(liveHost) : 'The song from start to end: press or drag to move the playhead there — playing, it plays on from where you let go. A FILLER plays on the live beat and has no playhead to move: while one is the active entry a press here is refused.'}>
        <canvas ref={mini} />
        <div className="playhead" ref={refMini} />
      </div>
      <div className="tempo" onContextMenu={standby ? undefined : midiCtx('tempo')}>
        <span className="lbl" title="right-click: MIDI learn (shift-right-click unbinds)" style={{ color: midiFg('tempo', midiLearn) }}>TEMPO{midiBind('tempo') ? ` · ${midiBind('tempo')}` : ''}</span>
        <input type="range" min={50} max={150} value={rateV} disabled={standby} onChange={(e) => setRateV(Number(e.target.value))}
          {...(standby ? { 'data-help-title': 'TEMPO', 'data-help': standbyTransportHelp(liveHost) } : {})} />
        <span className="val" ref={refTempoBpm}>{rateTxt}</span>
      </div>
      <button className="cbtn" disabled={!ready || !E.A || standby || !!gridWhy} onClick={() => openTempoEditor()} title="Edit BPM markers, beat alignment and In/Out analysis"
        {...(standby ? { 'data-help-disabled': `STANDBY — ${liveHost} is LIVE: edit the beat grid there; it is copied here by itself` } : gridWhy ? { 'data-help-disabled': gridWhy } : {})}>BPM / BEAT GRID</button>
      {tempoOpen && ready && E.A && tempoSongId === songId && !gridWhy && <TempoEditor key={`${songId}-${tempoRequestRev}`} initialTime={tempoRequestedTime} close={closeTempoEditor} />}
      {followers.length > 0 && (
        <div className="tout" title={`transport control → ${followers.map((a) => a.name).join(', ')} · Settings › TRANSPORT`} onClick={() => { setSettingsTab('transport'); openSettings(true); }}>
          ⇉ {followers.map((a) => targetSlug(a.name)).join(' · ')}
        </div>
      )}
      <div className="secname"><span ref={refSecname}>—</span></div>
    </div>
  );
}
