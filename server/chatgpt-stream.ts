const planLimit = 'subscription_sharing_usage_limit_exceeded';

export class PlanLimit extends Error {
  constructor(readonly outputStarted: boolean) { super('ChatGPT plan limit reached.'); }
}

export class UnsafeOutput extends Error {
  constructor() { super('Could not verify text-only output.'); }
}

function failed(): never { throw new Error('ChatGPT response did not complete.'); }

// Dispatch only blank-line-terminated events. CRLF and UTF-8 characters can both span reads.
async function* events(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '', name = '', data = '', cr = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      const chunk = decoder.decode(value, { stream: !done });
      let start = 0;
      for (let i = 0; i < chunk.length; i++) {
        const c = chunk[i];
        if (cr && c === '\n') { cr = false; start = i + 1; continue; }
        cr = c === '\r';
        if (!cr && c !== '\n') continue;
        const line = pending + chunk.slice(start, i);
        start = i + 1;
        pending = '';
        if (!line) {
          if (data) yield { name, data: data.slice(0, -1) };
          name = data = '';
        } else if (line.startsWith('event:')) name = line.slice(6).replace(/^ /, '');
        else if (line.startsWith('data:')) data += line.slice(5).replace(/^ /, '') + '\n';
      }
      pending += chunk.slice(start);
      if (done) {
        if (pending || data || name) failed();
        return;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function itemText(item: { type: string; role?: string; content?: { type: string; text: string }[] }) {
  if (item.type === 'reasoning') return '';
  if (item.type !== 'message' || item.role !== 'assistant' || !Array.isArray(item.content)) throw new UnsafeOutput();
  return item.content.map(part => {
    if (part.type !== 'output_text' || typeof part.text !== 'string') throw new UnsafeOutput();
    return part.text;
  }).join('');
}

export async function* chatgptStream(
  request: typeof fetch, token: string, model: string, prompt: string, signal: AbortSignal,
): AsyncGenerator<string> {
  let text = '', completed = false, responseId: string | undefined, prefilled = false;
  let itemStart = 0, partStart = 0;
  try {
    signal.throwIfAborted();
    const result = await request('https://api.openai.com/v1/responses', {
      method: 'POST', signal, redirect: 'error',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, input: [{ role: 'user', content: prompt }], store: false, stream: true }),
    });
    if (!result.ok) {
      const body = await result.json();
      if (body?.error?.code === planLimit) throw new PlanLimit(false);
      failed();
    }
    if (!result.body) failed();
    for await (const { name, data } of events(result.body)) {
      signal.throwIfAborted();
      if (data === '[DONE]') break;
      const event = JSON.parse(data);
      if (completed || !event.type || (name && name !== event.type)) failed();
      const response = event.response;
      const id = response?.id ?? event.response_id;
      if (id != null) {
        responseId ??= id;
        if (id !== responseId) failed();
      }
      if (response?.model != null && response.model !== model) failed();
      switch (event.type) {
        case 'error':
        case 'response.failed': {
          const code = event.type === 'error' ? event.code ?? event.error?.code : response?.error?.code;
          if (code === planLimit) {
            const partial = response?.output?.map(itemText).join('');
            throw new PlanLimit(prefilled || !!text || !!partial);
          }
          failed();
        }
        case 'response.incomplete': failed();
        case 'response.created':
        case 'response.queued':
        case 'response.in_progress':
          if (response?.output?.map(itemText).join('')) prefilled = true;
          break;
        case 'response.output_item.added':
          if (itemText(event.item)) prefilled = true;
          itemStart = partStart = text.length;
          break;
        case 'response.output_item.done':
          if (itemText(event.item) !== text.slice(itemStart)) failed();
          itemStart = partStart = text.length;
          break;
        case 'response.content_part.added':
        case 'response.content_part.done':
          if (event.part?.type !== 'output_text') throw new UnsafeOutput();
          if (event.part.text) prefilled = true;
          if (event.type === 'response.content_part.done' && event.part.text !== text.slice(partStart)) failed();
          partStart = text.length;
          break;
        case 'response.output_text.delta':
          if (typeof event.delta !== 'string') failed();
          if (event.delta) {
            text += event.delta;
            yield event.delta;
          }
          break;
        case 'response.output_text.done':
          if (event.text !== text.slice(partStart)) failed();
          break;
        case 'response.completed':
          if (response?.status !== 'completed' || response.error || response.incomplete_details) failed();
          if (response.output.map(itemText).join('') !== text || !text) failed();
          completed = true;
          break;
        default:
          // Ignore private reasoning, never tool arguments or unknown output kinds.
          if (!/^response\.reasoning(_summary)?_(part|text)\.(added|delta|done)$/.test(event.type)) throw new UnsafeOutput();
      }
    }
    if (!completed || signal.aborted) failed();
  } catch (error) {
    if (signal.aborted) throw new DOMException('Request aborted.', 'AbortError');
    if (error instanceof PlanLimit || error instanceof UnsafeOutput) throw error;
    // Fetch, decoder and JSON errors can include private headers or response bodies.
    failed();
  }
}
