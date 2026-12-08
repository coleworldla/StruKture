/**
 * The top bar fits itself [0.59.10] — the pure parts (the levels' attribute, which tabs go into » +N) and the measuring
 * loop on a bar whose widths the test sets: the fewest levels that fit, then the tabs from the last one back, never the
 * active one; nothing at all while the bar has no layout.
 */
import { describe, expect, it } from 'vitest';
import { fitAttr, fitTopBar, tabsToHide, TOP_BAR_FIT_LEVELS } from './topBarFit';

describe('the top bar fit', () => {
  it('data-fit lists the levels in force, so [data-fit~="n"] reads "level n or more"', () => {
    expect([fitAttr(0), fitAttr(1), fitAttr(3)]).toEqual([null, '1', '1 2 3']);
    expect(fitAttr(TOP_BAR_FIT_LEVELS)).toBe('1 2 3 4 5 6');
  });

  it('» +N takes tabs from the last one back until the excess is covered — never the active tab', () => {
    const tabs = ['STUDIO', 'ANALYZE', 'CUES', 'DJ', 'LA'].map((key) => ({ key, width: 60 }));
    expect(tabsToHide(tabs, 'STUDIO', 0)).toEqual([]);
    expect(tabsToHide(tabs, 'STUDIO', 1)).toEqual(['LA']);
    expect(tabsToHide(tabs, 'STUDIO', 63)).toEqual(['DJ', 'LA']);
    expect(tabsToHide(tabs, 'LA', 63)).toEqual(['CUES', 'DJ']);
    expect(tabsToHide(tabs, 'ANALYZE', 10_000)).toEqual(['STUDIO', 'CUES', 'DJ', 'LA']);
  });

  /** a bar of `room` px whose right side ends at `need(level)` — the widths each level leaves */
  function bar(room: number, need: (level: number) => number, tabs: string[], tabW = 60): HTMLElement {
    const el = document.createElement('div');
    el.className = 'topbar';
    el.innerHTML = `<div class="tabs">${tabs.map((k) => `<div class="tab" data-tab="${k}">${k}</div>`).join('')}</div><div class="topright"></div>`;
    document.body.appendChild(el);
    const level = () => (el.dataset.fit ? el.dataset.fit.split(' ').length : 0);
    Object.defineProperty(el, 'clientWidth', { get: () => room });
    el.getBoundingClientRect = () => ({ right: room } as DOMRect);
    el.querySelector<HTMLElement>('.topright')!.getBoundingClientRect = () => ({ right: need(level()) } as DOMRect);
    for (const t of el.querySelectorAll<HTMLElement>('.tab')) Object.defineProperty(t, 'offsetWidth', { get: () => tabW });
    return el;
  }

  it('takes the fewest levels that fit; with every level not enough, the tabs that do not fit go into » +N', () => {
    // each level gives back 50 px of a right side that ends at 1300
    const need = (l: number) => 1300 - l * 50;
    expect(fitTopBar(bar(1400, need, ['A', 'B']), 'A')).toEqual({ level: 0, hidden: [] });
    const three = bar(1160, need, ['A', 'B']);
    expect(fitTopBar(three, 'A')).toEqual({ level: 3, hidden: [] });
    expect(three.dataset.fit).toBe('1 2 3');
    // at level 6 the right side still ends 40 px out: 40 + » +N's 60 → two 60 px tabs, never the active B
    const short = bar(960, need, ['A', 'B', 'C', 'D'], 60);
    expect(fitTopBar(short, 'D')).toEqual({ level: 6, hidden: ['B', 'C'] });
    expect([...short.querySelectorAll('.tab.tab-out')].map((t) => t.textContent)).toEqual(['B', 'C']);
    // wider again: every tab back, no level
    const back = bar(1400, need, ['A', 'B', 'C', 'D']);
    back.querySelectorAll('.tab')[1].classList.add('tab-out');
    expect(fitTopBar(back, 'D')).toEqual({ level: 0, hidden: [] });
    expect(back.querySelectorAll('.tab-out')).toHaveLength(0);
    expect(back.dataset.fit).toBeUndefined();
  });

  it('nothing while the bar has no layout (a hidden window, a test\'s DOM): null, the bar left as it is', () => {
    const el = document.createElement('div');
    el.innerHTML = '<div class="tabs"></div><div class="topright"></div>';
    document.body.appendChild(el);
    expect(fitTopBar(el, 'A')).toBeNull();
    expect(el.dataset.fit).toBeUndefined();
  });
});
