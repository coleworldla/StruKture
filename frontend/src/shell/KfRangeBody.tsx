/**
 * The RANGE dialog [0.25.0] — KEYFRAMES' right-click on the band or the ruler, or on empty lane space inside the range
 * (KfMenu's target 'range'). With a range: COPY / CUT / PASTE into it, CLEAR it (LINE / HOLD), MOVE TO / COPY TO another
 * section at the same place in it (or the playhead's bar), the lane under the click, and letting go of the range. With
 * none: a range to pick — the section under the click, the loop, the stretch between two cues, the whole song — and a
 * paste into that section. Every action closes the dialog and never selects: a range and a key selection never exist
 * together (drawKf's invariant), so what a range operation writes is left unselected and the range stays (MOVE takes it
 * along). The range operations get the lanes the range shows (keyframes.visibleRangeLanes — a LINKed vector whole) and
 * SNAP (G). What changes kfUi repaints through setKfRange or the operations' own refresh. Nothing here is read at load.
 * Wave 3 adds the TIME row (KfRangeTime, which KfMenu hands in as `extra`): FREEZE, and LOOP… / REPEAT… / STUTTER… /
 * CHASE… opening their bodies on the range, and the GENERATOR set to write the range on one lane.
 */
import { useEffect, type ReactNode } from 'react';
import { useApp, type KfMenuState } from '@/store/app';
import { E, type KfTrack } from '@/engine/state';
import { secondsToBeat } from '@/engine/tempoMap';
import { activeKfRange, kfRangeValid, kfUi, pruneKfSelection, rangeLabelOf, setKfRange, useKfSelection, type KfRange } from '@/engine/drawKf';
import { clearRange, clipInfo, copyRange, cutRange, findTrack, hasClipKeys, moveRange, pasteRangeInto, rangeClipInfo, rangeUnits, songEnd, useKeyframes, visibleRangeLanes, type RangeSpan } from '@/engine/keyframes';
import { freezeNow, loopIoSpan } from '@/engine/kfMoves';
import { updateGenerator } from '@/engine/generator';
import { barBefore, cueBeats, placeInSection, sectionSpanAt, sectionSpans, snapEdge, type SectionSpan } from '@/engine/kfGen/anchors';
import { useTransport } from '@/engine/clock';
// (a range "from the playhead" starts where a running FILLER is in its loop [0.58.0])
import { engineNow as now } from '@/engine/fillers';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { log } from '@/log/log';
import { Chip, Item, Row } from './kfMenuParts';

/** A range as the band, the dialog and the log name it — drawKf's, handed on (the dialog's callers read it here). */
export { rangeLabelOf } from '@/engine/drawKf';

const RANGE_FG = '#7dd8ff';
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const laneName = (tr: KfTrack) => tr.name.trim() || '(unnamed)';
/** A beat in a log line, on the 1/1000 grid. */
const fmtB = (b: number) => String(Math.round(b * 1000) / 1000);
/** '0.4 beats', '1 beat', '1.6 beats'. */
const beatsOf = (x: number) => { const b = Math.round(x * 1000) / 1000; return `${b} beat${b === 1 ? '' : 's'}`; };
/** 'bars 33–40' (or 'bar 33') for a stretch — rangeLabelOf with no name. */
const barsOf = (from: number, to: number) => rangeLabelOf({ from, to, label: '' });
/** A section as its chips name it: 'CHORUS 2 (+B)' when B halves belong to it. */
const memberName = (s: SectionSpan) => s.name + (s.bHalves.length ? ' (+B)' : '');
/** Why a range action is off: the range shows no lane to act on. */
const NO_LANES = 'no lane is shown — ⤡ SHOW ALL, or open a parameter';

/**
 * A KEYFRAMES range as the range operations take it (keyframes.RangeSpan): a whole section by its name — SAME PLACE
 * applies to a paste into it (`section`) — any other range by its label and bars ('the loop · bars 5–8', 'bars 17–20').
 */
export function rangeSpanOf(r: KfRange): RangeSpan {
  const section = r.source === 'section';
  return { from: r.from, to: r.to, label: section && r.label.trim() ? r.label.trim() : rangeLabelOf(r), section };
}

/**
 * Make `r` the range and say so in the LOG — 'range · CHORUS 2 · bars 33–40 (beats 128–160)' and `note` (what SNAP did to
 * its edges). A range under 0.02 beat, or with no song, is refused (setKfRange) and the log says why. Returns whether it
 * was made.
 */
function pickRange(r: Omit<KfRange, 'tempoSig'>, note = ''): boolean {
  if (!setKfRange(r)) {
    log('warn', 'keyframes', `no range made — ${E.A ? `${rangeLabelOf(r)} is shorter than 0.02 beat` : 'no song is loaded'}`);
    return false;
  }
  const k = kfUi.range!;
  log('info', 'keyframes', `range · ${rangeLabelOf(k)} (beats ${fmtB(k.from)}–${fmtB(k.to)})${note}`);
  return true;
}

/** The snapped (with SNAP) section holding `beat` — the drawn one; null in the pickup, past the end, or with no song. */
export function sectionAtBeat(beat: number, snap = useApp.getState().kfSnap): SectionSpan | null {
  const A = E.A;
  return A && Number.isFinite(beat) ? sectionSpanAt(sectionSpans(A, snap), beat) : null;
}

/**
 * The note a section range's LOG line gets when SNAP moved one of its edges more than 0.05 beat off the section's own
 * time: '— CHORUS 2 starts 1.6 beats before its bar line; SNAP put the range on the bar (G: the section's own time)'.
 */
function sectionSnapNote(s: SectionSpan): string {
  const d0 = Math.round((s.from - s.rawFrom) * 1000) / 1000;
  const d1 = Math.round((s.to - s.rawTo) * 1000) / 1000;
  const edge = Math.abs(d0) > 0.05 ? `starts ${beatsOf(Math.abs(d0))} ${d0 > 0 ? 'before' : 'after'}`
    : Math.abs(d1) > 0.05 ? `ends ${beatsOf(Math.abs(d1))} ${d1 > 0 ? 'before' : 'after'}` : '';
  return edge ? ` — ${s.name} ${edge} its bar line; SNAP put the range on the bar (G: the section's own time)` : '';
}

/** 'Select range: <section>': the section's span (on the bar with SNAP) becomes the range, as a double-click in the band makes it. */
export function selectSectionRange(s: SectionSpan): boolean {
  return pickRange({ from: s.from, to: s.to, label: s.name, source: 'section' }, sectionSnapNote(s));
}

/**
 * 'Paste into <section>': the clipboard pasted ONCE into the section — as far in as it was copied from its own section
 * (SAME PLACE), cut at its end — on the lanes a range there would act on, a lane with no match onto `target`. One undo
 * step; nothing selected, and no range made.
 */
export function pasteIntoSection(s: SectionSpan, target: KfTrack | undefined): void {
  pasteRangeInto({ from: s.from, to: s.to, label: s.name, section: true }, 'once', visibleRangeLanes(), target, useApp.getState().kfSnap);
  pruneKfSelection();
}

/** What the clipboard holds, for a title: 'CHORUS · 3 lanes · 312 keys' (a range clip) or '8 copied keys on 2 lanes'. */
function clipText(): string {
  const r = rangeClipInfo();
  if (r) return `${r.label} · ${plural(r.lanes, 'lane')} · ${plural(r.keys, 'key')}`;
  const c = clipInfo();
  return c ? `${plural(c.keys, 'copied key')}${c.tracks > 1 ? ` on ${c.tracks} lanes` : ''}` : 'nothing';
}

/** The beat a click was at — the canvas gives it — else the playhead's. */
function clickBeat(m: KfMenuState): number {
  const A = E.A;
  if (m.beat != null) return m.beat;
  return A ? secondsToBeat(A, now()) : 0;
}

export function KfRangeBody({ m, close, extra }: { m: KfMenuState; close: () => void; extra?: ReactNode }) {
  // (the lanes, the clipboard and the range are read when the body renders: their revs re-render it)
  useKeyframes((s) => s.rev);
  useKfSelection((s) => s.rev);
  const snap = useApp((s) => s.kfSnap);
  const fill = usePrefs((s) => s.kfMoves.fill);
  // (the loop's I and O are read by loopIoSpan below: a change re-renders)
  useTransport((s) => `${s.loopA}|${s.loopB}`);
  // a range made on another timing (a tempo edit since) is let go — after the render, never during it: activeKfRange
  // logs and repaints
  useEffect(() => { activeKfRange(); });
  const A = E.A;
  const r = kfUi.range && kfRangeValid(kfUi.range) ? kfUi.range : null;
  const lane = m.trId ? findTrack(m.trId) : undefined;
  const target = () => lane ?? findTrack(useApp.getState().kfSel);
  const toLane = lane && (
    <Item icon="≡" name={`LANE › ${laneName(lane)}`} title="this lane's own dialog — its keys, height, colour, GENERATOR…"
      onClick={() => useApp.getState().setKfMenu({ ...m, target: 'lane' })} />
  );

  if (!r) {
    const at = clickBeat(m);
    const sec = sectionAtBeat(at, snap);
    const end = songEnd();
    const loop = loopIoSpan();
    const cues = A ? cueBeats(A, E.cues) : [];
    const ci = cues.findIndex((c, i) => c.beat <= at && i + 1 < cues.length && at < cues[i + 1].beat);
    const pair = A && ci >= 0 ? { a: cues[ci], b: cues[ci + 1], from: snapEdge(A, cues[ci].beat, snap), to: snapEdge(A, cues[ci + 1].beat, snap) } : null;
    const cueName = (c: { name: string }) => `cue ${c.name.trim() || '(unnamed)'}`;
    const moved = (edges: { from: number; to: number }, raw: { a: number; b: number }) => Math.abs(edges.from - raw.a) > 0.05 || Math.abs(edges.to - raw.b) > 0.05;
    const short = (e: { from: number; to: number }) => !(e.to - e.from >= 0.02 - 1e-9);
    return (
      <>
        <div className="cap" style={{ color: RANGE_FG }}>RANGE · NONE YET</div>
        {sec && <Item icon="▭" name={`Select range: ${sec.name} (${barsOf(sec.from, sec.to)})`}
          title={`the section under the click becomes the range${snap ? ' — on its bar lines (SNAP; G: the section\'s own time)' : ''}`}
          onClick={() => { selectSectionRange(sec); close(); }} />}
        {loop && <Item icon="▭" name={`Select range: the loop (${barsOf(loop.from, loop.to)})`} off={short(loop)}
          title={short(loop) ? 'the loop is shorter than 0.02 beat on the bar — SNAP off (G) takes its own time' : `the loop's I and O points become the range${snap ? ' — on the bar (SNAP)' : ''}`}
          onClick={() => { pickRange({ from: loop.from, to: loop.to, label: 'the loop', source: 'loop' }, snap && moved(loop, loop.raw) ? ' — SNAP put the range on the bar (G: the loop\'s own time)' : ''); close(); }} />}
        {pair && <Item icon="▭" name={`Select range: ${cueName(pair.a)} → ${cueName(pair.b)} (${barsOf(pair.from, pair.to)})`} off={short(pair)}
          title={short(pair) ? 'the two cues fall on one bar line — SNAP off (G) takes their own times' : `the stretch between the two cues around the click becomes the range${snap ? ' — on the bar (SNAP)' : ''}`}
          onClick={() => { pickRange({ from: pair.from, to: pair.to, label: `${cueName(pair.a)} → ${cueName(pair.b)}`, source: 'cues' }, snap && moved(pair, { a: pair.a.beat, b: pair.b.beat }) ? ' — SNAP put the range on the bar (G: the cues\' own times)' : ''); close(); }} />}
        <Item icon="▭" name="Select range: the whole song" off={!A} title={A ? `the whole song becomes the range (${barsOf(0, end)})` : 'no song is loaded'}
          onClick={() => { pickRange({ from: 0, to: end, label: 'the whole song', source: 'song' }); close(); }} />
        {sec && hasClipKeys() && <Item icon="⧉" fg={RANGE_FG} name={`Paste into ${sec.name} (${barsOf(sec.from, sec.to)})`}
          title={`the clipboard (${clipText()}) once into ${sec.name}, as far in as it was copied from its own section (SAME PLACE), cut at its end — one undo step`}
          onClick={() => { pasteIntoSection(sec, target()); close(); }} />}
        {toLane && <><div className="kfm-sep" />{toLane}</>}
      </>
    );
  }

  const lanes = visibleRangeLanes();
  const none = !lanes.length;
  const len = r.to - r.from;
  const end = songEnd();
  const label = rangeLabelOf(r);
  const has = hasClipKeys();
  const spans = A ? sectionSpans(A, snap) : [];
  const home = sectionSpanAt(spans, r.from);
  const members = spans.filter((s) => !s.empty && s.index !== home?.index)
    .map((s) => ({ s, p: placeInSection({ from: r.from, to: r.to }, home, s, 'same') }));
  // (PLAYHEAD BAR names no bar: the body does not re-render as the playhead moves — Space still plays with the dialog
  // open — and the click reads the playhead's bar at the click, so a number here went stale, as 0.24's Duplicate at the
  // playhead names no beat)
  const noLanes = NO_LANES;
  /** One range action on the range as it is now, the lanes it shows and SNAP; then the dialog closes. */
  const act = (fn: (live: KfRange, lanes: KfTrack[], snap: boolean) => void) => () => {
    const live = activeKfRange();
    if (live) fn(live, visibleRangeLanes(), useApp.getState().kfSnap);
    pruneKfSelection();
    close();
  };
  /**
   * MOVE TO / COPY TO a section (SAME PLACE — the section as it is at the click) or the playhead's bar (at the click).
   * MOVE takes the range along: a whole section landing on a whole section is that section's range, anything else a
   * range of bars. COPY leaves the range where it is.
   */
  const moveTo = (how: 'move' | 'copy', index: number | null) => act((live, ls, sn) => {
    const A2 = E.A;
    if (!A2) return;
    const s = index == null ? null : sectionSpans(A2, sn)[index] ?? null;
    if (index != null && (!s || s.empty)) { log('warn', 'keyframes', `range ${how} — that section is gone`); return; }
    const to = s ? { section: s } : { at: barBefore(A2, secondsToBeat(A2, now()), sn) };
    const got = moveRange(rangeSpanOf(live), ls, to, how, usePrefs.getState().kfMoves.fill, sn);
    if (how !== 'move' || !got) return;
    const whole = !!s && got.from === s.from && got.to === s.to;
    setKfRange({ from: got.from, to: got.to, label: whole ? s!.name : '', source: whole ? 'section' : 'paint' });
  });
  const fillText = fill === 'hold' ? 'held on its first value (HOLD)' : 'drawn straight through (LINE)';
  const memberChips = (how: 'move' | 'copy') => (
    <>
      {members.map(({ s, p }) => {
        const skipped = 'skipped' in p ? p.skipped : null;
        const lands = 'at' in p ? barsOf(p.at, Math.min(p.at + len, end)) : '';
        return (
          <Chip key={s.index} off={none || !!skipped}
            title={none ? noLanes : skipped ?? `${how} ${label} to ${lands} of ${memberName(s)} — as far in as it is in ${home ? home.name : 'the song'} (SAME PLACE), written whole${how === 'move' ? `; the source ${fillText}` : ''} — one undo step`}
            onClick={moveTo(how, s.index)}>{memberName(s)}</Chip>
        );
      })}
      <Chip off={none || !A} title={none ? noLanes : `${how} ${label} to the bar at the playhead, when you click${snap ? '' : ' (SNAP off: the playhead itself)'}, written whole${how === 'move' ? `; the source ${fillText}` : ''} — one undo step`}
        onClick={moveTo(how, null)}>PLAYHEAD BAR</Chip>
    </>
  );
  return (
    <>
      <div className="cap" style={{ color: RANGE_FG }} title={lanes.length ? `the lanes it acts on: ${lanes.map(laneName).join(', ')}` : noLanes}>
        {`RANGE · ${label} · ${plural(lanes.length, 'LANE')}`.toUpperCase()}
      </div>
      <Row cap="CLIPBOARD">
        <Chip off={none} title={none ? noLanes : `copy ${label} on ${plural(lanes.length, 'lane')} — Ctrl-C`}
          onClick={act((live, ls, sn) => { copyRange(rangeSpanOf(live), ls, sn); })}>COPY</Chip>
        <Chip off={none} title={none ? noLanes : `copy ${label}, then clear it (LINE) — one undo step · Ctrl-X`}
          onClick={act((live, ls, sn) => { cutRange(rangeSpanOf(live), ls, sn); })}>CUT</Chip>
        {has && <Chip off={none} title={none ? noLanes : `the clipboard (${clipText()}) once into ${label}${r.source === 'section' ? ', as far in as it was copied (SAME PLACE)' : ', from its start'}, cut at its end — one undo step · Ctrl-V`}
          onClick={act((live, ls, sn) => { pasteRangeInto(rangeSpanOf(live), 'once', ls, target(), sn); })}>PASTE ONCE</Chip>}
        {has && <Chip off={none} title={none ? noLanes : `the clipboard (${clipText()}) over and over from the start of ${label} to its end — on the bar with SNAP; a last piece shorter than a beat (or a quarter of the clip) is left as it was — one undo step`}
          onClick={act((live, ls, sn) => { pasteRangeInto(rangeSpanOf(live), 'repeat', ls, target(), sn); })}>PASTE — REPEAT TO FILL</Chip>}
      </Row>
      <Row cap="CLEAR">
        <Chip off={none} title={none ? noLanes : `a straight line from the value each lane leaves the start with to the one it arrives at the end with — the cuts at its edges stay · Delete`}
          onClick={act((live, ls) => { clearRange(rangeSpanOf(live), ls, 'line'); })}>LINE</Chip>
        <Chip off={none} title={none ? noLanes : `each lane's own first value there, held to the end — the cuts at its edges stay`}
          onClick={act((live, ls) => { clearRange(rangeSpanOf(live), ls, 'hold'); })}>HOLD</Chip>
      </Row>
      <div className="kfm-row">
        <div className="kfm-rcap">MOVE TO · SAME PLACE</div>
        <div className="kfm-chips">{memberChips('move')}</div>
        <div className="kfm-chips">
          <span className="kfm-lbl">FILL</span>
          <Chip on={fill === 'line'} title="MOVE leaves a straight line where the range was (remembered on this machine)" onClick={() => setKfPrefs({ kfMoves: { fill: 'line' } })}>LINE</Chip>
          <Chip on={fill === 'hold'} title="MOVE leaves the range's first value held where it was (remembered on this machine)" onClick={() => setKfPrefs({ kfMoves: { fill: 'hold' } })}>HOLD</Chip>
        </div>
      </div>
      <Row cap="COPY TO · SAME PLACE">{memberChips('copy')}</Row>
      {extra}
      <div className="kfm-sep" />
      {toLane}
      <Item icon="✕" name="Clear the range (Esc)" title="let go of the range — nothing in the song changes"
        onClick={() => { setKfRange(null); close(); }} />
    </>
  );
}

/**
 * The RANGE dialog's TIME row [0.25.0] — KfMenu hands it to KfRangeBody as its `extra`, after the MOVE TO / COPY TO rows:
 *  - FREEZE at once (kfMoves.freezeNow: each lane holds the value it leaves the range's start with, the edge cuts kept);
 *  - LOOP… / REPEAT… / STUTTER… / CHASE… open their bodies in this dialog (KfMenu's sub, the range the source — '‹ back'
 *    returns here); CHASE only across two units or more (keyframes.rangeUnits: a LINKed parameter is one);
 *  - '✦ Open in GENERATOR (writes one lane)': the GENERATOR set to RANGE on the lane under the click (else the lane
 *    picked) — it writes that one lane over the range, never the range's others.
 * Every write is ONE undo step and selects nothing: the range stays (a range and a key selection never exist together).
 */
export function KfRangeTime({ m, close, openGenerator }: { m: KfMenuState; close: () => void; openGenerator: () => void }) {
  const r = kfRangeValid(kfUi.range) ? kfUi.range! : null;
  if (!r) return null;
  const lanes = visibleRangeLanes();
  const none = !lanes.length;
  const units = rangeUnits(lanes).length;
  const label = rangeLabelOf(r);
  const sub = (s: 'loop' | 'repeat' | 'stutter' | 'chase') => () => useApp.getState().setKfMenu({ ...m, sub: s });
  const writes = findTrack(m.trId) ?? findTrack(useApp.getState().kfSel);
  const nothingSelected = ' — one undo step, nothing selected: the range stays';
  return (
    <>
      <Row cap="TIME">
        <Chip off={none} title={none ? NO_LANES : `each lane holds the value it leaves the start of ${label} with, to its end — the cuts at its edges stay${nothingSelected}`}
          onClick={() => { freezeNow({ kind: 'range' }); close(); }}>FREEZE</Chip>
        <Chip off={none} title={none ? NO_LANES : `${label} copied on after itself — CYCLE, PING-PONG or CLIMB — to the end of its section, the song's end or N times${nothingSelected}`}
          onClick={sub('loop')}>LOOP…</Chip>
        <Chip off={none} title={none ? NO_LANES : `${label} into every section of a family (every CHORUS) at the same place — or its end — or once on every cue${nothingSelected}`}
          onClick={sub('repeat')}>REPEAT…</Chip>
        <Chip off={none} title={none ? NO_LANES : `the last slice of ${label} (1/4, 1/8 or 1/16 beat) played 2, 3, 4 or 8 times, ending where it ends${nothingSelected}`}
          onClick={sub('stutter')}>STUTTER…</Chip>
        {units > 1 && <Chip title={`${label} of the first lane (${laneName(lanes[0])}) played on the others, each a step later — a LINKed parameter moves as one${nothingSelected}`}
          onClick={sub('chase')}>CHASE…</Chip>}
      </Row>
      <div className="kfm-sep" />
      <Item icon="✦" name="Open in GENERATOR (writes one lane)" fg="#ff4d8f"
        title={`the GENERATOR set to RANGE: it writes ${writes ? laneName(writes) : 'the lane picked'} over ${label} — one lane; the range's other lanes stay as they are`}
        onClick={() => {
          const tr = findTrack(m.trId) ?? findTrack(useApp.getState().kfSel);
          if (tr) useApp.getState().setKfSel(tr.id);
          updateGenerator({ rangeMode: 'range' });
          log('info', 'generator', `GENERATOR › RANGE · ${label} — it writes ${tr ? laneName(tr) : 'the lane picked'}; the range's other lanes stay as they are`);
          openGenerator();
          close();
        }} />
    </>
  );
}
