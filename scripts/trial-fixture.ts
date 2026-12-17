import { createHmac } from 'node:crypto';
import fs from 'node:fs';

export function fixture(dir: string, ids: string[], readOnly = false, build = 'a'.repeat(40), owner = 'user_test', kind = 'createWorker') {
  const record = { created: ids.map(id => ({ kind, id, response: `https://ampcode.com/threads/${id}` })), readOnly };
  const signature = createHmac('sha256', 'fake').update(JSON.stringify(['cue-engine', build, owner, record])).digest('hex');
  fs.writeFileSync(`${dir}/trial.json`, JSON.stringify({ record, signature }));
}
