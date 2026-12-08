import type http from 'node:http';

/**
 * Puck's avatar image from Amp, served from Cue's own origin so Home can read its pixels to find the eyes
 * (ui/lib/live-puck.ts). Amp serves it to anyone, so this sends no credential, and the preview uses it too.
 */
const cache = new Map<string, Promise<{ type: string; bytes: Buffer }>>();

export async function sendPuckAvatar(id: string, res: http.ServerResponse) {
  if (!/^[\w-]{1,80}$/.test(id)) return void res.writeHead(400).end();
  let got = cache.get(id);
  if (!got) {
    got = fetch(`https://ampcode.com/puck/avatars/${id}/image`, { signal: AbortSignal.timeout(10_000) }).then(async (r) => {
      const type = r.headers.get('content-type') ?? '';
      if (!r.ok || !/^image\/(png|webp|jpeg)$/.test(type) || !['ampcode.com', 'static.ampcode.com'].includes(new URL(r.url).host)) throw new Error(`Puck avatar: ${r.status}`);
      return { type, bytes: Buffer.from(await r.arrayBuffer()) };
    });
    cache.set(id, got);
    if (cache.size > 8) cache.delete(cache.keys().next().value!);
  }
  try {
    const { type, bytes } = await got;
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' });
    res.end(bytes);
  } catch {
    cache.delete(id);
    res.writeHead(502).end();
  }
}
