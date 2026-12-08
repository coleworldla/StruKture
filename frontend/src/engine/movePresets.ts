/** Factory phrases are portable moves, never seeded into project or device storage. */
import type { KfPoint } from './state';
import type { SavedMove } from './reuseTypes';
import { ANIMATION_CURVES, BEATS_PER_SECOND, BOUNCE_LANDINGS, BOUNCE_VERTICES, fitRateCurve, RATE_CURVE_TOL, RATE_FUNCTIONS, type AnimationLane, type AnimationName, type RateCurveOptions, type RateName } from './rateCurves';

/**
 * Where a preset's curve comes from [0.58.0]: a manimgx rate function or animation (rateCurves.ts), by its own name there,
 * and how closely the lane plays it — `within` is the largest |lane − curve| on the lane's 0…1 (0: exactly), pinned by
 * movePresets.test against the formula; `range` is the curve's own values the lane's 0 and 1 stand for.
 */
export interface MovePresetSource { library: 'manimgx'; kind: 'rate function' | 'animation'; name: string; within: number; range?: readonly [number, number] }
export interface MovePreset { move: SavedMove; category: string; description: string; source?: MovePresetSource }
export const MOVE_PRESET_CATEGORIES: readonly string[] = Object.freeze(['Fades', 'Envelopes', 'Pulses', 'Rhythms', 'Builds', 'Drops', 'Motion', 'Multi-lane looks', 'Eases', 'Timing curves', 'Animations']);

const catalog: MovePreset[] = [];
const beat = (n: number) => Math.round(n * 1000) / 1000;
const freeze = <T>(value: T): T => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
};
type Role = [name: string, keys: KfPoint[]];
function add(category: string, slug: string, name: string, description: string, length: number, lanes: Role[]): void {
  const id = `builtin:move:${slug}`;
  catalog.push({ category, description, move: { id, version: 1, name, createdAt: 0, updatedAt: 0,
    clip: { v: 1, source: 'range', frame: { from: 0, to: length, sectionOffset: 0 }, groups: [], lanes: lanes.map(([role, keys], i) => ({
      id: `${id}:${i}`, name: role, unit: `lane:${id}:${i}`, extent: { from: 0, to: length },
      clip: { from: 0, to: length, edgeError: 0, keys: keys.map(k => [beat(k[0]), k[1], k[2] ?? 'linear']) },
    })) } } });
}
const one = (category: string, slug: string, name: string, description: string, length: number, keys: KfPoint[]) => add(category, slug, name, description, length, [['Value', keys]]);
const evenly = (length: number, count: number, offset = 0) => Array.from({ length: count }, (_, i) => beat(offset + i * length / count)).filter(t => t < length);
/** A held floor makes attacks instantaneous; the peak's mode owns the release. */
function hits(length: number, starts: readonly number[], width: number, levels: readonly number[] = [1], release = 'stepped', floor = 0): KfPoint[] {
  const keys = new Map<number, KfPoint>([[0, [0, floor, 'stepped']], [length, [length, floor, 'stepped']]]);
  starts.forEach((t, i) => {
    const at = beat(t), end = beat(Math.min(length, t + width, starts[i + 1] ?? length));
    keys.set(at, [at, levels[i % levels.length], release]);
    if (end > at) keys.set(end, [end, floor, 'stepped']);
  });
  return [...keys.values()].sort((a, b) => a[0] - b[0]);
}
function steps(length: number, values: readonly number[]): KfPoint[] {
  return [...values.map((v, i): KfPoint => [beat(i * length / values.length), v, 'stepped']), [length, values[values.length - 1], 'stepped']];
}
function wave(length: number, cycles: number, low = .15, high = .85, phase = 0): KfPoint[] {
  const count = Math.ceil(cycles * 32);
  return Array.from({ length: count + 1 }, (_, i): KfPoint => [beat(length * i / count), low + (high - low) * (.5 + .5 * Math.sin(2 * Math.PI * (cycles * i / count + phase))), 'linear']);
}
const mirror = (keys: KfPoint[]): KfPoint[] => keys.map(k => [k[0], 1 - k[1], k[2]]);

// Fades: distinct attack curves, asymmetric staging and phrase-length releases.
one('Fades', 'linear-open', 'Linear open', 'A steady four-beat lift from dark to full.', 4, [[0, 0], [4, 1]]);
one('Fades', 'linear-close', 'Linear close', 'A steady four-beat fade from full to dark.', 4, [[0, 1], [4, 0]]);
one('Fades', 'slow-bloom', 'Slow bloom', 'Eight beats of smooth arrival with both ends at rest.', 8, [[0, 0, 'smooth'], [8, 1]]);
one('Fades', 'soft-close', 'Soft close', 'An eight-beat smooth exit that settles gently into dark.', 8, [[0, 1, 'smooth'], [8, 0]]);
one('Fades', 'late-rise', 'Late rise', 'A four-beat ease-in that saves most of its lift for the end.', 4, [[0, 0, 'easein'], [4, 1]]);
one('Fades', 'quick-open', 'Quick open', 'Open quickly, then glide into full over four beats.', 4, [[0, 0, 'easeout'], [4, 1]]);
one('Fades', 'late-fall', 'Late fall', 'Hold most of the energy early, then fall away at the bar end.', 4, [[0, 1, 'easein'], [4, 0]]);
one('Fades', 'quick-fall', 'Quick fall', 'Fall quickly with a long settling tail across four beats.', 4, [[0, 1, 'easeout'], [4, 0]]);
one('Fades', 'two-stage-lift', 'Two-stage lift', 'Open to a quarter in two beats, then accelerate into full.', 8, [[0, 0, 'easeout'], [2, .25, 'easein'], [8, 1]]);
one('Fades', 'dip-then-open', 'Dip then open', 'Pull a low look back before opening it across two bars.', 8, [[0, .3, 'smooth'], [2, .1, 'easein'], [8, 1]]);
one('Fades', 'held-reveal', 'Held reveal', 'Wait a bar in dark, then reveal the next look over four beats.', 8, [[0, 0, 'stepped'], [4, 0, 'easeout'], [8, 1]]);
one('Fades', 'sunset-tail', 'Sunset tail', 'Lose the brightest part early, then linger through a four-bar tail.', 16, [[0, 1, 'easeout'], [4, .35, 'ease:0.2,0.8'], [16, 0]]);

// Envelopes: useful single gestures with silence, sustain, secondary accents and recovery.
one('Envelopes', 'needle-tap', 'Needle tap', 'A brief attack and smooth tail contained inside one beat.', 1, [[0, 0], [.063, 1, 'easeout'], [.45, 0, 'stepped'], [1, 0]]);
one('Envelopes', 'pluck', 'Pluck', 'A fast peak, short shoulder and two-beat decay for percussive accents.', 2, [[0, 0], [.125, 1, 'easeout'], [.5, .3, 'easeout'], [2, 0]]);
one('Envelopes', 'soft-bell', 'Soft bell', 'A rounded one-beat attack followed by a three-beat decay.', 4, [[0, 0, 'smooth'], [1, .9, 'easeout'], [4, 0]]);
one('Envelopes', 'swell-return', 'Swell and return', 'Rise over six beats, then resolve back to dark over two.', 8, [[0, 0, 'smooth'], [6, 1, 'smooth'], [8, 0]]);
one('Envelopes', 'sustain-pluck', 'Sustain pluck', 'A sharp attack drops to a held half-level before a final release.', 4, [[0, 0], [.125, 1, 'easeout'], [.75, .5, 'stepped'], [3, .5, 'smooth'], [4, 0]]);
one('Envelopes', 'double-knock', 'Double knock', 'Two full accents separated by a short breath, then a long rest.', 4, hits(4, [0, .75], .5, [1, .85], 'easeout'));
one('Envelopes', 'ghost-echo', 'Ghost echo', 'One strong hit and three progressively smaller trailing echoes.', 4, hits(4, [0, 1, 2, 3], .65, [1, .55, .3, .15], 'easeout'));
one('Envelopes', 'gated-swell', 'Gated swell', 'A slow attack holds full for one beat, then cuts cleanly to dark.', 4, [[0, 0, 'easein'], [2, 1, 'stepped'], [3, 0, 'stepped'], [4, 0]]);
one('Envelopes', 'breathing-arch', 'Breathing arch', 'A soft two-bar inhale and exhale between low and medium output.', 8, [[0, .15, 'smooth'], [4, .75, 'smooth'], [8, .15]]);
one('Envelopes', 'dip-and-recover', 'Dip and recover', 'A half-beat dip in a full look followed by a gentle recovery.', 4, [[0, 1, 'easeout'], [.5, .15, 'smooth'], [3, 1, 'stepped'], [4, 1]]);
one('Envelopes', 'reverse-cymbal', 'Reverse cymbal', 'Gather slowly, crest late, then decay quickly before the next bar.', 4, [[0, 0, 'easein'], [3.5, 1, 'easeout'], [4, 0]]);
one('Envelopes', 'two-crest-wave', 'Two-crest wave', 'Two broad swells with a lower valley and a quieter second crest.', 8, [[0, 0, 'smooth'], [2, 1, 'smooth'], [4, .2, 'smooth'], [6, .7, 'smooth'], [8, 0]]);

// Pulses: rate, duty, release and groove all change the musical articulation.
one('Pulses', 'quarter-gate', 'Quarter-note gate', 'Four square pulses, each half a beat open and half closed.', 4, hits(4, evenly(4, 4), .5));
one('Pulses', 'eighth-gate', 'Eighth-note gate', 'Eight short square pulses in one four-beat bar.', 4, hits(4, evenly(4, 8), .25));
one('Pulses', 'sixteenth-ticks', 'Sixteenth ticks', 'Sixteen narrow flashes with space between every tick.', 4, hits(4, evenly(4, 16), .063));
one('Pulses', 'half-note-breathe', 'Half-note breathe', 'Two rounded decays, one on each half of the bar.', 4, hits(4, [0, 2], 1.75, [.85], 'smooth'));
one('Pulses', 'offbeat-pump', 'Offbeat pump', 'Four decaying accents on the offbeats, leaving the downbeats clear.', 4, hits(4, [.5, 1.5, 2.5, 3.5], .45, [1], 'easeout'));
one('Pulses', 'triplet-gate', 'Triplet gate', 'Twelve evenly spaced gates make a triplet grid over four beats.', 4, hits(4, evenly(4, 12), .15));
one('Pulses', 'dotted-eighth-pulse', 'Dotted-eighth pulse', 'A three-quarter-beat pulse walks across a three-bar phrase.', 12, hits(12, evenly(12, 16), .3, [1, .65], 'easeout'));
one('Pulses', 'swing-eighths', 'Swing eighths', 'Long-short eighth-note pairs with softer swung upbeats.', 4, hits(4, [0, .667, 1, 1.667, 2, 2.667, 3, 3.667], .2, [1, .55]));
one('Pulses', 'heartbeat', 'Heartbeat', 'A strong-short pair repeats every two beats, followed by a rest.', 4, hits(4, [0, .375, 2, 2.375], .25, [1, .55], 'easeout'));
one('Pulses', 'long-duty-gate', 'Long-duty gate', 'Stay open for three quarters of each beat with brief dark gaps.', 4, hits(4, evenly(4, 4), .75, [.8]));
one('Pulses', 'alternating-weight', 'Alternating weight', 'Eight attacks alternate strong and ghost levels with quick tails.', 4, hits(4, evenly(4, 8), .375, [1, .25], 'easeout'));
one('Pulses', 'double-time-break', 'Double-time break', 'Quarter pulses become eighths in the second half of the bar.', 4, hits(4, [0, 1, 2, 2.5, 3, 3.5], .2, [1, .8, 1, .5, .8, .5]));

// Rhythms: explicitly composed patterns rather than random samples.
one('Rhythms', 'four-on-floor', 'Four on the floor', 'Four full downbeat accents with rounded kick-like releases.', 4, hits(4, [0, 1, 2, 3], .7, [1], 'easeout'));
one('Rhythms', 'backbeat', 'Backbeat', 'A sharp accent on beats two and four of the bar.', 4, hits(4, [1, 3], .35, [1], 'easeout'));
one('Rhythms', 'half-time', 'Half-time pocket', 'An opening accent and a heavier third-beat response.', 4, hits(4, [0, 2], .5, [.65, 1], 'easeout'));
one('Rhythms', 'tresillo', 'Tresillo 3-3-2', 'Three accents divide eight eighth-note slots into 3 + 3 + 2.', 4, hits(4, [0, 1.5, 3], .35, [1, .8, .9], 'easeout'));
one('Rhythms', 'son-clave', 'Son clave 3-2', 'A two-bar 3-2 son-clave pattern with five concise accents.', 8, hits(8, [0, 1.5, 3, 5, 6], .25, [1, .8, .9, .85, 1]));
one('Rhythms', 'bossa-clave', 'Bossa clave', 'A two-bar clave variation with its final accent on the late offbeat.', 8, hits(8, [0, 1.5, 3, 5, 6.5], .4, [.85, .55, .75, .6, 1], 'smooth'));
one('Rhythms', 'dembow', 'Dembow accents', 'A downbeat, a late second-beat pickup and a paired back-half answer.', 4, hits(4, [0, 1.5, 2, 3.5], .25, [1, .7, .85, .7]));
one('Rhythms', 'two-step', 'Two-step skips', 'A broken kick-and-answer pattern with a late pickup into the loop.', 4, hits(4, [0, 1, 2.5, 3, 3.75], .18, [1, .75, .9, .75, .4], 'easeout'));
one('Rhythms', 'three-over-four', 'Three over four', 'Three equal decaying accents span a four-beat bar.', 4, hits(4, evenly(4, 3), .7, [1, .75, .85], 'easeout'));
one('Rhythms', 'five-over-four', 'Five over four', 'Five evenly spaced accents cross the four-beat grid.', 4, hits(4, evenly(4, 5), .3, [1, .55, .7, .55, .8]));
one('Rhythms', 'seven-eight', 'Seven-eighth grouping', 'A seven-eighth phrase accents a 2 + 2 + 3 grouping.', 3.5, hits(3.5, [0, 1, 2], .4, [1, .7, .85], 'easeout'));
one('Rhythms', 'call-answer', 'Call and answer', 'Two broad opening hits answered by four shorter hits in bar two.', 8, hits(8, [0, 2, 4, 5, 6, 7], .6, [1, .8, .5, .65, .8, 1], 'easeout'));

// Builds: longer arcs combine increasing level, density, or interrupted anticipation.
one('Builds', 'four-bar-staircase', 'Four-bar staircase', 'Four held levels climb once per bar across a sixteen-beat phrase.', 16, steps(16, [.2, .45, .7, 1]));
one('Builds', 'eight-step-lift', 'Eight-step lift', 'Eight increasingly bright steps fill a two-bar build.', 8, steps(8, [.08, .16, .27, .4, .55, .7, .85, 1]));
one('Builds', 'rising-kicks', 'Rising kicks', 'Eight decaying downbeats increase in weight through two bars.', 8, hits(8, evenly(8, 8), .7, [.15, .25, .35, .45, .6, .75, .9, 1], 'easeout'));
one('Builds', 'accelerating-roll', 'Accelerating roll', 'Half-note hits tighten to quarters, eighths and sixteenths.', 8, hits(8, [0, 2, 4, 5, 6, 6.5, 7, 7.25, 7.5, 7.75], .1, [.35, .4, .5, .6, .7, .8, .9, 1]));
one('Builds', 'ratchet-rise', 'Ratchet rise', 'A sixteen-beat build grows from sparse taps into a bright final roll.', 16, hits(16, [0, 4, 8, 10, 12, 13, 14, 14.5, 15, 15.25, 15.5, 15.75], .125, [.15, .25, .35, .45, .55, .65, .75, .85, .95, 1, 1, 1]));
one('Builds', 'ramp-with-breath', 'Ramp with a breath', 'Climb for six beats, dip briefly, then finish with a sharper rise.', 8, [[0, 0, 'easein'], [6, .75, 'easeout'], [6.5, .3, 'easein'], [8, 1]]);
one('Builds', 'terraced-crescendo', 'Terraced crescendo', 'Three smooth lifts separated by held landings lead into full.', 12, [[0, .05, 'smooth'], [3, .35, 'stepped'], [4, .35, 'smooth'], [7, .65, 'stepped'], [8, .65, 'smooth'], [12, 1]]);
one('Builds', 'tension-hold', 'Tension hold', 'Climb to ninety percent, hold the tension, then reveal full at the end.', 16, [[0, 0, 'smooth'], [8, .9, 'stepped'], [14, .9, 'easein'], [16, 1]]);
one('Builds', 'rising-swells', 'Rising swells', 'Four one-bar swells return to progressively higher floors.', 16, [[0, 0, 'smooth'], [2, .35, 'smooth'], [4, .1, 'smooth'], [6, .55, 'smooth'], [8, .2, 'smooth'], [10, .75, 'smooth'], [12, .3, 'smooth'], [16, 1]]);
one('Builds', 'staggered-reveal', 'Staggered reveal', 'Open in uneven steps: a small hint, a halfway look and a late full reveal.', 8, [[0, .1, 'stepped'], [1.5, .25, 'stepped'], [4, .55, 'stepped'], [7.5, 1, 'stepped'], [8, 1]]);
one('Builds', 'last-bar-blackout', 'Last-bar blackout', 'A three-bar rise cuts to dark for a full bar before the next phrase.', 16, [[0, .15, 'easein'], [11.5, 1, 'stepped'], [12, 0, 'stepped'], [16, 0]]);
one('Builds', 'long-fuse', 'Long fuse', 'An eight-bar reveal stays restrained early and accelerates late.', 32, [[0, .03, 'ease:0.2,0.6'], [16, .25, 'easein'], [28, .65, 'smooth'], [32, 1]]);

// Drops: designed resolves, impact tails and re-entry shapes.
one('Drops', 'impact-tail', 'Impact tail', 'A full opening impact decays to dark across two beats.', 2, [[0, 1, 'easeout'], [2, 0]]);
one('Drops', 'cut-to-black', 'Cut to black', 'Hold full for one beat, then stay dark for the rest of the bar.', 4, [[0, 1, 'stepped'], [1, 0, 'stepped'], [4, 0]]);
one('Drops', 'staircase-fall', 'Staircase fall', 'An eight-beat descent drops in four pronounced level changes.', 8, steps(8, [1, .7, .4, .15, 0]));
one('Drops', 'shutter-stop', 'Shutter stop', 'Three shrinking flashes come to a complete stop before the bar ends.', 4, hits(4, [0, .75, 1.25], .2, [1, .55, .2]));
one('Drops', 'drop-and-rebound', 'Drop and rebound', 'Dive quickly into dark, bounce halfway back and settle low.', 4, [[0, 1, 'easeout'], [.5, 0, 'smooth'], [1.5, .55, 'easeout'], [4, .1]]);
one('Drops', 'vacuum', 'Vacuum', 'A long accelerating fall pulls a full look into silence.', 8, [[0, 1, 'easein'], [7, 0, 'stepped'], [8, 0]]);
one('Drops', 'aftershock', 'Aftershock', 'A heavy opening impact is followed by two smaller delayed shocks.', 8, hits(8, [0, 2, 5], 1.25, [1, .45, .2], 'easeout'));
one('Drops', 'power-down', 'Power down', 'Three increasingly long settling stages ease a look into dark.', 8, [[0, 1, 'easeout'], [1, .6, 'easeout'], [3, .25, 'smooth'], [8, 0]]);
one('Drops', 'pause-and-hit', 'Pause and hit', 'A half-bar of silence makes space for one emphatic late hit.', 4, hits(4, [2], 1.5, [1], 'easeout'));
one('Drops', 'split-impact', 'Split impact', 'Two clipped impacts frame a brief gap, followed by a low held glow.', 4, [[0, 1, 'stepped'], [.25, 0, 'stepped'], [.5, .8, 'easeout'], [2, .15, 'stepped'], [4, .15]]);
one('Drops', 'downbeat-hole', 'Downbeat hole', 'Cut the first beat out of a bright phrase, then fade back into it.', 4, [[0, 0, 'stepped'], [1, 0, 'easeout'], [2.5, 1, 'stepped'], [4, 1]]);
one('Drops', 'echo-blackout', 'Echo blackout', 'A four-bar tail repeats with longer rests and decreasing energy.', 16, hits(16, [0, 1, 3, 6, 10], .75, [1, .7, .45, .25, .1], 'easeout'));

// Motion is normalized and deliberately moderate; it can drive any chosen scalar lane.
one('Motion', 'slow-sway', 'Slow sway', 'One gentle sine cycle travels between fifteen and eighty-five percent.', 8, wave(8, 1));
one('Motion', 'wide-sweep', 'Wide sweep', 'A full-range triangular out-and-back sweep takes two bars.', 8, [[0, 0], [4, 1], [8, 0]]);
one('Motion', 'pendulum', 'Pendulum', 'Smooth endpoint reversals make a centered pendulum over four beats.', 4, [[0, .2, 'smooth'], [2, .8, 'smooth'], [4, .2]]);
one('Motion', 'fast-wobble', 'Fast wobble', 'Four small sine cycles add a controlled tremble around the center.', 4, wave(4, 4, .35, .65));
one('Motion', 'rising-saw', 'Rising saw', 'Four linear climbs reset sharply to their low position each beat.', 4, [[0, .15], [.875, .85, 'stepped'], [1, .15], [1.875, .85, 'stepped'], [2, .15], [2.875, .85, 'stepped'], [3, .15], [3.875, .85, 'stepped'], [4, .15]]);
one('Motion', 'falling-saw', 'Falling saw', 'Two slow downward scans jump back to their high position.', 8, [[0, .9], [3.5, .1, 'stepped'], [4, .9], [7.5, .1, 'stepped'], [8, .9]]);
one('Motion', 'three-position-tour', 'Three-position tour', 'Visit left, center and right with one-beat holds between soft moves.', 8, [[0, .15, 'stepped'], [1, .15, 'smooth'], [3, .5, 'stepped'], [4, .5, 'smooth'], [6, .85, 'smooth'], [8, .15]]);
one('Motion', 'narrow-figure', 'Narrow figure', 'Two offset sine cycles stay inside the central third of the range.', 8, wave(8, 2, .33, .67, .25));
one('Motion', 'orbit-accent', 'Orbit accent', 'A broad scan pauses near its high point before returning.', 8, [[0, .2, 'smooth'], [3, .8, 'stepped'], [4, .8, 'easein'], [6, .2, 'stepped'], [8, .2]]);
one('Motion', 'uneven-swing', 'Uneven swing', 'A fast outward motion returns slowly, then answers in the other direction.', 8, [[0, .5, 'easeout'], [1, .9, 'smooth'], [4, .5, 'easeout'], [5, .1, 'smooth'], [8, .5]]);
one('Motion', 'stepped-scan', 'Stepped scan', 'Eight ordered positions scan forward, then return to center.', 8, steps(8, [.1, .3, .5, .7, .9, .7, .5, .3]));
one('Motion', 'drifting-center', 'Drifting center', 'An irregular but repeatable wander alternates quick and slow moves.', 16, [[0, .5, 'smooth'], [2, .3, 'smooth'], [5, .7, 'smooth'], [6, .45, 'smooth'], [10, .8, 'smooth'], [13, .25, 'smooth'], [16, .5]]);

// Multi-lane looks keep recognizable role names; the placement UI can remap each role.
add('Multi-lane looks', 'circle-look', 'Circle look', 'Pan and Tilt trace a circle while Dimmer holds a steady medium look.', 8, [['Pan', wave(8, 1, .2, .8)], ['Tilt', wave(8, 1, .2, .8, .25)], ['Dimmer', [[0, .7], [8, .7]]]]);
add('Multi-lane looks', 'figure-eight-look', 'Figure-eight look', 'Pan makes one cycle while Tilt makes two, with a soft brightness swell.', 8, [['Pan', wave(8, 1, .15, .85)], ['Tilt', wave(8, 2, .3, .7)], ['Dimmer', [[0, .4, 'smooth'], [4, .9, 'smooth'], [8, .4]]]]);
add('Multi-lane looks', 'diagonal-reveal', 'Diagonal reveal', 'Pan and Tilt open diagonally as Dimmer reveals the move over two bars.', 8, [['Pan', [[0, .2, 'smooth'], [8, .8]]], ['Tilt', [[0, .25, 'smooth'], [8, .75]]], ['Dimmer', [[0, 0, 'easein'], [6, 1, 'stepped'], [8, 1]]]]);
add('Multi-lane looks', 'crossing-beams', 'Crossing beams', 'Pan moves outward while Tilt moves inward, then both reverse.', 8, [['Pan', [[0, .2, 'smooth'], [4, .8, 'smooth'], [8, .2]]], ['Tilt', [[0, .8, 'smooth'], [4, .2, 'smooth'], [8, .8]]]]);
add('Multi-lane looks', 'scan-and-pulse', 'Scan and pulse', 'A slow Pan scan carries four short Dimmer pulses across the bar.', 4, [['Pan', [[0, .15], [4, .85]]], ['Dimmer', hits(4, [0, 1, 2, 3], .45, [1], 'easeout')]]);
add('Multi-lane looks', 'fan-open', 'Fan open', 'Spread and Tilt open gradually while Dimmer rises to a sustained look.', 8, [['Spread', [[0, .1, 'smooth'], [8, .9]]], ['Tilt', [[0, .3, 'smooth'], [8, .65]]], ['Dimmer', [[0, .1, 'easeout'], [4, .8, 'stepped'], [8, .8]]]]);
add('Multi-lane looks', 'red-blue-crossfade', 'Red-blue crossfade', 'Red and Blue trade places over two bars while Green stays low.', 8, [['Red', [[0, 1, 'smooth'], [8, .1]]], ['Blue', [[0, .1, 'smooth'], [8, 1]]], ['Green', [[0, .05], [8, .05]]]]);
add('Multi-lane looks', 'warm-cool-breathe', 'Warm-cool breathe', 'A warm RGB look breathes into blue and returns across four bars.', 16, [['Red', [[0, 1, 'smooth'], [8, .15, 'smooth'], [16, 1]]], ['Green', [[0, .35, 'smooth'], [8, .55, 'smooth'], [16, .35]]], ['Blue', [[0, .05, 'smooth'], [8, 1, 'smooth'], [16, .05]]], ['Dimmer', [[0, .45, 'smooth'], [8, .85, 'smooth'], [16, .45]]]]);
add('Multi-lane looks', 'rgb-chase', 'RGB chase', 'Red, Green and Blue take turns in a six-beat chase with clean holds.', 6, [['Red', hits(6, [0, 3], 1)], ['Green', hits(6, [1, 4], 1)], ['Blue', hits(6, [2, 5], 1)]]);
add('Multi-lane looks', 'complementary-pumps', 'Complementary pumps', 'Two dimmer roles alternate full and dark on each half-beat.', 4, [['Dimmer A', hits(4, [0, 1, 2, 3], .5)], ['Dimmer B', mirror(hits(4, [0, 1, 2, 3], .5))]]);
add('Multi-lane looks', 'build-and-focus', 'Build and focus', 'Dimmer intensifies while Zoom narrows and Tilt moves toward center.', 16, [['Dimmer', [[0, .1, 'easein'], [16, 1]]], ['Zoom', [[0, .9, 'smooth'], [16, .2]]], ['Tilt', [[0, .2, 'smooth'], [16, .5]]]]);
add('Multi-lane looks', 'impact-and-scatter', 'Impact and scatter', 'A bright impact fades while Pan and Tilt separate into a wide final pose.', 4, [['Dimmer', [[0, 1, 'easeout'], [3, .1, 'stepped'], [4, .1]]], ['Pan', [[0, .5, 'easeout'], [4, .9]]], ['Tilt', [[0, .5, 'easeout'], [4, .15]]]]);

// Eases, Timing curves and Animations [0.58.0] — manimgx (rateCurves.ts). Its 44 rate functions are one-bar moves from
// the lane's 0 up to its 1 (back, elastic, running start and wiggle swing past their ends: the whole swing fills the
// lane); its animation presets are their lanes at manimgx's default run times, a second being two beats (120 BPM). The
// keys are fitted the first time the catalog is asked for (movePresets): every segment an ease whose end slopes are
// the curve's own, within RATE_CURVE_TOL of it.
const CURVE_BEATS = 4;
const half = (ts: readonly number[], second: boolean) => ts.map((t) => (second ? 0.5 + t / 2 : (1 - t) / 2));
const mirrored = (ts: readonly number[]) => ts.map((t) => 1 - t);
const BOUNCES = [...BOUNCE_LANDINGS, ...BOUNCE_VERTICES];
/** How each curve is fitted: its turns, and its corners (a bounce's landings fall between grid lines: read at their own time). */
const FIT: Partial<Record<RateName, Omit<RateCurveOptions, 'length'>>> = {
  smooth: { marks: [0.5] }, smootherstep: { marks: [0.5] }, double_smooth: { marks: [0.5] }, there_and_back: { marks: [0.5] },
  there_and_back_with_pause: { corners: [1 / 3, 2 / 3] }, lingering: { marks: [0.8] }, running_start: { turns: true }, wiggle: { turns: true, centred: true, marks: [0.5] },
  ease_in_out_sine: { marks: [0.5] }, ease_in_out_quad: { marks: [0.5] }, ease_in_out_cubic: { marks: [0.5] }, ease_in_out_quart: { marks: [0.5] },
  ease_in_out_quint: { marks: [0.5] }, ease_in_out_expo: { marks: [0.5] }, ease_in_out_circ: { marks: [0.5] },
  ease_in_back: { turns: true }, ease_out_back: { turns: true }, ease_in_out_back: { turns: true, marks: [0.5] },
  ease_in_elastic: { turns: true }, ease_out_elastic: { turns: true }, ease_in_out_elastic: { turns: true, marks: [0.5] },
  // a bounce is parabolas: its landings and tops are read at their own times, so each segment is half a parabola, exactly
  ease_in_bounce: { corners: mirrored(BOUNCES) },
  ease_out_bounce: { corners: BOUNCES },
  ease_in_out_bounce: { corners: [...half(BOUNCES, false), ...half(BOUNCES, true)], marks: [0.5] },
};
/** x rounded UP to two significant digits (0.01345 → 0.014): a bound the measured gap never exceeds. */
const ceil2 = (x: number) => { const step = 10 ** (Math.floor(Math.log10(x)) - 1); return Number((Math.ceil(x / step - 1e-9) * step).toPrecision(2)); };
/**
 * The bound a preset states (MovePresetSource.within): 0 when the keys ARE the curve, RATE_CURVE_TOL when they were fitted
 * within it, else the measured gap rounded up — a corner keyed up to half a thousandth of a beat off its own time (a
 * bounce's landing), or a curve that turns vertical, steeper than any key can draw (a quarter circle's end).
 */
const statedBound = (maxError: number) => (maxError < 1e-9 ? 0 : maxError <= RATE_CURVE_TOL ? RATE_CURVE_TOL : ceil2(maxError));
function curve(category: string, fn: RateName, name: string, description: string): void {
  const fit = fitRateCurve(RATE_FUNCTIONS[fn], { length: CURVE_BEATS, ...FIT[fn] });
  one(category, fn.replace(/_/g, '-'), name, description, CURVE_BEATS, fit.keys);
  catalog[catalog.length - 1].source = { library: 'manimgx', kind: 'rate function', name: fn, within: statedBound(fit.maxError), range: fit.range };
}
/** An animation preset: its lanes fitted at its run time in beats, or (Blink) the keys given. */
function animation(name: AnimationName | 'Blink', title: string, description: string, given?: Role[]): void {
  const spec = name === 'Blink' ? undefined : ANIMATION_CURVES[name];
  const length = (spec?.seconds ?? 1.5) * BEATS_PER_SECOND;
  let worst = 0;
  const lanes: Role[] = given ?? spec!.lanes.map((l: AnimationLane): Role => { const fit = fitRateCurve(l.f, { length, ...l.fit }); worst = Math.max(worst, fit.maxError); return [l.role, fit.keys]; });
  const slug = `anim-${name.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase()}`;   // anim-: the curves' own ids are the rate functions' (wiggle)
  add('Animations', slug, title, description, length, lanes);
  catalog[catalog.length - 1].source = { library: 'manimgx', kind: 'animation', name, within: statedBound(worst) };
}

/** manimgx's 59 presets, fitted — called once, by movePresets(), the first time the catalog is asked for. */
function addManimgx(): void {
  curve('Eases', 'ease_in_sine', 'Ease in sine', 'Starts at rest and gathers speed along a quarter cosine, 1 − cos(πt/2).');
  curve('Eases', 'ease_out_sine', 'Ease out sine', 'Leaves at speed and comes to rest along a quarter sine, sin(πt/2).');
  curve('Eases', 'ease_in_out_sine', 'Ease in-out sine', 'Half a cosine wave: gentle at both ends, quickest in the middle.');
  curve('Eases', 'ease_in_quad', 'Ease in quad', 'Starts at rest and speeds up as t². Exact: one ease.');
  curve('Eases', 'ease_out_quad', 'Ease out quad', 'Leaves at speed and slows to rest as 1 − (1 − t)². Exact: one ease.');
  curve('Eases', 'ease_in_out_quad', 'Ease in-out quad', 'Quad ease-in to the middle, then its mirror: slow, fast, slow. Exact.');
  curve('Eases', 'ease_in_cubic', 'Ease in cubic', 'Starts at rest and speeds up as t³ — the lane’s own Ease In, so the same keys as Late rise.');
  curve('Eases', 'ease_out_cubic', 'Ease out cubic', 'Leaves at speed and slows to rest as 1 − (1 − t)³ — the lane’s own Ease Out, so the same keys as Quick open.');
  curve('Eases', 'ease_in_out_cubic', 'Ease in-out cubic', 'Cubic ease-in to the middle, then ease-out: a steeper S than Smooth. Exact.');
  curve('Eases', 'ease_in_quart', 'Ease in quart', 'Starts at rest and speeds up as t⁴, holding back longer than the cubic.');
  curve('Eases', 'ease_out_quart', 'Ease out quart', 'Leaves at speed and slows to rest as 1 − (1 − t)⁴.');
  curve('Eases', 'ease_in_out_quart', 'Ease in-out quart', 'Quart ease-in to the middle, then its mirror: a sharp S.');
  curve('Eases', 'ease_in_quint', 'Ease in quint', 'Starts at rest and speeds up as t⁵: almost nothing for half the bar, then the whole rise.');
  curve('Eases', 'ease_out_quint', 'Ease out quint', 'Leaves at speed and slows to rest as 1 − (1 − t)⁵: nearly there by half the bar.');
  curve('Eases', 'ease_in_out_quint', 'Ease in-out quint', 'Quint ease-in to the middle, then its mirror: a very sharp S.');
  curve('Eases', 'ease_in_expo', 'Ease in expo', 'Barely moves, then shoots to full: (2¹⁰ᵗ − 1) / 1023, at rest exactly at 0.');
  curve('Eases', 'ease_out_expo', 'Ease out expo', 'Shoots off, then creeps into full: the expo ease turned around, landing exactly on 1.');
  curve('Eases', 'ease_in_out_expo', 'Ease in-out expo', 'Expo ease-in to the middle, then its mirror: the sharpest S of the eases.');
  curve('Eases', 'ease_in_circ', 'Ease in circ', 'A quarter circle: at rest at first, then rising ever more steeply into full. It ends vertical, steeper than any key can draw, so its last 1/32 beat is the loosest part.');
  curve('Eases', 'ease_out_circ', 'Ease out circ', 'A quarter circle: leaves vertically and rounds off into full — the same curve as Slow into. Its first 1/32 beat is steeper than any key can draw.');
  curve('Eases', 'ease_in_out_circ', 'Ease in-out circ', 'Two quarter circles: flat at the ends and vertical at the middle, steeper there than any key can draw.');
  curve('Eases', 'ease_in_back', 'Ease in back', 'Pulls back below its start, then rises to full. Its −0.1 dip is the lane’s 0, so it starts at 0.09.');
  curve('Eases', 'ease_out_back', 'Ease out back', 'Rises past its end and settles back. Its 1.1 peak is the lane’s 1, so it lands at 0.91.');
  curve('Eases', 'ease_in_out_back', 'Ease in-out back', 'Dips below its start, overshoots its end and settles: the whole −0.1…1.1 fills the lane, 0.08 → 0.92.');
  curve('Eases', 'ease_in_elastic', 'Ease in elastic', 'Rings about its start, wider and wider, then springs to full. Its −0.37 swing is the lane’s 0, so it starts at 0.27.');
  curve('Eases', 'ease_out_elastic', 'Ease out elastic', 'Springs past its end and rings down onto it. Its 1.37 peak is the lane’s 1, so it comes to rest at 0.73.');
  curve('Eases', 'ease_in_out_elastic', 'Ease in-out elastic', 'Rings about its start, springs across the middle and rings onto its end, from 0.1 to 0.9 of the lane.');
  curve('Eases', 'ease_in_bounce', 'Ease in bounce', 'Hops off the floor in growing bounces, then rises to full — the out-bounce played backwards.');
  curve('Eases', 'ease_out_bounce', 'Ease out bounce', 'Drops to full just past a third of the bar (beat 1.455) and bounces on it like a ball: back to 0.75, 0.94 and 0.98.');
  curve('Eases', 'ease_in_out_bounce', 'Ease in-out bounce', 'Bounces off its start, crosses the middle, then bounces onto its end.');

  curve('Timing curves', 'linear', 'Linear', 'Steady from 0 to full, t. The same keys as Linear open.');
  curve('Timing curves', 'smooth', 'Smooth (sigmoid)', 'manimgx’s default rate function: a logistic S, flatter at the ends and steeper in the middle than the lane’s own Smooth.');
  curve('Timing curves', 'smoothstep', 'Smoothstep', '3t² − 2t³: at rest at both ends — exactly the lane’s own Smooth.');
  curve('Timing curves', 'smootherstep', 'Smootherstep', '6t⁵ − 15t⁴ + 10t³: at rest at both ends, and starting and stopping without a jolt.');
  curve('Timing curves', 'rush_into', 'Rush into', 'The first half of the sigmoid S over the whole bar: starts slowly and ends at full speed.');
  curve('Timing curves', 'rush_from', 'Rush from', 'The second half of the sigmoid S over the whole bar: starts at full speed and slows into full.');
  curve('Timing curves', 'slow_into', 'Slow into', 'A quarter circle: leaves vertically and slows to a stop at full — the same curve as Ease out circ. Its first 1/32 beat is steeper than any key can draw.');
  curve('Timing curves', 'double_smooth', 'Double smooth', 'Two sigmoid S moves, each half the way in half the time: it all but stops at the middle.');
  curve('Timing curves', 'there_and_back', 'There and back', 'Up to full by the middle along the sigmoid S, then back down to 0.');
  curve('Timing curves', 'there_and_back_with_pause', 'There and back with pause', 'Up to full in the first third, holds it for a third, back to 0 in the last.');
  curve('Timing curves', 'running_start', 'Running start', 'Backs up below its start for a run-up, then runs through to full. Its −0.18 is the lane’s 0, so it starts at 0.16.');
  curve('Timing curves', 'wiggle', 'Wiggle swing', 'Swings to one side of its centre and then the other, swelling and fading: rests at 0.5, swings to 1 and 0.');
  curve('Timing curves', 'lingering', 'Lingering', 'Steady up to full by four-fifths of the bar, then lingers there. Exact.');
  curve('Timing curves', 'exponential_decay', 'Exponential decay', 'Shoots off and closes in on full ever more slowly: 63% of the way by a tenth of the bar.');

  // Animations: manimgx's animation presets (motion.py) as the lanes they move, at their default run times. Most run on its
  // sigmoid smooth; a multi-lane preset's lanes match lanes of the same names, or the destinations you choose.
  animation('FadeIn', 'Fade in', 'manimgx’s FadeIn: 0 to full along its sigmoid smooth in 1 s, 2 beats at 120 BPM. Create, GrowFromCenter, SpinInFromNothing and every Transform move by the same curve.');
  animation('FadeOut', 'Fade out', 'manimgx’s FadeOut: full down to 0 along its sigmoid smooth in 1 s, 2 beats at 120 BPM. Uncreate and ShrinkToCenter move the same way.');
  animation('Indicate', 'Indicate', 'manimgx’s Indicate: up and back in 1 s (2 beats) — at the top it is 1.2× its size and tinted yellow. Circumscribe with fade in and fade out fades its frame the same way.');
  animation('Blink', 'Blink', 'manimgx’s Blink: on for half a second, off for half, on again — 1.5 s, 3 beats at 120 BPM. Exact.', [['Value', [[0, 1, 'stepped'], [1, 0, 'stepped'], [2, 1, 'stepped'], [3, 1]]]]);
  animation('Wiggle', 'Wiggle', 'manimgx’s Wiggle over 2 s (4 beats): Swell grows to 1.1× and back while Rock swings six times in all, three each way (the first and last barely 0.2°), 0 and 1 being −3.6° and +3.6°. Both bunch into the middle: it eases twice.');
  animation('Flash', 'Flash', 'manimgx’s Flash: twelve lines burst out from a point in 1 s (2 beats). Head is how far out each line is drawn and Tail where its lit part starts — Head is full at the middle, then Tail follows it out.');
  animation('Circumscribe', 'Circumscribe', 'manimgx’s Circumscribe: a passing flash around a frame — a lit stretch 30% of the frame long runs once around it in 1 s (2 beats). Head and Tail are its two ends along the frame, for a ring of fixtures or a pixel loop.');
  animation('ShowPassingFlash', 'Show passing flash', 'manimgx’s ShowPassingFlash: a lit stretch 10% of the path long travels along it in 1 s (2 beats). Head and Tail are its two ends along the path.');
  animation('DrawBorderThenFill', 'Draw border then fill', 'manimgx’s DrawBorderThenFill over 2 s (4 beats): Border draws the outline in the first half, then Fill fades the inside in over the second.');
  animation('Write', 'Write', 'manimgx’s Write for one glyph: 1 s (2 beats), linear — Border draws its outline in the first half, Fill fills it in the second. Exact.');
  animation('SpiralIn', 'Spiral in', 'manimgx’s SpiralIn over 1 s (2 beats): Radius comes home from nine times as far out (1) to its place (0), Orbit makes one full turn about the centre, and Opacity is full by 30% of the way.');
  animation('FocusOn', 'Focus on', 'manimgx’s FocusOn over 2 s (4 beats): a spotlight closes in — Iris shrinks from the whole frame (1) to the point (0) while Dim darkens around it, to 0.2.');
  animation('Broadcast', 'Broadcast', 'manimgx’s Broadcast: five ripples spread from a point over 3 s (6 beats), each a ninth of the way after the last. Each lane grows its ripple from nothing to full size as it fades out (opacity 1 − value).');
  animation('ApplyWave', 'Apply wave', 'manimgx’s ApplyWave over 2 s (4 beats): one bump runs left to right across the mobject. Point 1 is its left edge and Point 5 its right; each lifts and settles as the wave passes.');
  // (REPEAT turns on smoothly only where the copies are whole: no FILLER loop — 4 to 64 beats — is a multiple of 10, while
  // every one is whole bars, so Linear's one-bar turn tiles it [0.58.0])
  animation('Rotating', 'Rotating', 'manimgx’s Rotating: one full turn in 5 s, linear — 10 beats at 120 BPM, 0 to 1 being 0° to 360°. Exact. REPEAT keeps it turning through a section a multiple of 10 beats long; in any other the last turn is cut short and the angle jumps where it stops. A FILLER loops 4 to 64 beats, never a multiple of 10: there Linear with REPEAT turns once a bar, or one Linear stretched to the loop with the box in KEYFRAMES once a loop.');
}

let built: readonly MovePreset[] | null = null;
let byId = new Map<string, MovePreset>();
/**
 * Every built-in preset, in category order [0.58.0: a function — it was the constant MOVE_PRESETS]. The hand-made 96
 * are literal; manimgx's 59 are fitted, about 20 ms on a cold start, so the catalog is built the first time MOVE
 * LIBRARY, get_moves or show {move} asks for it, never while the app starts (movePresets is imported at boot through
 * panels/registry → Library). Nested objects are frozen too: copy a preset before editing or saving a variation.
 */
export function movePresets(): readonly MovePreset[] {
  if (!built) {
    addManimgx();
    built = freeze(catalog);
    byId = new Map(built.map(p => [p.move.id, p]));
  }
  return built;
}
export const getMovePreset = (id: string): MovePreset | undefined => { movePresets(); return byId.get(id); };

/** "ease_out_bounce" → "easeoutbounce", so easeOutBounce, ease_out_bounce and ease-out-bounce all find its preset. */
const squash = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, '');
/**
 * Whether a preset is in a category (ALL: any) and matches a search — MOVE LIBRARY's CATEGORY and search box and
 * get_moves' category / query, one test for both [0.58.0]. The search is the 0.57.0 one — a case-insensitive substring
 * of the name, category and description, and now of a manimgx preset's "manimgx" and its function or animation name —
 * and a manimgx name also matches spelt any way (only that name is squeezed: words of a description never run together,
 * so "pan" does not find "Dip and recover").
 */
export function movePresetMatches(p: MovePreset, category: string, query: string): boolean {
  if (category !== 'ALL' && p.category.toLowerCase() !== category.toLowerCase()) return false;
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const text = `${p.move.name} ${p.category} ${p.description}${p.source ? ` ${p.source.library} ${p.source.name}` : ''}`.toLowerCase();
  return text.includes(q) || (!!p.source && squash(p.source.name).includes(squash(q)));
}

/** A preset's accuracy as MOVE LIBRARY and get_moves word it: "exact" or "within 0.01%" of the lane. */
export function movePresetAccuracy(s: MovePresetSource): string {
  return s.within === 0 ? 'exact' : `within ${Number((s.within * 100).toPrecision(2))}%`;
}
