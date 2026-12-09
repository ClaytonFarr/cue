import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

// The base path is set by the server: "/" for the live app, "/preview/<draft>/" for a preview.
export default defineConfig({
  root: 'ui',
  base: process.env.CUE_BASE ?? '/',
  plugins: [svelte()],
  worker: { format: 'es' },
  build: { outDir: process.env.CUE_UI_OUT ?? '../dist/ui', emptyOutDir: true },
});
