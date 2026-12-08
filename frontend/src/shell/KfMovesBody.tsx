/**
 * The KEYFRAMES dialog's REPEAT… / LOOP… / STUTTER ×N… / CHASE… body [0.25.0]: the options of one move, what it would
 * write (the summary, and the ghost over the lanes), and the button that writes it — ONE undo step, then the dialog
 * closes. The options start from the device's habits (prefs.kfMoves) and every change is one of them again (setKfPrefs);
 * REPEAT's family, members and department are this dialog's own.
 *
 * The plan is made from the live lanes: at once when the body opens, again 80 ms after an option, an edit, a section or
 * a cue changes, and SYNCHRONOUSLY at the button — what is written is what the lanes hold then, never what the ghost was
 * drawn from. A move that cannot be made says why, and its button is off.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { applyMove, beatsText, cutNote, defaultPicks, defaultRepeatChoice, heldNote, keptNote, unchangedWhy, moveContext, phraseOf, planCost, planMove, redrawnNote, repeatFamilies, tilesPhrase, type MoveContext, type MovePlanned, type MoveSource, type RepeatChoice } from '@/engine/kfMoves';
import { beatFraction, MOVE_KEY_WARN, type Refusal } from '@/engine/kfGen/moves';
import { defaultAlign } from '@/engine/kfGen/anchors';
import { formatCost } from '@/engine/kfGen/cost';
import { showKfGhost } from '@/engine/drawKf';
import { useKeyframes } from '@/engine/keyframes';
import { useSections } from '@/engine/sections';
import { allDepts, useCues } from '@/engine/cues';
import { findGroup } from '@/engine/parameterGroups';
import { useTransport } from '@/engine/clock';
import { useApp } from '@/store/app';
import { setKfPrefs, usePrefs, type KfMovesPrefs } from '@/persist/prefs';
import { Chip, Item, Row } from './kfMenuParts';
import './kfMoves.css';

export type MoveKind = 'loop' | 'repeat' | 'stutter' | 'chase';

/** How long an option change waits before the move is planned again (a burst of clicks or typing is one plan). */
const PLAN_DEBOUNCE_MS = 80;
const TITLE: Record<MoveKind, string> = { repeat: 'REPEAT', loop: 'LOOP', stutter: 'STUTTER', chase: 'CHASE' };
const MODES: { mode: KfMovesPrefs['loopMode']; label: string; title: string; help: string }[] = [
  { mode: 'cycle', label: 'CYCLE', title: 'every copy as it is', help: 'Every copy of the phrase plays exactly as the original.' },
  { mode: 'pingpong', label: 'PING-PONG', title: 'every other copy played backwards — the seams join', help: 'Every other copy plays backwards, so each copy starts where the one before it ended and the seams join.' },
  { mode: 'climb', label: 'CLIMB', title: 'each copy raised by the phrase\'s own rise — a stretch that reaches 0 or 1 is held there', help: 'Each copy starts where the one before it ended, raised by the phrase\'s own rise, so the run climbs or falls; a stretch that reaches 0 or 1 is held there.' },
];
const TILES: { tile: KfMovesPrefs['tile']; label: string }[] = [{ tile: 'auto', label: 'AUTO' }, { tile: 'exact', label: 'EXACT' }, { tile: 'beat', label: 'BEAT' }, { tile: 'bar', label: 'BAR' }];
const STEPS = [0.0625, 0.125, 0.25, 0.5, 1, 2];
const plural = (n: number, one: string) => `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`;
const r3 = (b: number) => Math.round(b * 1000) / 1000;

/** What the body shows: the source read, the move planned (or why not), and its cost on the lanes LightAct binds. */
interface Shown { ctx: MoveContext | Refusal; move: MovePlanned | Refusal | null; cost: ReturnType<typeof planCost> }

const setMoves = (patch: Partial<KfMovesPrefs>) => setKfPrefs({ kfMoves: patch });

export function KfMovesBody({ kind, source, close, back }: { kind: MoveKind; source: MoveSource; close: () => void; back?: () => void }) {
  const prefs = usePrefs((s) => s.kfMoves);
  const kfRev = useKeyframes((s) => s.rev);
  const secRev = useSections((s) => s.rev);
  const cueRev = useCues((s) => s.rev);
  const snap = useApp((s) => s.kfSnap);
  const srcKey = source.kind === 'parameter' ? `parameter:${source.groupId}` : source.kind === 'loopio' ? `loopio:${source.trackId}` : source.kind;
  // 'Loop I → O…' [0.49.1] plans again when I or O moves under the open body
  const loopKey = useTransport((s) => (source.kind === 'loopio' ? `${s.loopA}|${s.loopB}` : ''));
  // REPEAT's choices (not habits): made from the source the first time it is read, then the user's
  const choice = useRef<RepeatChoice | null>(null);
  const [choiceRev, setChoiceRev] = useState(0);
  const [shown, setShown] = useState<Shown | null>(null);
  const live = useRef({ kind, source });
  live.current = { kind, source };

  const replan = useCallback(() => {
    const { kind: k, source: s } = live.current;
    const ctx = moveContext(s);
    if ('refused' in ctx) { setShown({ ctx, move: null, cost: null }); return; }
    if (k === 'repeat' && !choice.current) choice.current = defaultRepeatChoice(ctx);
    const move = planMove(k, ctx, usePrefs.getState().kfMoves, choice.current);
    setShown({ ctx, move, cost: 'refused' in move ? null : planCost(move.plan) });
  }, []);

  // the first plan at once (before the dialog is painted), every later one debounced
  useLayoutEffect(() => { replan(); }, [replan]);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const t = setTimeout(replan, PLAN_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [replan, kind, srcKey, prefs, choiceRev, kfRev, secRev, cueRev, snap, loopKey]);

  // the ghost of what the button would write, on the hover layer — taken away when the body goes. Each lane is drawn
  // inside its OWN written stretches (a CHASE target inside its own delayed phrase), never inside another lane's, where
  // the move changes nothing on it; the shared list names every stretch once
  useEffect(() => {
    const m = shown?.move;
    showKfGhost(m && !('refused' in m) && m.plan.writes.length ? { edits: m.plan.writes.map((w) => ({ trId: w.id, keys: w.keys, spans: w.spans ?? m.plan.spans })), spans: m.plan.spans, label: m.ghost } : null);
  }, [shown]);
  useEffect(() => () => showKfGhost(null), []);

  const setChoice = (c: RepeatChoice) => { choice.current = c; setChoiceRev((r) => r + 1); };
  const apply = () => {
    // planned again from the lanes as they are NOW, and written
    const r = applyMove(kind, source, usePrefs.getState().kfMoves, choice.current);
    if ('refused' in r) { replan(); return; }
    close();
  };

  const ctx = shown && !('refused' in shown.ctx) ? shown.ctx : null;
  const move = shown?.move && !('refused' in shown.move) ? shown.move : null;
  const refused = !shown ? null : 'refused' in shown.ctx ? shown.ctx.refused : shown.move && 'refused' in shown.move ? shown.move.refused : null;
  const lanes = ctx ? ctx.lanes.length : 0;
  const cap = `${TITLE[kind]} · ${ctx ? ctx.label : '—'}${ctx ? ` · ${plural(lanes, 'lane')}` : ''}`.toUpperCase();

  return (
    <div className="kfmv">
      <div className="cap" title={ctx ? ctx.lanes.map((l) => l.name).join(', ') : undefined}>{cap}</div>
      {back && <Item icon="‹" name="back" onClick={back} />}
      {ctx && kind === 'repeat' && choice.current && <RepeatRows ctx={ctx} prefs={prefs} choice={choice.current} setChoice={setChoice} />}
      {ctx && kind === 'loop' && <LoopRows ctx={ctx} prefs={prefs} />}
      {ctx && kind === 'stutter' && <StutterRows prefs={prefs} />}
      {ctx && kind === 'chase' && <ChaseRows prefs={prefs} source={source} />}
      <div className="kfm-sep" />
      {move && ctx && <Summary move={move} cost={shown!.cost} ctx={ctx} />}
      {refused && <div className="kfm-rnote kfmv-note kfmv-refused">{refused}</div>}
      <div className="kfm-row kfmv-go">
        <div className="kfm-chips">
          <Chip on={!refused && !!move} off={!!refused || !move} title={refused ?? `write it — one undo step${ctx && !ctx.selectResult ? ' (the range stays)' : ' (the keys written are selected)'}`} onClick={apply}>{TITLE[kind]}</Chip>
        </div>
      </div>
    </div>
  );
}

/** The summary: what, where, how many — the native keys LightAct would get on a bound lane, a lane's key count past 10,000, what was skipped or left. */
function Summary({ move, cost, ctx }: { move: MovePlanned; cost: ReturnType<typeof planCost>; ctx: MoveContext }) {
  const p = move.plan;
  let densest = 0, densestName = '';
  for (const w of p.writes) if (w.keys.length > densest) { densest = w.keys.length; densestName = ctx.lanes.find((l) => l.id === w.id)?.name ?? w.id; }
  const tail: string[] = [];
  // (the edges and the copies re-drawn, and the worst miss, as the LOG says them)
  const redrawn = redrawnNote(p);
  if (redrawn) tail.push(redrawn);
  // (the eases kept whole — an edge moved onto one, a stretch one holds — and the copies cut inside one, as the LOG says them)
  // (with no lane changing, why — as the LOG's 'nothing changed' line says it)
  if (!p.writes.length) tail.push(unchangedWhy(p, ctx));
  else {
    const kept = keptNote(p), cut = cutNote(p), held = heldNote(p, ctx);
    if (kept) tail.push(kept);
    if (cut) tail.push(cut);
    if (held) tail.push(held);
  }
  // (beats said as the LOG says them: '8 beats', '0.5 beat')
  if (p.left) tail.push(`the last ${beatsText(p.left.to - p.left.from)} left as it was`);
  if (p.skipped.length) tail.push(`skipped: ${p.skipped.map((s) => s.why).join('; ')}`);
  const lane = p.writes.length ? plural(p.writes.length, 'lane') : 'no lane changes';
  return (
    <div className="kfm-rnote kfmv-sum">
      {`${move.what} · ${lane} · ${plural(p.keysWritten, 'key')}`}
      {cost && (
        <span className={cost.level === 'over' ? 'kfmv-over' : cost.level === 'near' ? 'kfmv-near' : undefined}
          title="native keys LightAct would get for the densest lane a LightAct preset binds — ≈ is an estimate from the keys; PREVIEW EXPORT gives the exact count">
          {` · ${formatCost(cost.native, false)} native keys (densest ${cost.lane})${cost.level === 'over' ? ' — over the 400,000 a LightAct lane takes' : cost.level === 'near' ? ' — near the 400,000 a LightAct lane takes' : ''}`}
        </span>
      )}
      {densest > MOVE_KEY_WARN && <span className="kfmv-near" title="heavy to edit and to export — fewer copies, a shorter phrase or FILTER helps">{` · ${densest.toLocaleString('en-US')} keys on ${densestName} — a lot`}</span>}
      {tail.length ? ` · ${tail.join(' · ')}` : ''}
    </div>
  );
}

/** TILE (a key selection's phrase): its length as the period — AUTO is BAR from 2 beats, BEAT from ¼, else EXACT. */
function TileRow({ ctx, prefs }: { ctx: MoveContext; prefs: KfMovesPrefs }) {
  const len = r3(phraseOf(ctx, prefs.tile).to - ctx.span.from);
  return (
    <Row cap={`TILE · ${len} BEAT${len > 1 ? 'S' : ''}`}>
      {TILES.map((t) => <Chip key={t.tile} on={prefs.tile === t.tile} title={t.tile === 'auto' ? 'BAR for a phrase of 2 beats or more, BEAT from ¼, else EXACT' : t.tile === 'exact' ? 'the phrase\'s own length' : `its length less a cut, rounded up to whole ${t.tile === 'bar' ? 'bars' : 'beats'}`} onClick={() => setMoves({ tile: t.tile })}>{t.label}</Chip>)}
    </Row>
  );
}

function ModeRow({ prefs }: { prefs: KfMovesPrefs }) {
  return <Row cap="MODE">{MODES.map((m) => <Chip key={m.mode} on={prefs.loopMode === m.mode} title={m.title} help={`LOOP mode ${m.label}: ${m.help}`} onClick={() => setMoves({ loopMode: m.mode })}>{m.label}</Chip>)}</Row>;
}

function RepeatRows({ ctx, prefs, choice, setChoice }: { ctx: MoveContext; prefs: KfMovesPrefs; choice: RepeatChoice; setChoice: (c: RepeatChoice) => void }) {
  const fams = repeatFamilies(ctx);
  const members = fams.find((f) => f.family === choice.family)?.members ?? [];
  const src = phraseOf(ctx, prefs.tile);
  const auto = defaultAlign(src, ctx.home) === 'end' ? 'END' : 'SAME PLACE';
  const toggle = (i: number) => { const picked = new Set(choice.picked); if (picked.has(i)) picked.delete(i); else picked.add(i); setChoice({ ...choice, picked }); };
  return (
    <>
      <Row cap="ON">
        <Chip on={choice.on === 'family'} off={!fams.length} title="the phrase in every section of a family" onClick={() => setChoice({ ...choice, on: 'family' })}>{`EVERY ${choice.family || 'SECTION'}`}</Chip>
        <Chip on={choice.on === 'cue'} off={!ctx.cues.length} title={ctx.cues.length ? 'the phrase once on every cue, on its beat (the insert grid with SNAP, as F puts a key)' : 'the song has no cues'} onClick={() => setChoice({ ...choice, on: 'cue' })}>EVERY CUE</Chip>
      </Row>
      {choice.on === 'family' ? (
        <>
          <Row cap="FAMILY">
            <span className="kfm-num">
              <select value={choice.family} title="a section's name less its number: CHORUS 2 is a CHORUS, CHORUS 2 B a CHORUS B" onChange={(e) => setChoice({ ...choice, family: e.target.value, picked: defaultPicks(ctx, e.target.value) })}>
                {fams.map((f) => <option key={f.family} value={f.family}>{`${f.family} (${f.members.length})`}</option>)}
              </select>
            </span>
          </Row>
          <Row cap="IN">
            {members.map((m) => <Chip key={m.index} on={choice.picked.has(m.index)} title={m.bHalves.length ? `${m.name} with its B half — to its end` : m.name} onClick={() => toggle(m.index)}>{m.name + (m.bHalves.length ? ' (+B)' : '')}</Chip>)}
          </Row>
          <Row cap="ALIGN">
            <Chip on={prefs.align === 'auto'} title={`END for a build into the next section, else SAME PLACE — here ${auto}`} onClick={() => setMoves({ align: 'auto' })}>{`AUTO · ${auto}`}</Chip>
            <Chip on={prefs.align === 'same'} title="as far into each section as the phrase is into its own" onClick={() => setMoves({ align: 'same' })}>SAME PLACE</Chip>
            <Chip on={prefs.align === 'end'} title="ending on each section's end — a longer phrase read from its tail, never written into the section before" onClick={() => setMoves({ align: 'end' })}>END</Chip>
          </Row>
          <Row cap="FIT">
            <Chip on={prefs.fit === 'once'} title="one copy, cut at the section's end" onClick={() => setMoves({ fit: 'once' })}>ONCE</Chip>
            <Chip on={prefs.fit === 'loop'} title="copies to the section's end (a remainder under min(1 beat, a quarter of the phrase) left as it was)" onClick={() => setMoves({ fit: 'loop' })}>LOOP</Chip>
          </Row>
          {prefs.fit === 'loop' && <ModeRow prefs={prefs} />}
        </>
      ) : (
        <Row cap="DEPARTMENT">
          <span className="kfm-num">
            <select value={choice.dept} onChange={(e) => setChoice({ ...choice, dept: e.target.value })}>
              <option value="all">{`ALL (${ctx.cues.length})`}</option>
              {allDepts().map(([v, name]) => <option key={v} value={v}>{`${name} (${ctx.cues.filter((c) => c.dept === v).length})`}</option>)}
            </select>
          </span>
        </Row>
      )}
      {tilesPhrase(ctx) && <TileRow ctx={ctx} prefs={prefs} />}
    </>
  );
}

/** A number typed into a chip row: kept as typed while it is not valid, the habit written as soon as it is. */
function NumField({ value, valid, commit, title, width = 44 }: { value: number; valid: (n: number) => boolean; commit: (n: number) => void; title: string; width?: number }) {
  const [text, setText] = useState(String(value));
  useEffect(() => { setText((t) => (Number(t) === value ? t : String(value))); }, [value]);
  const n = Number(text);
  return (
    <span className="kfm-num" title={title}>
      <input value={text} style={{ width, borderColor: text && !valid(n) ? '#f36f7c' : undefined }}
        onChange={(e) => { setText(e.target.value); const x = Number(e.target.value); if (e.target.value.trim() && valid(x)) commit(x); }} />
    </span>
  );
}

function LoopRows({ ctx, prefs }: { ctx: MoveContext; prefs: KfMovesPrefs }) {
  const home = ctx.home;
  return (
    <>
      <ModeRow prefs={prefs} />
      <Row cap="UNTIL">
        <Chip on={prefs.loopUntil === 'section'} title={home ? `to the end of ${home.name}${home.bHalves.length ? ' and its B half' : ''}` : 'the phrase starts in no section'} onClick={() => setMoves({ loopUntil: 'section' })}>{`END OF ${home ? home.name : 'SECTION'}`}</Chip>
        <Chip on={prefs.loopUntil === 'song'} title="to the song's end" onClick={() => setMoves({ loopUntil: 'song' })}>SONG END</Chip>
        <Chip on={prefs.loopUntil === 'times'} title="this many copies after the phrase (1–64)" onClick={() => setMoves({ loopUntil: 'times' })}>N TIMES</Chip>
        {prefs.loopUntil === 'times' && <NumField value={prefs.loopTimes} valid={(n) => Number.isInteger(n) && n >= 1 && n <= 64} commit={(n) => setMoves({ loopTimes: n })} title="copies after the phrase, 1–64" width={32} />}
      </Row>
      <Row cap="LAST">
        <Chip on={!prefs.loopWhole} title="the last copy cut where the loop ends — a remainder under min(1 beat, a quarter of the phrase) left as it was" onClick={() => setMoves({ loopWhole: false })}>LAST CROP</Chip>
        <Chip on={prefs.loopWhole} title="only copies that fit whole" onClick={() => setMoves({ loopWhole: true })}>WHOLE COPIES</Chip>
      </Row>
      {tilesPhrase(ctx) && <TileRow ctx={ctx} prefs={prefs} />}
    </>
  );
}

function StutterRows({ prefs }: { prefs: KfMovesPrefs }) {
  return (
    <>
      <Row cap="SLICE">
        {([0.25, 0.125, 0.0625] as const).map((s) => <Chip key={s} on={prefs.stutterSlice === s} title={`the phrase's last ${beatFraction(s)} beat`} onClick={() => setMoves({ stutterSlice: s })}>{beatFraction(s)}</Chip>)}
      </Row>
      <Row cap="TIMES">
        {([2, 3, 4, 8] as const).map((n) => <Chip key={n} on={prefs.stutterTimes === n} title={`played ${n} times, ending on the phrase's end`} onClick={() => setMoves({ stutterTimes: n })}>{`×${n}`}</Chip>)}
      </Row>
    </>
  );
}

function ChaseRows({ prefs, source }: { prefs: KfMovesPrefs; source: MoveSource }) {
  const linked = source.kind === 'parameter' && !!findGroup(source.groupId)?.linkKeyEdits;
  return (
    <>
      <Row cap="STEP · BEATS">
        {STEPS.map((s) => <Chip key={s} on={prefs.chaseStep === s} title={`each lane ${beatsText(s, true)} after the one before`} onClick={() => setMoves({ chaseStep: s })}>{beatFraction(s)}</Chip>)}
        {/* the step as typed, never rounded: chasePlan rounds each DELAY once (r3(rank · step)), so a typed 0.0625 is the
            1/16 chip's step (its delays 0.063, 0.125, 0.188 …, not 0.063, 0.126, 0.189 …) and a typed 0.1667 puts rank 6 on 1 */}
        <NumField value={prefs.chaseStep} valid={(n) => Number.isFinite(n) && n >= 0.001 && n <= 16} commit={(n) => setMoves({ chaseStep: n })} title="a step of your own, 0.001–16 beats" />
      </Row>
      <Row cap="ORDER">
        <Chip on={prefs.chaseOrder === 'forward'} title="the lanes in their order, one step each" onClick={() => setMoves({ chaseOrder: 'forward' })}>FORWARD</Chip>
        <Chip on={prefs.chaseOrder === 'reverse'} title="the last lane first" onClick={() => setMoves({ chaseOrder: 'reverse' })}>REVERSE</Chip>
        <Chip on={prefs.chaseOrder === 'centre'} title="from the middle out — lanes as far from it share a delay" onClick={() => setMoves({ chaseOrder: 'centre' })}>CENTRE OUT</Chip>
      </Row>
      <div className="kfm-rnote kfmv-note">a delay in beats follows the tempo — a tempo change moves it in seconds</div>
      {linked && <div className="kfm-rnote kfmv-note">the components will no longer share key beats — a LINK drag afterwards pairs only keys that still do</div>}
    </>
  );
}
