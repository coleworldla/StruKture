/**
 * Every stylesheet is loaded into the one page, so a class styled in two files gets both rules — wherever it is used.
 * 0.59.0's CUE LANES wrote `.cl-body` (a column that scrolls) and CURVE LAB's own `.cl-body` (a row) became that column:
 * its editor stacked under the source list, its canvases sized the panel, the ResizeObserver redrawing them never settled,
 * and the desktop app hid the whole UI on the "ResizeObserver loop" error that followed. A new panel's classes get a prefix
 * of their own (CUE LANES: cln-).
 *
 * The classes below are styled in more than one file on purpose — a later stylesheet refining the same panel's rules. A
 * class that joins them is either another such refinement (add it here, in the same change that writes the rule) or
 * two panels sharing a name (rename the new one's).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SHARED_ON_PURPOSE = [
  'about-modal', 'addsong', 'cbtn', 'cl-midibtn', 'editor-view-menu', 'kf-canvas', 'kf-footer', 'kf-group', 'kf-track',
  'kf-tracks', 'kf-trow', 'kfm-num', 'md-body', 'menu', 'pf-btn', 'pstart', 'rt-foot', 'rt-meter', 'rt-pick',
  'rt-response-readout', 'scrim', 'sn-fbtn', 'sn-lane', 'song', 'tl-sec', 'topbar',
];

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? cssFiles(p) : f.endsWith('.css') ? [p] : []; });
}

/** class → the stylesheets with a rule about it (the selector's leading class, as `.cl-body canvas` is about cl-body) */
function classOwners(files: string[]): Map<string, Set<string>> {
  const owners = new Map<string, Set<string>>();
  for (const f of files) {
    const name = f.split(/[\\/]src[\\/]/)[1].replace(/\\/g, '/');
    const text = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of text.matchAll(/([^{}]+)\{/g)) {
      const selector = m[1].trim();
      if (selector.startsWith('@')) continue;
      for (const part of selector.split(',')) {
        const lead = part.trim().match(/^\.([A-Za-z0-9_-]+)/);
        if (!lead) continue;
        if (!owners.has(lead[1])) owners.set(lead[1], new Set());
        owners.get(lead[1])!.add(name);
      }
    }
  }
  return owners;
}

describe('the CSS classes', () => {
  const owners = classOwners(cssFiles(join(__dirname, '..')));

  it('are each styled in one stylesheet, but for the refinements listed here', () => {
    expect(owners.size).toBeGreaterThan(1000);
    const shared = [...owners].filter(([, files]) => files.size > 1).map(([cls, files]) => `${cls}: ${[...files].sort().join(', ')}`);
    const unexpected = shared.filter((line) => !SHARED_ON_PURPOSE.includes(line.split(':')[0]));
    expect(unexpected).toEqual([]);
  });

  it('keep CUE LANES off CURVE LAB\'s cl- names', () => {
    expect([...owners.get('cl-body') ?? []]).toEqual(['panels/panels.css']);
    expect([...owners.get('cl-dot') ?? []]).toEqual(['panels/panels.css']);
    const cueLanes = [...owners].filter(([, files]) => files.has('panels/cueLanes.css')).map(([cls]) => cls);
    expect(cueLanes.length).toBeGreaterThan(20);
    expect(cueLanes.filter((cls) => !cls.startsWith('cln-'))).toEqual([]);
  });

  it('list no refinement that has stopped being one', () => {
    const stale = SHARED_ON_PURPOSE.filter((cls) => (owners.get(cls)?.size ?? 0) < 2);
    expect(stale).toEqual([]);
  });
});
