/**
 * GENERATOR — keyframe companion. Pick a target lane and a beat range, pick a generator from the
 * gallery (waves, envelopes, rhythms, the song's structure, the audio, maths, other lanes), shape it
 * with its settings and the MODIFIERS, and APPLY writes it into the lane in one undo step. The
 * preview is drawn from exactly what APPLY writes: the keys blended into the target lane, played
 * with that lane's own default.
 *
 * Layout: TARGET + RANGE at the top; a scrolling body (the gallery, or once one is picked its
 * header, settings, MODIFIERS and PREVIEW); the footer (blend, key count, the export cost of a bound
 * lane, APPLY) pinned below it.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { E, trackLabel, type KfPoint, type KfTrack } from '@/engine/state';
import { activeGenId, applyGenerator, behaviorConfig, clearModifiers, currentRange, emptyReason, genContext, paramsFor, pickGenerator, previewKeys, rangeFallback, rangeInfo, setGenParam, setModifier, updateGenerator, useGenerator, type GenBlend, type RangeMode } from '@/engine/generator';
import { generatorDef, generatorDefs, keysPath, paramDefault, thumbnailPath, THUMB_H, THUMB_W, unmetNeed } from '@/engine/kfGen/registry';
import { activeModifiers, modifierDefs, modParams, modSummary } from '@/engine/kfGen/modifiers';
import { blendKeys } from '@/engine/kfGen/blend';
import { noteRecentGenerator, toggleFavouriteGenerator, useGenGallery } from '@/engine/kfGen/gallery';
import { ANALYSIS_LANES } from '@/engine/kfGen/audio';
import { unitCurveKeys } from '@/engine/kfGen/waves';
import { keysSig } from '@/engine/kfGen/util';
import { beatFmt } from '@/engine/kfGen/params';
import { GEN_CATEGORIES, type GenCategory, type GenContext, type GeneratorDef, type GenParams, type ParamDef, type ParamOption, type ParamValue } from '@/engine/kfGen/types';
import { EASINGS, SN_CURVES } from '@/engine/curves';
import { curveName, type CurvePayload } from '@/engine/curveTypes';
import { addTrack, sampleKeys, useKeyframes } from '@/engine/keyframes';
import { useKfSelection } from '@/engine/drawKf';
import { useCues } from '@/engine/cues';
import { useLyrics } from '@/engine/lyrics';
import { useBands } from '@/engine/bands';
import { totalBeats } from '@/engine/notes';
import { useTransport } from '@/engine/clock';
import { useApp } from '@/store/app';
import { cv } from '@/engine/draw';
import { useGeneratorCurveDropTarget } from './genCurveDrop';
// the export cost of a bound lane [0.25.0] (lightactPreview is imported from panels and shell only)
import { costLevel, estimateNativeKeys, formatCost, LANE_NATIVE_KEY_LIMIT } from '@/engine/kfGen/cost';
import { laneTargets } from '@/engine/lightactPreview';
import { COST_DEBOUNCE_MS } from '@/engine/kfPreview';
import { useLightAct } from '@/engine/lightactStore';
import { useMoods } from '@/engine/moods';
import { constantForTrack } from '@/engine/parameterGroups';
import './generatorCost.css';

/** Keys past this many make a lane heavy to edit and to export: the footer says so. */
const KEY_WARN = 10000;
/** Settings shown before MORE. */
const PARAMS_SHOWN = 5;

/** The gallery stays open or closed across remounts (a layout change) — a session's habit, not a project's. */
let galleryOpenMemo = true;

const seg = <T extends string>(opts: readonly (readonly [T, string])[], val: T, set: (v: T) => void, cls = '', help?: Partial<Record<T, string>>) => (
  <div className={`seg gn-seg ${cls}`}>{opts.map(([v, name]) => <div key={v} className={val === v ? 'on' : ''} onClick={() => set(v)} data-help={help?.[v]}>{name}</div>)}</div>
);

const RANGE_OPTS: readonly (readonly [RangeMode, string])[] = [['song', 'SONG'], ['loop', 'LOOP'], ['section', 'SECTION'], ['range', 'RANGE'], ['selection', 'SELECTION'], ['view', 'VIEW'], ['custom', 'CUSTOM']];
const BLEND_OPTS: readonly (readonly [GenBlend, string])[] = [['replace', 'REPLACE'], ['add', 'ADD'], ['multiply', 'MULT'], ['max', 'MAX'], ['min', 'MIN']];

/** Hover help for each RANGE mode: the span engine/generator.ts resolveRange() gives it. */
const RANGE_HELP: Record<RangeMode, string> = {
  song: 'Targets the whole song, from beat 0 to its last beat.',
  loop: 'Targets the transport loop between the I and O points — on bar lines with SNAP (G). Until loop points are set it uses the whole song.',
  section: 'Targets the section the playhead is in and follows it as the song plays — on its bar lines with SNAP (G). Before the first section it uses the first one.',
  range: 'Targets the range made in KEYFRAMES (double-click a section in the band). Nothing is written until there is one, and the range stays after APPLY.',
  selection: 'Targets the span from the first to the last key selected in KEYFRAMES (two or more). With none selected it uses the KEYFRAMES range, else the whole song; after APPLY the new keys are selected.',
  view: 'Targets the stretch of the song the KEYFRAMES view shows now — scroll or zoom there to change it.',
  custom: 'Targets the beats typed in FROM and TO, which appear below while CUSTOM is on.',
};

/** Hover help for each blend: how engine/kfGen/blend.ts blendKeys() puts the new keys into the lane. */
const BLEND_HELP: Record<GenBlend, string> = {
  replace: 'The lane\'s keys inside the range are removed and the new keys take their place. Outside the range the lane stays exactly as it was.',
  add: 'Adds the new keys to the lane\'s curve across the range, held at 1 where the sum reaches it. Outside the range the lane stays as it was.',
  multiply: 'Multiplies the lane\'s curve by the new keys across the range — 1 leaves it as it is, 0 silences it. Outside the range the lane stays as it was.',
  max: 'Keeps the higher of the lane\'s curve and the new keys at every point in the range. Outside the range the lane stays as it was.',
  min: 'Keeps the lower of the lane\'s curve and the new keys at every point in the range. Outside the range the lane stays as it was.',
};

/**
 * SECTION follows the section the playhead is in as KEYFRAMES draws it — on its bar with SNAP — which can change a few
 * beats before (or after) secIdx does, at the section's own time [0.25.0]. Paused, a seek re-renders (posRev); while
 * playing, a look four times a second re-renders when the range moved, so the preview is always what APPLY writes.
 */
function useSectionFollow(on: boolean): void {
  const playing = useTransport((s) => s.playing);
  useTransport((s) => s.posRev);
  const [, setMoved] = useState(0);
  useEffect(() => {
    if (!on || !playing) return;
    const sig = () => { const r = currentRange(); return r ? `${r.from}|${r.to}` : ''; };
    let last = sig();
    const id = setInterval(() => { const s = sig(); if (s !== last) { last = s; setMoved((n) => n + 1); } }, 250);
    return () => clearInterval(id);
  }, [on, playing]);
}

export function GeneratorCaption() {
  const st = useGenerator();
  useApp((s) => s.secIdx);
  useApp((s) => s.kfSnap);
  // the KEYFRAMES range comes and goes with the selection and keyframes revisions (setKfRange refreshes both)
  const kfRange = st.rangeMode === 'range' || st.rangeMode === 'selection';
  useKfSelection((s) => (kfRange ? s.rev : 0));
  useKeyframes((s) => (kfRange ? s.rev : 0));
  useSectionFollow(st.rangeMode === 'section');
  const r = currentRange(st);
  const def = generatorDef(activeGenId(st));
  return <>{E.A ? `${def?.name.toLowerCase() ?? st.source} · ${r ? `beats ${r.from}–${r.to}` : 'no range in KEYFRAMES'} · ${st.blend}` : 'load a song'}</>;
}

/**
 * What LightAct would get for the target lane once APPLY has written [0.25.0] — only for a lane a value row binds
 * (laneTargets: PREVIEW EXPORT's own targets, from the project LIGHTACT BRIDGE read, else the song's newest saved
 * preset): the estimate of the lane as APPLY leaves it (the blended keys the preview draws), with that row's error
 * target, the song's timing, the moods as they are and the component's constant. Null for a lane no value row binds
 * (it goes out over OSC, or not at all). APPLY stays allowed whatever it says; KEY_WARN is the source keys' own line.
 */
function applyCost(target: KfTrack | undefined, keys: KfPoint[]): { text: string; level: 'ok' | 'near' | 'over'; title: string } | null {
  const A = E.A, songId = E.songId;
  if (!target || !A || !songId) return null;
  const info = laneTargets(songId, target.id);
  const values = info.bound ? info.targets.filter((t) => t.kind === 'value') : [];
  if (!values.length) return null;
  // one preset gives every layer the same target; the tightest one costs the most keys
  const targets = values.map((t) => t.options?.errorTarget ?? 0).filter((x) => x > 0);
  const n = estimateNativeKeys({ id: target.id, name: target.name, moodKey: target.moodKey, smooth: target.smooth !== false, keys }, { beatDur: A.beatDur, tempoMap: A.tempoMap }, useMoods.getState().moods, { errorTarget: targets.length ? Math.min(...targets) : undefined, constant: constantForTrack(target.id) ?? 0 });
  const level = costLevel(n);
  const limit = formatCost(LANE_NATIVE_KEY_LIMIT, true);
  const text = `${formatCost(n, false)} native keys${level === 'over' ? ` — over the ${limit} a LightAct lane takes: a slower rate or a straighter shape` : level === 'near' ? ` — near the ${limit} a LightAct lane takes` : ''}`;
  return { text, level, title: `native keys LightAct will get for this lane after APPLY — ≈ is an estimate from the keys, PREVIEW EXPORT gives the exact count; a lane takes at most ${limit}` };
}

/**
 * The moods' rev once they have been still for COST_DEBOUNCE_MS [0.25.0]: a MOODS fader (MIDI sends many messages a
 * second) moves it once, after the last message — the cost line follows the moods as they are, not every step.
 */
function useMoodsWhenStill(): number {
  const [rev, setRev] = useState(() => useMoods.getState().rev);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsub = useMoods.subscribe((a, b) => {
      if (a.rev === b.rev) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; setRev(useMoods.getState().rev); }, COST_DEBOUNCE_MS);
    });
    setRev(useMoods.getState().rev);                                                   // (a change before this subscription)
    return () => { unsub(); if (timer) clearTimeout(timer); };
  }, []);
  return rev;
}

/**
 * The footer's export cost line [0.25.0] — its own component: the panel does not re-render on the moods (a fader's
 * every message), this line does, once they are still (useMoodsWhenStill); on the binding (LIGHTACT BRIDGE) at once.
 * `written`: the lane as APPLY leaves it (null: nothing to write, no line).
 */
function GenCost({ target, written }: { target: KfTrack | undefined; written: KfPoint[] | null }) {
  const laRev = useLightAct((s) => s.rev);
  const moodsRev = useMoodsWhenStill();
  const activeSong = useApp((s) => s.activeSong);
  const analysisRev = useApp((s) => s.analysisRev);
  const cost = useMemo(() => (written ? applyCost(target, written) : null), [written, target?.id, target?.name, laRev, moodsRev, activeSong, analysisRev]);
  return cost ? <div className={`gn-cost ${cost.level}`} title={cost.title}>{cost.text}</div> : null;
}

export function GeneratorPanel() {
  const st = useGenerator();
  const kfRev = useKeyframes((s) => s.rev);
  // the range follows these (SECTION, LOOP, SELECTION, RANGE — the KEYFRAMES range comes and goes with the keyframes
  // and selection revisions, SECTION and LOOP sit on the bar with SNAP); VIEW follows the KEYFRAMES revision
  useApp((s) => s.secIdx);
  useApp((s) => s.kfSnap);
  useTransport((s) => s.loopA);
  useTransport((s) => s.loopB);
  useKfSelection((s) => s.rev);
  useSectionFollow(st.rangeMode === 'section');
  // (the export cost of a bound lane follows its binding and the moods in its own component, GenCost: a MOODS fader
  // does not re-render the panel)
  const activeSong = useApp((s) => s.activeSong);
  const analysisRev = useApp((s) => s.analysisRev);
  // CURVE LAB edits (behaviour, easing, event shape, blend layer) re-render the BEHAVIOR preview
  const curvesRev = useApp((s) => s.curvesRev);
  const selLane = useApp((s) => s.selLane);
  const blendLane = useApp((s) => s.blendLane);
  const blendMode = useApp((s) => s.blendMode);
  const blendAmt = useApp((s) => s.blendAmt);
  const kfSel = useApp((s) => s.kfSel);
  const setKfSel = useApp((s) => s.setKfSel);
  const cuesRev = useCues((s) => s.rev);
  const lyricsRev = useLyrics((s) => s.rev);
  const bandsRev = useBands((s) => s.rev);
  const [galleryOpen, setGalleryOpenState] = useState(galleryOpenMemo);
  const setGalleryOpen = useCallback((v: boolean) => { galleryOpenMemo = v; setGalleryOpenState(v); }, []);
  const rootRef = useRef<HTMLDivElement>(null);
  // a CURVE LAB shape dropped on the panel becomes the WAVES › CURVE generator's shape (a behaviour: the BEHAVIOR source)
  useGeneratorCurveDropTarget(rootRef);
  // A shape dropped anywhere on the panel selects WAVES › CURVE with it (engine/generator.ts setCurveParam).

  const id = activeGenId(st);
  const def = generatorDef(id);
  const target = E.kfTracks.find((t) => t.id === kfSel);
  // null: RANGE with no KEYFRAMES range — nothing is previewed, APPLY is off, and the line says why
  const range = currentRange(st);
  const fallback = rangeFallback(st);
  const info = rangeInfo(st);

  // what the preview depends on, as cheap fingerprints (kfGen/util keysSig: every key's beat, value and whole mode —
  // a linear → smooth or a bend edit in KEYFRAMES changes it) — a KEYFRAMES wheel tick changes none of them (unless the range is VIEW);
  // read again only when the keys may have changed (their revision), never on a re-render for anything else
  const targetSig = useMemo(() => (target ? `${target.id}|${target.smooth ? 's' : 'l'}|${keysSig(target.keys)}` : ''), [target, target?.smooth, kfRev, activeSong]);
  // (the memo deps below are these fingerprints and store revisions — E is not reactive, so they stand in for it)
  const lanesSig = useMemo(() => E.kfTracks.map((t) => `${t.id}:${t.name}:${keysSig(t.keys)}`).join('|'), [kfRev, activeSong]);
  const readsLanes = !!def?.needs?.includes('track');
  const behaviorSig = id === 'behavior' ? `${curvesRev}|${selLane}|${blendLane}|${blendMode}|${blendAmt}` : '';
  // (with no range the whole song stands in for what the gallery says of a generator)
  const ctx = useMemo<GenContext>(() => genContext(range ?? undefined, target), [range?.from, range?.to, target?.id, activeSong, analysisRev, lyricsRev, cuesRev, bandsRev, lanesSig]);

  const keys = useMemo(() => previewKeys(st, range, target), [st, range?.from, range?.to, target?.id, target?.smooth, activeSong, analysisRev, lyricsRev, cuesRev, bandsRev, behaviorSig, readsLanes ? lanesSig : '']);
  const written = useMemo(() => (target && range ? blendKeys(target, keys, range, st.blend) : { keys, inside: keys.length }), [keys, targetSig, st.blend, range?.from, range?.to]);
  const shown = range ?? { from: 0, to: totalBeats() };

  const onPick = useCallback((gid: string) => {
    pickGenerator(gid);
    noteRecentGenerator(gid);
    setGalleryOpen(false);
  }, [setGalleryOpen]);

  // APPLY's hover help: what it writes, where and how — and, while it is off, why
  const targetName = target ? trackLabel(target, E.kfTracks.indexOf(target)).toUpperCase() : 'A LANE';
  const rangeName = RANGE_OPTS.find(([v]) => v === st.rangeMode)?.[1] ?? st.rangeMode;
  const blendName = BLEND_OPTS.find(([v]) => v === st.blend)?.[1] ?? st.blend;
  const applyHelp = `Writes the PREVIEW into ${target ? targetName : 'the TARGET lane'} over ${range ? `beats ${range.from}–${range.to}` : 'the range'} (${rangeName} range, ${blendName} blend) in one undo step. Outside the range the lane plays exactly as before.`;
  const applyOff = !target ? 'No TARGET lane — pick one above or add one with + LANE.' : !keys.length ? emptyReason(st, target) : undefined;

  return (
    <div className="gn-body" ref={rootRef} data-gen={id}>
      <div className="gn-top">
        <div className="gn-row">
          <div className="gn-lbl">TARGET</div>
          <select className="sn-select gn-sel" value={kfSel || ''} onChange={(e) => { setKfSel(e.target.value || null); e.currentTarget.blur(); }} title="the KEYFRAMES lane APPLY writes into">
            {!E.kfTracks.length && <option value="">— no lanes —</option>}
            {E.kfTracks.map((tr, i) => <option key={tr.id} value={tr.id}>{trackLabel(tr, i)}</option>)}
          </select>
          <div className="cbtn" onClick={() => { const tr = addTrack(); setKfSel(tr.id); }} title="a new KEYFRAMES lane to write into"
            data-help="Add a new empty KEYFRAMES lane and make it the TARGET, so APPLY writes into it. Adding it is one undo step.">+ LANE</div>
        </div>
        <div className="gn-row gn-rangerow">
          <div className="gn-lbl">RANGE</div>
          {seg<RangeMode>(RANGE_OPTS, st.rangeMode, (v) => updateGenerator({ rangeMode: v }), 'gn-range', RANGE_HELP)}
        </div>
        <div className="gn-rangeinfo">
          {info && <span className="gn-rname">{info}</span>}
          {range && <span className="gn-dim">{info ? ' · ' : ''}beats {range.from} → {range.to} · {Math.round(((range.to - range.from) / 4) * 10) / 10} bars</span>}
          {fallback && <span className="gn-hint">{range ? ' · ' : ''}{fallback}</span>}
        </div>
        {st.rangeMode === 'custom' && (
          <div className="gn-row">
            <div className="gn-lbl">FROM</div><input className="gn-num" type="number" min={0} max={totalBeats()} step={0.5} value={st.custom.from} onChange={(e) => updateGenerator({ custom: { ...st.custom, from: Number(e.target.value) } })} />
            <div className="gn-lbl">TO</div><input className="gn-num" type="number" min={0} max={totalBeats()} step={0.5} value={st.custom.to} onChange={(e) => updateGenerator({ custom: { ...st.custom, to: Number(e.target.value) } })} />
          </div>
        )}
      </div>

      <div className="gn-scroll">
        {galleryOpen || !def ? (
          <Gallery activeId={id} ctx={ctx} onPick={onPick} onClose={def ? () => setGalleryOpen(false) : undefined} />
        ) : (
          <>
            <GenHeader def={def} why={unmetNeed(def, ctx)} onChange={() => setGalleryOpen(true)} />
            <Params def={def} values={paramsFor(id, st)} ctx={ctx} targetId={target?.id ?? null} />
            <Modifiers />
            <Preview keys={keys} written={written.keys} target={target} range={shown} empty={keys.length ? '' : emptyReason(st, target)} />
          </>
        )}
      </div>

      <div className="gn-foot">
        {seg<GenBlend>(BLEND_OPTS, st.blend, (v) => updateGenerator({ blend: v }), 'gn-blend', BLEND_HELP)}
        <div className={`gn-count${written.inside > KEY_WARN ? ' warn' : ''}`} title={written.inside > KEY_WARN ? 'a lot of keys: heavy to edit and to export — a longer cycle, THIN or a shorter range helps' : 'keys APPLY writes'}>
          {written.inside.toLocaleString('en-US')} keys{written.inside > KEY_WARN ? ' — a lot' : ''}
        </div>
        {/* the export cost of the lane as APPLY leaves it, with the preview (a bound lane only; nothing to write, no line) */}
        <GenCost target={target} written={keys.length ? written.keys : null} />
        <div style={{ flex: 1 }} />
        <div className={`cbtn pink gn-apply${keys.length && target ? '' : ' off'}`} onClick={() => { if (keys.length && target) applyGenerator(target); }}
          data-help-title={`APPLY TO ${targetName}`} data-help={applyHelp} data-help-disabled={applyOff}>✦ APPLY TO {targetName}</div>
      </div>
    </div>
  );
}

// ---------- the gallery ----------

const Tile = memo(function Tile({ def, on, hot, why, fav, onPick, onFav }: { def: GeneratorDef; on: boolean; hot: boolean; why: string | null; fav: boolean; onPick: (id: string) => void; onFav: (id: string) => void }) {
  return (
    <div
      className={`gn-tile${on ? ' on' : ''}${hot ? ' hot' : ''}${why ? ' dim' : ''}`}
      data-gen-tile={def.id}
      title={`${def.name} — ${def.blurb}${why ? `\n${why}` : ''}\nright-click: ★ favourite`}
      onClick={() => onPick(def.id)}
      onContextMenu={(e) => { e.preventDefault(); onFav(def.id); }}
    >
      <svg className="gn-thumb" viewBox={`0 0 ${THUMB_W} ${THUMB_H}`} preserveAspectRatio="none"><path d={thumbnailPath(def.id)} /></svg>
      <div className="gn-tname">{fav ? '★ ' : ''}{def.name}</div>
      {why && <div className="gn-twhy">{why}</div>}
    </div>
  );
});

/**
 * How well a generator answers the search (lower is better), or -1 when it does not: its name
 * starting with it first, then its name holding it, then its id, then its category or blurb.
 */
function searchRank(def: GeneratorDef, q: string): number {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return 0;
  const hay = `${def.name} ${def.id} ${def.category} ${def.blurb}`.toLowerCase();
  if (!words.every((w) => hay.includes(w))) return -1;
  const name = def.name.toLowerCase(), all = words.join(' ');
  return name.startsWith(all) ? 0 : name.includes(all) ? 1 : def.id.includes(all.replace(/\s+/g, '-')) ? 2 : 3;
}

function Gallery({ activeId, ctx, onPick, onClose }: { activeId: string; ctx: GenContext; onPick: (id: string) => void; onClose?: () => void }) {
  const [q, setQ] = useState('');
  const [cat, setCat] = useState<GenCategory | 'ALL'>('ALL');
  const [hot, setHot] = useState(0);
  const { recent, favs } = useGenGallery();
  const defs = generatorDefs();
  const list = useMemo(() => defs
    .map((d, i) => ({ d, i, r: cat === 'ALL' || d.category === cat ? searchRank(d, q) : -1 }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.d), [defs, cat, q]);
  const why = useMemo(() => new Map(defs.map((d) => [d.id, unmetNeed(d, ctx)])), [defs, ctx]);
  const onFav = useCallback((gid: string) => { toggleFavouriteGenerator(gid); }, []);
  useEffect(() => { setHot(0); }, [q, cat]);
  const byId = (gid: string) => defs.find((d) => d.id === gid);
  const row = (label: string, ids: string[], empty: string) => (
    <div className="gn-galrow">
      <div className="gn-cap">{label}</div>
      {ids.length ? <div className="gn-tiles gn-tiles-row">{ids.map(byId).filter((d): d is GeneratorDef => !!d).map((d) => <Tile key={d.id} def={d} on={d.id === activeId} hot={false} why={why.get(d.id) ?? null} fav={favs.includes(d.id)} onPick={onPick} onFav={onFav} />)}</div> : <div className="gn-dim gn-galempty">{empty}</div>}
    </div>
  );
  const onKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); setHot((h) => Math.min(list.length - 1, h + 1)); }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); setHot((h) => Math.max(0, h - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); const d = list[Math.min(hot, list.length - 1)]; if (d) onPick(d.id); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (q) setQ(''); else { (e.currentTarget as HTMLInputElement).blur(); onClose?.(); } }
  };
  return (
    <div className="gn-block gn-gallery">
      <div className="gn-galhead">
        <input className="gn-search" placeholder="search generators — ↑ ↓ Enter" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} spellCheck={false} />
        {onClose && <div className="cbtn" onClick={onClose} title="back to the generator in use"
          data-help-title="Close gallery" data-help="Close the gallery and go back to the settings of the generator in use, unchanged. Esc in an empty search does the same.">✕</div>}
      </div>
      <div className="gn-chips gn-cats">
        {(['ALL', ...GEN_CATEGORIES] as const).map((c) => <div key={c} className={`gn-chip${cat === c ? ' on' : ''}`} onClick={() => setCat(c)}>{c}</div>)}
      </div>
      {!q && cat === 'ALL' && row('RECENT', recent, 'the last six you used land here')}
      {!q && cat === 'ALL' && row('★ FAVOURITES', favs, 'right-click a tile to keep it here')}
      <div className="gn-cap">{q ? `${list.length} FOUND` : cat === 'ALL' ? 'ALL GENERATORS' : cat}</div>
      <div className="gn-tiles">
        {list.map((d, i) => <Tile key={d.id} def={d} on={d.id === activeId} hot={!!q && i === hot} why={why.get(d.id) ?? null} fav={favs.includes(d.id)} onPick={onPick} onFav={onFav} />)}
        {!list.length && <div className="gn-dim">nothing matches “{q}”</div>}
      </div>
    </div>
  );
}

function GenHeader({ def, why, onChange }: { def: GeneratorDef; why: string | null; onChange: () => void }) {
  return (
    <div className="gn-block gn-headblock">
      <div className="gn-head" onClick={onChange} title="pick another generator"
        data-help="Open the gallery to pick another generator — search it, filter by category, or pick from RECENT and ★ FAVOURITES. Each generator keeps its own MODIFIERS.">
        <svg className="gn-thumb" viewBox={`0 0 ${THUMB_W} ${THUMB_H}`} preserveAspectRatio="none"><path d={thumbnailPath(def.id)} /></svg>
        <div className="gn-hname">{def.name}</div>
        <div className="gn-dim">{def.category}</div>
        <div style={{ flex: 1 }} />
        <div className="gn-hchg">▾ change</div>
      </div>
      <div className="gn-blurb">{def.blurb}{why && <span className="gn-hint"> — {why}</span>}</div>
    </div>
  );
}

// ---------- settings ----------

function Params({ def, values, ctx, targetId }: { def: GeneratorDef; values: GenParams; ctx: GenContext; targetId: string | null }) {
  const [more, setMore] = useState(false);
  const visible = def.params.filter((p) => !p.show || p.show(values));
  const shown = more ? visible : visible.slice(0, PARAMS_SHOWN);
  // BEHAVIOR's 'AS IN CURVE LAB' says what that is right now
  const bc = def.id === 'behavior' ? behaviorConfig(useGenerator.getState().behavior) : null;
  const label = (p: ParamDef, v: string, l: string) => (bc && v === 'lane' ? `AS IN CURVE LAB · ${p.key === 'easing' ? bc.easing : bc.behavior}` : l);
  if (!def.params.length) return null;
  return (
    <div className="gn-block gn-params">
      {shown.map((p) => (
        <ParamControl key={p.key} p={p} value={values[p.key]} ctx={ctx} targetId={targetId} optionLabel={label} onChange={(v) => setGenParam(def.id, p.key, v)} />
      ))}
      {visible.length > PARAMS_SHOWN && <div className="gn-more" onClick={() => setMore(!more)}
        data-help-title={more ? 'Fewer settings' : 'More settings'}
        data-help={`${more ? 'Hide' : 'Show'} this generator's ${visible.length - PARAMS_SHOWN} settings past the first ${PARAMS_SHOWN}. Hidden settings keep their values and still shape the PREVIEW.`}>{more ? 'LESS ▴' : `MORE ▾ · ${visible.length - PARAMS_SHOWN} more`}</div>}
    </div>
  );
}

/** Sliders and dropdowns let go of the keyboard once used, so Space and F still reach the transport and KEYFRAMES. */
const blurOnUp = (e: ReactPointerEvent<HTMLElement>) => { (e.currentTarget as HTMLElement).blur(); };

/** One setting, drawn from its ParamDef. Double-click the row's label to put it back to its default. */
export function ParamControl({ p, value, ctx, targetId, optionLabel, onChange }: { p: ParamDef; value: ParamValue | undefined; ctx: GenContext; targetId: string | null; optionLabel?: (p: ParamDef, v: string, l: string) => string; onChange: (v: ParamValue) => void }) {
  const reset = () => onChange(paramDefault(p));
  // hover help for a chip / toggle: the setting's own hint when it has one, then what happens next
  const hint = p.hint ? ` — ${p.hint}` : '';
  const choose = (text: string) => `Set ${p.label} to ${text}${hint}. The PREVIEW redraws with it; APPLY writes it.`;
  const lbl =<div className="gn-lbl" onDoubleClick={reset} title={`${p.hint ? `${p.hint} · ` : ''}double-click: back to the default`}>{p.label}</div>;
  const row = (body: ReactNode, cls = '') => <div className={`gn-row${cls}`} data-param={p.key}>{lbl}{body}</div>;
  switch (p.type) {
    case 'range': case 'int': {
      const v = typeof value === 'number' ? value : (p.default as number);
      const step = p.type === 'int' ? 1 : p.step;
      return row(<>
        <input type="range" min={p.min} max={p.max} step={step} value={v} onChange={(e) => onChange(Number(e.target.value))} onPointerUp={blurOnUp} onDoubleClick={reset} />
        <div className="gn-val">{p.fmt ? p.fmt(v) : p.type === 'int' ? String(v) : v.toFixed(2)}</div>
      </>);
    }
    case 'beats': {
      const v = typeof value === 'number' ? value : p.default;
      return row(<div className="gn-chips">{p.options.map((o) => <div key={o} className={`gn-chip${Math.abs(v - o) < 1e-9 ? ' on' : ''}`} onClick={() => onChange(o)} data-help={choose(`${(p.fmt ?? beatFmt)(o)} ${o <= 1 ? 'beat' : 'beats'}`)}>{(p.fmt ?? beatFmt)(o)}</div>)}</div>);
    }
    case 'chips': {
      const v = typeof value === 'string' ? value : p.default;
      return row(<div className="gn-chips">{p.options.map(([o, l]) => <div key={o} className={`gn-chip${v === o ? ' on' : ''}`} onClick={() => onChange(o)} data-help={choose(l)}>{l}</div>)}</div>);
    }
    case 'select': case 'analysisLane': case 'track': {
      const v = typeof value === 'string' ? value : p.default;
      const opts: readonly ParamOption[] = p.type === 'analysisLane' ? ANALYSIS_LANES.map((l): ParamOption => [l, l])
        : p.type === 'track' ? [['', 'FIRST OTHER LANE WITH KEYS'], ...ctx.tracks.filter((t) => t.id !== targetId).map((t, i): ParamOption => [t.id, `${trackLabel(t, i)}${t.keys.length ? '' : ' · no keys'}`])]
        : typeof p.options === 'function' ? p.options(ctx) : p.options;
      return row(<select className="sn-select gn-sel" value={v} onChange={(e) => { onChange(e.target.value); e.currentTarget.blur(); }}>{opts.map(([o, l]) => <option key={o} value={o}>{optionLabel ? optionLabel(p, o, l) : l}</option>)}</select>);
    }
    case 'toggle': {
      const on = typeof value === 'boolean' ? value : p.default;
      return <div className="gn-row" data-param={p.key}><div className={`kf-snap${on ? ' on' : ''}`} onClick={() => onChange(!on)} title={p.hint}
        data-help={`Turn ${p.label} ${on ? 'off' : 'on'}${hint}. The PREVIEW redraws with it; APPLY writes it.`}>{p.label}</div></div>;
    }
    case 'seed': {
      const v = typeof value === 'number' ? value : p.default;
      // (a new seed is picked at random here; the generator itself never is — the same seed always makes the same shape)
      return row(<><div className="cbtn" onClick={() => onChange(Math.floor(Math.random() * 1e6))}
        data-help={`Pick a new random ${p.label}. The same seed always makes the same shape, so the PREVIEW changes only when you re-roll.`}>↻ RE-ROLL</div><div className="gn-val">{v}</div></>);
    }
    case 'steps': {
      const v = Array.isArray(value) ? (value as number[]) : [...p.default];
      return row(<StepsEditor values={v} onChange={onChange} />, ' gn-tall');
    }
    case 'pattern': {
      const v = typeof value === 'string' ? value : p.default;
      return row(<PatternEditor value={v} onChange={onChange} />, ' gn-tall');
    }
    case 'curve': {
      const v = value && typeof value === 'object' && !Array.isArray(value) ? (value as CurvePayload) : p.default;
      return row(<CurveControl value={v} onChange={onChange} />);
    }
  }
}

/** Sixteen (or so) bars: press and drag across them to draw levels; double-click one to clear it. */
function StepsEditor({ values, onChange }: { values: number[]; onChange: (v: number[]) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const drawing = useRef<number[] | null>(null);
  const hit = (x: number, y: number) => {
    const el = ref.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const i = Math.max(0, Math.min(values.length - 1, Math.floor(((x - r.left) / Math.max(1, r.width)) * values.length)));
    const v = Math.round(Math.max(0, Math.min(1, 1 - (y - r.top) / Math.max(1, r.height))) * 100) / 100;
    return { i, v };
  };
  const paint = (x: number, y: number) => {
    const h = hit(x, y);
    if (!h || !drawing.current) return;
    if (drawing.current[h.i] === h.v) return;
    drawing.current = drawing.current.map((x0, j) => (j === h.i ? h.v : x0));
    onChange(drawing.current);
  };
  return (
    <div
      ref={ref}
      className="gn-steps"
      title="press and drag to draw the levels · double-click a bar to clear it"
      onPointerDown={(e) => { if (e.button !== 0) return; try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* jsdom, a lost capture */ } drawing.current = [...values]; paint(e.clientX, e.clientY); }}
      onPointerMove={(e) => { if (drawing.current) paint(e.clientX, e.clientY); }}
      onPointerUp={() => { drawing.current = null; }}
      onPointerCancel={() => { drawing.current = null; }}
      onDoubleClick={(e) => { const h = hit(e.clientX, e.clientY); if (h) onChange(values.map((x0, j) => (j === h.i ? 0 : x0))); }}
    >
      {values.map((v, i) => <div key={i} className={`gn-step${i % 4 === 0 ? ' down' : ''}`}><div className="gn-stepbar" style={{ height: `${Math.round(v * 100)}%` }} /></div>)}
    </div>
  );
}

/** A rhythm as text (x hit · - keep going · . rest) and as cells you click round: x → - → . → x. */
function PatternEditor({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const next = (c: string) => (c === 'x' || c === 'X' ? '-' : c === '-' ? '.' : 'x');
  return (
    <div className="gn-patwrap">
      <input className="gn-num gn-patin" value={value} spellCheck={false} onChange={(e) => onChange(e.target.value.replace(/[^xX.\-]/g, '').slice(0, 64))} />
      <div className="gn-pattern">{value.split('').map((c, i) => <div key={i} className={`gn-pcell${c === 'x' || c === 'X' ? ' hit' : c === '-' ? ' tie' : ''}${i % 4 === 0 ? ' down' : ''}`} onClick={() => onChange(value.slice(0, i) + next(c) + value.slice(i + 1))} />)}</div>
    </div>
  );
}

/** The CURVE LAB shapes you can pick here (a BEZIER, CUSTOM or ★ preset arrives by dragging it from CURVE LAB). */
function curveOptions(): ParamOption[] {
  return [
    ...EASINGS.filter((e) => e.fn).map((e): ParamOption => [`easing:${e.name}`, e.name === 'linear' ? 'Linear' : e.name.replace(/^ease/, '').replace(/([a-z])([A-Z])/g, '$1 $2')]),
    ...SN_CURVES.slice(0, 15).map((n): ParamOption => [`recipe:${n}`, n]),
  ];
}
const payloadKey = (v: CurvePayload) => (v.kind === 'easing' || v.kind === 'recipe' ? `${v.kind}:${v.name}` : 'dropped');

function CurveControl({ value, onChange }: { value: CurvePayload; onChange: (v: CurvePayload) => void }) {
  const opts = useMemo(curveOptions, []);
  const k = payloadKey(value);
  const path = useMemo(() => keysPath(unitCurveKeys(value), 0, 1, 40, 16), [value]);
  return (
    <>
      <svg className="gn-cthumb" viewBox="0 0 40 16" preserveAspectRatio="none"><path d={path} /></svg>
      <select className="sn-select gn-sel" value={k} title="or drag a tile from CURVE LAB onto the GENERATOR" onChange={(e) => { const [kind, ...rest] = e.target.value.split(':'); const name = rest.join(':'); if (kind === 'easing' || kind === 'recipe') onChange({ kind, name }); e.currentTarget.blur(); }}>
        {k === 'dropped' && <option value="dropped">{curveName(value)} · from CURVE LAB</option>}
        {opts.map(([o, l]) => <option key={o} value={o}>{l}</option>)}
      </select>
    </>
  );
}

// ---------- modifiers ----------

function Modifiers() {
  const mods = useGenerator((s) => s.mods);
  const [open, setOpen] = useState(false);
  const on = activeModifiers(mods);
  return (
    <div className="gn-block gn-mods">
      <div className="gn-modhead" onClick={() => setOpen(!open)}
        data-help-title="MODIFIERS" data-help={`${open ? 'Hide' : 'Show'} the MODIFIERS — SHIFT, SWING, HUMANIZE, QUANTIZE, THIN and more reshape the generator's keys before APPLY writes them, always in the same order. Each generator keeps its own.`}>
        <div className="gn-cap">MODIFIERS</div>
        <div className={on.length ? 'gn-modcount on' : 'gn-dim'}>{on.length ? `${on.length} on · ${on.map((m) => modifierDefs().find((d) => d.kind === m.kind)?.name).join(' · ')}` : 'none'}</div>
        <div style={{ flex: 1 }} />
        {on.length > 0 && <div className="gn-more" onClick={(e) => { e.stopPropagation(); clearModifiers(); }}
          data-help-title="All modifiers off" data-help="Turn every modifier of this generator off. Their settings are kept, so switching one back on picks up where it was.">ALL OFF</div>}
        <div className="gn-hchg">{open ? '▴' : '▾'}</div>
      </div>
      {open && modifierDefs().map((d) => {
        const m = mods.find((x) => x.kind === d.kind);
        const isOn = !!m?.on;
        const p = modParams(d.kind, m?.p);
        return (
          <div key={d.kind} className={`gn-mod${isOn ? ' on' : ''}`} data-mod={d.kind}>
            <div className="gn-row">
              <div className={`kf-snap gn-modtog${isOn ? ' on' : ''}`} onClick={() => setModifier(d.kind, { on: !isOn })} title={d.blurb}>{d.name}</div>
              <div className="gn-dim gn-modsum">{isOn ? modSummary({ kind: d.kind, on: true, p }) : d.blurb}</div>
            </div>
            {isOn && d.params.map((pd) => <ParamControl key={pd.key} p={pd} value={p[pd.key]} ctx={EMPTY_CTX} targetId={null} onChange={(v) => setModifier(d.kind, { p: { [pd.key]: v } })} />)}
          </div>
        );
      })}
    </div>
  );
}

/** (modifier settings are numbers and chips: they never read the song) */
const EMPTY_CTX: GenContext = { range: { from: 0, to: 1 }, totalBeats: 1, A: null, words: [], tracks: [], targetId: null, cues: [], bands: [], beatToSeconds: (b) => b, secondsToBeat: (s) => s };

// ---------- preview ----------

/**
 * The lane as APPLY would leave it over the range (the keys blended in, played with the lane's own
 * default), over a dashed ghost of the lane as it is now, with the new keys marked — and a little of
 * the lane either side of the range (shaded), so the seams show: outside it nothing changes.
 */
function Preview({ keys, written, target, range, empty }: { keys: KfPoint[]; written: KfPoint[]; target: KfTrack | undefined; range: { from: number; to: number }; empty: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState(0);
  useEffect(() => {
    const c = canvas.current;
    if (!c || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setSize((s) => s + 1));
    ro.observe(c);
    return () => ro.disconnect();
  }, []);
  const smooth = target ? target.smooth : true;
  useEffect(() => {
    const g = cv(canvas.current);
    if (!g) return;
    const { x, w, h } = g;
    x.fillStyle = '#121318'; x.fillRect(0, 0, w, h);
    // the range, and a little of the lane either side of it (inside the song)
    const pad = Math.max(0.5, (range.to - range.from) * 0.06);
    const v0 = Math.max(0, range.from - pad), v1 = Math.max(range.to, Math.min(totalBeats(), range.to + pad));
    const span = Math.max(1e-6, v1 - v0);
    const X = (b: number) => ((b - v0) / span) * w;
    const Y = (v: number) => 6 + (1 - v) * (h - 12);
    x.fillStyle = '#0b0c10';
    if (range.from > v0) x.fillRect(0, 0, X(range.from), h);
    if (v1 > range.to) x.fillRect(X(range.to), 0, w - X(range.to), h);
    // beat grid (bars brighter), thinned when the range is long
    const every = span > 256 ? 16 : span > 64 ? 4 : 1;
    for (let b = Math.ceil(v0 / every) * every; b <= v1; b += every) { x.strokeStyle = b % (every * 4) === 0 ? '#ffffff14' : '#ffffff07'; x.beginPath(); x.moveTo(X(b), 0); x.lineTo(X(b), h); x.stroke(); }
    // the lane as it is now (ghost)
    if (target && target.keys.length) {
      x.beginPath();
      for (let px = 0; px <= w; px += 2) { const y = Y(sampleKeys(target.keys, v0 + (px / w) * span, target.smooth)); if (px === 0) x.moveTo(px, y); else x.lineTo(px, y); }
      x.strokeStyle = '#575d6d'; x.lineWidth = 1; x.setLineDash([3, 3]); x.stroke(); x.setLineDash([]);
    }
    if (!keys.length) {
      x.fillStyle = '#575d6d'; x.font = '9px Manrope,sans-serif'; x.fillText(empty || 'nothing to preview', 8, h / 2 + 3);
      return;
    }
    const col = target?.color || '#ff4d8f';
    x.beginPath();
    for (let px = 0; px <= w; px += 1) { const y = Y(sampleKeys(written, v0 + (px / w) * span, smooth)); if (px === 0) x.moveTo(px, y); else x.lineTo(px, y); }
    x.strokeStyle = col; x.lineWidth = 1.6; x.stroke();
    x.lineTo(w, h); x.lineTo(0, h); x.closePath(); x.fillStyle = col + '1c'; x.fill();
    if (keys.length <= 1500) { x.fillStyle = col; for (const [b, v] of keys) x.fillRect(X(b) - 1.5, Y(v) - 1.5, 3, 3); }
    // the range's edges
    x.strokeStyle = '#ffffff30'; x.lineWidth = 1;
    for (const b of [range.from, range.to]) if (b > v0 && b < v1) { x.beginPath(); x.moveTo(X(b) + 0.5, 0); x.lineTo(X(b) + 0.5, h); x.stroke(); }
  }, [keys, written, target, smooth, range.from, range.to, empty, size]);
  return (
    <div className="gn-block gn-preview">
      <div className="gn-cap">PREVIEW <span className="gn-dim">what APPLY writes · dashed = the lane now · shaded = either side of the range, as it stays</span></div>
      <canvas ref={canvas} className="gn-canvas" />
    </div>
  );
}
