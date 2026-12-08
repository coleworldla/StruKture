/**
 * [0.59.9] The timecode outputs carry the TC offset of the song the clock's position is — never a set-list row picked
 * while its audio still decodes. Measured in the installed app: DECK SYNC switched to a deck whose song was not decoded,
 * the row moved first, and for ~250 ms LTC sent the new song's hour at the old deck's position (03:00:57 with the deck at
 * 03:01:07) before the reset.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TimecodeOutConfig } from './clock';

const sent: TimecodeOutConfig[] = [];
vi.mock('./clock', async (orig) => {
  const m = await orig<typeof import('./clock')>();
  return { ...m, setTimecodeOutput: (c: TimecodeOutConfig) => { sent.push(c); m.setTimecodeOutput(c); } };
});

import { useApp } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { setActiveSong } from './state';
import { endSongSwitch, noteSongSwitch } from './transportReading';
import { clockSong, outClockText } from './timecode';
import { startAudioOutput } from './audioOutput';
import { seekTo } from './clock';

let A = '', B = '';
beforeEach(() => {
  useSettings.getState().update('fps', '30');
  useApp.setState({ songs: [], activeSong: 0 });
  const i = useApp.getState().addSong({ name: 'Glow', dur: 200, bpm: 120, nEv: 0, source: '' });
  const j = useApp.getState().addSong({ name: 'Dark Water', dur: 200, bpm: 120, nEv: 0, source: '' }, { activate: false });
  useApp.getState().updateSong(i, { tcOffset: '01:00:00:00' });
  useApp.getState().updateSong(j, { tcOffset: '02:00:00:00' });
  A = useApp.getState().songs[i].id; B = useApp.getState().songs[j].id;
  setActiveSong(A);
  useApp.setState({ activeSong: i });
  seekTo(10);
});
afterEach(() => { endSongSwitch(B); setActiveSong(null); useApp.setState({ songs: [], activeSong: 0 }); });

describe('the song the timecode outputs carry [0.59.9]', () => {
  it('a row picked while its audio decodes moves nothing; from its playhead reset on it is the new song; the engine taking it changes nothing more', () => {
    useApp.setState({ activeSong: 1 });                       // the row is B, the clock still runs A
    expect(clockSong()?.id).toBe(A);
    expect(outClockText()).toBe('01:00:10:00');               // MTC / Art-Net and the LTC OUT tile: A's hour at A's position
    noteSongSwitch(B);                                        // activateSongNow, right before the reset
    expect(clockSong()?.id).toBe(B);
    expect(outClockText()).toBe('02:00:10:00');
    setActiveSong(B);
    expect(clockSong()?.id).toBe(B);
  });

  it('before the engine holds a song (a show opening) the row is the one', () => {
    setActiveSong(null);
    useApp.setState({ activeSong: 1 });
    expect(clockSong()?.id).toBe(B);
  });

  it('the page\'s LTC takes the new TC offset in the task of the reset — not when the row moved', () => {
    const stop = startAudioOutput();
    sent.length = 0;
    useApp.setState({ activeSong: 1 });                       // decode starts: the row moves
    expect(sent.map((c) => c.showOffsetSec)).toEqual([]);
    noteSongSwitch(B);                                        // the reset …
    useApp.setState({ activeSong: 1 });                       // … and activateSongNow sets the row again in the same task
    expect(sent.map((c) => c.showOffsetSec)).toEqual([7200]);
    setActiveSong(B);                                         // the engine takes it: the same offset, nothing sent
    expect(sent.length).toBe(1);
    stop();
  });
});
