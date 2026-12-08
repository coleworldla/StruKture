import { beforeEach, describe, expect, it } from 'vitest';
import { showInApp } from './mcpView';
import { useApp } from '@/store/app';

/** 0.39.0 — `show` brings the SET LIST into view: the drawer, a song's ⋯ menu, its TC OFFSET field (SHOW CHECK's SET TC OFFSET). */
let ids: string[] = [];
beforeEach(() => {
  useApp.setState({ songs: [], activeSong: 0, drawer: false, songMenu: -1, tcEditSong: -1, addMenu: true });
  for (const name of ['First', 'Second', 'Third']) useApp.getState().addSong({ name, dur: 10, bpm: 120, nEv: 0, source: '' }, { activate: false });
  ids = useApp.getState().songs.map((s) => s.id);
});

describe('show › setList', () => {
  it("'' opens the SET LIST drawer (and closes + PANEL's menu); an open drawer stays open", async () => {
    const r = await showInApp({ setList: '' });
    expect(useApp.getState()).toMatchObject({ drawer: true, addMenu: false, songMenu: -1 });
    expect(r).toMatchObject({ setList: '', notes: [] });
    await showInApp({ setList: '' });
    expect(useApp.getState().drawer).toBe(true);
  });

  it('a song id opens its ⋯ menu; setListTc its TC OFFSET field too — drawer closed or already open', async () => {
    await showInApp({ setList: ids[1] });
    expect(useApp.getState()).toMatchObject({ drawer: true, songMenu: 1, tcEditSong: -1 });
    await showInApp({ setList: ids[2], setListTc: true });
    expect(useApp.getState()).toMatchObject({ drawer: true, songMenu: 2, tcEditSong: 2 });
    useApp.setState({ drawer: false, songMenu: -1, tcEditSong: -1 });
    const r = await showInApp({ setList: ids[0], setListTc: true });
    expect(useApp.getState()).toMatchObject({ drawer: true, songMenu: 0, tcEditSong: 0 });
    expect(r.notes).toEqual([]);
  });

  it('a song that is not in the set list is a note, never a throw', async () => {
    const r = await showInApp({ setList: 'song_nope', setListTc: true });
    expect(r.notes).toEqual(['no song song_nope in the set list']);
    expect(r.setList).toBeUndefined();
    expect(useApp.getState()).toMatchObject({ drawer: true, songMenu: -1, tcEditSong: -1 });
  });
});
