/** A MIDI note's name, as ROUTING, an OVERRIDE and CUE OUT's map say it. A leaf: the settings rows read it at load. */
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
/** 60 = C3: 36 → 'C1', 37 → 'C#1' */
export function noteName(n: number): string {
  return `${NAMES[((n % 12) + 12) % 12]}${Math.floor(n / 12) - 2}`;
}
