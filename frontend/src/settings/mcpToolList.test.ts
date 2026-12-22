import { afterEach, describe, expect, it } from 'vitest';
import { settingsRows, useSettings } from './settings';
import { usePrefs } from '@/persist/prefs';
import { toolList } from '@/engine/mcp';

/** Settings › MCP › Tools [0.64.0]: the tools a model connected now is offered — not the ones a switch keeps back. */
const listed = () => {
  const row = settingsRows('mcp', useSettings.getState()).find((r) => r.kind === 'note' && r.label.startsWith('Tools: ')) as { label: string };
  return row.label.slice('Tools: '.length).split(' · developer: ')[0].split(' · ');
};
afterEach(() => usePrefs.setState({ earshot: false }));

describe('Settings › MCP › Tools', () => {
  it('lists what tools/list answers, with EARSHOT off and on', () => {
    usePrefs.setState({ earshot: false });
    expect(listed()).toEqual(toolList(false).map((t) => t.name));
    expect(listed()).toContain('earshot_status');
    expect(listed()).not.toContain('earshot_describe');
    usePrefs.setState({ earshot: true });
    expect(listed()).toEqual(toolList(false).map((t) => t.name));
    expect(listed()).toContain('earshot_describe');
  });
});
