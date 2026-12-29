/**
 * The whole numbers an INT route sends [0.71.0].
 *
 * A lane is 0 to 1. LightAct takes a float control's OSC value as that share of its range, but a whole number's as the number
 * itself: measured in LightAct 4.18.0, an int of 300 sets a Width of 256 to 3840 to 300, 1 sets it to 256, and a float changes
 * nothing. So a route LINKed to such a control carries its numbers: a slider's min and max, or a menu's entries in order.
 * They belong to the address they were read for: a route sent somewhere else is 0 / 1 again, as every INT route without them.
 *
 * Inside ROUTING the value stays a 0 to 1 (meter, RESPONSE, GATE, OVERRIDE), standing on the number it means; only the wire
 * gets the number. Pure, imported by routing.ts and nothing it imports.
 */
export type RouteInts = { addr: string; min: number; max: number } | { addr: string; pick: number[] };

const MAX_SPAN = 1e6, MAX_PICK = 128;
const whole = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && Math.abs(n) <= 0x7fffffff;
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** The 0 to 1 that stands exactly on the whole number `v` means. A menu is cut into equal parts, as its lane is (`choiceBand`). */
export function intShare(v: number, ints?: RouteInts): number {
  if (!ints) return Math.round(v);
  if ('pick' in ints) { const n = ints.pick.length - 1; return Math.min(n, Math.floor(clamp01(v) * (n + 1))) / n; }
  const n = ints.max - ints.min;
  return Math.round(clamp01(v) * n) / n;
}

/** The number on the wire. */
export function wholeNumber(v: number, ints?: RouteInts): number {
  const s = intShare(v, ints);
  if (!ints) return s;
  return 'pick' in ints ? ints.pick[Math.round(s * (ints.pick.length - 1))] : ints.min + Math.round(s * (ints.max - ints.min));
}

export function intText(ints?: RouteInts): string {
  return !ints ? '0 / 1' : 'pick' in ints ? `${ints.pick.length} entries` : `${ints.min} to ${ints.max}`;
}

/** What a project or a template holds, or undefined when it makes no sense. */
export function validateRouteInts(value: unknown): RouteInts | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { addr, min, max, pick } = value as Record<string, unknown>;
  if (typeof addr !== 'string') return undefined;
  if (Array.isArray(pick)) return pick.length >= 2 && pick.length <= MAX_PICK && pick.every(whole) ? { addr, pick: [...pick] } : undefined;
  return whole(min) && whole(max) && max > min && max - min <= MAX_SPAN ? { addr, min, max } : undefined;
}
