/**
 * STEMS [0.59.0] — the song as rows of waveforms: MASTER on top, then DRUMS / BASS / VOCALS / OTHER / INSTRUMENTAL, each
 * drawn from its separated audio across the whole song, with the playhead through all of them. S solos a stem (solos add
 * up), M takes one out of the mix, a click on a waveform moves the playhead. A separated stem shows where it comes IN
 * and goes OUT, and → CUES writes those moments into CUE SHEET. CREATE STEMS and its progress are in the header, beside the
 * stem splitter it uses: Demucs or DeFormer.
 * ▸ opens the analysis strips the cards used to show (kick / snare / hats, bass notes, envelopes) and, with stems made by
 * DeFormer, OTHER's parts as rows of their own: guitars, piano, keys, strings … S on one hears it alone, M takes it out.
 *
 * Without separated stems the rows show each stem's curve derived from the analysis, S is a filtered approximation of
 * one stem at a time, and M and → CUES wait for CREATE STEMS.
 */
import { useEffect, useRef, useState } from 'react';
import { E, songDataFor } from '@/engine/state';
import { activeRealStems, BASE_STEMS, clearStemMix, drawStemRows, drawStems, otherParts, stemDefs, stemRows, stemSoloNote, stemsStale, toggleStemMute, toggleStemSolo, useStems } from '@/engine/stems';
import { stemsToCues } from '@/engine/stemCues';
import { createStems, ensureStemAudio } from '@/engine/jobs';
import { markDirty, registerDrawer, registerRef } from '@/engine/tick';
import { seekTo } from '@/engine/clock';
import { invoke, isNative } from '@/bridge/juce';
import { useApp } from '@/store/app';
import { chooseStemsModel, STEM_MODELS, stemsMadeBy, useStemEngine } from '@/engine/stemEngine';
import { usePrefs } from '@/persist/prefs';

export function StemsCaption() {
  useStems((s) => s.rev);
  return <>{stemSoloNote()}</>;
}

/** the playhead through every row, moved by the frame loop (one ref callback, made once) */
const refPlayhead = (el: HTMLElement | null) => registerRef('ph_stems', el);

/** What the next CREATE STEMS separates with: Settings › MODELS › Stems made by, where the button is. */
function StemMaker() {
  const { state, deformerState, stemsDevice } = useStemEngine();
  const model = usePrefs((s) => s.stemsModel);
  const onCpu = usePrefs((s) => s.stemsOn) === 'cpu';
  if (state !== 'ready') return null;
  const no = stemsDevice !== 'cuda' ? 'NEEDS AN NVIDIA GPU' : onCpu ? 'STEMS RUN ON CPU' : '';
  const offered = no || deformerState !== 'ready' ? STEM_MODELS.slice(0, 1) : STEM_MODELS;
  return (
    <select className="stm-maker" value={stemsMadeBy() === 'DeFormer' ? model : 'demucs'} data-help-title="Stem splitter"
      data-help={`What the next CREATE STEMS separates songs with, on this computer. DEMUCS is the quick one: DRUMS, BASS, VOCALS and OTHER. DEFORMER gives the same four and opens OTHER into its guitars, piano, keys, strings, wind and more: it needs an NVIDIA GPU and takes much longer, MEDIUM longer than SMALL.${no ? '' : deformerState === 'ready' ? ' Stems a song already has stay until you create them again.' : ' INSTALL… opens Settings › MODELS & PROJECT, where DeFormer is downloaded.'}`}
      onChange={(e) => {
        const v = e.target.value;
        if (v === 'install') { const a = useApp.getState(); a.setSettingsTab('models'); a.openSettings(true); } else chooseStemsModel(v);
        e.currentTarget.blur();
      }}>
      {offered.map((m) => <option key={m.v} value={m.v}>{m.name.toUpperCase()}</option>)}
      {no ? <option value="no" disabled>{`DEFORMER · ${no}`}</option> : deformerState !== 'ready' && <option value="install">{deformerState === 'installing' ? 'DEFORMER · INSTALLING…' : 'DEFORMER · INSTALL…'}</option>}
    </select>
  );
}

/** CREATE STEMS, with the separation's progress while it runs; FULL MIX while a part is heard; the stems' folder. */
export function StemsExtras() {
  useStems((s) => s.rev);
  useApp((s) => s.analysisRev);
  const i = useApp((s) => s.activeSong);
  const song = useApp((s) => s.songs[s.activeSong]);
  const ready = useApp((s) => s.ready);
  const engine = useStemEngine((s) => s.state);
  useStemEngine((s) => s.deformerState);
  useStemEngine((s) => s.stemsDevice);
  usePrefs((s) => s.stemsModel);
  usePrefs((s) => s.stemsOn);
  const maker = stemsMadeBy();
  const { job, solo } = useStems.getState();
  const rs = activeRealStems();
  const running = !!song && (song.jobs.stems === 'RUNNING…' || job?.songId === song.id);
  const stale = !!song && stemsStale(song, songDataFor(song.id));
  const can = ready && !!song && !song.filler && !running;
  const label = running ? `CREATING… ${job && job.songId === song?.id ? `${job.pct}%` : ''}`.trim() : stale ? 'REDO · CHANNEL' : rs ? '↻ CREATE AGAIN' : 'CREATE STEMS';
  const why = !song ? 'Load a song first.' : song.filler ? 'A filler has no audio to separate.' : !ready ? 'The song is still loading.' : running ? `The separation is running${job?.message ? ` — ${job.message}` : ''}. The LOG has every step.` : '';
  const path = rs ? rs.trackDir || rs.dir : '';
  return (
    <>
      {solo && <div className="cbtn cyan" data-help-title="Full mix" data-help={`Hear the whole song again: every S and M off. Now: ${solo}.`} onClick={() => clearStemMix()}>■ FULL MIX</div>}
      <StemMaker />
      <div className={`cbtn${rs || running ? '' : ' pink'}${can ? '' : ' off'}`} aria-disabled={can ? undefined : true} data-help-title="Create stems" data-help-disabled={can ? undefined : why}
        style={stale && can ? { color: '#ffc94d', borderColor: '#ffc94d66' } : undefined}
        data-help={stale
          ? 'The song\'s music channel (L · ST · R in the set list) is not the one these stems were separated from: separate it again for the channel it plays now.'
          : `Separate ${song?.name ?? 'the song'} into DRUMS, BASS, VOCALS and OTHER${maker === 'DeFormer' ? ' — and OTHER into its guitars, piano, keys, strings, wind and more —' : ''} with ${maker} (Settings › MODELS & PROJECT${engine === 'ready' ? '' : ' — INSTALL STEM ENGINE first'}), saved in the song's Stems folder. The rows then show each stem's own waveform, S and M play the real audio, and each stem shows where it comes in and goes out. Without the engine the rows stay derived from the analysis.`}
        onClick={can ? () => { void createStems(i); } : undefined}>{label}</div>
      {isNative() && rs && <div className="cbtn" title={path} data-help-title="Stems folder" data-help={`Show this song's separated stems folder in File Explorer — ${path}`} onClick={() => { void invoke('revealPath', [path]).catch(() => undefined); }}>📁 FOLDER</div>}
    </>
  );
}

const WAVE_H = 44;

export function StemsPanel() {
  const ready = useApp((s) => s.ready);
  useApp((s) => s.analysisRev);
  const solo = useStems((s) => s.solo);
  const solos = useStems((s) => s.solos);
  const mutes = useStems((s) => s.mutes);
  useStems((s) => s.rev);
  const [open, setOpen] = useState<readonly string[]>([]);
  const canvases = useRef(new Map<string, HTMLCanvasElement>());
  const body = useRef<HTMLDivElement>(null);
  const setCanvas = (key: string) => (el: HTMLCanvasElement | null) => { if (el) canvases.current.set(key, el); else canvases.current.delete(key); };

  useEffect(() => {
    const draw = () => { drawStemRows((n) => canvases.current.get(`row:${n}`) || null, WAVE_H); drawStems((k) => canvases.current.get(k) || null); };
    registerDrawer('stems', draw);
    const ro = new ResizeObserver(() => markDirty());
    if (body.current) ro.observe(body.current);
    return () => { registerDrawer('stems', null); ro.disconnect(); };
  }, []);

  const otherOpen = open.includes('OTHER');
  const made = activeRealStems()?.jobId;
  useEffect(() => { markDirty(); if (E.songId) void ensureStemAudio(E.songId, otherOpen); }, [ready, solo, open, otherOpen, made]);

  // (another song: stems.ts switches S and M off when its buffer is installed — with this panel open or not)
  const A = ready ? E.A : null;
  const rows = A ? stemRows(A).filter((r) => !r.part || otherOpen) : [];
  const parts = otherParts();
  const defs = A ? stemDefs(A) : [];
  const seek = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!A || e.button !== 0) return;
    const el = e.currentTarget;
    const at = (x: number) => { const r = el.getBoundingClientRect(); seekTo(Math.max(0, Math.min(1, (x - r.left) / Math.max(1, r.width))) * A.dur); };
    at(e.clientX);
    el.setPointerCapture?.(e.pointerId);
    const move = (ev: PointerEvent) => at(ev.clientX);
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  };
  if (!A) return <div className="stm-body" ref={body}><div className="stm-empty">Load a song to see its stems.</div></div>;
  return (
    <div className="stm-body" ref={body}>
      <div className="stm-rows">
        {rows.map((row) => {
          const master = row.name === 'MASTER';
          const base = (BASE_STEMS as readonly string[]).includes(row.name);
          const soloOn = solos.includes(row.name) || (!solos.length && !mutes.length && solo === row.name);
          const muteOn = mutes.includes(row.name);
          const isOpen = open.includes(row.name);
          const def = defs.find((d) => d.name === row.name);
          const ins = row.regions.length;
          return (
            <div key={row.name} className={`stm-group${row.part ? ' part' : ''}`}>
              <div className="stm-row">
                <div className="stm-side">
                  <div className="stm-top">
                    <div className="stm-sw" style={{ background: row.color }} />
                    <div className="stm-name">{row.name}</div>
                    <div style={{ flex: 1 }} />
                    {!master && (
                      <div className={`stm-btn${soloOn ? ' on' : ''}`} role="button" aria-pressed={soloOn} aria-label={`Solo ${row.name}`} data-help-title={`Solo ${row.name}`}
                        style={soloOn ? { background: row.color, borderColor: row.color, color: '#0b0c0f' } : { color: row.color, borderColor: row.color + '66' }}
                        data-help={soloOn
                          ? `Stop soloing ${row.name}.`
                          : row.real
                            ? row.name === 'INSTRUMENTAL' ? 'Hear the song without its vocals: DRUMS, BASS and OTHER together, from their separated audio.' : `Hear ${row.name} from its separated audio. Solos add up: S on another stem plays them together. FULL MIX in the header ends it.`
                            : row.part ? `${row.name}'s audio is not loaded: its row says why.` : `Hear a filtered approximation of ${row.name} — one stem at a time. CREATE STEMS gives the real audio.`}
                        onClick={row.part && !row.real ? undefined : () => toggleStemSolo(row.name)}>S</div>
                    )}
                    {(base || row.part) && (
                      <div className={`stm-btn m${muteOn ? ' on' : ''}${row.real ? '' : ' off'}`} role="button" aria-pressed={muteOn} aria-label={`Mute ${row.name}`} aria-disabled={row.real ? undefined : true} data-help-title={`Mute ${row.name}`}
                        data-help={muteOn ? `Bring ${row.name} back into the mix.` : `Hear the song without ${row.name}.`}
                        data-help-disabled={row.real ? undefined : row.part ? `${row.name}'s audio is not loaded: its row says why.` : 'A stem can be taken out of the mix only when the song has its separated stems — CREATE STEMS in the header.'}
                        onClick={row.real ? () => toggleStemMute(row.name) : undefined}>M</div>
                    )}
                    {!master && !row.part && (
                      <div className="stm-more" role="button" aria-expanded={isOpen} data-help-title={`${row.name} analysis`}
                        data-help={row.name === 'OTHER' && parts.length
                          ? isOpen ? 'Hide the parts of OTHER and its analysis strips.' : `Open OTHER into its ${parts.length} part${parts.length === 1 ? '' : 's'} — ${parts.join(', ')} — each with its own waveform, S, M and → CUES, and its analysis strips.`
                          : isOpen ? `Hide ${row.name}'s analysis strips.` : `Show ${row.name}'s analysis strips under it: ${def?.subs.map((s) => s.name).join(', ') ?? ''}.`}
                        onClick={() => setOpen(isOpen ? open.filter((n) => n !== row.name) : [...open, row.name])}>{isOpen ? '▾' : '▸'}</div>
                    )}
                  </div>
                  <div className="stm-bot">
                    <div className="stm-note" title={row.note}>{row.note}</div>
                    {!master && ins > 0 && (
                      <div className="cbtn" data-help-title={`${row.name} → cues`}
                        data-help={`${row.name} comes in ${ins} time${ins === 1 ? '' : 's'} in this song (the bands on its waveform). Write each IN and OUT into CUE SHEET as a GENERAL cue in ${row.name}'s colour — one undo step. Doing it again replaces the ones it made; a cue you renamed or gave notes to stays.`}
                        onClick={() => { stemsToCues(row.name); }}>→ CUES</div>
                    )}
                  </div>
                </div>
                <div className="stm-wave" onPointerDown={seek} data-help-title={`${row.name} waveform`}
                  data-help={master
                    ? 'The whole song. Click or drag to move the playhead.'
                    : row.real
                      ? `${row.name} from its separated audio, on the same scale as the other stems.${ins ? ` The bands are where it plays: ${ins} stretch${ins === 1 ? '' : 'es'}, a line at each IN and OUT.` : ''} Click or drag to move the playhead.`
                      : row.part ? `${row.name}, a part of OTHER: ${row.note}. Click or drag to move the playhead.` : `${row.name} as the analysis estimates it — a curve, not its audio. CREATE STEMS draws the real waveform. Click or drag to move the playhead.`}>
                  <canvas ref={setCanvas(`row:${row.name}`)} />
                </div>
              </div>
              {isOpen && def?.subs.map((sub) => (
                <div key={sub.key} className="stm-sub">
                  <div className="stm-subname">{sub.name}</div>
                  <div className="stm-strip"><canvas ref={setCanvas(sub.key)} /></div>
                </div>
              ))}
            </div>
          );
        })}
        <div className="stm-phwrap"><div className="playhead" ref={refPlayhead} /></div>
      </div>
    </div>
  );
}
