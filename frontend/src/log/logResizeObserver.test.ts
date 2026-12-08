import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearLog, installLogHooks, isResizeObserverLoop, logEntries, useLog } from './log';

/**
 * 0.59.1: Chromium reports "ResizeObserver loop completed with undelivered notifications." as a window error, though
 * nothing threw. 0.59.0 logged it as a runtime ERROR (and the desktop app hid the whole UI for it); it is a LOG warning
 * now, repeats folded into one line, and a real error is still an error.
 */
const RO = 'ResizeObserver loop completed with undelivered notifications.';
const fire = (message: string) => window.dispatchEvent(new ErrorEvent('error', { message }));

beforeAll(() => { installLogHooks(); });
beforeEach(() => { clearLog(); vi.useRealTimers(); });

describe('the ResizeObserver loop notice [0.59.1]', () => {
  it('is told apart from errors by its message, in both spellings Chromium has used', () => {
    expect(isResizeObserverLoop(RO)).toBe(true);
    expect(isResizeObserverLoop('ResizeObserver loop limit exceeded')).toBe(true);
    expect(isResizeObserverLoop('TypeError: ResizeObserver loop is not a function')).toBe(false);
    expect(isResizeObserverLoop(undefined)).toBe(false);
  });

  it('goes into the LOG as a layout warning, not an error, and repeats fold into one line', async () => {
    fire(RO); fire(RO); fire(RO);
    const mine = logEntries().filter((e) => e.src === 'layout');
    expect(mine).toHaveLength(1);
    expect(mine[0].level).toBe('warn');
    expect(mine[0].msg).toMatch(/ResizeObserver loop.*×3$/);
    expect(mine[0].detail).toBe(RO);
    expect(logEntries().some((e) => e.level === 'error')).toBe(false);
    await new Promise((r) => setTimeout(r, 60));                       // the LOG's 40 ms flush
    expect(useLog.getState().errCount).toBe(0);
  });

  it('leaves a real window error a runtime error', () => {
    fire('Uncaught ReferenceError: x is not defined');
    const e = logEntries().at(-1)!;
    expect([e.level, e.src, e.msg]).toEqual(['error', 'runtime', 'Uncaught ReferenceError: x is not defined']);
  });
});
