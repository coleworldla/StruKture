import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

/**
 * WEB REMOTE [0.44.0]: the phone page, a bundle of its own — dist/remote/index.html and its assets, which the host's
 * WebRemoteServer serves from UI/remote (never anything outside it). `npm run build` builds it after the desktop bundle
 * (whose emptyOutDir clears dist). The entry is remote.html beside index.html, so `vite` serves it at /remote.html too.
 */
function indexHtml(): Plugin {
  return {
    name: 'strukture-remote-index',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const page = bundle['remote.html'];
      if (page) page.fileName = 'index.html';
    },
  };
}

export default defineConfig({
  plugins: [react({ jsxImportSource: '@strukture/skin-jsx' }), indexHtml()],
  base: './',
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@strukture/skin-jsx': fileURLToPath(new URL('./src/theme/skinJsx', import.meta.url)),
    },
  },
  build: {
    outDir: 'dist/remote',
    emptyOutDir: true,
    target: 'es2020',
    sourcemap: false,
    modulePreload: { polyfill: false },
    rollupOptions: { input: fileURLToPath(new URL('./remote.html', import.meta.url)) },
  },
});
