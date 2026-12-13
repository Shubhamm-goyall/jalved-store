// @ts-check
import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';
import tailwindcss from '@tailwindcss/vite';

// Policy pages are prerendered. Catalog-backed home/product pages run in the
// Worker and are cached briefly at the edge so Admin Studio products can appear
// immediately without sacrificing repeat-view mobile performance.
export default defineConfig({
  site: 'https://jalveda.store',
  adapter: cloudflare(),
  output: 'static',
  // Disable Astro's cross-origin POST guard: the PayU payment callback is an
  // inherently cross-site POST (from secure.payu.in) and must be accepted. The
  // callback verifies PayU's SHA-512 hash itself, and admin routes are
  // token-gated, so we don't rely on the origin check for protection.
  security: {
    checkOrigin: false,
  },
  vite: {
    plugins: [tailwindcss()],
    // D1's local SQLite (WAL) files under .wrangler/state churn on every DB
    // write; without this, Vite's watcher treats each write as a source
    // change and triggers a full-page reload loop during dev.
    server: {
      watch: {
        ignored: ['**/.wrangler/**'],
      },
    },
  },
});
