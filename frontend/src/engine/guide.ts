/**
 * The user guide that ships with this build. The app build renders docs/USER_GUIDE.md into guide/StruKture-User-Guide.html
 * (shown offline by the USER GUIDE panel) and puts the Markdown beside it as guide/USER_GUIDE.md, which this reads for
 * the MCP's get_guide: the guide in sections by heading — with the same anchor ids the HTML gives them, so a section
 * found here opens there — and a word search over them.
 */
export const GUIDE_HTML = 'guide/StruKture-User-Guide.html';
export const GUIDE_MD = 'guide/USER_GUIDE.md';

export interface GuideSection {
  /** the anchor the HTML gives the heading (GitHub's rule, a -1, -2 … on repeats) */
  id: string;
  title: string;
  depth: number;
  /** the heading it sits under (none for a chapter) */
  parentId?: string;
  /** the chapter (## heading) it is in */
  chapterId: string;
  chapterTitle: string;
  /** the heading and what follows it, up to the next heading of the same or a higher level (sub-sections included) */
  text: string;
  /** the heading and what follows it, up to the next heading of any level */
  own: string;
}

/** A heading as the HTML build reads it: link text kept, emphasis and code marks dropped. */
const headingPlain = (text: string) => text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*`]/g, '');

/**
 * The sections of the guide's Markdown, from its first chapter on (the title and introduction before it are not one).
 * The ids follow scripts/build-user-guide.mjs exactly: lower case, punctuation and symbols dropped except - and _,
 * spaces to -, a counter on repeats — every heading of every level counted, as marked sees them (none in code blocks).
 */
export function parseGuide(markdown: string): GuideSection[] {
  const md = markdown.replace(/^﻿/, '').replace(/\r\n/g, '\n');
  const first = md.indexOf('\n## ');
  if (first < 0) return [];
  const lines = md.slice(first + 1).split('\n');
  const counts = new Map<string, number>();
  const slug = (text: string) => {
    const base = text.toLowerCase().replace(/[\p{P}\p{S}]/gu, (c) => (c === '-' || c === '_' ? c : '')).replace(/ /g, '-');
    const n = counts.get(base) || 0;
    counts.set(base, n + 1);
    return base + (n ? `-${n}` : '');
  };
  const heads: { line: number; depth: number; id: string; title: string }[] = [];
  let fence: string | null = null;
  lines.forEach((line, i) => {
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (f) { if (!fence) fence = f[1][0]; else if (f[1][0] === fence) fence = null; return; }
    if (fence) return;
    const h = /^(#{2,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (!h) return;
    const title = headingPlain(h[2]);
    heads.push({ line: i, depth: h[1].length, id: slug(title), title });
  });
  const out: GuideSection[] = [];
  let chapter = heads[0];
  const open: typeof heads = [];
  heads.forEach((h, k) => {
    if (h.depth === 2) chapter = h;
    while (open.length && open[open.length - 1].depth >= h.depth) open.pop();
    const parent = open[open.length - 1];
    open.push(h);
    const nextAny = k + 1 < heads.length ? heads[k + 1].line : lines.length;
    const nextSame = heads.slice(k + 1).find((x) => x.depth <= h.depth)?.line ?? lines.length;
    out.push({
      id: h.id, title: h.title, depth: h.depth, ...(parent ? { parentId: parent.id } : {}), chapterId: chapter.id, chapterTitle: chapter.title,
      text: lines.slice(h.line, nextSame).join('\n').trim(),
      own: lines.slice(h.line, nextAny).join('\n').trim(),
    });
  });
  return out;
}

const STOP = new Set(['the', 'a', 'an', 'and', 'or', 'to', 'of', 'in', 'on', 'for', 'with', 'how', 'do', 'does', 'i', 'my', 'is', 'it', 'up', 'set', 'setup', 'use', 'using', 'what', 'can', 'panel', 'strukture', 'from', 'into', 'by', 'at']);
/** The words of a question worth looking for: lower case, without the little ones and "how do I set up the panel". */
export function guideWords(query: string): string[] {
  return [...new Set(query.toLowerCase().split(/[^\p{L}\p{N}·]+/u).filter((w) => w.length > 1 && !STOP.has(w)))];
}
const count = (hay: string, w: string) => { let n = 0, i = hay.indexOf(w); while (i >= 0 && n < 6) { n++; i = hay.indexOf(w, i + w.length); } return n; };

/**
 * The sections that answer `query`, best first: a word in the heading counts most, then in the chapter's title, then
 * how often it appears in the section's own text; a section with every word of the question is worth half again.
 */
export function searchGuide(sections: readonly GuideSection[], query: string, limit = 3): { section: GuideSection; score: number }[] {
  const words = guideWords(query);
  if (!words.length) return [];
  const scored = sections.map((section) => {
    const title = section.title.toLowerCase(), chapter = section.chapterTitle.toLowerCase(), own = section.own.toLowerCase();
    let score = 0, all = true;
    for (const w of words) {
      const s = (title.includes(w) ? 8 : 0) + (chapter.includes(w) ? 2 : 0) + count(own, w);
      if (!s) all = false;
      score += s;
    }
    return { section, score: all ? score * 1.5 : score };
  }).filter((x) => x.score > 0);
  return scored.sort((a, b) => b.score - a.score || a.section.depth - b.section.depth).slice(0, limit);
}

let cache: { markdown: string; sections: GuideSection[] } | null = null;
let override: string | null = null;
/** Tests hand the guide in (there is no build output to fetch). */
export function setGuideForTesting(markdown: string | null): void { override = markdown; cache = null; }

/** The guide this build ships, parsed once. Null when it is not in the build (a dev server without the plugin). */
export async function loadGuide(): Promise<{ markdown: string; sections: GuideSection[] } | null> {
  if (cache) return cache;
  let markdown = override;
  if (markdown == null) {
    try {
      const r = await fetch(GUIDE_MD);
      if (!r.ok) return null;
      markdown = await r.text();
    } catch { return null; }
  }
  const sections = parseGuide(markdown);
  if (!sections.length) return null;
  cache = { markdown, sections };
  return cache;
}
