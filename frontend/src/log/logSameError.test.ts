/** A part of the frame loop that fails fails sixty times a second [0.64.0]: one LOG line that counts, not a LOG with nothing else in it. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearLog, installLogHooks, log, logEntries, useLog } from './log';

const silent = { error: vi.spyOn(console, 'error').mockImplementation(() => {}), warn: vi.spyOn(console, 'warn').mockImplementation(() => {}) };
beforeAll(() => installLogHooks());
beforeEach(() => clearLog());
afterAll(() => { silent.error.mockRestore(); silent.warn.mockRestore(); });
const lines = () => logEntries().filter((e) => e.src !== 'log').map((e) => `${e.level} ${e.src} · ${e.msg}`);

describe('the same error again and again', () => {
  it('counts on its own line, whatever comes between, and the rest of the LOG stays', () => {
    log('info', 'transport', 'play @ 0:12.00');
    for (let i = 0; i < 1000; i++) {
      console.error(new Error('no cue'));
      if (i % 2) console.error(new Error('no lane'));
      if (i === 500) log('info', 'cues', 'CUE CALLER — GO LIGHTING 4');
    }
    expect(lines()).toEqual(['info transport · play @ 0:12.00', 'error console · no cue ×1000', 'error console · no lane ×500', 'info cues · CUE CALLER — GO LIGHTING 4']);
  });

  it('counts once among the errors of the top bar', async () => {
    for (let i = 0; i < 50; i++) console.error(new Error('no cue'));
    console.warn('slow'); console.warn('slow');
    expect(lines()).toEqual(['error console · no cue ×50', 'warn console · slow ×2']);
    await new Promise((r) => setTimeout(r, 60));
    expect(useLog.getState().errCount).toBe(1);
  });

  it('an uncaught one and a rejected promise the same', () => {
    for (let i = 0; i < 3; i++) {
      window.dispatchEvent(new ErrorEvent('error', { message: 'gone', error: new Error('gone') }));
      window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: new Error('no answer') }));
    }
    expect(lines()).toEqual(['error runtime · gone ×3', 'error promise · no answer ×3']);
  });
});
