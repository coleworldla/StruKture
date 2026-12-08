/** Inline styles in the skin [0.36.0]: the JSX runtime's hook turns each colour in a DOM element's style into its token. */
import { describe, expect, it } from 'vitest';
import { installSkin } from './skin';
import { skinProps } from './skinProps';

describe('inline colours', () => {
  it('are left alone until the skin is installed (the tests)', () => {
    const props = { style: { color: '#e8eaf0' } };
    expect(skinProps('div', props)).toBe(props);
  });

  it('become skin tokens on DOM elements — the rest of the style and other props untouched', () => {
    installSkin();
    const props = { className: 'x', style: { color: '#e8eaf0', background: '#ff5c3314', border: '1px solid #262a35', width: '40%', opacity: 0.5 } };
    expect(skinProps('div', props)).toEqual({
      className: 'x',
      style: { color: 'var(--t-e8eaf0)', background: 'var(--k-ff5c3314)', border: '1px solid var(--k-262a35)', width: '40%', opacity: 0.5 },
    });
    expect(props.style.color).toBe('#e8eaf0');                                       // the caller's object is not touched
    const plain = { style: { width: '40%' } };
    expect(skinProps('div', plain)).toBe(plain);                                      // nothing to do: the same props
    const Comp = () => null;
    const theirs = { style: { color: '#e8eaf0' } };
    expect(skinProps(Comp, theirs)).toBe(theirs);                                     // a component's props are its own
  });

  it('keep dark text on an accent as text, but turn dark text on a grey background with it', () => {
    installSkin();
    expect(skinProps('div', { style: { color: '#0b0c0f', background: '#ff4d8f' } })).toEqual({ style: { color: 'var(--t-0b0c0f)', background: 'var(--k-ff4d8f)' } });
    expect(skinProps('div', { style: { color: '#0b0c0f', background: '#e8eaf0' } })).toEqual({ style: { color: 'var(--k-0b0c0f)', background: 'var(--k-e8eaf0)' } });
    expect(skinProps('div', { style: { color: '#ff4d8f', background: '#14161c' } })).toEqual({ style: { color: 'var(--t-ff4d8f)', background: 'var(--k-14161c)' } });
  });

  it('move from SVG paint attributes into the style (an attribute takes no var())', () => {
    installSkin();
    expect(skinProps('path', { d: 'M0 0', fill: '#ff4d8f', stroke: '#262a35' })).toEqual({ d: 'M0 0', style: { fill: 'var(--k-ff4d8f)', stroke: 'var(--k-262a35)' } });
    const grad = { fill: 'url(#g)' };
    expect(skinProps('rect', grad)).toBe(grad);
  });
});
