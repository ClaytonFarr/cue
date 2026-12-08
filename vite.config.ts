import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

// The base path is set by the server: "/" for the live app, "/preview/<draft>/" for a preview.
export default defineConfig({
  root: 'ui',
  base: process.env.AMC_BASE ?? '/',
  plugins: [svelte()],
  worker: { format: 'es' },
  build: { outDir: process.env.AMC_UI_OUT ?? '../dist/ui', emptyOutDir: true },
});
