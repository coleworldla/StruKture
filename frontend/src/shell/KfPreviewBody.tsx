/**
 * LANE › PREVIEW EXPORT, and PARAMETER › PREVIEW EXPORT for every component [0.25.0]: what EXPORT would make of these
 * lanes, said before anything is written — per lane and target:
 *   - a value control: 'Track 2 › Notch · Opacity — 60,481 native keys · max 8.7e-5 as written · 9.1e-5 after one Save ·
 *     12 steps (1 ms ramps) · 1 merged jump · 3 keys after the layer's end · 148 ms';
 *   - a refusal: 'RESOURCE_LIMIT at 2:31.4 (bar 77) — <the baker's message>', with JUMP (the view framed ±2 beats around it);
 *   - a CHOICE row: 'Mapping · 4 entries — 12 switches · blocks drawn on the lane', what each entry is set, and an enum
 *     collision when there is one;
 * then the lane's binding issues, the ESTIMATE sentence (the project not read — or the lane bound to nothing), the moods
 * baked in and the ROUTING routes that send it live; and at the foot the two totals, this song and the whole show,
 * against the 2,000,000 native keys one EXPORT ALL takes (the songs whose timing is unknown are named, not counted).
 *
 * It runs the preview when it opens (the lanes then re-run by themselves after a change — engine/kfPreview), and RUN
 * AGAIN / CANCEL are here, with a spinner and the worker's progress while it bakes. The totals and what each lane's
 * binding says follow the moods and LIGHTACT BRIDGE once they have been still for COST_DEBOUNCE_MS, as the EXPORT COST
 * chips do (useStillRevs): a MOODS fader or an export's progress costs the open dialog nothing per message.
 */
import './kfPreview.css';
import { useEffect, useMemo, useState } from 'react';
import { Chip, Item, Row } from './kfMenuParts';
import { cancelPreview, COST_DEBOUNCE_MS, previewLanes, songNativeEstimate, useKfPreview, useKfPreviewProgress, type LanePreviewState } from '@/engine/kfPreview';
import { laneTargets, showNativeEstimate, songTargets, type LanePreviewResult, type LaneTarget } from '@/engine/lightactPreview';
import type { BakeEachOutcome } from '@/engine/lightactBakeEach';
import { songContext, useLightAct } from '@/engine/lightactStore';
import { EXPORT_NATIVE_KEY_LIMIT, formatCost } from '@/engine/kfGen/cost';
import { makeSecondsToBeat, songBarCounter } from '@/engine/tempoMap';
import { kfFrameBeats } from '@/engine/kfView';
import { useKeyframes } from '@/engine/keyframes';
import { useMoods } from '@/engine/moods';
import { useRouting } from '@/engine/routing';
import { useSections } from '@/engine/sections';
import { useTempo } from '@/engine/tempo';
import { E } from '@/engine/state';
import { useApp } from '@/store/app';

const plural = (n: number, one: string, many = `${one}s`) => `${formatCost(n, true)} ${n === 1 ? one : many}`;
/** '8.7e-5' — an error bound; 0 is '0' */
const err = (x: number) => (x === 0 ? '0' : x.toExponential(1));
/** '2:31.4' — song seconds to the tenth */
export function clockText(seconds: number): string {
  const t = Math.round(Math.max(0, Number.isFinite(seconds) ? seconds : 0) * 10);
  const m = Math.floor(t / 600);
  const s = (t - m * 600) / 10;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(1)}`;
}

/** Where a refusal is: its song time and bar, and the beat JUMP frames. */
interface Place { text: string; beat: number }

function placer(songId: string | null): ((seconds: number) => Place) | null {
  const c = songId ? songContext(songId) : null;
  if (!c?.timing) return null;
  const toBeat = makeSecondsToBeat(c.timing);
  const A = c.active && E.A ? E.A : { beatDur: c.timing.beatDur, tempoMap: c.timing.tempoMap, dur: c.duration };
  const barOf = songBarCounter(A);
  return (seconds) => { const beat = toBeat(seconds); return { beat, text: `at ${clockText(seconds)} (bar ${barOf(beat)})` }; };
}

type Line = { text: string; tone?: 'dim' | 'warn' | 'bad'; jump?: number; title?: string };

/** One target's lines, as the §7.6 list says them; `ms` ends the last line of a lane. */
function targetLines(t: LaneTarget, o: BakeEachOutcome, at: ((seconds: number) => Place) | null): Line[] {
  const where = (seconds: number | undefined) => (seconds !== undefined && at ? at(seconds) : null);
  const tone = t.estimate ? 'dim' as const : undefined;
  if (!o.ok) {
    const p = where(o.atSeconds);
    return [{ text: `${t.label} — ${o.code}${p ? ` ${p.text}` : ''} — ${o.message}`, tone: 'bad', jump: p?.beat }];
  }
  if (o.kind === 'value') {
    const s = o.summary;
    // (a lane driving several controls of the layer goes out once per control: '422 native keys × 2 controls')
    const copies = (t.controls ?? 1) > 1 ? ` × ${t.controls} controls` : '';
    const parts = [`${plural(s.nativeKeyCount, 'native key')}${copies}`, `max ${err(s.maxErrorInitial)} as written`, `${err(s.maxErrorAfterOneSave)} after one Save`];
    if (s.steps) parts.push(`${plural(s.steps, 'step')} (${+(s.stepRampSeconds * 1000).toFixed(3)} ms ramps)`);
    if (s.mergedJumps) parts.push(plural(s.mergedJumps, 'merged jump'));
    if (s.keysAfterEnd) parts.push(`${plural(s.keysAfterEnd, 'key')} after the layer's end`);
    return [{ text: `${t.label} — ${parts.join(' · ')}`, tone }];
  }
  const names = t.names ?? [];
  const lines: Line[] = [{ text: `${t.label} · ${plural(t.count ?? names.length, 'entry', 'entries')} — ${plural(o.switches.length, 'switch', 'switches')} · blocks drawn on the lane`, tone }];
  // what each entry is set, by name, in the control's order
  const set = new Map<number, number>();
  for (const s of o.switches) set.set(s.band, (set.get(s.band) ?? 0) + 1);
  if (set.size) lines.push({ text: [...set].sort((a, b) => a[0] - b[0]).map(([band, n]) => `${names[band] ?? `entry ${band + 1}`} ×${n}`).join(' · '), tone: 'dim' });
  if (o.enumError) {
    const p = where(o.enumError.atSeconds);
    lines.push({ text: `${o.enumError.code}${p ? ` ${p.text}` : ''} — ${o.enumError.message}`, tone: 'bad', jump: p?.beat });
  }
  return lines;
}

/** What a lane's binding says, after its bake's lines: the check's issues, the ESTIMATE sentence, the moods, the routes. */
function laneNotes(songId: string, id: string): Line[] {
  const lines: Line[] = [];
  const info = laneTargets(songId, id);
  for (const i of songTargets(songId).issues) if (i.trackId === id) lines.push({ text: i.message, tone: i.severity === 'error' ? 'bad' : 'warn' });
  if (info.estimate && info.why) lines.push({ text: info.why, tone: 'dim' });
  if (info.moods.length) lines.push({ text: `moods baked in: ${info.moods.map((m) => `${m.name} ${m.amount}`).join(' · ')}`, tone: 'dim' });
  if (info.routes.length) lines.push({ text: `ROUTING sends it live: ${info.routes.map((r) => `${r.address} ${r.type === 'i' ? 'INT' : 'FLOAT'}`).join(' · ')}`, tone: 'dim' });
  return lines;
}

/** Everything the body says about one lane: its bake's lines, then `notes` (laneNotes). */
function laneLines(st: LanePreviewState | undefined, at: ((seconds: number) => Place) | null, notes: readonly Line[]): Line[] {
  const lines: Line[] = [];
  const res: LanePreviewResult | undefined = st?.result;
  if (st?.status === 'error') lines.push({ text: st.error || 'the preview failed', tone: 'bad' });
  if (!res) {
    if (st?.status === 'running') lines.push({ text: 'baking…', tone: 'dim' });
    else if (st?.status !== 'error') lines.push({ text: 'not previewed yet — RUN AGAIN', tone: 'dim' });
  } else {
    if (st?.stale && st.status !== 'running') lines.push({ text: 'the lane changed since this count — RUN AGAIN for the lane as it is', tone: 'warn' });
    if (!res.targets.length) lines.push({ text: 'nothing of this lane can be baked: every row binding it is refused (below)', tone: 'warn' });
    // (the bake time is the lane's: it ends the first line of its last target that baked)
    let timed: Line | undefined;
    for (const { target, outcome } of res.targets) {
      const mine = targetLines(target, outcome, at);
      if (outcome.ok) timed = mine[0];
      lines.push(...mine);
    }
    if (timed) timed.text += ` · ${Math.round(res.ms)} ms`;
  }
  lines.push(...notes);
  return lines;
}

/** The moods' and LIGHTACT BRIDGE's revs, as one key. */
const stillKey = () => `${useMoods.getState().rev}|${useLightAct.getState().rev}`;

/**
 * The moods' and LIGHTACT BRIDGE's revs once both have been still for COST_DEBOUNCE_MS [0.25.0] — the EXPORT COST
 * chips' rule: a MOODS fader (MIDI sends many messages a second) or an export (every progress step moves LIGHTACT
 * EXPORT's rev) moves it once, after the last change. The totals and the lanes' notes keep their last answer until then.
 */
function useStillRevs(): string {
  const [key, setKey] = useState(stillKey);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onRev = (a: { rev: number }, b: { rev: number }) => {
      if (a.rev === b.rev) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; setKey(stillKey()); }, COST_DEBOUNCE_MS);
    };
    const unsub = [useMoods.subscribe(onRev), useLightAct.subscribe(onRev)];
    setKey(stillKey());                                                                   // (a change before these subscriptions)
    return () => { for (const u of unsub) u(); if (timer) clearTimeout(timer); };
  }, []);
  return key;
}

export function KfPreviewBody({ trackIds, close, back }: { trackIds: readonly string[]; close: () => void; back?: () => void }) {
  useKfPreview((s) => s.rev);
  const progress = useKfPreviewProgress((s) => s.run);
  const kfRev = useKeyframes((s) => s.rev);
  // (the moods and LIGHTACT BRIDGE once they are still — not every fader message, not every progress step)
  const stillRevs = useStillRevs();
  const tempoRev = useTempo((s) => s.rev);
  const sectionRev = useSections((s) => s.rev);
  const routingRev = useRouting((s) => s.rev);
  const songs = useApp((s) => s.songs.length);
  const idsKey = [...new Set(trackIds)].join('\n');
  const ids = useMemo(() => (idsKey ? idsKey.split('\n') : []), [idsKey]);
  // it runs when it opens (and again when it is opened on other lanes)
  useEffect(() => { void previewLanes(ids); }, [ids]);
  const songId = E.songId;
  // the totals read every song's lanes, and the notes the song's check: counted again only when something they read moved
  const totals = useMemo(() => (songId ? { song: songNativeEstimate(songId), show: showNativeEstimate() } : null),
    [songId, kfRev, stillRevs, tempoRev, sectionRev, songs]);
  const notes = useMemo(() => (songId ? ids.map((id) => laneNotes(songId, id)) : []),
    [songId, ids, kfRev, stillRevs, tempoRev, sectionRev, routingRev, songs]);
  const lanes = useKfPreview.getState().lanes;
  const running = ids.some((id) => lanes[id]?.status === 'running');
  const at = placer(songId);
  const names = ids.map((id) => E.kfTracks.find((t) => t.id === id)?.name.trim() || 'lane');
  const cap = ids.length === 1 ? names[0] : ids.length <= 3 ? names.join(' · ') : `${ids.length} LANES`;
  const jump = (beat: number) => { kfFrameBeats(beat - 2, beat + 2); close(); };

  return (
    <>
      <div className="cap" title={names.join(' · ')}>{`PREVIEW EXPORT · ${cap}`.toUpperCase()}</div>
      {back && <Item icon="‹" name="back" onClick={back} />}
      {!songId && <div className="kfm-row"><div className="kfm-rnote">no song is open</div></div>}
      {songId && ids.map((id, i) => (
        <div key={id} className="kfm-row" data-kfpv-lane={id}>
          {ids.length > 1 && <div className="kfm-rcap">{names[i].toUpperCase()}</div>}
          <div className="kfpv-lines">
            {laneLines(lanes[id], at, notes[i] ?? []).map((l, j) => (
              <div key={j} className={`kfpv-line${l.tone ? ` ${l.tone}` : ''}`}>
                {l.text}
                {l.jump !== undefined && <Chip title="frame 2 beats either side of it in KEYFRAMES" onClick={() => jump(l.jump!)}>JUMP</Chip>}
              </div>
            ))}
          </div>
        </div>
      ))}
      <div className="kfm-sep" />
      {totals && (
        <>
          <div className={`kfpv-total${totals.show.total > EXPORT_NATIVE_KEY_LIMIT ? ' over' : ''}`}
            title="estimated from the keys, every bound value control of every song EXPORT ALL takes — CHOICE rows are not counted; EXPORT ALL's own check is the one that counts">
            {`this song ${formatCost(totals.song, false)} · the show ${formatCost(totals.show.total, false)} of the ${formatCost(EXPORT_NATIVE_KEY_LIMIT, true)} one EXPORT ALL takes`}
          </div>
          {totals.show.notCounted.length > 0 && (
            <div className="kfpv-total">{`not counted: ${totals.show.notCounted.join(', ')} — a song's beat length is known once it has been opened`}</div>
          )}
        </>
      )}
      <Row cap="PREVIEW">
        <Chip off={running || !songId} title="bake these lanes again, as EXPORT would" onClick={() => { void previewLanes(ids); }}>RUN AGAIN</Chip>
        <Chip off={!running} title="stop the bake — the lanes keep what they had" onClick={cancelPreview}>CANCEL</Chip>
        {running && (
          <span className="kfpv-busy"><span className="kfpv-spin" />{progress && progress.total > 0 ? `baking ${progress.done} / ${progress.total}` : 'baking…'}</span>
        )}
      </Row>
    </>
  );
}
