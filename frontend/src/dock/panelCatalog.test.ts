import { describe, expect, it } from 'vitest';
import { PANEL_KEYS, type PanelKey } from './tree';
import { PANEL_DETAILS, PANEL_GROUPS, panelMatches } from './panelCatalog';

describe('panel catalogue', () => {
  it('classifies every registered panel exactly once and gives each a useful description', () => {
    const grouped = PANEL_GROUPS.flatMap((group) => group.panels);
    expect(grouped).toHaveLength(40);
    expect(new Set(grouped).size).toBe(grouped.length);
    expect([...grouped].sort()).toEqual([...PANEL_KEYS].sort());
    for (const key of PANEL_KEYS) {
      expect(PANEL_DETAILS[key].description.trim().length).toBeGreaterThan(15);
      expect(PANEL_DETAILS[key].keywords.trim()).not.toBe('');
    }
  });

  it('finds a panel by its current name, its legacy name and the task it performs', () => {
    const cases: [PanelKey, string][] = [
      ['resolume', 'OSC COMMANDS'], ['resolume', 'Resolume Arena'], ['resolume', 'network messages'],
      ['lyrics', 'transcribe words'], ['stems', 'separation vocals'], ['midi', 'piano roll'],
      ['library', 'saved moves'], ['library', 'snapshots'], ['timecode', 'SMPTE'],
      ['curves', 'envelope easing'], ['settracker', 'next song'], ['log', 'troubleshooting'],
      ['decksync', 'rekordbox'], ['decksync', 'CDJ'], ['decksync', 'pro dj link'],
      ['deckviewer', 'waveform'], ['deckviewer', 'DECK VIEWER'], ['deckviewer', 'dj decks live'],
      ['resolumeBrowser', 'transfer parameters'], ['resolumeTimeline', 'composition effects'],
      ['notch', 'NOTCH BRIDGE'], ['notch', 'render node'], ['notch', 'bake keyframes'],
      ['lightact', 'LIGHTACT BRIDGE'], ['lightact', 'LIGHTACT EXPORT'], ['lightact', 'export to light act'],
      ['showcheck', 'SHOW CHECK'], ['showcheck', 'is the show ready'], ['showcheck', 'pre-show'],
      // UNREAL BRIDGE [0.41.0]
      ['unreal', 'UNREAL BRIDGE'], ['unreal', 'level sequence'], ['unreal', 'unreal engine'], ['blender', 'BLENDER BRIDGE'], ['blender', 'blend'], ['blender', '3d scene'], ['disguise', 'DISGUISE BRIDGE'], ['disguise', 'designer'], ['disguise', 'd3'], ['shotz', 'SHOTZ'], ['shotz', 'camera cuts'], ['shotz', 'claude'],
      ['stagedesign', 'STAGE DESIGN'], ['stagedesign', 'fixture colour'], ['stagedesign', 'phasers'], ['stagedesign', 'dmx bake'],
      ['touchdesigner', 'TOUCHDESIGNER BRIDGE'], ['touchdesigner', 'strukture timeline'], ['touchdesigner', 'td scenes'], ['touchdesigner', 'bake thumbnail'],
      // CUE CALLER [0.45.0]
      ['cuecaller', 'CUE CALLER'], ['cuecaller', 'standby go'], ['cuecaller', 'stage manager'],
    ];
    for (const [key, query] of cases) expect(panelMatches(key, query), `${query} should find ${key}`).toBe(true);
  });

  it('lets the section name find every panel in that workflow', () => {
    for (const group of PANEL_GROUPS) {
      expect(PANEL_KEYS.filter((key) => panelMatches(key, group.label)).sort()).toEqual([...group.panels].sort());
    }
    expect(panelMatches('lyrics', 'song words')).toBe(true);
    expect(panelMatches('timecode', 'connections sync')).toBe(true);
  });

  it('ignores case and punctuation while requiring every search word', () => {
    expect(panelMatches('timecode', '  TiMe-CoDe  / SMPTE ')).toBe(true);
    expect(panelMatches('library', 'show: programming — snapshots')).toBe(true);
    expect(panelMatches('lyrics', 'words OSC')).toBe(false);
    expect(panelMatches('realtime', 'capture')).toBe(true);
    expect(panelMatches('live', 'capture')).toBe(false);
    expect(panelMatches('analysis', 'live input')).toBe(false);
  });

  it('shows every panel for an empty search and no panels for unmatched words', () => {
    for (const query of ['', '  ', ' — / & ']) {
      expect(PANEL_KEYS.filter((key) => panelMatches(key, query))).toEqual(PANEL_KEYS);
    }
    expect(PANEL_KEYS.filter((key) => panelMatches(key, 'unfindable panel'))).toEqual([]);
  });
});
