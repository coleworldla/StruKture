/**
 * Every colour in the app's CSS is a skin token [0.36.0] — var(--k-<hex>), or var(--t-<hex>) for a text colour (`color:`):
 * a colour written as itself (#262a35, rgba(…)) would stay as it is in MIDDAY and LIGHT. Write a new one the same way —
 * the token is the colour as it looks in DARK.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? cssFiles(p) : f.endsWith('.css') ? [p] : []; });
}

describe('the CSS', () => {
  const files = cssFiles(join(__dirname, '..'));

  it('writes every colour as its skin token', () => {
    expect(files.length).toBeGreaterThan(20);
    const raw: string[] = [];
    for (const f of files) {
      const text = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/url\([^)]*\)/g, '').replace(/var\(--[kt]-[0-9a-f]+\)/g, '');
      for (const block of text.match(/\{[^{}]*\}/g) ?? []) {
        for (const m of block.match(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g) ?? []) raw.push(`${f.split(/[\\/]src[\\/]/)[1]}: ${m}`);
      }
    }
    expect(raw).toEqual([]);
  });

  it('names each token by a whole colour (6 hex digits, 8 with alpha)', () => {
    const bad = files.flatMap((f) => (readFileSync(f, 'utf8').match(/--[kt]-[0-9a-zA-Z]+/g) ?? []).filter((t) => !/^--[kt]-([0-9a-f]{6}|[0-9a-f]{8})$/.test(t)));
    expect(bad).toEqual([]);
  });

  it('colours text with text tokens and everything else with fill tokens', () => {
    const wrong: string[] = [];
    for (const f of files) {
      const text = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      for (const m of text.matchAll(/(^|[;{\s])([a-z-]+)\s*:([^;{}]*)/g)) {
        const isText = m[2] === 'color' || m[2] === 'caret-color' || m[2] === '-webkit-text-fill-color';
        if (isText ? /var\(--k-/.test(m[3]) : /var\(--t-/.test(m[3])) wrong.push(`${f.split(/[\\/]src[\\/]/)[1]}: ${m[2]}:${m[3].trim()}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});
