import { describe, expect, it } from 'vitest';
import { defaultSettings, mergeSavedSettings, RETIRED_SETTINGS, settingsRows, useSettings, type Settings, type SettingsTab } from './settings';
import { useApp } from '@/store/app';
import { hasPanel } from '@/dock/tree';

const labels = (tab: SettingsTab) => settingsRows(tab, useSettings.getState()).map((r) => ('label' in r ? r.label : ''));

describe('settings that did nothing are gone', () => {
  it('no row shows them and the defaults carry none of them', () => {
    useSettings.getState().replace(defaultSettings());
    for (const k of RETIRED_SETTINGS) expect(k in defaultSettings()).toBe(false);
    expect(labels('audio')).not.toContain('Noise gate');
    expect(labels('audio')).not.toContain('Sample rate');
    expect(labels('audio')).not.toContain('Buffer size');
    expect(labels('midi')).not.toContain('Send MIDI clock');
    expect(labels('tc')).not.toContain('Pro DJ Link');
    expect(labels('tc')).not.toContain('StageLinQ');
  });

  it('a project saved with them opens cleanly and drops them, keeping everything else it saved', () => {
    const old = { ...defaultSettings(), oscMs: 33, midiOut: 'IAC Bus 1', gateDb: -30, sr: '96000', buf: '128', midiClk: true, pdj: true, slq: true } as Partial<Settings>;
    useSettings.getState().replace(mergeSavedSettings(defaultSettings(), old));
    const set = useSettings.getState().set as unknown as Record<string, unknown>;
    for (const k of RETIRED_SETTINGS) expect(k in set).toBe(false);
    expect(set.oscMs).toBe(33);
    expect(set.midiOut).toBe('IAC Bus 1');
    useSettings.getState().replace(defaultSettings());
  });

  it('DJ PROTOCOLS points at DECK SYNC: its action closes Settings and opens the DECK SYNC panel', () => {
    useApp.getState().openSettings(true);
    const go = settingsRows('tc', useSettings.getState()).find((r) => r.kind === 'action' && r.label === '→ DECK SYNC');
    expect(go).toBeTruthy();
    if (go?.kind === 'action') go.act();
    const { settingsOpen, dock } = useApp.getState();
    expect(settingsOpen).toBe(false);
    expect(hasPanel(dock.layout, 'decksync') || !!dock.floats.decksync).toBe(true);
  });
});
