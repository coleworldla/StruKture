import { describe, expect, it } from 'vitest';
import { applyTokens, color, lanePalette, size } from './tokens';

describe('design tokens', () => {
  it('exposes the spec accent and background layers', () => {
    expect(color.accent.base).toBe('#ff4d8f');
    expect(color.bg.panel).toBe('#0e0f13');
    expect(color.bg.border).toBe('#1c1f27');
    expect(size.topBar).toBe(40);
    expect(size.panelHeader).toBe(26);
    expect(lanePalette).toHaveLength(8);
  });

  it('installs CSS custom properties on the root element', () => {
    const el = document.createElement('div');
    applyTokens(el);
    expect(el.style.getPropertyValue('--c-accent-base')).toBe('#ff4d8f');
    expect(el.style.getPropertyValue('--c-bg-control-border')).toBe('#262a35');
    expect(el.style.getPropertyValue('--size-top-bar')).toBe('40px');
    expect(el.style.getPropertyValue('--lane-0')).toBe('#ff5c33');
  });
});
