/**
 * The top bar fits itself [0.59.10] — Cole: "please make the top bar dynamic resizing because this has been a constant
 * issue". Flex ratios kept getting it wrong (⚙ pushed off a 1710 px window in 0.59.8, the workspace tabs scrolled out of
 * sight in 0.59.9), so nothing in the bar shrinks on its own any more: this measures the bar and steps through the
 * compaction levels shell.css defines (data-fit), the fewest that make everything fit — and when even the last is not
 * enough, the tabs that do not fit go into » +N, from the last one back, never the active one.
 */

/** the compaction levels shell.css defines ([data-fit~="1"] … [data-fit~="6"]) */
export const TOP_BAR_FIT_LEVELS = 6;
/** the room » +N takes when it is not on screen to be measured (the tabs' gap included) */
const MORE_ROOM = 60;
/** the tabs' gap (shell.css .tabs) */
const TAB_GAP = 2;

export interface TopBarFit { level: number; hidden: string[] }

/** data-fit for a level: "1 2 … level" (CSS [data-fit~="n"] then reads "level n or more"); none at 0 */
export function fitAttr(level: number): string | null {
  return level > 0 ? Array.from({ length: level }, (_, i) => i + 1).join(' ') : null;
}

/**
 * The tabs that go into » +N for `excess` px too many (the room » +N needs counted in): from the last tab back, never
 * the active one — at most all but the active one.
 */
export function tabsToHide(tabs: readonly { key: string; width: number }[], active: string, excess: number): string[] {
  const out: string[] = [];
  let need = excess;
  for (let i = tabs.length - 1; i >= 0 && need > 0; i--) {
    if (tabs[i].key === active) continue;
    need -= tabs[i].width + TAB_GAP;
    out.unshift(tabs[i].key);
  }
  return out;
}

/**
 * Measure and fit `bar` (.topbar): the levels from 0 up until its right side ends inside the bar, then the tabs into
 * » +N if it still does not. Sets data-fit and each tab's tab-out itself (the caller keeps its own state in step with
 * `hidden`). Nothing while the bar has no layout (hidden, or a test's DOM): null.
 */
export function fitTopBar(bar: HTMLElement, active: string): TopBarFit | null {
  if (!bar.isConnected || bar.clientWidth <= 0) return null;
  const right = bar.querySelector<HTMLElement>('.topright');
  if (!right) return null;
  const tabs = [...bar.querySelectorAll<HTMLElement>('.tabs > .tab[data-tab]')];
  const more = bar.querySelector<HTMLElement>('.tabmore');
  const cs = getComputedStyle(bar);
  // » +N's own width when it is on screen, with the bar's gap before it
  const moreRoom = more && more.offsetWidth > 0 ? more.offsetWidth + (parseFloat(cs.columnGap) || 0) : MORE_ROOM;
  // measured with every tab in the bar and no » +N
  for (const t of tabs) t.classList.remove('tab-out');
  if (more) more.style.display = 'none';
  const padRight = parseFloat(cs.paddingRight) || 0;
  const excess = () => right.getBoundingClientRect().right - (bar.getBoundingClientRect().right - padRight);
  const set = (level: number) => {
    const v = fitAttr(level);
    if (v) bar.dataset.fit = v; else delete bar.dataset.fit;
  };
  let level = 0;
  set(0);
  while (level < TOP_BAR_FIT_LEVELS && excess() > 0.5) set(++level);
  const over = excess();
  const hidden = over > 0.5 ? tabsToHide(tabs.map((t) => ({ key: t.dataset.tab!, width: t.offsetWidth })), active, over + moreRoom) : [];
  for (const t of tabs) t.classList.toggle('tab-out', hidden.includes(t.dataset.tab!));
  if (more) more.style.display = '';
  return { level, hidden };
}
