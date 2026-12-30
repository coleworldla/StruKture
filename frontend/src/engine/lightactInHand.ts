/**
 * Who works on the project LightAct has open [0.72.0]: SEND TO OPEN LIGHTACT and MATCH TIMECODE both have LightAct save a copy
 * and open a new project, so only one of them does at a time, and the LIGHTACT BRIDGE does not take such a copy for a newer
 * show. On its own, without an import: lightactStore.ts reads it, and both of the others import that one.
 */
export type InHand = 'SEND TO OPEN LIGHTACT' | 'MATCH TIMECODE';
let who: InHand | null = null;
export const projectInHand = (): InHand | null => who;
/** Ask projectInHand() first. Returns what gives it back. */
export function takeProject(by: InHand): () => void {
  who = by;
  return () => { if (who === by) who = null; };
}
/** Why the other one has to wait, in words. */
export const inHandWords = (by: InHand): string => `${by} is at work${by === 'MATCH TIMECODE' ? ' (Settings › TRANSPORT)' : ' (LIGHTACT BRIDGE)'}: wait until it is done.`;
