import type { IncomingMessage } from 'node:http';

/** Keep the security check and Vite/Connect's raw-path dispatcher in agreement. */
export function previewTarget(req: IncomingMessage, origin: URL): URL | null {
  try {
    if (!req.url?.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) return null;
    const url = new URL(req.url, origin);
    if (url.pathname !== req.url.split('?')[0]) return null;
    if (decodeURIComponent(url.pathname).split('/').some(s => s === '.' || s === '..')) return null;
    return url;
  } catch { return null; }
}

/** Only for the isolated orb preview behind Amp's identity-setting portal proxy.
 * Local processes in the owning orb are trusted; these headers are not signatures.
 * Never reuse this boundary on an externally reachable listener or generic proxy.
 * `framed` also admits a page load inside Amp's Portal tab, a cross-site iframe.
 * Only the fixture preview and isolated trial set it, together with a frame-ancestors policy.
 */
export function previewAccess(publicURL: string | undefined, owner: string | undefined, { framed = false } = {}) {
  if (!publicURL || !owner || !/^user_[A-Za-z0-9]+$/.test(owner)) throw new Error('Preview requires PUBLIC_URL and CUE_PREVIEW_OWNER_ID');
  const url = new URL(publicURL);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('PUBLIC_URL must be an HTTPS origin');
  }
  return (req: IncomingMessage, upgrade = false): boolean => {
    // Reject duplicate identity/security headers rather than choosing one value.
    const sensitive = new Set(['host', 'origin', 'x-amp-user-id', 'x-amp-authenticated', 'sec-fetch-site']);
    const seen = new Set<string>();
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const key = req.rawHeaders[i].toLowerCase();
      if (sensitive.has(key) && seen.has(key)) return false;
      seen.add(key);
    }
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')) return false;
    if (req.headers.host !== url.host || req.headers['x-amp-user-id'] !== owner) return false;
    const auth = req.headers['x-amp-authenticated'];
    if (typeof auth !== 'string') return false;
    const flags = auth.split(',').map(s => s.trim());
    if (!flags.includes('amp-user=yes') || !flags.includes('collaborator=yes') || flags.includes('amp-user=no') || flags.includes('collaborator=no')) return false;
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== url.origin) return false;
    const write = !['GET', 'HEAD'].includes(req.method ?? '');
    if ((write || upgrade) && origin !== url.origin) return false;
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') {
      // Opening the page from Amp is a cross-site navigation, not a cross-site API call.
      const dest = req.headers['sec-fetch-dest'];
      if (write || upgrade || req.headers['sec-fetch-mode'] !== 'navigate' || !(dest === 'document' || (framed && dest === 'iframe'))) return false;
    }
    return true;
  };
}
