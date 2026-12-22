/**
 * KEYFRAMES' moves and SIGNAL NOTES → lanes over MCP [0.59.5]: what the KEYFRAMES range tools (REPEAT ON EVERY <SECTION>,
 * LOOP — Loop I → O among them —, STUTTER, CHASE, FREEZE), NOTES → KEYFRAMES and MIDI → NOTES do from the panel, a
 * model does through the same code (kfMoves.ts, midiNotes.ts): the same plan, ONE undo step, the same LOG line.
 *
 * A move acts on lanes the model NAMES over a span it names — beats, a section, the loop's I → O or the KEYFRAMES range
 * the operator drew — so the editor's own range and selection are never changed by a model.
 */
import type { McpTool } from './mcp';
import { E, type KfTrack } from './state';
import { notchNorm } from './notchBridge';

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
const str = (description: string) => ({ type: 'string', description });
const num = (description: string) => ({ type: 'number', description });
const bool = (description: string) => ({ type: 'boolean', description });

function only(a: Record<string, unknown>, keys: string[]): void {
  for (const k of Object.keys(a)) if (!keys.includes(k)) throw new Error(`unknown argument: ${k}`);
}

/** A KEYFRAMES lane of the active song by id or name (letters and digits). */
export function findLane(want: string): KfTrack {
  const exact = E.kfTracks.find((t) => t.id === want || t.name === want || t.name.trim() === want.trim());
  if (exact) return exact;
  const loose = E.kfTracks.filter((t) => notchNorm(t.name) === notchNorm(want));
  if (loose.length === 1) return loose[0];
  throw new Error(`no lane "${want}" in the active song${loose.length > 1 ? ' (several match — pass its id)' : ''}`);
}

/** The span a tool is given, one way: from / to beats, a section, the loop's I → O, or the KEYFRAMES range the operator drew. */
export async function namedSpan(a: Record<string, unknown>): Promise<{ from: number; to: number; label: string }> {
  const said = [a.from !== undefined || a.to !== undefined, a.section !== undefined, a.span !== undefined].filter(Boolean).length;
  if (said > 1) throw new Error('give the span one way: from / to, section, or span');
  if (a.span === 'loop') {
    const io = (await import('./kfMoves')).loopIoSpan();
    if (!io) throw new Error('set the loop first — its I and O (transport loop { a, b })');
    return { from: io.from, to: io.to, label: 'the loop I → O' };
  }
  if (a.span === 'keyframes') {
    const { activeKfRange } = await import('./drawKf');
    const r = activeKfRange();
    if (!r) throw new Error('no range is drawn in KEYFRAMES');
    return { from: r.from, to: r.to, label: 'the KEYFRAMES range' };
  }
  if (a.section !== undefined) {
    const { sectionSpans } = await import('./kfGen/anchors');
    const { useApp } = await import('@/store/app');
    const spans = sectionSpans(E.A!, useApp.getState().kfSnap);
    const s = typeof a.section === 'number' ? spans.find((x) => x.index === a.section) : spans.find((x) => x.name.trim().toLowerCase() === String(a.section).trim().toLowerCase()) ?? spans.find((x) => notchNorm(x.name) === notchNorm(String(a.section)));
    if (!s || s.empty) throw new Error(`no section ${JSON.stringify(a.section)} — the song has ${spans.filter((x) => !x.empty).map((x) => `${x.index} ${x.name}`).join(', ')}`);
    return { from: s.from, to: s.to, label: `${s.name} (section ${s.index})` };
  }
  if (typeof a.from !== 'number' || typeof a.to !== 'number') throw new Error('give the span: from and to (beats), section, or span "loop" / "keyframes"');
  return { from: a.from, to: a.to, label: `beats ${a.from}–${a.to}` };
}

/** A parameter of the active song by id or label (letters and digits). */
export async function namedParameter(name: string): Promise<import('./state').ParameterGroup> {
  const { findGroup } = await import('./parameterGroups');
  const want = name.trim();
  const g = findGroup(want) ?? E.paramGroups.find((x) => x.label === want) ?? E.paramGroups.find((x) => notchNorm(x.label) === notchNorm(want));
  if (!g) throw new Error(`no parameter "${want}" in the active song`);
  return g;
}

const MOVES = ['repeat', 'loop', 'stutter', 'chase', 'freeze'] as const;
type Move = (typeof MOVES)[number];

const MOVE_OPTIONS = obj({
  align: { type: 'string', enum: ['auto', 'same', 'end'], description: 'REPEAT ALIGN: auto = END for a build into the next section, else SAME PLACE' },
  fit: { type: 'string', enum: ['once', 'loop'], description: 'REPEAT FIT: one copy cut at the member\'s end, or tiled to it' },
  loopMode: { type: 'string', enum: ['cycle', 'pingpong', 'climb'], description: 'LOOP / REPEAT LOOP MODE' },
  loopUntil: { type: 'string', enum: ['section', 'song', 'times'], description: 'LOOP UNTIL: end of the section the span starts in, the song\'s end, or loopTimes copies' },
  loopTimes: num('LOOP N TIMES, 1–64'),
  loopWhole: bool('LOOP: whole copies only (true) or the last one cropped (false)'),
  stutterSlice: { type: 'number', enum: [0.25, 0.125, 0.0625], description: 'STUTTER SLICE in beats: 1/4, 1/8, 1/16' },
  stutterTimes: { type: 'number', enum: [2, 3, 4, 8], description: 'STUTTER TIMES' },
  chaseStep: num('CHASE STEP in beats, 0.001–16: how far each lane after the first is delayed'),
  chaseOrder: { type: 'string', enum: ['forward', 'reverse', 'centre'], description: 'CHASE ORDER' },
});

export const KF_MOVE_TOOLS: McpTool[] = [
  {
    name: 'keyframe_move',
    description: 'KEYFRAMES\' range tools on lanes of the active song, as the panel\'s RANGE menu does them: repeat (REPEAT ON EVERY <SECTION>: the span\'s keys copied onto the other sections of a family — or onto cues), loop (LOOP the span until the section\'s end, the song\'s end or N times; Loop I → O is span "loop"), stutter (the span\'s last slice repeated), chase (each lane after the first plays the first\'s keys a step later — name two lanes or more, or a parameter\'s components), freeze (the span held on each lane\'s value at its start). lanes: lane ids or names (a LINKed parameter comes whole; for chase the first is the source). The span: from / to (beats), or section (a section\'s zero-based index or name: the first of that name), or span "loop" (the loop\'s I → O) / "keyframes" (the range drawn in KEYFRAMES). options: the panel\'s choices (default the ones the panel has now; never changed by this call). repeat: { on: family | cue, family?, members?: section indexes (default every one of the family but the span\'s own), dept?: a cue type for on: cue }. preview: plan and say what it would write — lanes, keys, the export cost — without writing. Otherwise ONE undo step, the LOG line the panel writes; a lane in a LOCKED group is refused.',
    inputSchema: obj({
      move: { type: 'string', enum: [...MOVES] },
      lanes: { type: 'array', items: { type: 'string' }, description: 'lane ids or names; for chase the first is the source' },
      parameter: str('chase across a parameter\'s components instead of lanes: its label or id'),
      from: num('span start, beats'), to: num('span end, beats'),
      section: { anyOf: [{ type: 'number' }, { type: 'string' }], description: 'a section: zero-based index, or a name (its first)' },
      span: { type: 'string', enum: ['loop', 'keyframes'], description: 'the loop\'s I → O, or the range drawn in KEYFRAMES' },
      options: MOVE_OPTIONS,
      repeat: obj({ on: { type: 'string', enum: ['family', 'cue'] }, family: str('a section family, as its sections are named'), members: { type: 'array', items: { type: 'number' }, description: 'section indexes of the family to copy onto' }, dept: str('on: cue — a cue type, or "all"') }),
      preview: bool('plan only: nothing is written'),
    }, ['move']),
    run: async (a) => {
      only(a, ['move', 'lanes', 'parameter', 'from', 'to', 'section', 'span', 'options', 'repeat', 'preview']);
      const move = String(a.move) as Move;
      if (!MOVES.includes(move)) throw new Error(`move is ${MOVES.join(', ')}`);
      if (!E.A || !E.songId) throw new Error('open a song first');
      const mv = await import('./kfMoves');
      const { usePrefs, patchKfMoves } = await import('@/persist/prefs');
      const opts = a.options && typeof a.options === 'object' ? a.options as Record<string, unknown> : {};
      const { prefs, bad } = patchKfMoves(usePrefs.getState().kfMoves, opts);
      if (bad.length) throw new Error(`not a move option, or out of range: ${bad.join(', ')} — see the tool's options`);
      let src: import('./kfMoves').MoveSource;
      if (typeof a.parameter === 'string' && a.parameter.trim()) {
        if (move !== 'chase') throw new Error('parameter is for chase: across its components');
        const g = await namedParameter(a.parameter);
        const sp = a.from !== undefined || a.section !== undefined || a.span !== undefined ? await namedSpan(a) : null;
        // with a span its components are named lanes; without one, CHASE takes the KEYFRAMES range or component 1's keys, as the panel does
        src = sp ? { kind: 'lanes', trackIds: g.components.map((c) => c.scalarTrackId), from: sp.from, to: sp.to } : { kind: 'parameter', groupId: g.id };
      } else {
        const names = Array.isArray(a.lanes) ? a.lanes.map(String) : [];
        if (!names.length) throw new Error('name the lanes: lanes [ids or names]');
        const ids = names.map((n) => findLane(n).id);
        const sp = await namedSpan(a);
        src = { kind: 'lanes', trackIds: ids, from: sp.from, to: sp.to };
      }
      // REPEAT's choice: the family (or the cues) to copy onto, and which members
      let choice: import('./kfMoves').RepeatChoice | null = null;
      const ctx = mv.moveContext(src);
      if ('refused' in ctx) throw new Error(ctx.refused);
      if (move === 'repeat') {
        const r = a.repeat && typeof a.repeat === 'object' ? a.repeat as Record<string, unknown> : {};
        const base = mv.defaultRepeatChoice(ctx);
        const on = r.on === 'cue' ? 'cue' : 'family';
        const fams = mv.repeatFamilies(ctx);
        const family = typeof r.family === 'string' && r.family.trim() ? (fams.find((f) => f.family.toLowerCase() === String(r.family).trim().toLowerCase())?.family ?? '') : base.family;
        if (on === 'family' && !family) throw new Error(`no section family "${String(r.family ?? '')}" — the song has ${fams.map((f) => f.family).join(', ') || 'no named sections'}`);
        const members = Array.isArray(r.members) ? new Set(r.members.map(Number)) : on === 'family' ? mv.defaultPicks(ctx, family) : base.picked;
        const known = new Set(fams.find((f) => f.family === family)?.members.map((m) => m.index) ?? []);
        const stray = on === 'family' ? [...members].filter((i) => !known.has(i)) : [];
        if (stray.length) throw new Error(`section ${stray.join(', ')} is not a ${family} — its sections are ${[...known].join(', ')}`);
        choice = { on, family, picked: members, dept: typeof r.dept === 'string' && r.dept.trim() ? r.dept.trim() : 'all' };
      } else if (a.repeat !== undefined) throw new Error('repeat is for move: repeat');
      const families = move === 'repeat' ? mv.repeatFamilies(ctx).map((f) => ({ family: f.family, members: f.members.map((m) => ({ index: m.index, from: m.from, to: m.to })) })) : undefined;
      const laneName = (id: string) => E.kfTracks.find((t) => t.id === id)?.name ?? id;
      if (a.preview === true) {
        let planned: { plan: import('./kfGen/moves').MovePlan; what: string; log: string };
        if (move === 'freeze') {
          const { freezePlan } = await import('./kfGen/moves');
          const plan = freezePlan(ctx.lanes, ctx.span, ctx.songEnd);
          if ('refused' in plan) throw new Error(plan.refused);
          planned = { plan, what: 'FREEZE', log: `frozen · ${ctx.label}` };
        } else {
          const r = mv.planMove(move, ctx, prefs, choice);
          if ('refused' in r) throw new Error(r.refused);
          planned = r;
        }
        const cost = mv.planCost(planned.plan);
        return {
          preview: true, move, what: planned.what, span: ctx.span, label: ctx.label, wouldLog: planned.log,
          lanes: planned.plan.writes.map((w) => ({ lane: laneName(w.id), keysBefore: w.base.length, keysAfter: w.keys.length, written: w.written.length })),
          skipped: planned.plan.skipped.map((s) => `${s.name}: ${s.why}`),
          ...(cost ? { exportCost: { lane: cost.lane, nativeKeys: cost.native, level: cost.level } } : {}),
          ...(families ? { families } : {}), options: prefs,
        };
      }
      const before = new Map(E.kfTracks.map((t) => [t.id, t.keys]));
      let changed: number;
      if (move === 'freeze') changed = mv.freezeNow(src);
      else {
        const r = mv.applyMove(move, src, prefs, choice);
        if ('refused' in r) throw new Error(r.refused);
        changed = r.changed;
      }
      const lanes = E.kfTracks.filter((t) => before.has(t.id) && before.get(t.id) !== t.keys).map((t) => ({ lane: t.name, keys: t.keys.length }));
      return { move, span: ctx.span, label: ctx.label, changed, lanes, ...(changed ? {} : { note: 'nothing changed — the LOG says why' }), ...(families ? { families } : {}) };
    },
  },
  {
    name: 'notes_to_lanes',
    description: 'SIGNAL NOTES → KEYFRAMES on the active song, as the notes lane menu\'s Send to KEYFRAMES does: each notes lane named becomes a KEYFRAMES lane whose keys play exactly what it sends — 0 between notes, each note\'s curve times its velocity while it lasts, a cut at each edge. A lane sent before (it remembers its notes lane) has its keys replaced; otherwise a new lane named like the notes lane is made. ONE undo step. lanes: notes lane names or zero-based indexes (get_notes); all: every notes lane that has notes.',
    inputSchema: obj({ lanes: { type: 'array', items: { anyOf: [{ type: 'string' }, { type: 'number' }] }, description: 'SIGNAL NOTES lane names or indexes' }, all: bool('every notes lane with notes') }),
    run: async (a) => {
      only(a, ['lanes', 'all']);
      if (!E.A || !E.songId) throw new Error('open a song first');
      const want: number[] = [];
      if (a.all === true) E.lanes.forEach((_l, i) => { if (E.notes.some((n) => n.lane === i)) want.push(i); });
      for (const raw of Array.isArray(a.lanes) ? a.lanes : []) {
        const i = typeof raw === 'number' ? raw : E.lanes.findIndex((l) => l.name === raw || l.name.trim().toLowerCase() === String(raw).trim().toLowerCase());
        if (!E.lanes[i]) throw new Error(`no SIGNAL NOTES lane ${JSON.stringify(raw)} — the song has ${E.lanes.map((l, j) => `${j} ${l.name}`).join(', ')}`);
        want.push(i);
      }
      if (!want.length) throw new Error('name the notes lanes (lanes), or all: true');
      const empty = [...new Set(want)].filter((i) => !E.notes.some((n) => n.lane === i)).map((i) => E.lanes[i].name);
      const { notesLanesToKeyframes } = await import('./midiNotes');
      const r = notesLanesToKeyframes(want);
      if (!r) throw new Error('nothing sent — the LOG says why (no notes on those lanes, or a lane it would replace is LOCKED)');
      return { made: r.made, replaced: r.replaced, lanes: r.lanes.map((t) => ({ id: t.id, name: t.name, from: t.fromNotes, keys: t.keys.length })), ...(empty.length ? { noNotes: empty } : {}) };
    },
  },
  {
    name: 'midi_to_notes',
    description: 'MIDI → NOTES on the active song, as the MIDI panel\'s button does: the analysis\'s bass notes and its KICK / SNARE / HAT hits — the song\'s MIDI, on the beats and with the lengths Extract MIDI writes — become SIGNAL NOTES on MIDI· lanes, each a linear ramp to its velocity. A run again replaces the notes it made; notes placed by hand stay. ONE undo step. notes_to_lanes then makes KEYFRAMES lanes from them.',
    inputSchema: obj({}),
    run: async (a) => {
      only(a, []);
      if (!E.A || !E.songId) throw new Error('open a song first');
      const { songMidiToNotes } = await import('./midiNotes');
      const r = songMidiToNotes();
      if (!r) throw new Error('no notes made — the LOG says why (no analysis, or no bass notes or drum hits)');
      return { made: r.made, perLane: r.perLane, lanesAdded: r.lanesAdded, skipped: r.skipped, lanes: E.lanes.map((l, i) => ({ index: i, name: l.name })).filter((l) => l.name.startsWith('MIDI·')) };
    },
  },
];
