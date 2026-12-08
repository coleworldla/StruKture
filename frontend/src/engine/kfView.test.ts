/**
 * 0.24.0 — KEYFRAMES FOLLOW: while playing zoomed in, the view pages so the playhead sits 10 % in whenever it leaves
 * the view (SIGNAL NOTES' page rule). It is off by default, and it HOLDS — never turns the page — while anything is
 * being laid under the pointer: a DRAW stroke maps px with the live offset and replaces every key between its ends,
 * so a page flip mid-stroke would erase a page of keys; a marquee would select the wrong keys; the right-click dialog
 * and the GENERATOR with RANGE = VIEW read the view when they act. A view moved by hand while playing that leaves the
 * playhead off screen suspends FOLLOW until the playhead is back in view or play starts again, with one log line; a
 * move that keeps it on screen pauses nothing (every wheel tick zoomed in around the playhead would log and flip the
 * chip otherwise). SNAP's switch writes both the live switch and the device pref and names the grid in its log line.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { followHeld, kfFollow, kfGridDiv, kfViewChangedByHand, setFollowHold, setKfFollowLogged, setKfSnapLogged, useKfFollowState } from './kfView';
import { E, setActiveSong, songDataFor } from './state';
import { kfUi } from './drawKf';
import { useTransport } from './clock';
import { useGenerator } from './generator';
import { useApp } from '@/store/app';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { logEntries } from '@/log/log';
import type { Analysis } from './analysis';

function fakeAnalysis(): Analysis {
  const n = 600;
  const flat = new Float32Array(n).fill(0.5);
  const C = { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat };
  // 64 beats at 120 BPM: beat = seconds × 2
  return { dur: 32, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 64 } as Analysis;
}

const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const logSince = (mark: number) => logEntries().filter((e) => e.id > mark).map((e) => e.msg);
const PAUSED_LINE = 'view FOLLOW paused — you moved the view; it picks up when the playhead is back in view or play starts again';

/** Zoom ×8 (8 beats of 64 in view) at the song's start, FOLLOW as asked, the transport playing. */
function zoomedIn(follow = true) {
  setKfPrefs({ kfFollow: follow });
  E.kfZoom = 8; E.kfOff = 0;
  useTransport.setState({ playing: true });
  kfFollow(1, true);                       // play is under way, the playhead (beat 2) in view
}

beforeEach(() => {
  const d = songDataFor('kf-view-follow');
  d.analysis = fakeAnalysis();
  setActiveSong('kf-view-follow');
  setKfPrefs({ kfFollow: false, kfGrid: '1/2', kfMagnets: { keys: false, playhead: false, section: false, loop: false, cues: false, hits: false } });
  kfFollow(0, false); kfFollow(0, true);   // a play start ends any suspension a test left behind…
  kfFollow(0, false);                      // …then stopped: the next playing frame is a fresh start
  useKfFollowState.setState({ suspended: false, held: false });
});

afterEach(() => {
  kfUi.drag = null; kfUi.marquee = null; kfUi.stroke = null; kfUi.bend = null; kfUi.boxDrag = null;
  setFollowHold(null);
  useApp.setState({ kfMenu: null });
  useGenerator.setState({ rangeMode: 'section' });
  document.body.innerHTML = '';
  useTransport.setState({ playing: false });
  kfFollow(0, false);
});

describe('KEYFRAMES FOLLOW pages the view along with the playhead', () => {
  it('is off by default: the view stays put however far the playhead runs', () => {
    expect(usePrefs.getState().kfFollow).toBe(false);
    zoomedIn(false);
    expect(kfFollow(20, true)).toBe(false);                            // beat 40, far outside 0–8
    expect(E.kfOff).toBe(0);
  });

  it('on, zoomed ×8 and playing past the view: the playhead lands 10 % in', () => {
    zoomedIn();
    expect(kfFollow(3, true)).toBe(false);                             // beat 6: still in view
    expect(E.kfOff).toBe(0);
    expect(kfFollow(20, true)).toBe(true);                             // beat 40
    expect(E.kfOff).toBeCloseTo(40 - 8 * 0.1, 9);
    expect(kfFollow(20.5, true)).toBe(false);                          // beat 41 is in the new page
    expect(kfFollow(3, true)).toBe(true);                              // a jump back pages back
    expect(E.kfOff).toBeCloseTo(6 - 0.8, 9);
  });

  it('never pages when stopped, at FIT, or with no song', () => {
    zoomedIn();
    expect(kfFollow(20, false)).toBe(false);
    expect(E.kfOff).toBe(0);
    E.kfZoom = 1;
    expect(kfFollow(20, true)).toBe(false);
    E.kfZoom = 8;
    setActiveSong(null);
    expect(kfFollow(20, true)).toBe(false);
  });
});

describe('FOLLOW holds while anything is laid under the pointer', () => {
  const holds: [string, () => void][] = [
    ['a key drag', () => { kfUi.drag = {} as never; }],
    ['a marquee', () => { kfUi.marquee = { x0: 0, y0: 0, x1: 10, y1: 10 }; }],
    ['a DRAW stroke', () => { kfUi.stroke = { trId: 'kt1' }; }],
    ['a bend', () => { kfUi.bend = { key: [0, 0] }; }],
    ['a box stretch', () => { kfUi.boxDrag = 'r'; }],
    ['the panel\'s own hold (a CURVE LAB drag, a middle-pan)', () => { setFollowHold(() => true); }],
    ['the right-click dialog', () => { useApp.setState({ kfMenu: { x: 0, y: 0, target: 'lane', trId: 'kt1', from: 'canvas' } }); }],
    ['the GENERATOR on screen with RANGE = VIEW', () => {
      useGenerator.setState({ rangeMode: 'view' });
      document.body.innerHTML = '<div data-panel-key="generator"></div>';
    }],
  ];
  for (const [name, hold] of holds) {
    it(`${name} holds the page, and it turns once let go`, () => {
      zoomedIn();
      hold();
      expect(followHeld()).toBe(true);
      expect(kfFollow(20, true)).toBe(false);
      expect(E.kfOff).toBe(0);
      expect(useKfFollowState.getState().held).toBe(true);
      kfUi.drag = null; kfUi.marquee = null; kfUi.stroke = null; kfUi.bend = null; kfUi.boxDrag = null;
      setFollowHold(null); useApp.setState({ kfMenu: null }); document.body.innerHTML = '';
      expect(followHeld()).toBe(false);
      expect(kfFollow(20, true)).toBe(true);
      expect(E.kfOff).toBeCloseTo(39.2, 9);
      expect(useKfFollowState.getState().held).toBe(false);
    });
  }

  it('the GENERATOR holds only with RANGE = VIEW and only while its panel is on screen', () => {
    useGenerator.setState({ rangeMode: 'view' });
    expect(followHeld()).toBe(false);                                  // not on screen
    document.body.innerHTML = '<div data-panel-key="generator"></div>';
    expect(followHeld()).toBe(true);
    useGenerator.setState({ rangeMode: 'section' });
    expect(followHeld()).toBe(false);
  });

  it('a registered hold that throws holds rather than turn the page', () => {
    zoomedIn();
    setFollowHold(() => { throw new Error('gone'); });
    expect(kfFollow(20, true)).toBe(false);
    expect(E.kfOff).toBe(0);
  });
});

describe('a view moved by hand while playing suspends FOLLOW — only when it leaves the playhead off screen', () => {
  /** Every change of the chip's FOLLOW ‖ state, in order. */
  function chipChanges() {
    const seen: boolean[] = [];
    const stop = useKfFollowState.subscribe((s, prev) => { if (s.suspended !== prev.suspended) seen.push(s.suspended); });
    return { seen, stop };
  }

  it('hand moves that keep the playhead on screen pause nothing: no line, never FOLLOW ‖, and it still pages when the playhead leaves', () => {
    zoomedIn();                                                        // view 0–8, the playhead at beat 2
    const mark = lastLogId();
    const chip = chipChanges();
    for (let i = 0; i < 10; i++) {
      E.kfOff = i * 0.1;                                               // a wheel tick: the view nudged a tenth of a beat
      kfViewChangedByHand();
      expect(useKfFollowState.getState().suspended).toBe(false);
      expect(kfFollow(1 + i * 0.02, true)).toBe(false);                // the next frame: the playhead near beat 2, on screen
    }
    chip.stop();
    expect(logSince(mark)).toEqual([]);
    expect(chip.seen).toEqual([]);
    expect(kfFollow(20, true)).toBe(true);                             // beat 40: FOLLOW turns the page as usual
    expect(E.kfOff).toBeCloseTo(39.2, 9);
  });

  it('a move that leaves the playhead off screen: one line, FOLLOW ‖ until it is back in view — no flicker, no page', () => {
    zoomedIn();
    const mark = lastLogId();
    const chip = chipChanges();
    for (let i = 0; i < 10; i++) {
      E.kfOff = 20 + i;                                                // panned away: the view 20–28, then on to 29–37
      kfViewChangedByHand();
      expect(kfFollow(1 + i * 0.1, true)).toBe(false);                 // the playhead (beat 2–3.8) off screen: FOLLOW waits
      expect(E.kfOff).toBe(20 + i);
      expect(useKfFollowState.getState().suspended).toBe(true);
    }
    expect(logSince(mark)).toEqual([PAUSED_LINE]);                     // once, when the suspension started
    expect(kfFollow(10, true)).toBe(false);                            // beat 20: still off screen
    expect(kfFollow(16, true)).toBe(false);                            // beat 32: back in view — resumes, nothing to page
    expect(useKfFollowState.getState().suspended).toBe(false);
    expect(chip.seen).toEqual([true, false]);
    chip.stop();
    expect(kfFollow(20, true)).toBe(true);                             // beat 40: pages again
    expect(E.kfOff).toBeCloseTo(39.2, 9);
    E.kfOff = 0;                                                       // a new move off the playhead: a new suspension, a new line
    kfViewChangedByHand();
    kfViewChangedByHand();
    expect(logSince(mark)).toEqual([PAUSED_LINE, PAUSED_LINE]);
  });

  it('play starting again resumes it', () => {
    zoomedIn();
    E.kfOff = 20;
    kfViewChangedByHand();
    expect(kfFollow(20, true)).toBe(false);
    expect(kfFollow(20, false)).toBe(false);                           // pause
    expect(useKfFollowState.getState().suspended).toBe(true);          // (still paused until play starts again)
    expect(kfFollow(20, true)).toBe(true);                             // play: FOLLOW picks up at once
    expect(useKfFollowState.getState().suspended).toBe(false);
    expect(E.kfOff).toBeCloseTo(39.2, 9);
  });

  it('FIT (the whole song in view) ends a suspension: the playhead is on screen', () => {
    zoomedIn();
    E.kfOff = 20;
    kfViewChangedByHand();
    expect(useKfFollowState.getState().suspended).toBe(true);
    E.kfZoom = 1; E.kfOff = 0;
    kfViewChangedByHand();                                             // FIT, by hand
    expect(kfFollow(2, true)).toBe(false);
    expect(useKfFollowState.getState().suspended).toBe(false);
  });

  it('a hand-moved view before the first playing frame still suspends this play', () => {
    setKfPrefs({ kfFollow: true });
    E.kfZoom = 8; E.kfOff = 20;                                        // the wheel beat the frame loop to it: the view off the playhead (beat 0)
    useTransport.setState({ playing: true });
    kfViewChangedByHand();
    expect(useKfFollowState.getState().suspended).toBe(true);
    expect(kfFollow(20, true)).toBe(false);
    expect(E.kfOff).toBe(20);
  });

  it('stopped, or with FOLLOW off, a hand-moved view suspends nothing and logs nothing', () => {
    setKfPrefs({ kfFollow: true });
    E.kfZoom = 8; E.kfOff = 20;                                        // the playhead (beat 0) off screen
    useTransport.setState({ playing: false });
    const mark = lastLogId();
    kfViewChangedByHand();
    expect(useKfFollowState.getState().suspended).toBe(false);
    setKfPrefs({ kfFollow: false });
    useTransport.setState({ playing: true });
    kfViewChangedByHand();
    expect(useKfFollowState.getState().suspended).toBe(false);
    expect(logSince(mark)).toEqual([]);
  });

  it('the FOLLOW chip writes the pref, clears a suspension and logs view FOLLOW, never a bare FOLLOW', () => {
    zoomedIn();
    E.kfOff = 20;
    kfViewChangedByHand();
    expect(useKfFollowState.getState().suspended).toBe(true);
    const mark = lastLogId();
    setKfFollowLogged(false);
    expect(usePrefs.getState().kfFollow).toBe(false);
    setKfFollowLogged(true);
    expect(usePrefs.getState().kfFollow).toBe(true);
    expect(useKfFollowState.getState().suspended).toBe(false);
    expect(logSince(mark)).toEqual([
      'view FOLLOW off — the view stays where you leave it',
      'view FOLLOW on — KEYFRAMES pages along with the playhead when zoomed in',
    ]);
    expect(kfFollow(20, true)).toBe(true);
  });
});

describe('SNAP and GRID', () => {
  it('setKfSnapLogged writes the live switch and the device pref, and names the grid and ticked targets', () => {
    const mark = lastLogId();
    setKfPrefs({ kfGrid: '1/4' });
    setKfSnapLogged(false);
    expect(useApp.getState().kfSnap).toBe(false);
    expect(usePrefs.getState().kfSnap).toBe(false);
    setKfSnapLogged(true);
    expect(useApp.getState().kfSnap).toBe(true);
    expect(usePrefs.getState().kfSnap).toBe(true);
    setKfPrefs({ kfMagnets: { keys: true, section: true } });
    setKfSnapLogged(true);
    expect(logSince(mark)).toEqual([
      'SNAP off — free placement (the 1/1000-beat grid)',
      'SNAP on · ¼ BEAT grid',
      'SNAP on · ¼ BEAT grid + KEYS, SECTIONS',
    ]);
  });

  it('kfGridDiv reads the device grid', () => {
    expect(kfGridDiv()).toBe(0.5);
    setKfPrefs({ kfGrid: '1/12' });
    expect(kfGridDiv()).toBeCloseTo(1 / 12, 12);
    setKfPrefs({ kfGrid: '4' });
    expect(kfGridDiv()).toBe(4);
  });
});
