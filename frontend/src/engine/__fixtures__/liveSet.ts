/**
 * live12-mini.als [0.53.0] — a small Live Set in the shape Live 12.4 writes (made up; no client's set is committed): six
 * locators out of time order (BETA 40, ALPHA 8, HIT 24, ALPHA x BETA 72, STOP 88, STOP 96 — beats), a tempo of 120 BPM
 * with a ramp over beats 32 → 40 (120 → 160) and a jump at beat 40 (160 → 100), 4/4; tracks arrangement (named
 * clips Intro 8–16, Verse & Hook 16–24, Chorus 24–28, chorus 28–32, Old idea 32–36 deactivated, Outro 40–56), Cues (a
 * looped clip 8–16 starting inside its loop, a deactivated clip), REFS (an audio clip and its Volume automation), FX
 * <Main> (Auto Filter, a rack macro "Brightness", a plug-in's "Size", Track On) and the return A-VERB.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { alsText, parseAls, type AlsSet } from '../ableton';

/** tests run from frontend/ */
export const LIVE_SET_FIXTURE = resolve(process.cwd(), 'src/engine/__fixtures__/live12-mini.als');
export const fixtureBytes = (): Uint8Array => new Uint8Array(readFileSync(LIVE_SET_FIXTURE));
export async function fixtureSet(): Promise<AlsSet> { return parseAls(await alsText(fixtureBytes())); }
/** seconds of beats 32 → 40 (k = 5 BPM a beat): 60 / k · ln(160 / 120) */
export const RAMP_SEC = 12 * Math.log(160 / 120);
