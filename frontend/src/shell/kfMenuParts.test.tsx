/**
 * 0.25.0 — the KEYFRAMES dialog's Row, Chip and Item live in shell/kfMenuParts.tsx, shared by the RANGE, moves, FILTER
 * and PREVIEW EXPORT bodies: moved out of KfMenus.tsx with the same markup, classes and props. A dialog asked for on a
 * sub-body it has no body for (FILTER on a lane, anything on a lane that is gone) closes itself — never an empty box
 * left holding the keyboard (the RANGE dialog is built in wave 2, the sub-bodies in wave 3).
 */
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Chip, Item, Row } from './kfMenuParts';
import { KfMenu } from './KfMenus';
import { useApp, type KfMenuState } from '@/store/app';
import { E, setActiveSong, songDataFor } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';

let root: Root | undefined;
let host: HTMLDivElement | undefined;
function render(el: ReactNode): HTMLDivElement {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(el); });
  return host;
}
const click = (el: Element | null) => { act(() => { (el as HTMLElement).click(); }); };

beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); });
afterEach(() => {
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  useApp.setState({ kfMenu: null });
  vi.unstubAllGlobals();
});

describe('Row, Chip and Item: the markup the dialog had', () => {
  it('a Row: its caption, then its chips', () => {
    const h = render(<Row cap="INTERPOLATION"><span>a</span><span>b</span></Row>);
    expect(h.innerHTML).toBe('<div class="kfm-row"><div class="kfm-rcap">INTERPOLATION</div><div class="kfm-chips"><span>a</span><span>b</span></div></div>');
  });

  it('a Chip: on / off / danger in its class, its title, and a click that is called — an off chip is not clickable', () => {
    const calls: string[] = [];
    const h = render(<>
      <Chip onClick={() => calls.push('plain')}>PLAIN</Chip>
      <Chip on title="Linear · 1" onClick={() => calls.push('on')}>LINEAR</Chip>
      <Chip off title="nothing to act on" onClick={() => calls.push('off')}>OFF</Chip>
      <Chip danger onClick={() => calls.push('danger')}>DELETE</Chip>
      <Chip on off danger onClick={() => calls.push('all')}>ALL</Chip>
    </>);
    expect(h.innerHTML).toBe(
      '<div class="kfm-chip">PLAIN</div>'
      + '<div class="kfm-chip on" title="Linear · 1">LINEAR</div>'
      + '<div class="kfm-chip off" title="nothing to act on">OFF</div>'
      + '<div class="kfm-chip danger">DELETE</div>'
      + '<div class="kfm-chip on off danger">ALL</div>');
    const chips = h.querySelectorAll('.kfm-chip');
    chips.forEach((c) => click(c));
    expect(calls).toEqual(['plain', 'on', 'danger']);
  });

  it('an Item: its icon and name in its colour (the default, `fg`, or greyed when off), its title, and a click — not when off', () => {
    const calls: string[] = [];
    const h = render(<>
      <Item icon="+" name="Add a key here" onClick={() => calls.push('add')} />
      <Item icon="⌫" name="Delete the lane" fg="#f36f7c" title="and its keys" onClick={() => calls.push('del')} />
      <Item icon="⎘" name="Paste" off title="nothing copied" onClick={() => calls.push('paste')} />
    </>);
    // data-help-title: the hover card names the item without its icon
    expect(h.innerHTML).toBe(
      '<div class="item" style="color: rgb(198, 203, 216);" data-help-title="Add a key here"><div class="ico">+</div>Add a key here</div>'
      + '<div class="item" style="color: rgb(243, 111, 124);" title="and its keys" data-help-title="Delete the lane"><div class="ico">⌫</div>Delete the lane</div>'
      + '<div class="item off" style="color: rgb(58, 63, 77);" title="nothing copied" data-help-title="Paste"><div class="ico">⎘</div>Paste</div>');
    h.querySelectorAll('.item').forEach((c) => click(c));
    expect(calls).toEqual(['add', 'del']);
  });
});

describe('a dialog whose body is not built yet closes itself', () => {
  function song() {
    const f = new Float32Array(900).fill(0.5);
    songDataFor('kf-parts').analysis = { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
      C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
      flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
      sections: [{ start: 0, end: 30, name: 'Verse', color: '#abcdef', e: 0.5 }] } as Analysis;
    setActiveSong('kf-parts');
    E.kfTracks = [{ id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[6, 0.2, 'linear'], [12, 0.6]] }];
    E.paramGroups = [];
    songDataFor('kf-parts').kfTracks = E.kfTracks;
  }
  const at = { x: 40, y: 40, from: 'canvas' as const };

  it('a RANGE dialog (on a lane or on no lane) is built now [wave 2]: it opens, and a RANGE sub-body with no range closes', () => {
    // (0.25.0 wave 2 — shell/KfRangeBody.tsx: the RANGE dialog renders before any lane lookup; kfRangeDialog.test pins it.
    // Wave 3 builds the sub-bodies: a RANGE one works on the range and goes with it — with a range it opens,
    // kfMenusMoves.test pins that)
    song();
    for (const trId of ['', 'dim']) {
      useApp.setState({ kfMenu: { ...at, target: 'range', trId, beat: 8 } });
      const h = render(<KfMenu />);
      expect(useApp.getState().kfMenu).not.toBeNull();
      expect(h.querySelector('.kfmenu')).not.toBeNull();
      act(() => { root!.unmount(); }); root = undefined; host?.remove(); host = undefined;
    }
    useApp.setState({ kfMenu: { ...at, target: 'range', trId: '', beat: 8, sub: 'repeat' } });
    const h = render(<KfMenu />);
    expect(useApp.getState().kfMenu).toBeNull();
    expect(h.querySelector('.kfmenu')).toBeNull();
    expect(h.querySelector('.kfscrim')).toBeNull();
  });

  it('the sub-bodies are built [wave 3]: on a LANE a move and PREVIEW EXPORT open; FILTER (a KEY\'s) closes, as does any sub on a lane that is gone', () => {
    // (0.25.0 wave 3 — the pin changed on purpose: a sub-body closed on every target until its body existed)
    song();
    // (a function of its own: TypeScript narrows the module's `host` inline, not across a call)
    const drop = () => { act(() => { root!.unmount(); }); root = undefined; host?.remove(); host = undefined; };
    const subs: NonNullable<KfMenuState['sub']>[] = ['loop', 'repeat', 'stutter', 'chase', 'preview'];
    for (const sub of subs) {
      useApp.setState({ kfMenu: { ...at, target: 'lane', trId: 'dim', sub } });
      const h = render(<KfMenu />);
      expect(useApp.getState().kfMenu, sub).not.toBeNull();
      expect(h.querySelector('.kfmenu'), sub).not.toBeNull();
      drop();
      useApp.setState({ kfMenu: { ...at, target: 'lane', trId: 'no-such-lane', sub } });
      const g = render(<KfMenu />);
      expect(useApp.getState().kfMenu, sub).toBeNull();
      expect(g.querySelector('.kfmenu'), sub).toBeNull();
      drop();
    }
    useApp.setState({ kfMenu: { ...at, target: 'lane', trId: 'dim', sub: 'filter' } });
    const f = render(<KfMenu />);
    expect(useApp.getState().kfMenu).toBeNull();
    expect(f.querySelector('.kfmenu')).toBeNull();
    drop();
    useApp.setState({ kfMenu: { ...at, target: 'lane', trId: 'dim' } });
    const h = render(<KfMenu />);
    expect(useApp.getState().kfMenu).not.toBeNull();
    expect(h.querySelector('.kfmenu')).not.toBeNull();
  });
});
