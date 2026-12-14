import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logEntries } from '@/log/log';
import { useMcp } from './mcpStore';
import { revealTdComponent } from './tdStore';

// the host bridge: off as in a browser, unless a test turns it on (then its calls are recorded and answered as set)
const fn = vi.hoisted(() => ({ native: { v: false }, hostCalls: [] as unknown[][], answer: { ok: true } as { ok?: boolean; error?: string } }));
vi.mock('@/bridge/juce', async (orig) => {
  const real = await orig<typeof import('@/bridge/juce')>();
  return { ...real, isNative: () => fn.native.v, invoke: (async (name: string, args: unknown[] = []) => { if (!fn.native.v) return real.invoke(name, args); fn.hostCalls.push([name, ...args]); return fn.answer; }) as typeof real.invoke };
});

let from = 0;
const lines = () => logEntries().slice(from).filter((e) => e.src === 'touchdesigner').map((e) => [e.level, e.msg]);
const HELPERS = 'C:\\Program Files\\StruKture\\Helpers';

afterEach(() => { fn.native.v = false; fn.hostCalls.length = 0; fn.answer = { ok: true }; useMcp.setState({ scriptPath: '' }); });
beforeEach(() => { from = logEntries().length; });

describe('GET COMPONENT', () => {
  it('shows Helpers\\touchdesigner\\strukture_timeline.tox, beside the MCP script, in File Explorer and says so in the LOG', async () => {
    fn.native.v = true;
    useMcp.setState({ scriptPath: `${HELPERS}\\strukture_mcp.py` });
    await revealTdComponent();
    const tox = `${HELPERS}\\touchdesigner\\strukture_timeline.tox`;
    expect(fn.hostCalls).toEqual([['revealPath', tox]]);
    expect(lines()).toEqual([['info', `GET COMPONENT — ${tox} shown in File Explorer: drag it into the TouchDesigner project, save the project, and switch the component's Server on`]]);
  });

  it('says when the host could not show it', async () => {
    fn.native.v = true;
    fn.answer = { ok: false, error: 'no such file' };
    useMcp.setState({ scriptPath: `${HELPERS}\\strukture_mcp.py` });
    await revealTdComponent();
    expect(lines()).toEqual([['warn', `GET COMPONENT — could not show ${HELPERS}\\touchdesigner\\strukture_timeline.tox: no such file`]]);
  });

  it('in the browser, names where the component is instead of calling the host', async () => {
    await revealTdComponent();
    expect(fn.hostCalls).toEqual([]);
    expect(lines()).toHaveLength(1);
    expect(lines()[0][0]).toBe('warn');
    expect(lines()[0][1]).toContain('Helpers\\touchdesigner\\strukture_timeline.tox');
  });
});
