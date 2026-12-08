import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * [0.62.0] The public app records no other program's output as labels, and has no TRAINING CAPTURE. The native capture
 * of the machine's own audio stays (audit tools and tests use it), so `datasetDir` is only refused in the UI.
 */
const repo = resolve(__dirname, '..', '..', '..');
const SELF = resolve(__filename);

const BOTH = /externalEvents|external_events|TRAINING CAPTURE/i;
const UI_ONLY = /datasetDir/i;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx?|cpp|h|mm|js|css)$/.test(name)) out.push(p);
  }
  return out;
}

function hits(root: string, re: RegExp): string[] {
  return walk(resolve(repo, root))
    .filter((p) => resolve(p) !== SELF)
    .filter((p) => re.test(readFileSync(p, 'utf8')))
    .map((p) => relative(repo, p).replace(/\\/g, '/'));
}

describe("no other program's events or TRAINING CAPTURE in the app [0.62.0]", () => {
  it("the UI has no other program's events, training capture or dataset options", () => {
    expect(hits('frontend/src', BOTH)).toEqual([]);
    expect(hits('frontend/src', UI_ONLY)).toEqual([]);
  });

  it("the native host has no other program's events (its own-audio capture stays)", () => {
    expect(hits('cpp/juce_app/src', BOTH)).toEqual([]);
  });
});
