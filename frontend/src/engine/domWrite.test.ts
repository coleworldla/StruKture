// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { setStyle, setText } from './domWrite';

const watch = (el: HTMLElement) => {
  const seen = new MutationObserver(() => {});
  seen.observe(el, { childList: true, characterData: true, attributes: true, subtree: true });
  return () => seen.takeRecords().length;
};

describe('setText', () => {
  it('writes a text once and leaves the page alone while it stays the same', () => {
    const el = document.createElement('span');
    const n = watch(el);
    setText(el, 'ARMED');
    expect(el.textContent).toBe('ARMED');
    expect(n()).toBe(1);
    for (let i = 0; i < 5; i++) setText(el, 'ARMED');
    expect(n()).toBe(0);
    setText(el, 'DONE');
    expect(el.textContent).toBe('DONE');
    expect(n()).toBe(1);
  });

  it('writes again when a render put another text there', () => {
    const el = document.createElement('span');
    setText(el, 'IN 0:04');
    el.textContent = 'ARMED';
    setText(el, 'IN 0:04');
    expect(el.textContent).toBe('IN 0:04');
  });

  it('replaces markup, and an empty text on an empty element writes nothing', () => {
    const el = document.createElement('span');
    const n = watch(el);
    setText(el, '');
    expect(n()).toBe(0);
    el.innerHTML = '<b>a</b> b';
    setText(el, 'plain');
    expect(el.innerHTML).toBe('plain');
    setText(el, '');
    expect(el.textContent).toBe('');
  });
});

describe('setStyle', () => {
  it('writes a value once, whatever the page rounds it to', () => {
    const el = document.createElement('div');
    const n = watch(el);
    setStyle(el, 'width', `${(1 / 3) * 100}%`);
    setStyle(el, 'color', '#6ee7b7');
    expect(n()).toBe(2);
    for (let i = 0; i < 5; i++) { setStyle(el, 'width', `${(1 / 3) * 100}%`); setStyle(el, 'color', '#6ee7b7'); }
    expect(n()).toBe(0);
    setStyle(el, 'width', '50%');
    expect(el.style.width).toBe('50%');
    expect(n()).toBe(1);
  });

  it('writes again when a render changed the style in between', () => {
    const el = document.createElement('div');
    setStyle(el, 'background', 'red');
    el.style.background = 'blue';
    setStyle(el, 'background', 'red');
    expect(el.style.background).toBe('red');
  });
});
