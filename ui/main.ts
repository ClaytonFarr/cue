import { mount } from 'svelte';
import App from './App.svelte';
import './app.css';
import './lib/cue.css';
import { syncTheme } from './lib/theme.svelte.ts';
import { applyCueTheme } from './lib/cue-theme.svelte.ts';

applyCueTheme();
mount(App, { target: document.getElementById('app')! });
// Follow the theme chosen in Amp as it changes; the window coming back is when a change made in Amp shows.
syncTheme().catch(() => {});
window.addEventListener('focus', () => syncTheme().catch(() => {}));
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyCueTheme);
