import { mount } from 'svelte';
import Inspection from './components/Inspection.svelte';
import './app.css';
import './lib/cue.css';
import { applyCueTheme } from './lib/cue-theme.svelte.ts';

applyCueTheme();
mount(Inspection, { target: document.getElementById('app')! });
