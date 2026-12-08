import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyMcpPlan, holdMcpPlan } from './reuseMcpPlans';

afterEach(() => vi.useRealTimers());
describe('MCP preview then apply', () => {
  it('does not write during preview, binds the kind, and consumes a token once', () => {
    const write = vi.fn(() => ({ changed: true }));
    const preview = holdMcpPlan('generator', { keys: [[0, 1]] }, { cost: { total: 2 } }, write);
    expect(write).not.toHaveBeenCalled();
    expect(() => applyMcpPlan('move', preview.planId, false)).toThrow(/kind/);
    expect(applyMcpPlan('generator', preview.planId, true)).toEqual({ changed: true });
    expect(write).toHaveBeenCalledExactlyOnceWith(true);
    expect(() => applyMcpPlan('generator', preview.planId, true)).toThrow(/expired/);
  });
  it('expires old tokens and bounds retention', () => {
    vi.useFakeTimers();
    const old = holdMcpPlan('move', {}, {}, () => ({}));
    vi.advanceTimersByTime(300001);
    expect(() => applyMcpPlan('move', old.planId, false)).toThrow(/expired/);
    const first = holdMcpPlan('move', {}, {}, () => ({}));
    for (let i = 0; i < 10; i++) holdMcpPlan('move', {}, {}, () => ({}));
    expect(() => applyMcpPlan('move', first.planId, false)).toThrow(/expired/);
  });
  it('keeps a refused token available for a corrected acknowledgement', () => {
    const plan = holdMcpPlan('move', {}, {}, allow => { if (!allow) throw new Error('cost needs acknowledgement'); return { changed: true }; });
    expect(() => applyMcpPlan('move', plan.planId, false)).toThrow(/acknowledgement/);
    expect(applyMcpPlan('move', plan.planId, true)).toEqual({ changed: true });
  });
});
