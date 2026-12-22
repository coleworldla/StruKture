/** The README's panel table, its counts and its workspaces are the app's own: a new panel or workspace is not done until the README says so. */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PANEL_GROUPS } from '@/dock/panelCatalog';
import { PANEL_KEYS, PANEL_NAMES, PRESET_ORDER } from '@/dock/tree';
import { SETTINGS_TABS } from '@/settings/settings';

const readme = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../README.md'), 'utf8');
const flat = readme.replace(/\s+/g, ' ');
const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen'];

describe('README.md', () => {
  it('lists every panel in its group, in the app\'s order', () => {
    for (const g of PANEL_GROUPS) expect(readme).toContain(`| ${g.label} | ${g.panels.map((p) => PANEL_NAMES[p]).join(' · ')} |`);
    expect(flat).toContain(`any of its ${PANEL_KEYS.length} panels`);
  });
  it('names the factory workspaces', () => {
    const n = WORDS[PRESET_ORDER.length];
    expect(flat).toContain(`${n[0].toUpperCase()}${n.slice(1)} factory workspaces lay them out — ${PRESET_ORDER.join(', ')} —`);
  });
  it('names the Settings tabs', () => {
    const tabs = SETTINGS_TABS.map((t) => t[1]);
    expect(flat).toContain(`Settings has ${WORDS[tabs.length]} tabs: ${tabs.slice(0, -1).join(', ')} and ${tabs.at(-1)}.`);
  });
});
