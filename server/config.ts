import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * live: the live app, run from a build folder (static UI).
 * preview: a draft's preview, run from its draft folder (Vite dev middleware, hot reload).
 * dev: same as preview, for working on the client.
 */
export type Mode = 'live' | 'preview' | 'dev';
export const MODE = (process.env.CUE_MODE ?? 'dev') as Mode;
/** Credential-free verification of the real helper behind Amp's portal proxy. */
export const PORTAL_CHECK = process.env.PUBLIC_URL !== undefined || process.env.CUE_PORTAL_ORIGIN !== undefined || process.env.CUE_PORTAL_OWNER_ID !== undefined;
export const PORT = Number(process.env.PORT ?? (MODE === 'live' ? 4317 : 4318));
/** Base path with leading and trailing slash, such as "/" or "/preview/d-1/". */
export const BASE = process.env.CUE_BASE ?? '/';
/** The last-good launcher: a build run on its own, without deploys. */
export const LAST_GOOD = process.env.CUE_LAST_GOOD === '1';
/**
 * A built UI folder the helper serves instead of Vite, outside live mode: the orb's live Cue runs this way
 * (scripts/update-live-cue.sh), so its page loads like the Mac app's and edits in a checkout never reach it.
 */
export const UI_DIR = MODE !== 'live' && process.env.CUE_UI_DIR ? path.resolve(process.env.CUE_UI_DIR) : null;
/**
 * Set by the launcher (server/launcher.mjs) when builds/current failed to start and an older build that started
 * cleanly runs instead: the build ID that failed. This build then serves its own UI, and deploys still run.
 */
export const FALLBACK_FROM = process.env.CUE_FALLBACK_FROM || null;

/**
 * Another copy on the same Mac, such as a test install (scripts/test-mac-install.sh): its own home, job labels
 * and Mac app. Empty for the usual copy.
 */
export const INSTANCE = process.env.CUE_INSTANCE ?? '';
if (!/^[a-z0-9-]*$/.test(INSTANCE)) throw new Error('CUE_INSTANCE: lowercase letters, digits and dashes only');
/** A pinned trial keeps its own runner but never follows the live checkout. */
export const UPDATES = MODE === 'live' && !LAST_GOOD && process.env.CUE_PINNED !== '1';
/** All client state outside Git: draft folders, live checkout, builds, records, logs. */
export const HOME = process.env.CUE_HOME ?? path.join(os.homedir(), `.cue${INSTANCE ? `-${INSTANCE}` : ''}`);
/**
 * The launchd label prefix of the server, runner and preview jobs (server/supervisor.ts). Renamed from
 * com.amp-malleable-client on 2026-12-08. An install from before then can update itself to this code before
 * `pnpm mac:update` migrates it (scripts/mac.sh); its jobs still run from the old home, so they keep the old labels.
 */
const LEGACY = path.basename(HOME).startsWith('.amp-malleable-client');
export const LABEL_PREFIX = `com.${LEGACY ? 'amp-malleable-client' : 'cue'}${INSTANCE ? `.${INSTANCE}` : ''}`;
export const PATHS = {
  home: HOME,
  live: path.join(HOME, 'live'),
  drafts: path.join(HOME, 'drafts'),
  builds: path.join(HOME, 'builds'),
  state: path.join(HOME, 'state'),
  logs: path.join(HOME, 'logs'),
  launchd: path.join(HOME, 'launchd'),
};

/** In live mode the code runs from a build folder (server.cjs beside ui/); otherwise from the repo root. */
const here = typeof __dirname !== 'undefined' ? __dirname : path.dirname(fileURLToPath(import.meta.url));
export const APP_ROOT = MODE === 'live' ? here : path.resolve(here, '..');

/** Where `pnpm install-app` clones the live checkout from; `pnpm mac:install` passes its own checkout's origin. */
export const REPO_URL = process.env.CUE_REPO_URL || 'https://github.com/ClaytonFarr/cue';

/**
 * The runner ID for a new install: `cue-` plus the Mac's own name (`scutil --get LocalHostName`, such as
 * "Example-Mac-Studio"), which stays the same across networks and differs between Macs. `os.hostname()` can be
 * a name from the router, such as "mac.lan", so it is only the fallback.
 */
export function newRunnerId(): string {
  if (process.env.CUE_RUNNER_ID) return process.env.CUE_RUNNER_ID;
  let name = '';
  try {
    name = execFileSync('scutil', ['--get', 'LocalHostName'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {}
  name ||= os.hostname().split('.')[0];
  return `cue-${name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'mac'}`;
}

/** The ID the runner job runs with, from its plist (written by `pnpm install-app`). */
export function installedRunnerId(): string | null {
  try {
    const xml = fs.readFileSync(path.join(PATHS.launchd, `${LABEL_PREFIX}.runner.plist`), 'utf8');
    return /<string>--runner-id<\/string>\s*<string>([^<]+)<\/string>/.exec(xml)?.[1] ?? null;
  } catch {
    return null;
  }
}

/** The server uses the ID the runner job has, so the two never differ. */
export const RUNNER_ID = process.env.CUE_RUNNER_ID ?? installedRunnerId() ?? newRunnerId();
export const LIVE_PORT = Number(process.env.CUE_LIVE_PORT ?? 4317);
export const LAST_GOOD_PORT = 4316;
