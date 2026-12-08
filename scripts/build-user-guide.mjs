/**
 * Build the self-contained browser guide from docs/USER_GUIDE.md.
 *
 *   node scripts/build-user-guide.mjs [out.html]      (default: dist/docs/StruKture-User-Guide.html)
 *
 * The app build calls buildUserGuide() too (frontend/vite.config.ts): every installer carries the guide of its own
 * version, offline, in the USER GUIDE panel — and the Markdown beside it, which the MCP's get_guide reads.
 * Needs marked (a frontend devDependency; STRUKTURE_DOCS_NODE_MODULES points elsewhere if it is not there).
 * No network access, package installation, or external assets are used by the build.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const defaultRepo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

async function loadMarked(repo) {
  const moduleRoots = [process.env.STRUKTURE_DOCS_NODE_MODULES, path.join(repo, 'frontend', 'node_modules')].filter(Boolean);
  let markedPath;
  try { markedPath = require.resolve('marked', {paths: moduleRoots}); }
  catch { throw new Error('marked was not found. Set STRUKTURE_DOCS_NODE_MODULES to a node_modules folder containing marked.'); }
  return import(pathToFileURL(markedPath).href);
}

/** The guide as one HTML file, with the Markdown it was built from, its chapters and headings and the app version. */
export async function buildUserGuide(repo = defaultRepo) {
  const { Marked, Renderer } = await loadMarked(repo);
  const markdownPath = path.join(repo, 'docs', 'USER_GUIDE.md');
  const markdown = (await readFile(markdownPath, 'utf8')).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const template = await readFile(path.join(repo, 'docs', 'user-guide.template.html'), 'utf8');
  const firstChapter = markdown.indexOf('\n## ');
  if (firstChapter < 0) throw new Error('The guide has no chapter headings.');
  const introduction = markdown.slice(markdown.indexOf('\n') + 1, firstChapter).trim();
  const content = markdown.slice(firstChapter + 1);
  const escape = text => String(text).replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));

  // Match GitHub heading anchors, including duplicate-heading suffixes.
  const counts = new Map();
  const headings = [];
  let sectionOpen = false;
  const slug = text => {
    const base = text.toLowerCase().replace(/[\p{P}\p{S}]/gu, c => c === '-' || c === '_' ? c : '').replace(/ /g, '-');
    const count = counts.get(base) || 0; counts.set(base, count + 1);
    return base + (count ? '-' + count : '');
  };
  const headingPlain = text => text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*`]/g, '');
  const renderer = new Renderer();
  // UI labels contain literal placeholders such as NOTE·<name>; preserve them as text.
  renderer.html = function ({text}) { return escape(text); };
  renderer.heading = function ({tokens, depth, text}) {
    const label = headingPlain(text);
    const id = slug(label);
    const heading = {id, label, depth}; headings.push(heading);
    const anchor = `<a class="heading-anchor" href="#${escape(id)}" aria-label="Link to ${escape(label)}">#</a>`;
    let prefix = '';
    if (depth === 2) {
      prefix = (sectionOpen ? '</section>\n' : '') + `<section class="chapter" aria-labelledby="${escape(id)}">\n`;
      sectionOpen = true;
    }
    return `${prefix}<h${depth} id="${escape(id)}">${this.parser.parseInline(tokens)}${anchor}</h${depth}>\n`;
  };
  renderer.link = function ({href, title, tokens}) {
    let destination = href;
    if (!destination.startsWith('#') && !/^[a-z][a-z\d+.-]*:/i.test(destination)) {
      destination = 'https://github.com/coleworldla/StruKture/blob/main/docs/' + destination.replace(/^\.\//, '').replace(/^docs\//, '');
    }
    const external = /^https?:/.test(destination) ? ' target="_blank" rel="noopener noreferrer"' : '';
    return `<a href="${escape(destination)}"${title ? ` title="${escape(title)}"` : ''}${external}>${this.parser.parseInline(tokens)}</a>`;
  };
  renderer.table = function (token) {
    return `<div class="table-wrap" role="region" tabindex="0" aria-label="Scrollable reference table">${Renderer.prototype.table.call(this, token)}</div>\n`;
  };
  const md = new Marked({renderer, gfm: true, breaks: false});
  let body = md.parse(content) + (sectionOpen ? '</section>\n' : '');
  const introRenderer = new Renderer();
  introRenderer.html = function ({text}) { return escape(text); };
  const introMd = new Marked({renderer: introRenderer, gfm: true});
  const intro = introMd.parse(introduction);
  const chapters = headings.filter(h => h.depth === 2);

  for (let i = 0; i < chapters.length; i++) {
    const chapter = chapters[i];
    const position = headings.indexOf(chapter);
    const next = i + 1 < chapters.length ? headings.indexOf(chapters[i+1]) : headings.length;
    const children = headings.slice(position + 1, next).filter(h => h.depth === 3);
    if (children.length < 3) continue;
    const toc = `<details class="chapter-toc"><summary>In this chapter</summary><ul>${children.map(h => `<li><a href="#${escape(h.id)}">${escape(h.label)}</a></li>`).join('')}</ul></details>`;
    const headingEnd = body.indexOf('</h2>', body.indexOf(`id="${chapter.id}"`)) + 5;
    body = body.slice(0, headingEnd) + '\n' + toc + body.slice(headingEnd);
  }
  const cleanLabel = label => label.replace(/^\d+\.\s*/, '').replace(/\s*\[[^\]]+\]/g, '').replace(/ — /g, ' · ');
  const nav = chapters.map((chapter, i) => `<a class="chapter-link" href="#${escape(chapter.id)}"><span class="number">${String(i + 1).padStart(2,'0')}</span><span>${escape(cleanLabel(chapter.label))}</span></a>`).join('\n');

  // Embed existing app fonts so the shared HTML does not need an asset folder.
  let fontCss = '';
  let fontLicenses = '';
  for (const [packageName, family, fontFile, weight] of [
    ['manrope', 'Manrope Guide', 'manrope-latin-400-normal.woff2', 400],
    ['manrope', 'Manrope Guide', 'manrope-latin-700-normal.woff2', 700],
    ['red-hat-mono', 'Red Hat Mono Guide', 'red-hat-mono-latin-400-normal.woff2', 400],
  ]) {
    const base = path.join(repo, 'frontend', 'node_modules', '@fontsource', packageName);
    try {
      const font = await readFile(path.join(base, 'files', fontFile));
      fontCss += `@font-face{font-family:'${family}';font-style:normal;font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${font.toString('base64')}) format('woff2');}\n`;
    } catch { console.warn(`${fontFile} unavailable; the guide will use system fonts.`); }
    if (!fontLicenses.includes(`Font: ${packageName}`)) {
      try {
        const license = await readFile(path.join(base, 'LICENSE'), 'utf8');
        fontLicenses += `<!-- Font: ${packageName}\n${license.replace(/--/g, '\u2014')}\n-->\n`;
      } catch { /* The app font package may provide only an OFL reference. */ }
    }
  }
  const cmake = await readFile(path.join(repo, 'cpp', 'juce_app', 'CMakeLists.txt'), 'utf8');
  const version = cmake.match(/set\(STRUKTURE_APP_VERSION "([^"]+)"/)?.[1] || 'current';
  const date = new Intl.DateTimeFormat('en-US', {timeZone:'America/Los_Angeles', year:'numeric',month:'long',day:'numeric'}).format(new Date());
  const replacements = {
    FONT_LICENSES: fontLicenses, FONT_CSS: fontCss, GUIDE_NAV: nav,
    CHAPTER_COUNT: String(chapters.length), GUIDE_INTRO: intro, GUIDE_BODY: body,
    SOURCE_VERSION: escape('Source ' + version), UPDATED_DATE: escape(date),
  };
  const html = template.replace(/\{\{([A-Z_]+)\}\}/g, (_, key) => {
    if (!(key in replacements)) throw new Error('Unknown template variable: ' + key);
    return replacements[key];
  });
  if (/\{\{[A-Z_]+\}\}/.test(html)) throw new Error('A template variable was not substituted.');
  if (!chapters.some(c => c.id === 'resolume-arena-browser-and-timeline')) throw new Error('The dedicated Resolume chapter is missing.');
  return { html, markdown, chapters, headings, version };
}

// run as a script: write the shareable copy
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const out = path.resolve(process.argv[2] || path.join(defaultRepo, 'dist', 'docs', 'StruKture-User-Guide.html'));
  const { html, chapters, headings } = await buildUserGuide();
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, html, 'utf8');
  console.log(`Built ${path.relative(defaultRepo, out)}: ${chapters.length} chapters, ${headings.length} headings, ${Buffer.byteLength(html).toLocaleString()} bytes.`);
}
