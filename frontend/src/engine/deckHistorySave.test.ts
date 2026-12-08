/**
 * DECK HISTORY › SAVE [0.37.0], with the desktop host: the request the host gets, the progress it reports, and the entry
 * kept and pointing at the saved file when it is done.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const calls: { name: string; args: unknown[] }[] = [];
let status: unknown = { ok: true, jobs: [] };
vi.mock('@/bridge/juce', async (orig) => ({
  ...(await orig<typeof import('@/bridge/juce')>()),
  isNative: () => true,
  invoke: vi.fn(async (name: string, args: unknown[]) => {
    calls.push({ name, args });
    if (name === 'djLinkSaveTrack') return { ok: true, id: 7 };
    if (name === 'djLinkSaveStatus') return status;
    return { ok: true };
  }),
}));

const { cannotSave, resetDeckHistoryForTest, saveEntry, useDeckHistory } = await import('./deckHistory');
type Entry = import('./deckHistory').DeckHistoryEntry;

const entry = (over: Partial<Entry> = {}): Entry => ({
  id: 'e1', at: 0, lastAt: 0, playedSec: 30, player: 2, deck: 'DECK 2', title: 'Nightcall', artist: 'Kavinsky', album: '', genre: '', key: '8A', bpm: 91, durationSec: 258,
  trackKey: 'k', rekordboxId: 77, slot: 3, trackType: 1, sourcePlayer: 3, sourceIp: '192.168.1.23', filePath: '', art: null, songId: null, kept: false, savedPath: null, ...over,
});

beforeEach(() => { calls.length = 0; resetDeckHistoryForTest(); vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); resetDeckHistoryForTest(); });

describe('SAVE with the desktop host', () => {
  it('refuses what a player does not share', () => {
    expect(cannotSave(entry({ slot: 4 }))).toContain('rekordbox on a laptop');
    expect(cannotSave(entry({ slot: 1 }))).toContain('USB stick or SD card');
    expect(cannotSave(entry({ sourceIp: '' }))).toContain('not known');
    expect(cannotSave(entry())).toBe('');
  });

  it('asks the host to copy the file, follows its progress and keeps the entry with the saved path', async () => {
    useDeckHistory.setState({ entries: [entry()] });
    expect(await saveEntry('e1')).toBe(true);
    const ask = calls.find((c) => c.name === 'djLinkSaveTrack')!.args[0] as Record<string, unknown>;
    expect(ask).toMatchObject({ ip: '192.168.1.23', sourcePlayer: 3, slot: 3, trackType: 1, rekordboxId: 77, name: 'Kavinsky - Nightcall', title: 'Nightcall' });
    expect(String(ask.folder)).toMatch(/Saved Tracks$/);
    expect(useDeckHistory.getState().entries[0].kept).toBe(true);

    status = { ok: true, jobs: [{ id: 7, title: 'Nightcall', state: 'running', done: 500, total: 1000, path: '', filePath: '/Contents/Kavinsky/Nightcall.mp3', error: '' }] };
    await vi.advanceTimersByTimeAsync(450);
    expect(useDeckHistory.getState().saving.e1).toMatchObject({ state: 'running', done: 500, total: 1000 });

    status = { ok: true, jobs: [{ id: 7, title: 'Nightcall', state: 'done', done: 1000, total: 1000, path: 'C:\\StruKture\\Saved Tracks\\Kavinsky - Nightcall.mp3', filePath: '/Contents/Kavinsky/Nightcall.mp3', error: '' }] };
    await vi.advanceTimersByTimeAsync(450);
    const e = useDeckHistory.getState().entries[0];
    expect(e.savedPath).toBe('C:\\StruKture\\Saved Tracks\\Kavinsky - Nightcall.mp3');
    expect(e.filePath).toBe('/Contents/Kavinsky/Nightcall.mp3');
  });
});
