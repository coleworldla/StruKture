/**
 * KEYS FROM LIGHTACT [0.57.0] — the curve a LightAct control plays, as the keys of a KEYFRAMES lane.
 *
 * The helper reads a control's native keys out of the saved project (scripts/lightact/la_curve_keys.py): each one
 * `[x, y, mode]` — x a share of the layer, y the control's value as a share of its range, mode the segment that leaves
 * the key. This module places them on the song, the inverse of the export: a layer starts at the song's 0:00 (a later
 * one takes no curve either way), so a key's time is x × the layer's length, read as LightAct reads it (float32), and
 * its beat is that time on the song's tempo map — the map the export bakes on.
 *
 * Modes, as LightAct's curve editor names them: 1 Linear → `linear`; 2 Stepped → `stepped` (StruKture holds the value
 * to the next key, then jumps — how LightAct plays a Stepped key at the boundary was not measured); 0, which LightAct
 * writes on the first and last key and the export writes there too → `linear`, as the export has always played it.
 * Anything else (−2, found only on flat curves) is read as `linear` and counted, so it is said, never hidden.
 * LightAct's ramp is straight in TIME, a lane's segment in BEATS: where the tempo changes inside a ramp, a key is added
 * on the ramp at that moment, so each piece sits in one tempo and is the same straight line in both.
 *
 * Nothing is smoothed or thinned: a curve StruKture exported comes back as the straight-line chords it was baked into.
 * A layer longer than the song is cut at the song's end, with a key there holding the value the curve has at that
 * moment. Pure: no store, no DOM.
 */
import type { KfPoint } from './state';
import { secondsToBeat, type TempoRange } from './tempoMap';
import type { LaVariable } from './lightactTypes';

/** LightAct plays a curve on this control (InputSource), and the curve changes: there are keys worth bringing in */
export function playsKeys(v: Pick<LaVariable, 'lightact_keys'> | null | undefined): boolean {
  return !!v?.lightact_keys?.plays && !!v.lightact_keys.varies;
}

/** one control as the helper reads it (`curve-keys`) */
export interface LaControlKeys {
  variable_id: number;
  curve_id: number | null;
  layer_id: number | null;
  layer_start_seconds: number | null;
  layer_seconds: number;
  /** InputSource bit 0: LightAct plays the curve — false, and it plays the saved value whatever the keys say */
  plays: boolean;
  keys: [number, number, number][];
  unmeasured_modes: number[];
}

export interface LaneFromLightAct {
  keys: KfPoint[];
  /** keys read from LightAct (before the cut at the song's end) */
  read: number;
  /** Stepped keys among them */
  stepped: number;
  /** keys whose mode is not one LightAct's playing was measured for (0, 1, 2): read as linear */
  unknownModes: number;
  /** keys past the song's end, left out (the curve's value there is kept as the lane's last key) */
  pastEnd: number;
  /** keys added where the tempo changes inside a ramp: LightAct's ramp is straight in time, a lane's in beats */
  tempoKeys: number;
  /** the song's length the keys were cut at, seconds */
  songSeconds: number;
}

const MODE: Record<number, 'linear' | 'stepped'> = { 0: 'linear', 1: 'linear', 2: 'stepped' };
/** a beat as the lane keeps it: a millionth of a beat (half a microsecond at 120 BPM) — far finer than LightAct's grid */
const beat6 = (b: number) => Math.round(b * 1e6) / 1e6;
const value6 = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 1e6) / 1e6;

interface TimedKey { sec: number; y: number; mode: 'linear' | 'stepped' }

export function laneKeysFromLightAct(control: LaControlKeys, timing: { beatDur: number; tempoMap?: TempoRange[] }, songSeconds: number): LaneFromLightAct {
  const size = Math.fround(control.layer_seconds);
  const src = control.keys;
  const endSlack = Math.abs(Math.fround(songSeconds) - songSeconds) + 1e-6;
  // 1. the keys in song seconds, cut at the song's end
  const timed: TimedKey[] = [];
  let stepped = 0, unknownModes = 0, pastEnd = 0;
  for (let i = 0; i < src.length; i++) {
    const [x, y, m] = src[i];
    // a layer as long as the song: LightAct's float32 puts its end up to half a float32 step past the song's (3 µs on
    // 213.3 s) — a key within that, and 1e-6 more, is the song's end
    const raw = x * size;
    const sec = raw > songSeconds && raw <= songSeconds + endSlack ? songSeconds : raw;
    if (sec > songSeconds) {
      // the layer runs on past the song: the lane ends where the song does, on the value the curve has there
      const prev = timed[timed.length - 1];
      if (prev && prev.sec < songSeconds) {
        const held = prev.mode === 'stepped' || sec <= prev.sec ? prev.y : prev.y + (y - prev.y) * ((songSeconds - prev.sec) / (sec - prev.sec));
        timed.push({ sec: songSeconds, y: held, mode: 'linear' });
      }
      pastEnd = src.length - i;
      break;
    }
    const known = MODE[m];
    if (!known) unknownModes++;
    const mode = known ?? 'linear';
    if (mode === 'stepped' && i < src.length - 1) stepped++;
    timed.push({ sec, y, mode });
  }
  // 2. a ramp that crosses a tempo change: a key where the tempo changes, on the ramp — inside one tempo a beat is a
  //    fixed share of a second, so the lane's straight line in beats is LightAct's straight line in time again
  const changes = (timing.tempoMap ?? []).slice(1).map((r) => r.start);
  const placed: TimedKey[] = [];
  let tempoKeys = 0;
  for (let i = 0; i < timed.length; i++) {
    const k = timed[i], next = timed[i + 1];
    placed.push(k);
    if (!next || k.mode !== 'linear' || next.sec <= k.sec) continue;
    for (const t of changes) {
      if (t <= k.sec + 1e-9 || t >= next.sec - 1e-9) continue;
      placed.push({ sec: t, y: k.y + (next.y - k.y) * ((t - k.sec) / (next.sec - k.sec)), mode: 'linear' });
      tempoKeys++;
    }
  }
  // 3. on the song's beats. LightAct may hold two keys at one time (a cut): a lane holds at most two keys a beat — the
  //    first and the last stay
  const keys: KfPoint[] = [];
  for (const t of placed) {
    const k: KfPoint = [beat6(secondsToBeat(timing, t.sec)), value6(t.y), t.mode];
    const n = keys.length;
    if (n >= 2 && keys[n - 1][0] === k[0] && keys[n - 2][0] === k[0]) keys[n - 1] = k;
    else keys.push(k);
  }
  return { keys, read: src.length, stepped, unknownModes, pastEnd, tempoKeys, songSeconds };
}

/** "37 keys · 3 stepped · 2 past the song's end left out" — what a LOG line and a result say about a read */
export function lightActKeysText(r: LaneFromLightAct): string {
  return [
    `${r.keys.length} key${r.keys.length === 1 ? '' : 's'}`,
    r.stepped ? `${r.stepped} stepped` : '',
    r.pastEnd ? `${r.pastEnd} past the song's end (${r.songSeconds.toFixed(2)} s) left out, its value there kept` : '',
    r.tempoKeys ? `${r.tempoKeys} added where the tempo changes inside a ramp, so it stays straight in time` : '',
    r.unknownModes ? `${r.unknownModes} with a mode whose playing was never measured, read as linear` : '',
  ].filter(Boolean).join(' · ');
}
