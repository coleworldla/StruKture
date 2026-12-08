/**
 * DECK VIEWER's beat bar and rekordbox's phrases [0.37.0]: the beat in its bar, the bar, the phrase and the countdown to
 * the next, read off the beat grid at the playhead.
 */
import { describe, expect, it } from 'vitest';
import { barsBeats, beatState, beatTime, phraseFamily, phrasesFrom, type DeckPhrase } from './deckPhrases';
import { decodePlayerVisual } from './deckVisual';

/** 64 beats at 120 BPM from 0.25 s, a bar every four */
const beats = Array.from({ length: 64 }, (_, i) => 0.25 + i * 0.5);
const bars = beats.filter((_, i) => i % 4 === 0);
const reply = {
  mood: 1, bank: 3, endBeat: 65,
  list: [
    { beat: 1, kind: 1, label: 'Intro 1' },
    { beat: 17, kind: 2, label: 'Up 2', fill: 1, beatFill: 29 },
    { beat: 33, kind: 5, label: 'Chorus 1' },
  ],
};

describe('rekordbox phrases along the grid', () => {
  it('start on their grid beat and run to the next phrase (the last to the end of the track)', () => {
    const p = phrasesFrom(reply, beats, 32.25);
    expect(p.map((x) => [x.label, x.family, x.start, x.end])).toEqual([
      ['Intro 1', 'intro', 0.25, 8.25], ['Up 2', 'up', 8.25, 16.25], ['Chorus 1', 'chorus', 16.25, 32.25],
    ]);
    expect(p[1].fillAt).toBe(14.25);
    expect(p[0].fillAt).toBeNull();
    expect(phrasesFrom(null, beats, 30)).toEqual([]);
    expect(phrasesFrom(reply, [], 30)).toEqual([]);
  });

  it('name their family whatever their number', () => {
    expect(['Verse 3', 'Up 1', 'Down', 'Bridge', 'Outro 2', 'whatever'].map(phraseFamily)).toEqual(['verse', 'up', 'down', 'bridge', 'outro', 'phrase']);
    expect(beatTime(beats, 70, 40)).toBeCloseTo(beats[63] + 6 * 0.5, 6);          // past the grid (beat 64 is the last): on at its length
  });

  it('come with the player\'s waveform', () => {
    const v = decodePlayerVisual({ key: 'k', style: 'mono', entryBytes: 1, data: btoa('\x10\x20\x30'), beats, beatInBar: beats.map((_, i) => (i % 4) + 1), phrases: reply, durationSec: 32.25 });
    expect(v?.phrases?.map((p) => p.label)).toEqual(['Intro 1', 'Up 2', 'Chorus 1']);
  });
});

describe('the beat bar', () => {
  const phrases: DeckPhrase[] = phrasesFrom(reply, beats, 32.25);

  it('reads the beat in its bar, the bar and the phrase at the playhead', () => {
    const s = beatState({ beats, bars, phrases }, 9.3)!;                            // beat 19: bar 5, its 3rd beat
    expect([s.beat, s.bar, s.beatInBar, s.beatsInBar]).toEqual([19, 5, 3, 4]);
    expect(s.phase).toBeCloseTo(0.1, 6);
    expect(s.phrase).toEqual({ label: 'Up 2', family: 'up', fromRekordbox: true });
    expect([s.phraseBar, s.phraseBars, s.toNext]).toEqual([1, 4, 14]);
    expect(s.next).toEqual({ label: 'Chorus 1', family: 'chorus' });
    expect(s.inFill).toBe(false);
    expect(beatState({ beats, bars, phrases }, 14.3)!.inFill).toBe(true);           // past the fill's beat
  });

  it('counts down to the first phrase before it starts', () => {
    const late = phrasesFrom({ endBeat: 65, list: [{ beat: 5, kind: 1, label: 'Intro 1' }] }, beats, 32.25);
    const s = beatState({ beats, bars, phrases: late }, 0.3)!;
    expect(s.phrase).toBeNull();
    expect([s.toNext, s.next?.label]).toEqual([4, 'Intro 1']);
  });

  it('counts 16-bar phrases when rekordbox has none', () => {
    const long = Array.from({ length: 200 }, (_, i) => i * 0.5);
    const s = beatState({ beats: long, bars: long.filter((_, i) => i % 4 === 0) }, 34.0 + 0.5)!; // beat 70: bar 18, beat 2
    expect([s.bar, s.beatInBar]).toEqual([18, 2]);
    expect(s.phrase).toEqual({ label: 'Phrase 2', family: 'phrase', fromRekordbox: false });
    expect([s.phraseBar, s.phraseBars, s.toNext]).toEqual([2, 16, 59]);
    const last = beatState({ beats: long, bars: long.filter((_, i) => i % 4 === 0) }, 31.5)!;       // bar 16, beat 4
    expect(last.toNext).toBe(1);
    expect(beatState(null, 3)).toBeNull();
  });

  it('writes a countdown as bars.beats', () => {
    expect([barsBeats(9), barsBeats(4), barsBeats(0), barsBeats(7, 3)]).toEqual(['2.1', '1.0', '0.0', '2.1']);
  });
});
