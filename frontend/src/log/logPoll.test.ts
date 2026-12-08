import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearLog, log, logEntries, logPoll, POLL_HOLD_MS } from './log';

/** 0.41.0 logPoll: a model polling a read is one LOG line per key, updated where it stands. */
const mine = () => logEntries().filter((e) => e.src === 'poll');

beforeEach(() => { clearLog(); });
afterEach(() => { vi.useRealTimers(); });

describe('logPoll [0.41.0]', () => {
  it('is updated in place when it is not the newest line: newest text, detail, ×N', () => {
    logPoll('info', 'poll', 'a', 'get_transport · 1 ms', '');
    log('info', 'other', 'a line after it');
    logPoll('info', 'poll', 'a', 'get_transport · 2 ms', '{"x":1}');
    logPoll('info', 'poll', 'b', 'get_keyframes · 3 ms');
    logPoll('info', 'poll', 'a', 'get_transport · 4 ms');
    expect(mine().map((e) => e.msg)).toEqual(['get_transport · 4 ms ×3', 'get_keyframes · 3 ms']);
    expect(logEntries().at(-1)!.msg).toBe('get_keyframes · 3 ms');            // the line stayed where it was
  });

  it('keeps the detail of the newest call', () => {
    logPoll('info', 'poll', 'a', 'x', '{"from":0}');
    logPoll('info', 'poll', 'a', 'x', '{"from":2}');
    expect(mine()[0].detail).toBe('{"from":2}');
  });

  it('starts a new line once the old one went a minute without an update', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-20T12:00:00Z'));
    logPoll('info', 'poll', 'a', 'get_decks · 1 ms');
    vi.setSystemTime(Date.now() + POLL_HOLD_MS - 1);
    logPoll('info', 'poll', 'a', 'get_decks · 1 ms');
    expect(mine().map((e) => e.msg)).toEqual(['get_decks · 1 ms ×2']);
    vi.setSystemTime(Date.now() + POLL_HOLD_MS);
    logPoll('info', 'poll', 'a', 'get_decks · 1 ms');
    expect(mine().map((e) => e.msg)).toEqual(['get_decks · 1 ms ×2', 'get_decks · 1 ms']);
  });

  it('starts a new line once the old one was shifted out of the 500 the LOG keeps', () => {
    logPoll('info', 'poll', 'a', 'get_song · 1 ms');
    for (let i = 0; i < 500; i++) log('info', 'other', `line ${i}`);
    expect(mine()).toHaveLength(0);
    logPoll('info', 'poll', 'a', 'get_song · 1 ms');
    expect(mine().map((e) => e.msg)).toEqual(['get_song · 1 ms']);
  });

  it('a refusal — another key, another level — is a line of its own', () => {
    logPoll('info', 'poll', 'a', 'ndi_frame · 1 ms');
    logPoll('warn', 'poll', 'a ✕ no source', 'ndi_frame · refused: no source');
    logPoll('warn', 'poll', 'a ✕ no source', 'ndi_frame · refused: no source');
    logPoll('info', 'poll', 'a', 'ndi_frame · 1 ms');
    expect(mine().map((e) => [e.level, e.msg])).toEqual([['info', 'ndi_frame · 1 ms ×2'], ['warn', 'ndi_frame · refused: no source ×2']]);
    // the same key at another level is a new line
    logPoll('warn', 'poll', 'a', 'ndi_frame · slow');
    expect(mine()).toHaveLength(3);
  });

  it('clearLog resets it: the next poll is a new line', () => {
    logPoll('info', 'poll', 'a', 'get_routes · 1 ms');
    logPoll('info', 'poll', 'a', 'get_routes · 1 ms');
    clearLog();
    logPoll('info', 'poll', 'a', 'get_routes · 1 ms');
    expect(mine().map((e) => e.msg)).toEqual(['get_routes · 1 ms']);
  });
});
