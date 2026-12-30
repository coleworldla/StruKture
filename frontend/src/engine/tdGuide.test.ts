import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseGuide, searchGuide } from './guide';

// (the tests run in frontend/)
const repo = resolve(process.cwd(), '..');
const markdown = readFileSync(resolve(repo, 'docs', 'USER_GUIDE.md'), 'utf8').replace(/\r\n/g, '\n');
const sections = parseGuide(markdown);
const TITLE = 'TOUCHDESIGNER BRIDGE — Strukture Timeline';
const section = sections.find((s) => s.title === TITLE && s.depth === 3);
const part = (title: string) => sections.find((s) => s.parentId === section?.id && s.title === title);

/** what the model and SHOW CHECK really have, read from their sources so a new tool or check needs its line here */
const TOOLS = [...readFileSync(resolve('src', 'engine', 'mcpTouchDesigner.ts'), 'utf8').matchAll(/name: '(touchdesigner_[a-z_]+)'/g)].map((m) => m[1]);
const CHECKS = [...readFileSync(resolve('src', 'engine', 'showChecks', 'integrations.ts'), 'utf8').matchAll(/id: '(td-[a-z-]+)'/g)].map((m) => m[1]);

describe('TOUCHDESIGNER BRIDGE in the user guide', () => {
  it('has its section in chapter 10, after the SHOTZ panel and before the BLENDER BRIDGE, the last one before chapter 11', () => {
    expect([section?.title, section?.depth, section?.id]).toEqual([TITLE, 3, 'touchdesigner-bridge--strukture-timeline']);
    const shotzPanel = sections.find((s) => s.depth === 3 && s.title.startsWith('SHOTZ panel — '))!;
    expect(section!.chapterId).toBe(shotzPanel.chapterId);
    expect(section!.chapterTitle).toMatch(/^10\. /);
    const threes = sections.filter((s) => s.depth === 3 && s.chapterId === section!.chapterId).map((s) => s.id);
    expect(threes.indexOf(section!.id)).toBe(threes.indexOf(shotzPanel.id) + 1);
    expect(threes.slice(threes.indexOf(section!.id) + 1)).toEqual(['blender-bridge--blender-follows-your-lanes-0720']);
    const at = markdown.indexOf(`\n### ${TITLE}\n`);
    expect(at).toBeGreaterThan(markdown.indexOf('\n### SHOTZ panel — '));
    expect(at).toBeLessThan(markdown.indexOf('\n## 11. '));
  });

  it('has its parts, in order', () => {
    expect(sections.filter((s) => s.parentId === section!.id).map((s) => [s.title, s.depth])).toEqual([
      'Run it', 'Put the component in TouchDesigner', 'Connect', 'Add scenes and set timecode', 'Bind lanes', 'Bake and Bake all', 'Thumbnails',
      'Playing from timecode', 'Taking over by hand', 'Moving a show to another computer', 'Over MCP', 'SHOW CHECK', 'When something is off',
    ].map((t) => [t, 4]));
  });

  it('is what a search for "touchdesigner bake" finds first', () => {
    expect(searchGuide(sections, 'touchdesigner bake', 8)[0].section.id).toBe(section!.id);
  });

  it('names every touchdesigner_ tool under Over MCP and every td- check under SHOW CHECK', () => {
    expect(TOOLS).toHaveLength(14);
    expect(CHECKS).toHaveLength(13);
    const mcp = part('Over MCP')!.own;
    for (const t of TOOLS) expect([t, mcp.includes(`**${t}**`)]).toEqual([t, true]);
    const check = part('SHOW CHECK')!.own;
    for (const c of CHECKS) expect([c, check.includes(`\`${c}\``)]).toEqual([c, true]);
  });

  it('names the panel\'s controls, the component, its folder and its parameters', () => {
    for (const must of ['⚙ CONNECTION', 'HOST', 'PORT', 'PIN', 'CONNECT', 'DISCONNECT', 'AUTO CONNECT', 'GET COMPONENT', 'Helpers\\touchdesigner', 'strukture_timeline.tox',
      'TOUCHDESIGNER PROJECT', 'CHOOSE…', 'OPEN IN TOUCHDESIGNER',
      '+ ADD SCENE', 'PICK…', 'NEW SCENE COMP', 'ADD SCENES FOR ALL SONGS', 'ADD SCENES NOW', 'from TD', 'START TC', 'SCENE COMP', 'TARGET', 'LINK', 'UNLINK', 'RANGE', 'CREATE LANES…', 'SHORTEN LANE NAMES', 'BAKE ALL', 'BAKE ALL AND REMOVE',
      'SEND TIMES', 'REMOVE', 'SET THUMBNAIL…', 'GRAB', 'PREVIEW IN TD', 'STOP PREVIEW', 'BAKED', 'STALE', 'INCOMPLETE', 'BAKE NOW', 'MOODS are not baked', 'NOT BAKED', 'NO LANES', 'NOT IN SET LIST', 'NO SCENE',
      'LOCKED', 'FREEWHEEL', 'LOST', 'INTERNAL', 'HELD', 'BY HAND', 'LTC/MTC', 'ART-NET', 'CHOP SECONDS', 'PROJECT', 'GLITCHES', 'LATENCY', 'MEASURE LATENCY', 'SET',
      'Show Rate', 'SHOW RATE', 'MATCH', 'Back to Timeline', '47940', 'All Adapters', 'Timecode OP', 'LTC In', 'MIDI In', 'DMX In',
      'TIMECODE OUT', 'NO ART-NET TC SENT', 'TURN ON ART-NET TC OUT', 'NO TIMECODE SENT', 'OPEN TIMECODE', 'Stalled TC', 'Between Scenes', 'Scenes Root', 'Template COMP', 'Output TOP', 'Open Display', '`strukture_timeline`', 'STANDBY'])
      expect([must, section!.text.includes(must)]).toEqual([must, true]);
  });

  it('has one row in the workflow table, and no address but this computer\'s from the SHOTZ BRIDGE to chapter 11', () => {
    const table = markdown.slice(markdown.indexOf('## Find the workflow you need'), markdown.indexOf('\n## ', markdown.indexOf('## Find the workflow you need') + 5));
    expect(table.split('\n').filter((l) => l.startsWith('| ') && l.includes(`](#${section!.id})`))).toHaveLength(1);
    const text = markdown.slice(markdown.indexOf('### SHOTZ BRIDGE — '), markdown.indexOf('\n## 11. '));
    expect([...text.matchAll(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g)].map((m) => m[0]).filter((a) => a !== '127.0.0.1')).toEqual([]);
  });
});
