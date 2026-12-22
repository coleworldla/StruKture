import { beforeEach, describe, expect, it } from 'vitest';
import { useApp } from './app';
import { useProject } from '@/engine/projectStore';
import { isFingerprintId } from '@/persist/hash';

beforeEach(() => {
  useApp.setState({ songs: [], activeSong: 0 });
  useProject.setState({ dirty: false });
});

describe('set list ids', () => {
  it('uses the library id when a fingerprint is known and a session id otherwise', () => {
    const app = useApp.getState();
    const a = app.addSong({ name: 'A', dur: 1, bpm: null, nEv: 0, source: 'a.wav' });
    const b = app.addSong({ name: 'B', dur: 1, bpm: null, nEv: 0, source: 'b.wav', id: 'song_ba7816bf8f01', fingerprint: { sha256: 'ba7816bf8f01' + 'a'.repeat(52), size: 3, durationSec: 1 } });
    const songs = useApp.getState().songs;
    expect(isFingerprintId(songs[a].id)).toBe(false);
    expect(songs[b].id).toBe('song_ba7816bf8f01');
    expect(songs[a].id).not.toBe(songs[b].id);
    expect(useApp.getState().activeSong).toBe(b);
    expect(useProject.getState().dirty).toBe(true);           // set-list changes are project changes
  });

  it('marks the project dirty on reorder, TC offset and removal', () => {
    const app = useApp.getState();
    app.addSong({ name: 'A', dur: 1, bpm: null, nEv: 0, source: 'a.wav' });
    app.addSong({ name: 'B', dur: 1, bpm: null, nEv: 0, source: 'b.wav' });
    useProject.setState({ dirty: false });
    useApp.getState().reorderSong(1, 0);
    expect(useApp.getState().songs.map((s) => s.name)).toEqual(['B', 'A']);
    expect(useProject.getState().dirty).toBe(true);
    useProject.setState({ dirty: false });
    useApp.getState().setSongTcOffset(0, '01:00:00:00');
    expect(useProject.getState().dirty).toBe(true);
    useProject.setState({ dirty: false });
    useApp.getState().removeSong(0);
    expect(useApp.getState().songs.map((s) => s.name)).toEqual(['A']);
    expect(useProject.getState().dirty).toBe(true);
  });

  it('a song let go where it was changes nothing, and a row that left the set meanwhile moves nothing [0.64.2]', () => {
    for (const name of ['A', 'B']) useApp.getState().addSong({ name, dur: 1, bpm: null, nEv: 0, source: '' });
    useProject.setState({ dirty: false });
    useApp.getState().reorderSong(0, 0);
    useApp.getState().reorderSong(0, 1);                    // the place right under it is its own
    useApp.getState().reorderSong(5, 0);
    expect(useApp.getState().songs.map((s) => s?.name)).toEqual(['A', 'B']);
    expect(useProject.getState().dirty).toBe(false);
  });
});
