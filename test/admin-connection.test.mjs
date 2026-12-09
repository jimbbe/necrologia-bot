import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../src/admin/public/index.html', import.meta.url), 'utf8');
const script = html.slice(html.lastIndexOf('<script>') + 8, html.lastIndexOf('</script>'));
const wsCode = script.slice(script.indexOf('let wsReconnectDelay'));
function harness() {
  const sockets = [], timers = [], removed = [], actions = [];
  let reloads = 0, statusLoads = 0;
  class Socket {
    constructor() { sockets.push(this); }
    close() { this.onclose?.({ code: 1000 }); }
  }
  const context = vm.createContext({ WebSocket: Socket, token: 'PANEL_TOKEN', ws: null,
    location: { protocol: 'https:', host: 'test.local', reload: () => reloads++ },
    localStorage: { removeItem: key => removed.push(key) },
    setTimeout: (fn, ms) => timers.push({ fn, ms }), loadStatus: () => statusLoads++,
    updateStatus: (...args) => actions.push(args), toast() {}, show() {}, hide() {},
    $: () => ({}), addLog() {} });
  vm.runInContext(wsCode, context);
  return { sockets, timers, removed, actions, connect: () => context.connectWS(),
    get reloads() { return reloads; }, get statusLoads() { return statusLoads; } };
}

test('expired panel token returns to login without reconnect loops or WhatsApp actions', () => {
  const h = harness(); h.connect(); h.sockets[0].onclose({ code: 4001 });
  assert.equal(h.reloads, 1);
  assert.deepEqual(h.removed, ['admin_token']);
  assert.equal(h.timers.length, 0);
  assert.equal(h.sockets.length, 1);
});

test('panel reconnection refreshes actual status and ignores replaced socket callbacks', () => {
  const h = harness(); h.connect(); h.sockets[0].onopen();
  h.connect();
  assert.equal(h.timers.length, 0, 'closing a replaced socket must not schedule another reconnect');
  h.sockets[0].onclose({ code: 4001 });
  assert.equal(h.reloads, 0);
  h.sockets[1].onopen();
  assert.equal(h.statusLoads, 2);
  h.sockets[1].onmessage({ data: JSON.stringify({ type: 'wa:status', data: { status: 'reconnecting', detail: 'Reintento 1 en 3s' } }) });
  assert.deepEqual(h.actions, [['reconnecting', 'Reintento 1 en 3s']]);
});

test('temporary panel disconnect schedules one reconnect and refreshes status on recovery', () => {
  const h = harness(); h.connect(); h.sockets[0].onclose({ code: 1006 });
  assert.equal(h.timers.length, 1);
  h.timers[0].fn(); h.sockets[1].onopen();
  assert.equal(h.sockets.length, 2);
  assert.equal(h.statusLoads, 1);
  assert.equal(h.reloads, 0);
});
