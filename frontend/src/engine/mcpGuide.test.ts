import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleMcpRequest, resetFollowReads } from './mcp';
import { parseGuide, setGuideForTesting } from './guide';
import { useViewFocus } from './viewFocus';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { logEntries } from '@/log/log';
import { hasPanel } from '@/dock/tree';

/** 0.33.2: a model reads the guide this build ships before it walks someone through a panel — and the user sees which part. */
const guide = readFileSync(resolve(process.cwd(), '..', 'docs', 'USER_GUIDE.md'), 'utf8');
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { isError: r.isError, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};
const isOpen = (key: Parameters<typeof hasPanel>[1]) => { const d = useApp.getState().dock; return !!d.floats[key] || hasPanel(d.layout, key); };

beforeEach(() => {
  resetFollowReads();
  setGuideForTesting(guide);
  useApp.getState().choosePreset('STUDIO');
  usePrefs.setState({ mcpFollow: false });
  useViewFocus.setState({ guide: null });
});
afterAll(() => setGuideForTesting(null));

describe('get_guide', () => {
  it('a topic gives the best sections as Markdown, with their ids, more that matched and the panels they name', async () => {
    const r = (await call('get_guide', { topic: 'resolume live' })).value;
    expect(r.sections.length).toBeGreaterThan(0);
    for (const s of r.sections) expect(`${s.title} ${s.chapter}`).toMatch(/resolume/i);
    expect(r.anchor).toBe(r.sections[0].id);
    expect(r.sections[0].text).toContain('LIVE');
    expect(r.panels.map((p: { key: string }) => p.key)).toContain('resolumeTimeline');
    expect(Array.isArray(r.more)).toBe(true);
  });

  it('a section by id gives it whole (or cut, saying where the rest is); no arguments give the contents', async () => {
    const contents = (await call('get_guide')).value;
    const chapter = contents.chapters.find((c: { id: string }) => c.id === 'resolume-arena-browser-and-timeline');
    expect(chapter.sections.length).toBeGreaterThan(3);
    const whole = (await call('get_guide', { section: chapter.id, maxChars: 40000 })).value;
    expect(whole.section.title).toBe('Resolume Arena browser and timeline');
    expect(whole.subsections.map((s: { id: string }) => s.id)).toEqual(chapter.sections.map((s: { id: string }) => s.id));
    const cut = (await call('get_guide', { section: chapter.id, maxChars: 1500 })).value;
    expect(cut.section.text.length).toBeLessThan(1700);
    expect(cut.section.text).toContain(`get_guide { "section": "${chapter.id}"`);
    expect((await call('get_guide', { section: 'no-such-thing' })).isError).toBe(true);
    expect((await call('get_guide', { nope: 1 })).isError).toBe(true);
  });

  it('is a read the LOG lists; with FOLLOW THE MODEL the USER GUIDE panel opens at the section the model read', async () => {
    usePrefs.setState({ mcpFollow: true });
    const r = (await call('get_guide', { topic: 'deck sync network' })).value;
    await vi.waitFor(() => expect(isOpen('guide')).toBe(true));
    expect(useViewFocus.getState().guide).toEqual({ anchor: r.anchor });
    expect(logEntries().some((e) => e.src === 'mcp' && e.msg.startsWith('get_guide'))).toBe(true);
  });

  it('the same topic twice within a minute opens the guide once; another section opens it again; never the LOG [0.41.0]', async () => {
    resetFollowReads();
    usePrefs.setState({ mcpFollow: true });
    const r = (await call('get_guide', { topic: 'deck sync network' })).value;
    await vi.waitFor(() => expect(isOpen('guide')).toBe(true));
    expect(isOpen('log')).toBe(false);
    useApp.getState().closePanel('guide');
    useViewFocus.setState({ guide: null });
    await call('get_guide', { topic: 'deck sync network' });
    await new Promise((res) => setTimeout(res, 30));
    expect(isOpen('guide')).toBe(false);
    expect(useViewFocus.getState().guide).toBeNull();
    const other = (await call('get_guide', { topic: 'resolume live' })).value;
    expect(other.anchor).not.toBe(r.anchor);
    await vi.waitFor(() => expect(isOpen('guide')).toBe(true));
    expect(useViewFocus.getState().guide).toEqual({ anchor: other.anchor });
  });

  it('"unreal bridge" finds the UNREAL BRIDGE section and Settings › UNREAL BRIDGE, by the ids the guide gives their headings, and names the panel [0.41.0]', async () => {
    const all = parseGuide(guide);
    const section = all.find((s) => s.title.startsWith('UNREAL BRIDGE — '))!;
    const settings = all.find((s) => s.title === 'UNREAL BRIDGE' && s.chapterTitle === 'Settings reference')!;
    expect([section.depth, settings.depth]).toEqual([3, 3]);
    const r = (await call('get_guide', { topic: 'unreal bridge' })).value;
    const ids: string[] = r.sections.map((s: { id: string }) => s.id);
    // the Settings reference's short section and the walkthrough's own sections (its setup steps name both words most often)
    const inSection = (id: string) => id === section.id || all.find((s) => s.id === id)?.parentId === section.id;
    expect(ids).toContain(settings.id);
    expect(ids.filter(inSection).length).toBeGreaterThanOrEqual(1);
    expect(ids.every((id) => id === settings.id || inSection(id))).toBe(true);
    expect(r.anchor).toBe(ids[0]);
    expect(r.panels).toContainEqual(expect.objectContaining({ key: 'unreal' }));
    // the guide's own links to the walkthrough use its id, and a section id gives it whole
    expect(guide).toContain(`](#${section.id})`);
    expect((await call('get_guide', { section: section.id, maxChars: 40000 })).value.section.title).toBe(section.title);
  });

  it('"install unreal plugin" finds Install StruKture Link in Unreal first, inside the UNREAL BRIDGE section [0.41.1]', async () => {
    const all = parseGuide(guide);
    const install = all.find((s) => s.title === 'Install StruKture Link in Unreal')!;
    expect(install.parentId).toBe(all.find((s) => s.title.startsWith('UNREAL BRIDGE — '))!.id);
    for (const topic of ['install unreal plugin', 'how do I install StruKture Link in Unreal Engine', 'unreal plugin rebuild engine version']) {
      const r = (await call('get_guide', { topic })).value;
      expect([topic, r.anchor]).toEqual([topic, install.id]);
    }
    expect((await call('get_guide', { section: install.id, maxChars: 40000 })).value.section.text).toContain('Edit › Plugins');
  });

  it('"unreal crash virtual shadow maps" finds what helps with Unreal 5.8.3\'s renderer crash, in If Unreal does not connect [0.41.1]', async () => {
    const all = parseGuide(guide);
    const trouble = all.find((s) => s.title === 'If Unreal does not connect')!;
    for (const topic of ['unreal crash virtual shadow maps', 'Unreal crashes in BeginMarkPages']) {
      const r = (await call('get_guide', { topic })).value;
      expect([topic, r.anchor]).toEqual([topic, trouble.id]);
    }
    expect((await call('get_guide', { section: trouble.id, maxChars: 40000 })).value.section.text).toContain('r.Shadow.Virtual.Enable 0');
  });

  it('show { guide } opens the guide at a section', async () => {
    const r = (await call('show', { guide: 'resolume-arena-browser-and-timeline' })).value;
    expect(r).toMatchObject({ guide: 'resolume-arena-browser-and-timeline' });
    expect(isOpen('guide')).toBe(true);
    expect(useViewFocus.getState().guide).toEqual({ anchor: 'resolume-arena-browser-and-timeline' });
  });

  it('a build without the guide says so instead of guessing', async () => {
    setGuideForTesting(null);
    const r = await call('get_guide', { topic: 'resolume' });
    expect(r.isError).toBe(true);
    expect(r.value).toContain('no user guide');
  });
});
