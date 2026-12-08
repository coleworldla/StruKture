import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import { join, basename, resolve } from 'node:path';

/**
 * Dev-only: serve a test song at /__dev/song.wav so the app can auto-load it
 * the way the prototype auto-loads its bundled track. Pick with
 * STRUKTURE_DEV_SONG=<path>, else the first *.wav in the repo root.
 */
function devSong(): Plugin {
  const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const pick = (): string | null => {
    const env = process.env.STRUKTURE_DEV_SONG;
    if (env && existsSync(env)) return env;
    const wav = readdirSync(repoRoot).filter((f) => /\.(wav|mp3|flac|aif|aiff|ogg|m4a)$/i.test(f)).sort()[0];
    return wav ? join(repoRoot, wav) : null;
  };
  return {
    name: 'strukture-dev-song',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__dev/song.wav', (_req, res) => {
        const file = pick();
        if (!file) { res.statusCode = 404; res.end('no dev song'); return; }
        res.setHeader('Content-Type', 'audio/wav');
        res.setHeader('Content-Length', String(statSync(file).size));
        res.setHeader('X-Song-Name', encodeURIComponent(basename(file).replace(/\.[^.]+$/, '')));
        createReadStream(file).pipe(res);
      });
    },
  };
}

/** Where the build puts the guide (relative to the app's own origin): the USER GUIDE panel shows the HTML, get_guide reads the Markdown. */
const GUIDE_HTML = 'guide/StruKture-User-Guide.html';
const GUIDE_MD = 'guide/USER_GUIDE.md';
/**
 * The user guide in every build: docs/USER_GUIDE.md rendered by scripts/build-user-guide.mjs, so an installer carries the
 * guide of its own version, offline — the USER GUIDE panel shows it and the MCP's get_guide reads it. The dev server
 * builds it on each request (an edit to the guide shows on reload). A guide that does not build fails the app build.
 */
function userGuide(): Plugin {
  const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
  type GuideBuild = { html: string; markdown: string };
  const build = async (): Promise<GuideBuild> => {
    // (a plain .mjs next to the repo's other scripts: imported by URL so the type check leaves it alone)
    const script = (await import(pathToFileURL(join(repoRoot, 'scripts', 'build-user-guide.mjs')).href)) as { buildUserGuide: (repo?: string) => Promise<GuideBuild> };
    return script.buildUserGuide(repoRoot);
  };
  return {
    name: 'strukture-user-guide',
    configureServer(server) {
      server.middlewares.use('/guide/', (req, res, next) => {
        const file = `guide/${(req.url || '').split('?')[0].replace(/^\//, '')}`;
        if (file !== GUIDE_HTML && file !== GUIDE_MD) { next(); return; }
        build().then((g) => {
          res.setHeader('Content-Type', file === GUIDE_HTML ? 'text/html; charset=utf-8' : 'text/markdown; charset=utf-8');
          res.end(file === GUIDE_HTML ? g.html : g.markdown);
        }, (e: unknown) => { res.statusCode = 500; res.end(`the user guide did not build: ${String(e)}`); });
      });
    },
    async generateBundle() {
      const g = await build();
      this.emitFile({ type: 'asset', fileName: GUIDE_HTML, source: g.html });
      this.emitFile({ type: 'asset', fileName: GUIDE_MD, source: g.markdown });
    },
  };
}

// Built output is loaded by the JUCE WebView from its resource-provider origin
// (juce://juce.backend/), so every asset must be referenced relatively.
// JSX goes through src/theme/skinJsx — React's runtime with each inline colour as its skin token (Settings › LOOK › Skin).
export default defineConfig({
  plugins: [react({ jsxImportSource: '@strukture/skin-jsx' }), devSong(), userGuide()],
  base: './',
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@strukture/skin-jsx': fileURLToPath(new URL('./src/theme/skinJsx', import.meta.url)),
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: true,
    modulePreload: { polyfill: false },
  },
  // the repo, not only frontend/: LYRICS' CSV WORDS writes the lyric readers in notch/ and touchdesigner/ beside the
  // CSV, imported ?raw [0.47.0]
  server: { port: 5173, strictPort: true, fs: { allow: [fileURLToPath(new URL('..', import.meta.url))] } },
});
