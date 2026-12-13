// @ts-check
import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  site: 'https://jalveda.store',
  base: '/adminstudio',
  adapter: cloudflare(),
  output: 'server',
  security: { checkOrigin: true },
  vite: {
    plugins: [tailwindcss()],
    server: { watch: { ignored: ['**/.wrangler/**', '../.wrangler/**'] } },
  },
});
