/**
 * The user guide over MCP [0.33.2]: get_guide reads the guide this build ships (guide.ts), so a model walking someone
 * through a panel follows the guide of the version they run instead of what it remembers. A read: it changes nothing;
 * the LOG lists it as every call, and with FOLLOW THE MODEL the USER GUIDE panel opens at the section the model read,
 * so the user reads along.
 */
import type { McpTool } from './mcp';
import type { GuideSection } from './guide';

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
const str = (description: string) => ({ type: 'string', description });
const num = (description: string) => ({ type: 'number', description });

export const GUIDE_DEFAULT_CHARS = 12000;
export const GUIDE_MAX_CHARS = 40000;

/** Text cut at a line end to fit `max` characters, saying where the rest is. */
export function clipGuideText(text: string, max: number, id: string): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const end = cut.lastIndexOf('\n');
  return `${end > max / 2 ? cut.slice(0, end) : cut}\n\n… (cut here — get_guide { "section": "${id}", "maxChars": ${GUIDE_MAX_CHARS} } has the rest)`;
}

export const GUIDE_TOOLS: McpTool[] = [
  {
    name: 'get_guide',
    description: 'Read the StruKture user guide that ships with this app — it is the guide of the installed version, so trust it over what you remember about StruKture. Call it BEFORE you walk someone through setting up or using a panel or a workflow (connecting Resolume Arena, DECK SYNC, ♪ MIDI → NOTES, an OSC route, the timecode …) and follow what it says. topic: what they want, in a few words ("resolume live", "deck sync network", "midi to notes"); section: a section id from an earlier result, for the whole section; neither: the contents (chapters and their sections). Returns the best sections as Markdown with their ids, more sections that matched, and the panels they name — open those with show. With Settings › MCP › FOLLOW THE MODEL on, the USER GUIDE panel opens at the section so the user reads along.',
    inputSchema: obj({
      topic: str('what the user wants to do or know, in a few words'),
      section: str('a section id (or exact heading) from an earlier get_guide result'),
      maxChars: num(`how much text at most (default ${GUIDE_DEFAULT_CHARS}, up to ${GUIDE_MAX_CHARS})`),
    }),
    run: async (a) => {
      for (const key of Object.keys(a)) if (!['topic', 'section', 'maxChars'].includes(key)) throw new Error(`unknown argument: ${key}`);
      const { loadGuide, searchGuide } = await import('./guide');
      const { PANEL_KEYS, PANEL_NAMES } = await import('@/dock/tree');
      const g = await loadGuide();
      if (!g) throw new Error('this build carries no user guide (a development build without it) — the online guide is https://github.com/coleworldla/StruKture/blob/main/docs/USER_GUIDE.md');
      const max = Math.max(1000, Math.min(GUIDE_MAX_CHARS, Math.round(Number(a.maxChars ?? GUIDE_DEFAULT_CHARS)) || GUIDE_DEFAULT_CHARS));
      const outline = (s: GuideSection) => ({ id: s.id, title: s.title, chapter: s.chapterTitle });
      const panelsIn = (text: string) => PANEL_KEYS.filter((k) => text.includes(PANEL_NAMES[k])).map((k) => ({ key: k, name: PANEL_NAMES[k] }));
      const children = (s: GuideSection) => g.sections.filter((x) => x.parentId === s.id).map(outline);

      if (a.section !== undefined) {
        const q = String(a.section).trim().replace(/^#/, '').toLowerCase();
        const s = g.sections.find((x) => x.id === q) ?? g.sections.find((x) => x.title.toLowerCase() === q);
        if (!s) throw new Error(`no section "${String(a.section)}" in the guide — get_guide with no arguments lists them, or pass a topic`);
        return { anchor: s.id, section: { ...outline(s), text: clipGuideText(s.text, max, s.id) }, subsections: children(s), panels: panelsIn(s.text) };
      }
      if (a.topic !== undefined) {
        const topic = String(a.topic).trim();
        const hits = searchGuide(g.sections, topic, 8);
        if (!hits.length) return { topic, sections: [], hint: 'nothing in the guide matched — try other words, or get_guide with no arguments for the contents' };
        const best = hits.slice(0, 3);
        const share = Math.floor(max / best.length);
        // a chapter gives its own opening (its sections are listed), a section gives everything under it
        const sections = best.map(({ section: s }) => ({ ...outline(s), text: clipGuideText(s.depth === 2 ? s.own : s.text, share, s.id), ...(s.depth === 2 ? { subsections: children(s) } : {}) }));
        return { anchor: best[0].section.id, topic, sections, more: hits.slice(3).map((h) => outline(h.section)), panels: panelsIn(sections.map((x) => x.text).join('\n')) };
      }
      return {
        chapters: g.sections.filter((s) => s.depth === 2).map((c) => ({ id: c.id, title: c.title, sections: children(c).map(({ id, title }) => ({ id, title })) })),
        hint: 'get_guide { topic } finds the sections for a question; get_guide { section: id } reads one whole',
      };
    },
  },
];
