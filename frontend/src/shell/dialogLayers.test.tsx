/**
 * 0.23.1 W5 — KEYBOARD SHORTCUTS opened UNDER the start screen. Its scrim took z-index 130 from .about-scrim, the
 * start screen (.pstart) is 200 and shows at every launch, so Edit › / Help › Keyboard Shortcuts… looked dead there
 * (and the hidden dialog held Esc); Help › About had the same problem. Both sit at 210 now, as the package dialog
 * (.pkg-scrim, 0.22.5) — still under the KEYFRAMES right-click dialog and the menus that must stay above them.
 * jsdom applies no stylesheet, so the rules are read from the CSS the app ships.
 */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { KeyboardShortcutsDialog, closeShortcuts, openShortcuts } from './KeyboardShortcutsDialog';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Every z-index a stylesheet gives `selector` (a rule whose selector list names it exactly). */
function zIndexes(file: string, selector: string): number[] {
  const css = readFileSync(join(SRC, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const out: number[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    if (!m[1].split(',').map((s) => s.trim()).includes(selector)) continue;
    const z = /z-index:\s*(-?\d+)/.exec(m[2]);
    if (z) out.push(Number(z[1]));
  }
  return out;
}

describe('W5: KEYBOARD SHORTCUTS and About sit above the start screen', () => {
  const start = zIndexes('shell/project.css', '.pstart');
  const kfDialog = zIndexes('panels/panels-m10.css', '.scrim.kfscrim');

  it('the reference layers are where the fix assumes them', () => {
    expect(start).toEqual([200]);
    expect(kfDialog).toEqual([99990]);
    expect(zIndexes('shell/shell.css', '.pkg-scrim')).toEqual([210]);
  });

  it('.ks-scrim and .about-scrim are above .pstart and below the right-click dialog', () => {
    for (const [file, sel] of [['shell/keyboardShortcuts.css', '.ks-scrim'], ['shell/shell.css', '.about-scrim']] as const) {
      const z = zIndexes(file, sel);
      expect(z, `${sel} in ${file}`).not.toEqual([]);
      for (const v of z) {
        expect(v, sel).toBeGreaterThan(start[0]);
        expect(v, sel).toBeLessThan(kfDialog[0]);
      }
    }
  });

  it('the dialog draws its scrim with both classes (and .st-scrim, so the keys know it is up)', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div'); document.body.appendChild(host);
    const root = createRoot(host);
    act(() => { root.render(<KeyboardShortcutsDialog />); });
    act(() => { openShortcuts(); });
    const scrim = document.querySelector('.ks-scrim');
    expect(scrim?.classList.contains('about-scrim')).toBe(true);
    expect(scrim?.classList.contains('st-scrim')).toBe(true);
    act(() => { closeShortcuts(); });
    act(() => { root.unmount(); }); host.remove();
    vi.unstubAllGlobals();
  });
});
