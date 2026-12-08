import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { isNative } from '@/bridge/juce';
import { useSettings } from '@/settings/settings';
import { ESS_KEY_PROFILES, ESS_ONSET_METHODS, normalizeEssentia } from '@/settings/essentiaConfig';
import { useApp } from '@/store/app';
import { E } from '@/engine/state';
import { now as clockNow, seekTo, useTransport } from '@/engine/clock';
import {
  ESS_FEATURES, ESS_GROUPS, NOTE_NAMES, analyzeAllEss, analyzeEssSong, cancelAllEss, cancelEssSong, ensureEssSong, essFeature, essFormat, essLive, essLiveNow, essSong, essSourceName,
  frameValue, liveValue, probeEssentia, setEssentiaConfig, setListen, songRaw, songValue, useEssentia, type EssSong,
} from '@/engine/essentia';
import { deckEssLabel, deckEssMeter, deckEssName, deckEssReadout, deckEssState } from '@/engine/deckEssentia';
import { deckLabel, isMixPlayer } from '@/engine/deckMatch';
import { setDeckSync, useDeckSync } from '@/engine/deckSync';
import { normalizeDeckSync } from '@/settings/deckSyncConfig';
import { routeMenuSources } from '@/engine/routeFrom';
import { openRouteMenu } from '@/shell/routeMenuStore';
import './essentia.css';

type Mode = 'live' | 'song' | 'decks';

/** The curves SONG draws across the song (the rest are in the meters). */
const SONG_CURVES = ['momentary', 'flux', 'centroid', 'onsetStrength', 'dissonance', 'pitchConfidence'] as const;

const HELP_SOURCES = 'Every meter is a ROUTING source: ESS·' ;
const ROUTE_IT = 'Right-click to make an OSC, MIDI CC, MIDI NOTE or DMX route from it.';

/** Right-click a meter or a chroma note: the route menu for its source [0.42.0]. */
const routeMenu = (key: string) => (e: ReactMouseEvent<HTMLElement>) => openRouteMenu(e, routeMenuSources([key]).sources, 'ESSENTIA');

function useEssMode(): [Mode, (m: Mode) => void] {
  const [mode, setMode] = useState<Mode>(() => {
    try { return (localStorage.getItem('strukture.essentia.mode') as Mode) || 'live'; } catch { return 'live'; }
  });
  return [mode, (m) => { setMode(m); try { localStorage.setItem('strukture.essentia.mode', m); } catch { /* private */ } }];
}

function Meters({ mode }: { mode: Mode }) {
  const bars = useRef(new Map<string, HTMLDivElement>());
  const vals = useRef(new Map<string, HTMLSpanElement>());
  const spec = useRef<HTMLCanvasElement>(null);
  const chroma = useRef<HTMLDivElement>(null);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  useEffect(() => {
    let raf = 0;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      const now = performance.now();
      const liveOn = modeRef.current === 'live' && essLive(now);
      const s: EssSong | null = modeRef.current === 'song' ? essSong(E.songId) : null;
      const t = clockNow();
      const { frame: f } = essLiveNow();
      for (const feat of ESS_FEATURES) {
        if (feat.id.startsWith('chroma')) continue;
        const v01 = liveOn ? liveValue(feat.id, now) : s ? songValue(s, feat.id, t) : 0;
        const raw = liveOn ? (feat.id === 'onset' || feat.id === 'beat' || feat.id === 'beatPhase' ? v01 : frameValue(f, feat.id)) : s ? songRaw(s, feat.id, t) : NaN;
        const bar = bars.current.get(feat.id);
        if (bar) bar.style.width = `${(v01 * 100).toFixed(1)}%`;
        const val = vals.current.get(feat.id);
        if (val) { const txt = liveOn || s ? essFormat(feat.id, raw) : '—'; if (val.textContent !== txt) val.textContent = txt; }
      }
      // chroma: twelve cells, the key's tonic outlined
      const cells = chroma.current?.children;
      if (cells) {
        const key = liveOn ? f?.key ?? -1 : s ? s.keyIndex : -1;
        for (let i = 0; i < 12; i++) {
          const v = liveOn ? frameValue(f, 'chroma' + i) : s ? songValue(s, 'chroma' + i, t) : 0;
          const el = cells[i] as HTMLDivElement;
          el.style.setProperty('--v', v.toFixed(3));
          el.classList.toggle('tonic', i === key);
        }
      }
      const c = spec.current;
      if (c) drawSpectrum(c, liveOn ? f?.spectrum ?? null : null, liveOn ? f?.mel ?? null : null);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <>
      <div className="ess-spec-row">
        {mode === 'live' ? (
          <div className="ess-spec" data-help-title="SPECTRUM" data-help="The capture's spectrum, 30 Hz – 16 kHz in 48 bands on a log scale (dB), with Essentia's 24 mel bands as a line over it.">
            <canvas ref={spec} />
          </div>
        ) : <div className="ess-spec-gap" />}
        <div className="ess-chroma" ref={chroma} data-help-title="CHROMA" data-help="How much each of the twelve notes sounds now (Essentia's HPCP), C to B; the key's tonic is outlined. ROUTING: ESS·CHROMA C … ESS·CHROMA B.">
          {NOTE_NAMES.map((n, i) => (
            <div key={n} className="ess-cell" style={{ ['--h' as string]: String(i * 30) }} onContextMenu={routeMenu(`ess:chroma${i}`)}
              data-help-title={essSourceName('chroma' + i)} data-help={`How much ${n} sounds now (Essentia's HPCP), 0 – 1 — ${essSourceName('chroma' + i)} in ROUTING. ${ROUTE_IT}`}><span>{n}</span></div>
          ))}
        </div>
      </div>
      <div className="ess-groups">
        {ESS_GROUPS.map((g) => (
          <div key={g.id} className="ess-group">
            <div className="ess-gh">{g.label}</div>
            {ESS_FEATURES.filter((f) => f.group === g.id && !f.id.startsWith('chroma')).map((f) => (
              <div key={f.id} className="ess-meter" onContextMenu={routeMenu(`ess:${f.id}`)} data-help-title={essSourceName(f.id)} data-help={`${f.title}. ${HELP_SOURCES}${f.label} — LIVE while LISTEN hears the capture, else the active song's analysis at the playhead. ${ROUTE_IT}`}>
                <span className="ess-label">{f.label}</span>
                <span className="ess-track"><span className="ess-fill" style={{ background: f.color }} ref={(el) => { if (el) bars.current.set(f.id, el as HTMLDivElement); }} /></span>
                <span className="ess-val" ref={(el) => { if (el) vals.current.set(f.id, el); }}>—</span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}

function drawSpectrum(c: HTMLCanvasElement, bands: number[] | null, mel: number[] | null): void {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(c.clientWidth * dpr)), h = Math.max(1, Math.round(c.clientHeight * dpr));
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  const g = c.getContext('2d');
  if (!g) return;
  g.clearRect(0, 0, w, h);
  g.fillStyle = '#0b0c10';
  g.fillRect(0, 0, w, h);
  g.strokeStyle = '#1c1f27';
  g.lineWidth = 1;
  for (const db of [-20, -40, -60]) { const y = Math.round(h * (-db / 80)) + 0.5; g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
  if (!bands?.length) return;
  const n = bands.length, bw = w / n;
  for (let i = 0; i < n; i++) {
    const v = Math.max(0, Math.min(1, (bands[i] + 80) / 80));
    const bh = v * h;
    g.fillStyle = `hsl(${330 - (i / n) * 140}, 80%, ${45 + v * 20}%)`;
    g.fillRect(i * bw + 1, h - bh, Math.max(1, bw - 2), bh);
  }
  if (mel?.length) {
    // the mel bands as a line over the bars (MFCC's 24 bands, power in dB)
    g.strokeStyle = 'rgba(232,234,240,.55)';
    g.beginPath();
    mel.forEach((db, i) => {
      const x = (i + 0.5) * (w / mel.length);
      const y = h - Math.max(0, Math.min(1, (db + 100) / 100)) * h;
      if (i) g.lineTo(x, y); else g.moveTo(x, y);
    });
    g.stroke();
  }
}

function SongCurves({ s }: { s: EssSong }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [shown, setShown] = useState<string[]>(['momentary', 'flux', 'centroid']);
  const live = useRef({ s, shown });
  live.current = { s, shown };
  useEffect(() => {
    let raf = 0;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      const c = ref.current;
      if (!c) return;
      const { s: song, shown: which } = live.current;
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(1, Math.round(c.clientWidth * dpr)), h = Math.max(1, Math.round(c.clientHeight * dpr));
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
      const g = c.getContext('2d');
      if (!g) return;
      const dur = song.file.source?.duration || 1;
      g.fillStyle = '#0b0c10';
      g.fillRect(0, 0, w, h);
      // beats as faint ticks, onsets on the bottom edge
      g.fillStyle = 'rgba(110,231,183,.18)';
      for (const b of song.file.beats) g.fillRect(Math.round((b / dur) * w), 0, 1, h);
      g.fillStyle = 'rgba(232,234,240,.45)';
      for (const o of song.file.onsets) g.fillRect(Math.round((o / dur) * w), h - 5 * dpr, 1, 5 * dpr);
      for (const id of which) {
        const feat = ESS_FEATURES.find((f) => f.id === id);
        g.strokeStyle = feat?.color ?? '#e8eaf0';
        g.lineWidth = 1.2 * dpr;
        g.beginPath();
        const steps = Math.min(w, 1600);
        for (let i = 0; i <= steps; i++) {
          const t = (i / steps) * dur;
          const y = h - 6 * dpr - songValue(song, id, t) * (h - 10 * dpr);
          const x = (i / steps) * w;
          if (i) g.lineTo(x, y); else g.moveTo(x, y);
        }
        g.stroke();
      }
      const x = (clockNow() / dur) * w;
      g.fillStyle = '#7dd8ff';
      g.fillRect(Math.round(x), 0, Math.max(1, dpr), h);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);
  const dur = s.file.source?.duration || 1;
  return (
    <div className="ess-curves">
      <div className="ess-row">
        <span className="ess-h">CURVES</span>
        {SONG_CURVES.map((id) => {
          const f = ESS_FEATURES.find((x) => x.id === id);
          const on = shown.includes(id);
          return (
            <div key={id} className={`tc-follow${on ? ' on' : ''}`} style={on ? { background: f?.color, borderColor: f?.color } : undefined}
              data-help-title={f?.label} data-help={`Draw ${f?.label} across the song (${f?.title}).`}
              onClick={() => setShown(on ? shown.filter((x) => x !== id) : [...shown, id])}>{f?.label}</div>
          );
        })}
      </div>
      <canvas ref={ref} className="ess-song-canvas" data-help-title="The song" data-help="The song's ESSENTIA curves, scaled as ROUTING reads them, with its beats (green ticks) and onsets (white marks at the bottom). Click to move the playhead there."
        onClick={(e) => { const r = (e.target as HTMLCanvasElement).getBoundingClientRect(); seekTo(((e.clientX - r.left) / r.width) * dur); }} />
    </div>
  );
}

function AnalyzeAll() {
  const batch = useEssentia((s) => s.batch);
  const job = useEssentia((s) => s.job);
  const songs = useApp((s) => s.songs);
  useEssentia((s) => s.songRev);
  const analysed = songs.filter((x) => essSong(x.id)).length;
  const all = songs.length > 0 && analysed === songs.length;
  const busy = !!batch?.running || job?.state === 'running';
  return (
    <div className="ess-row">
      <button className="nb-btn" disabled={!songs.length || busy || !isNative()} onClick={() => void analyzeAllEss(all)}
        data-help-title={all ? 'ANALYZE ALL AGAIN' : 'ANALYZE ALL'}
        data-help={all
          ? 'Every set-list song has its ESSENTIA analysis: measure them all again (after changing ONSET, the tempo range or the KEY profile).'
          : 'Analyse every set-list song that has no ESSENTIA analysis yet, one after another — so the decks (DECK·KEY, DECK 2·ONSET …), ESS· and this panel have the whole set before the show.'}>
        {all ? 'ANALYZE ALL AGAIN' : 'ANALYZE ALL'}
      </button>
      {batch?.running && <button className="nb-btn small" onClick={() => void cancelAllEss()} data-help-title="CANCEL" data-help="Stop ANALYZE ALL: the song being analysed stops, the rest are left as they are.">CANCEL</button>}
      <span className="ess-dim" data-help-title="The set list" data-help="How many set-list songs have their ESSENTIA analysis loaded, and what ANALYZE ALL is doing.">
        {batch?.running
          ? `${Math.min(batch.done + 1, Math.max(1, batch.total))} / ${batch.total}${batch.current ? ` · ${batch.current}` : ''}`
          : batch && !batch.running && batch.total + batch.failed.length > 0
            ? `${batch.done} of ${batch.total} analysed${batch.cancelled ? ' (cancelled)' : ''}${batch.failed.length ? ` · not: ${batch.failed.map((f) => f.name).join(', ')}` : ''}`
            : `${analysed} of ${songs.length} songs analysed`}
      </span>
    </div>
  );
}

/** The DJ decks and what ESSENTIA knows of their songs — always shown; the decks appear as they come online [0.35.2]. */
function DecksRow() {
  const snap = useDeckSync((s) => s.snap);
  useDeckSync((s) => s.matches);
  useEssentia((s) => s.songRev);
  const songs = useApp((s) => s.songs);
  const cfg = normalizeDeckSync(useSettings((s) => s.set.deckSync));
  const fallback = normalizeEssentia(useSettings((s) => s.set.essentia)).deckFallback;
  const decks = snap?.decks ?? [];
  const off = !cfg.on && !cfg.mix;
  return (
    <div className="ess-row ess-decks" data-help-title="DECKS" data-help="What each DJ deck plays and where its Essentia sources in ROUTING — DECK·KEY, DECK 2·ONSET, MIX·MOMENTARY … — come from, at that deck's playhead, with FOLLOW on or off: an analysed set-list song from ESSENTIA's analysis (green); any other track from what the player tells, with PLAYER FALLBACK on (blue). The decks show here as DECK SYNC sees them come online.">
      <span className="ess-h">DECKS</span>
      {off && (
        <>
          <span className="ess-deck">DECK SYNC is off — switch it on and the DJ's decks show here as they come online</span>
          <button className="nb-btn small" onClick={() => setDeckSync({ on: true }, 'DECK SYNC')}
            data-help-title="SWITCH DECK SYNC ON" data-help="Join the Pro DJ Link network so the CDJs show up here and in DECK SYNC and DECK VIEWER. FOLLOW stays as it is set in DECK SYNC.">SWITCH DECK SYNC ON</button>
        </>
      )}
      {!off && !decks.length && (
        <span className="ess-deck">{!isNative()
          ? 'the decks need the desktop app'
          : cfg.on
            ? `no decks on the network yet — they show here as they come online${snap?.message ? ` · ${snap.message}` : ''}`
            : 'MIX is listening — the set-list song it hears shows here as the deck MIX'}</span>
      )}
      {decks.map((d) => {
        const st = deckEssState(d);
        const name = st ? songs.find((x) => x.id === st.songId)?.name ?? '' : '';
        return (
          <span key={d.player} className={`ess-deck${st?.analysed ? ' ok' : fallback ? ' player' : st ? ' todo' : ''}`}>
            <b>{isMixPlayer(d.player) ? deckLabel(d.player) : `DECK ${d.player}`}</b> {st ? `${name}${st.analysed ? '' : ' · not analysed'}` : 'not in the set list'}{!st?.analysed && fallback ? ' · from the player' : ''}
          </span>
        );
      })}
      <div style={{ flex: 1 }} />
      <div className={`tc-follow${fallback ? ' on' : ''}`} onClick={() => setEssentiaConfig({ deckFallback: !fallback }, 'ESSENTIA player fallback')}
        data-help-title="PLAYER FALLBACK"
        data-help="On top of ESSENTIA's own analysis: a deck whose track ESSENTIA has no audio of (not in the set list, or not analysed yet) still gives its DECK·… Essentia sources from what the player tells — ONSET from rekordbox's waveform hits, BEAT PULSE and BEAT PHASE from its beat grid, BPM the deck's tempo, KEY and MINOR from rekordbox's key, RMS, MOMENTARY, SHORT-TERM, INTEGRATED and RANGE from its waveform's level, CENTROID from its bass / mids / highs balance. The rest (pitch, chroma, dissonance …) needs the audio and reads 0. An analysed song always uses ESSENTIA's analysis. Off: those decks read 0.">PLAYER FALLBACK</div>
    </div>
  );
}

/** The features DECKS shows for each deck — each is a ROUTING source (DECK 2·MOMENTARY …). */
const DECK_METERS = ['beat', 'beatPhase', 'onset', 'onsetStrength', 'bpm', 'key', 'scale', 'rms', 'momentary', 'shortTerm', 'integrated', 'range', 'centroid'];

const SOURCE_CHIP = { essentia: 'ESSENTIA', player: 'PLAYER', none: 'NOTHING YET' } as const;

/** DECKS [0.35.5]: each deck's Essentia sources as ROUTING reads them now, and where they come from. */
function DeckMeters() {
  const snap = useDeckSync((s) => s.snap);
  useDeckSync((s) => s.matches);
  useEssentia((s) => s.songRev);
  useSettings((s) => s.set.essentia);
  const decks = snap?.decks ?? [];
  const bars = useRef(new Map<string, HTMLSpanElement>());
  const vals = useRef(new Map<string, HTMLSpanElement>());
  const rows = useRef(new Map<string, HTMLDivElement>());
  const facts = useRef(new Map<number, HTMLSpanElement>());
  useEffect(() => {
    let raf = 0;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      const now = performance.now();
      for (const d of useDeckSync.getState().snap?.decks ?? []) {
        for (const id of DECK_METERS) {
          const k = `${d.player}:${id}`;
          const { value, source } = deckEssMeter(d, id, now);
          const bar = bars.current.get(k);
          if (bar) bar.style.width = `${(value * 100).toFixed(1)}%`;
          const val = vals.current.get(k);
          const txt = source ? value.toFixed(2) : '—';
          if (val && val.textContent !== txt) val.textContent = txt;
          rows.current.get(k)?.classList.toggle('none', !source);
        }
        const f = facts.current.get(d.player);
        if (f) { const r = deckEssReadout(d); const txt = `${r.key}  ·  ${r.bpm} BPM`; if (f.textContent !== txt) f.textContent = txt; }
      }
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);
  if (!decks.length) return <div className="ess-sec ess-dim">No decks yet — each deck's Essentia sources show here once DECK SYNC sees it.</div>;
  return (
    <div className="ess-deckgrid">
      {decks.map((d) => {
        const src = deckEssReadout(d).source;
        const label = isMixPlayer(d.player) ? deckLabel(d.player) : `DECK ${d.player}`;
        return (
          <div key={d.player} className="ess-group">
            <div className="ess-deckhead">
              <b>{label}</b>
              <span className={`ess-src ${src}`} data-help-title="Where its values come from"
                data-help={src === 'essentia' ? 'ESSENTIA\'s analysis of the set-list song this deck plays — every feature, from the audio.'
                  : src === 'player' ? 'PLAYER FALLBACK: ESSENTIA has no audio of this track, so the values come from what the player tells — rekordbox\'s hits, grid, tempo and key, its waveform\'s level and bands. Rows it cannot give are dimmed.'
                    : 'Nothing to read yet: the track is not an analysed set-list song, and the player has not sent its waveform or key (or PLAYER FALLBACK is off).'}>{SOURCE_CHIP[src]}</span>
              <span className="ess-decktrack">{d.track?.title || '—'}</span>
            </div>
            <span className="ess-deckfacts" ref={(el) => { if (el) facts.current.set(d.player, el); }} data-help-title="Key and tempo"
              data-help="The track's key and the deck's tempo at its pitch — ESSENTIA's for an analysed song, else rekordbox's.">—</span>
            {DECK_METERS.map((id) => {
              const f = essFeature(id);
              const k = `${d.player}:${id}`;
              return (
                <div key={id} className="ess-meter" ref={(el) => { if (el) rows.current.set(k, el); }}
                  onContextMenu={(e) => openRouteMenu(e, routeMenuSources([`deckess:${d.player}:${id}`, `deckess:f:${id}`]).sources, 'ESSENTIA')}
                  data-help-title={deckEssName(d.player, id)} data-help={`${f?.title ?? ''}. ROUTING: ${deckEssName(d.player, id)} (this deck) or ${deckEssName('f', id)} (the deck DECK SYNC follows), 0 – 1. Right-click to make an OSC, MIDI CC, MIDI NOTE or DMX route from either.`}>
                  <span className="ess-label">{deckEssLabel(id)}</span>
                  <span className="ess-track"><span className="ess-fill" style={{ background: f?.color }} ref={(el) => { if (el) bars.current.set(k, el); }} /></span>
                  <span className="ess-val" ref={(el) => { if (el) vals.current.set(k, el); }}>—</span>
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

function SongView() {
  const song = useApp((s) => s.songs[s.activeSong] ?? null);
  const job = useEssentia((s) => s.job);
  const batching = useEssentia((s) => !!s.batch?.running);
  useEssentia((s) => s.songRev);
  useEffect(() => { if (song?.id) void ensureEssSong(song.id); }, [song?.id]);
  const s = essSong(song?.id);
  const running = job?.state === 'running';
  const mine = job && job.songId === song?.id;
  return (
    <div className="ess-sec">
      <AnalyzeAll />
      <div className="ess-row">
        <span className="ess-song">{song ? `♪ ${song.name}` : 'no song open'}</span>
        <button className="nb-btn pink" disabled={!song || running || batching || !isNative()} onClick={() => void analyzeEssSong(song?.id ?? null)}
          data-help-title="ANALYZE SONG" data-help="Run Essentia over the whole song file: the same frames LIVE measures, plus its tempo and beats (RhythmExtractor2013), its onsets, its key and its EBU R128 loudness. Stored as essentia.json in the song's library folder; ESS· routes then play it with the song. A song with timecode on one side is analysed from its music side only.">
          {s ? 'ANALYZE AGAIN' : 'ANALYZE SONG'}
        </button>
        {running && !batching && <button className="nb-btn small" onClick={() => void cancelEssSong()} data-help-title="CANCEL" data-help="Stop the analysis. Nothing is written.">CANCEL</button>}
        {running && (
          <span className="ess-progress" data-help-title="Progress" data-help="How far the analysis is: decoding, the frames, onsets, tempo and beats, then the loudness.">
            <span className="ess-progress-fill" style={{ width: `${Math.round((job?.progress ?? 0) * 100)}%` }} />
            <em>{Math.round((job?.progress ?? 0) * 100)} %</em>
          </span>
        )}
        {mine && job?.state === 'error' && <span className="nb-warn">{job.error}</span>}
      </div>
      {s ? (
        <>
          <div className="ess-row ess-facts">
            <span data-help-title="Tempo" data-help="RhythmExtractor2013 (multifeature) over the whole song, and how sure it is (0 – 1).">{s.file.bpm.toFixed(1)} <em>BPM</em> <i>{Math.round(s.file.bpmConfidence * 100)} %</i></span>
            <span data-help-title="Key" data-help="The song's key: Essentia's key chroma over the whole song, against the KEY PROFILE it was analysed with.">{s.file.key || '—'} <em>{s.file.scale}</em> <i>{s.file.keyStrength.toFixed(2)}</i></span>
            <span data-help-title="Integrated loudness" data-help="EBU R128 integrated loudness of the song (LoudnessEBUR128), and its loudness range.">{s.file.loudness.integrated.toFixed(1)} <em>LUFS</em> <i>LRA {s.file.loudness.range.toFixed(1)} LU</i></span>
            <span>{s.file.beats.length} <em>BEATS</em></span>
            <span>{s.file.onsets.length} <em>ONSETS</em></span>
            <span className="ess-dim">{String(s.file.settings?.onsetMethod ?? '').toUpperCase()} · {String(s.file.settings?.keyProfile ?? '').toUpperCase()}{s.file.source?.channel && s.file.source.channel !== 'stereo' ? ` · ${s.file.source.channel.toUpperCase()} CHANNEL` : ''}</span>
          </div>
          <SongCurves s={s} />
        </>
      ) : song && !running ? <div className="ess-dim">Not analysed yet — ANALYZE SONG measures it with Essentia (a few seconds a song).</div> : null}
    </div>
  );
}

function SettingsRow() {
  const c = normalizeEssentia(useSettings((s) => s.set.essentia));
  return (
    <div className="ess-sec">
      <div className="ess-row">
        <span className="ess-h" data-help-title="ONSET METHOD" data-help="The onset detection function ONSET and ONSET STRENGTH follow. LIVE changes at once; SONG on its next ANALYZE.">ONSET</span>
        {ESS_ONSET_METHODS.map((m) => (
          <div key={m.id} className={`tc-follow${c.onsetMethod === m.id ? ' on' : ''}`} data-help-title={m.label} data-help={m.title} onClick={() => setEssentiaConfig({ onsetMethod: m.id }, 'ESSENTIA onset method')}>{m.label}</div>
        ))}
        <label className="ess-field" data-help-title="SENSITIVITY" data-help="0 = only clear hits are onsets … 1 = every small change is one.">
          <span className="ess-h">SENS</span>
          <input type="range" min={0} max={1} step={0.05} value={c.onsetSensitivity} onChange={(e) => setEssentiaConfig({ onsetSensitivity: Number(e.target.value) }, 'ESSENTIA sensitivity')} />
          <em>{c.onsetSensitivity.toFixed(2)}</em>
        </label>
      </div>
      <div className="ess-row">
        <label className="ess-field" data-help-title="TEMPO RANGE" data-help="The BPM range the beat trackers look in (LIVE: TempoTapDegara; SONG: RhythmExtractor2013). At least 20 BPM wide.">
          <span className="ess-h">BPM</span>
          <input type="number" className="nb-num" min={40} max={180} value={c.bpmMin} onChange={(e) => setEssentiaConfig({ bpmMin: Number(e.target.value) || 70 }, 'ESSENTIA tempo range')} />
          <em>–</em>
          <input type="number" className="nb-num" min={60} max={250} value={c.bpmMax} onChange={(e) => setEssentiaConfig({ bpmMax: Number(e.target.value) || 180 }, 'ESSENTIA tempo range')} />
        </label>
        <label className="ess-field" data-help-title="KEY PROFILE" data-help={`The key templates the chroma is matched against. ${ESS_KEY_PROFILES.find((p) => p.id === c.keyProfile)?.title ?? ''}`}>
          <span className="ess-h">KEY</span>
          <select className="nb-select" value={c.keyProfile} onChange={(e) => setEssentiaConfig({ keyProfile: e.target.value as typeof c.keyProfile }, 'ESSENTIA key profile')}>
            {ESS_KEY_PROFILES.map((p) => <option key={p.id} value={p.id} title={p.title}>{p.label}</option>)}
          </select>
        </label>
        <label className="ess-field" data-help-title="KEY WINDOW" data-help="LIVE: the key of this many seconds of the past (a longer window is steadier, a shorter one follows modulations).">
          <span className="ess-h">WINDOW</span>
          <input type="number" className="nb-num" min={2} max={60} value={c.keySeconds} onChange={(e) => setEssentiaConfig({ keySeconds: Number(e.target.value) || 12 }, 'ESSENTIA key window')} />
          <em>s</em>
        </label>
        <label className="ess-field" data-help-title="SMOOTH" data-help="ESS· routes ease continuous values over this many milliseconds (0 = raw). ONSET, BEAT, BEAT PHASE and the note and key indexes stay sharp.">
          <span className="ess-h">SMOOTH</span>
          <input type="number" className="nb-num" min={0} max={2000} step={10} value={c.smoothMs} onChange={(e) => setEssentiaConfig({ smoothMs: Number(e.target.value) || 0 }, 'ESSENTIA smoothing')} />
          <em>ms</em>
        </label>
      </div>
    </div>
  );
}

export function EssentiaCaption() {
  const listen = normalizeEssentia(useSettings((s) => s.set.essentia)).listen;
  const hearing = useEssentia((s) => s.hearing);
  return <span className="pcap small">{listen ? (hearing ? 'LISTENING' : 'LISTEN · WAITING') : 'AUDIO FEATURES · ESSENTIA'}</span>;
}

export function EssentiaPanel() {
  const [mode, setMode] = useEssMode();
  const c = normalizeEssentia(useSettings((s) => s.set.essentia));
  const st = useEssentia();
  useTransport((s) => s.playing);
  useEffect(() => { void probeEssentia(); }, []);
  const notBuilt = st.available === false;
  return (
    <div className="ess-body">
      <div className="ess-strip">
        {(['live', 'song', 'decks'] as Mode[]).map((m) => (
          <div key={m} className={`tc-follow${mode === m ? ' on' : ''}`} onClick={() => setMode(m)}
            data-help-title={m.toUpperCase()}
            data-help={m === 'live' ? 'The meters show the REALTIME capture as Essentia hears it, while LISTEN is on.'
              : m === 'song' ? 'The active song as Essentia analysed it (ANALYZE SONG), at the playhead.'
                : 'Each DJ deck\'s Essentia sources (DECK·KEY, DECK 2·MOMENTARY …) as ROUTING reads them now, and where they come from: ESSENTIA\'s analysis, or the player (PLAYER FALLBACK).'}>{m.toUpperCase()}</div>
        ))}
        <div className={`ess-listen${c.listen ? ' on' : ''}`} onClick={() => !notBuilt && setListen(!c.listen)}
          data-help-title="LISTEN" data-help="Essentia analyses the REALTIME capture live, about 90 frames a second on its own thread (it starts the capture if it is off). ESS· routes follow it while it hears audio; with LISTEN off they follow the active song's analysis.">
          <span className={`nb-dot${c.listen ? (st.hearing ? ' nb-ok' : ' nb-wait') : ''}`} />LISTEN
        </div>
        <span className="ess-status">{notBuilt ? st.status : c.listen ? (st.status || `${st.sampleRate ? (st.sampleRate / 1000).toFixed(1) + ' kHz · ' : ''}${st.frameRate} frames/s · ${st.cpu.toFixed(1)} % CPU`) : 'LISTEN is off — ESS· routes follow the song\'s analysis'}</span>
        <div style={{ flex: 1 }} />
        <span className="ess-credit" data-help-title="Essentia" data-help="Essentia — the audio analysis library of the Music Technology Group, Universitat Pompeu Fabra (essentia.upf.edu), AGPL-3.0. The analysis chains follow EssentiaTD by Darien Brito (AGPL-3.0).">ESSENTIA {st.version || ''}</span>
      </div>
      {st.warning && <div className="nb-warn">{st.warning}</div>}
      <DecksRow />
      {mode === 'song' && <SongView />}
      {mode === 'decks' ? <DeckMeters /> : <Meters mode={mode} />}
      <SettingsRow />
    </div>
  );
}
