import { describe, expect, it } from 'vitest';
import { settingsRows, useSettings } from './settings';

/** Settings › LOOK › Waveform colour scheme [0.62.1]: the six new schemes and SECTIONS, for every song waveform. */
describe('Settings › LOOK › Waveform colour scheme', () => {
  const row = () => settingsRows('look', useSettings.getState()).find((r) => 'label' in r && r.label === 'Waveform colour scheme');

  it('offers the eleven named schemes, then SECTIONS', () => {
    const r = row();
    expect(r && r.kind === 'select').toBe(true);
    const names = r && r.kind === 'select' ? r.opts.map((o) => (typeof o === 'string' ? o : o.v)) : [];
    expect(names).toEqual(['Rekordbox Classic', 'Signal Pink', 'Ice', 'Heat', 'Mono', 'Neon', 'Sunset', 'Ocean', 'Ultraviolet', 'Gold', 'Fire & Ice', 'Sections']);
  });

  it('names the waveforms it colours and how, and what SECTIONS does', () => {
    const r = row();
    const desc = r && 'desc' in r ? String(r.desc) : '';
    for (const where of ['WAVEFORM', 'DECK VIEWER', 'timeline', 'overview', 'SHOTZ', 'KEYFRAMES', 'CUE LANES', 'STEMS', 'BPM editor']) expect(desc).toContain(where);
    expect(desc).toMatch(/every waveform the same way — lows, mids and highs/);   // [0.67.2]
    expect(desc).toMatch(/SECTIONS/);
  });
});
