import crypto from 'node:crypto';
import { route } from '../../server/api.ts';
import { readJSON } from '../../server/http.ts';
import * as m from '../core/loop.ts';
import { logLoop, type ShaperRequest } from '../core/store.ts';
import { deploy, deployNow } from '../../server/deploy.ts';
import { appSettings } from '../../server/settings.ts';

route('GET', '/shaper/drafts', async () => ({ drafts: await m.list(), deploy }));
route('POST', '/shaper/select', async (req) => m.select((await readJSON(req)).id ?? null));
route('POST', '/shaper/requests', async (req) => {
  if (!appSettings().editing) throw Object.assign(new Error('App editing is off (Settings)'), { status: 403 });
  const b = await readJSON<{ draftId: string | null; engine?: 'claude' | 'codex'; items?: string[]; elements?: any[]; images?: any[] }>(req);
  const r: ShaperRequest = {
    id: `r-${crypto.randomBytes(5).toString('hex')}`,
    items: (b.items ?? []).filter((s) => s.trim()),
    elements: b.elements ?? [],
    images: b.images ?? [],
    createdAt: new Date().toISOString(),
  };
  if (!r.items.length && !r.elements.length && !r.images.length) throw Object.assign(new Error('Empty request'), { status: 400 });
  return { draftId: await m.request(b.draftId ?? null, r, b.engine) };
});
route('GET', '/shaper/engines', () => m.engines());
route('GET', '/shaper/drafts/([\\w-]+)/chat', (_q, _r, x) => m.chat(x[1]));
route('POST', '/shaper/drafts/([\\w-]+)/engine', async (req, _r, x) => m.setEngine(x[1], (await readJSON(req)).engine));
route('GET', '/shaper/drafts/([\\w-]+)/snapshots', (_q, _r, x) => m.snapshots(x[1]));
route('POST', '/shaper/drafts/([\\w-]+)/preview/restart', (_q, _r, x) => m.restartPreview(x[1]));
route('POST', '/shaper/drafts/([\\w-]+)/retry', (_q, _r, x) => m.retrySend(x[1]));
route('POST', '/shaper/drafts/([\\w-]+)/interrupt', (_q, _r, x) => m.interrupt(x[1]));
route('POST', '/shaper/drafts/([\\w-]+)/ship', (_q, _r, x) => m.ship(x[1]));
route('POST', '/shaper/drafts/([\\w-]+)/stop-ship', (_q, _r, x) => m.requestStopShip(x[1]));
route('POST', '/shaper/drafts/([\\w-]+)/catch-up', (_q, _r, x) => m.catchUp(x[1]));
route('POST', '/shaper/drafts/([\\w-]+)/discard', (_q, _r, x) => m.discard(x[1]));
route('POST', '/shaper/drafts/([\\w-]+)/retry-folder', (_q, _r, x) => m.retryFolder(x[1]));
route('POST', '/shaper/drafts/([\\w-]+)/queue/([\\w-]+)/remove', (_q, _r, x) => m.removeQueued(x[1], x[2]));
route('POST', '/shaper/deploy', () => deployNow({ force: true }));
route('POST', '/shaper/loop', async (req) => logLoop({ ...(await readJSON(req)), source: 'ui' }));
