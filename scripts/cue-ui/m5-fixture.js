// Browser-only inputs for the loopback preview. The producer and the live account never see these rows.
(() => {
  if (location.hostname !== '127.0.0.1') return;
  const original = window.fetch;
  window.m5Writes = [];
  window.fetch = async (input, init) => {
    const path = new URL(input.url ?? input, location.href).pathname;
    if (/\/(dialog|send|post|direction|route)$/.test(path) && init?.method === 'POST') window.m5Writes.push(path);
    const response = await original(input, init);
    if (path !== '/api/coordinator') return response;
    const data = await response.json();
    const row = data.work[0];
    const research = data.work.find(w => w.id === 'T-preview-studio');
    if (research) research.startedBy = 'T-m5-space';
    const worker = data.work.find(w => w.id === 'T-preview-client');
    if (worker) {
      worker.starter = { id: 'T-m5-wait', title: 'Palette' };
      worker.startedBy = 'T-m5-space';
      const dialog = new URLSearchParams(location.search).get('dialog');
      if (dialog) worker.dialog = dialog;
    }
    data.work.push(
      { ...row, id: 'T-m5-space', kind: 'space', title: 'Palette', status: 'Coral?', waitingOnInput: true },
      { ...row, id: 'T-m5-wait', title: 'Palette', startedBy: 'T-m5-space', state: 'tool_use', dialog: 'pending' },
      { ...row, id: 'T-m5-unknown', title: 'Samples', state: 'tool_use', dialog: 'unknown' },
    );
    if (location.search.includes('scenario=first')) data.work = data.work.slice(-1);
    return Response.json(data, { headers: response.headers });
  };
  window.WebSocket = class extends WebSocket {
    constructor(...args) {
      super(...args);
      if (new URL(this.url).searchParams.get('thread') === 'T-preview-client') window.m5Chat = this;
    }
  };
  window.m5Event = (event, data) => window.m5Chat.dispatchEvent(new MessageEvent('message', {
    data: JSON.stringify({ type: 'event', event: { method: 'plugin_message', params: { message: { event: `plugin.ui.${event}`, data } } } }),
  }));
})();
