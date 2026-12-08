import { beforeEach, describe, expect, it } from 'vitest';
import { CHECKING_CHIP, chipOf, chipSignature, itemKey, orderShowItems, publishShowReport, useShowCheck, verdictOf, type ShowItem, type ShowReport } from './showCheckStore';

/** 0.39.0 SHOW CHECK: the store the top bar's chip reads — the verdict rule, the item key, a chip replaced only when it changes. */
const item = (over: Partial<ShowItem> = {}): ShowItem => ({
  key: 'k', id: 'x', area: 'PLAYBACK', severity: 'warning', title: 'Something', detail: 'a detail long enough to read on stage', subjects: [], fix: null, since: 0, state: 'counted', ...over,
});
const report = (items: ShowItem[], over: Partial<ShowReport> = {}): ShowReport => ({
  verdict: verdictOf(items), checkedAt: 1, deep: false, durationMs: 3, items, notChecked: [], checked: [], passed: 0, notApplicable: 0, factoryRoutes: 0,
  app: 'StruKture', platform: 'Windows', browser: false, hidden: false, show: 'Show', ...over,
});

beforeEach(() => { useShowCheck.setState({ report: null, chip: null, running: false, acks: {}, reportRev: 0, rev: 0 }); });

describe('SHOW CHECK verdict', () => {
  it('a counted problem is NOT READY, a counted warning NEEDS ATTENTION, anything else OK', () => {
    expect(verdictOf([])).toBe('OK');
    expect(verdictOf([item({ severity: 'problem' })])).toBe('NOT READY');
    expect(verdictOf([item({ severity: 'warning' }), item({ severity: 'problem', state: 'checking' })])).toBe('NEEDS ATTENTION');
    // notes, pending and acknowledged items never move it
    expect(verdictOf([item({ severity: 'info', state: 'note' }), item({ state: 'acknowledged' }), item({ severity: 'problem', state: 'checking' })])).toBe('OK');
    // a counted item whose check could not run this pass still counts, in the verdict and on the chip
    const stale = item({ severity: 'problem', stale: 'the window is minimised — live readings pause while it is' });
    expect(verdictOf([stale])).toBe('NOT READY');
    expect(chipOf(report([stale]))).toMatchObject({ verdict: 'NOT READY', problems: 1 });
  });

  it('the item key is the check, how bad, and the sorted subjects — never the detail', () => {
    expect(itemKey('tc-mtc-out', 'problem', [{ id: 'b' }, { id: 'a' }])).toBe('tc-mtc-out|problem|a,b');
    expect(itemKey('x', 'warning', [])).toBe('x|warning|');
    expect(itemKey('x', 'warning', [{ id: 'a' }])).not.toBe(itemKey('x', 'problem', [{ id: 'a' }]));
  });
});

describe('the chip', () => {
  it('counts what counts, the first three titles problems first, and carries no time or detail', () => {
    const r = report([
      item({ key: 'w1', title: 'W one' }), item({ key: 'p1', severity: 'problem', title: 'P one' }), item({ key: 'w2', title: 'W two' }),
      item({ key: 'w3', title: 'W three' }), item({ key: 'a', title: 'Acked', state: 'acknowledged' }), item({ key: 'n', severity: 'info', state: 'note', title: 'Note' }),
    ], { notChecked: [{ id: 'nc', area: 'MCP', title: 'x', why: 'y' }], checkedAt: 123456 });
    const chip = chipOf(r);
    expect(chip).toEqual({ verdict: 'NOT READY', problems: 1, warnings: 3, acknowledged: 1, notChecked: 1, top: ['P one', 'W one', 'W two'] });
    const sig = chipSignature(chip);
    expect(sig).not.toMatch(/123456|detail long enough/);
    // the same findings later, with other details: the same signature
    expect(chipSignature(chipOf({ ...r, checkedAt: 999, items: r.items.map((i) => ({ ...i, detail: 'other words entirely' })) }))).toBe(sig);
  });

  it('publishShowReport replaces the chip (a new object, rev + 1) only on a signature change; the report every time', () => {
    const r = report([item({ key: 'w1' })]);
    expect(publishShowReport(r, chipOf(r))).toBe(true);
    const s1 = useShowCheck.getState();
    expect(s1).toMatchObject({ rev: 1, reportRev: 1 });
    const r2 = report([item({ key: 'w1', detail: 'changed text, same finding' })], { checkedAt: 2 });
    expect(publishShowReport(r2, chipOf(r2))).toBe(false);
    const s2 = useShowCheck.getState();
    expect(s2.chip).toBe(s1.chip);
    expect(s2).toMatchObject({ rev: 1, reportRev: 2, report: r2 });
    const r3 = report([item({ key: 'p', severity: 'problem' })]);
    expect(publishShowReport(r3, chipOf(r3))).toBe(true);
    expect(useShowCheck.getState().chip).not.toBe(s1.chip);
    expect(useShowCheck.getState()).toMatchObject({ rev: 2, reportRev: 3 });
    // no project: hidden; first look: CHECKING
    publishShowReport(null, null);
    expect(useShowCheck.getState().chip).toBeNull();
    publishShowReport(null, CHECKING_CHIP);
    expect(useShowCheck.getState().chip).toEqual({ ...CHECKING_CHIP, verdict: null });
  });

  it('orders areas worst first, then AREA_ORDER; inside an area problems, warnings, notes, then by title', () => {
    const items = [
      item({ area: 'PROJECT', severity: 'info', title: 'a note' }), item({ area: 'MCP', severity: 'warning', title: 'b' }),
      item({ area: 'TIMECODE', severity: 'warning', title: 'z' }), item({ area: 'TIMECODE', severity: 'problem', title: 'y' }), item({ area: 'SONGS', severity: 'warning', title: 'a' }),
    ];
    expect(orderShowItems(items).map((i) => `${i.area}:${i.title}`)).toEqual(['TIMECODE:y', 'TIMECODE:z', 'SONGS:a', 'MCP:b', 'PROJECT:a note']);
  });
});
