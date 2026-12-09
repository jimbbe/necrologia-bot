import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { transform, install } from '../patches/apply-baileys-retry.mjs';
import { parseRetryLine } from '../scripts/summarize-flow.mjs';

const recvURL = new URL('../node_modules/@whiskeysockets/baileys/lib/Socket/messages-recv.js', import.meta.url);
const source = fs.readFileSync(recvURL, 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

// Execute the installed receive socket, including the real retry mutex, retry
// counters and placeholder-resend path. Only network/crypto/clock are simulated.
async function harness({ fail = true, open = true, limit = 2 } = {}) {
  const logs = [], delivered = [], handlers = new Map(), attempts = [], unexpected = [];
  const context = vm.createContext({ Buffer, setTimeout: () => 0, clearTimeout() {},
    console: { log: line => logs.push(JSON.parse(line)) } });
  const realMutex = await import('../node_modules/@whiskeysockets/baileys/lib/Utils/make-mutex.js');
  const ev = { on() {}, emit() {}, buffer() {}, flush() {} };
  const ws = { isOpen: open, on: (event, fn) => handlers.set(event, fn) };
  class Cache { values = new Map(); get(key) { return this.values.get(key); }
    set(key, value) { this.values.set(key, value); } del(key) { this.values.delete(key); } }
  const creds = { me: { id: 'PRIVATE-SELF' }, signedIdentityKey: {}, signedPreKey: {}, account: {} };
  const socket = { ev, ws, authState: { creds, keys: { transaction: fn => fn() } },
    processingMutex: realMutex.makeMutex(), signalRepository: {},
    upsertMessage: async msg => delivered.push(msg.key.id),
    onUnexpectedError: error => unexpected.push(error), sendReceipt: async () => {}, sendNode: async () => {},
    sendPeerDataOperationMessage: async () => {
      attempts.push(1);
      if (fail) throw Object.assign(new Error('PRIVATE_MESSAGE SECRET_FIXTURE'), { data: 479, output: { statusCode: 500 }, node: 'PRIVATE-JID' });
      return 'peer-request';
    } };
  const decode = node => ({ fullMessage: { key: { id: node.attrs.id, participant: 'PRIVATE-PARTICIPANT' } } });
  const values = { default: Cache, makeMessagesSocket: () => socket, makeMutex: realMutex.makeMutex,
    DEFAULT_CACHE_TTLS: {}, KEY_BUNDLE_TYPE: 5, MIN_PREKEY_COUNT: 1,
    proto: { WebMessageInfo: { StubType: { CIPHERTEXT: 2 } }, Message: { ProtocolMessage: { Type: {} }, PeerDataOperationRequestType: {} } },
    MISSING_KEYS_ERROR_TEXT: 'MISSING_KEYS', NO_MESSAGE_FOUND_ERROR_TEXT: 'NO_MESSAGE',
    decodeMessageNode: decode, decryptMessageNode: node => ({ ...decode(node), category: 'peer', author: 'PRIVATE-JID',
      fullMessage: { ...decode(node).fullMessage, messageStubType: node.attrs.good ? 0 : 2 }, decrypt: async () => {} }),
    delay: async () => {}, encodeSignedDeviceIdentity: () => Buffer.alloc(0),
    getBinaryNodeChild: (node, tag) => tag === 'enc' ? { attrs: { type: 'msg' } } : undefined,
    getHistoryMsg: () => undefined, cleanMessage() {} };
  const modules = new Map();
  async function load(text, identifier) {
    const m = new vm.SourceTextModule(text, { context, identifier });
    await m.link(async (specifier, parent) => {
      if (modules.has(specifier)) return modules.get(specifier);
      if (specifier === './necro-retry-guard.mjs') {
        const helper = await load(fs.readFileSync(new URL('../patches/baileys-retry-guard.mjs', import.meta.url), 'utf8'), 'guard');
        modules.set(specifier, helper); return helper;
      }
      let exports;
      if (specifier.startsWith('node:')) exports = await import(specifier);
      else {
        const declaration = parent.identifier === 'recv' ? source.match(new RegExp("import ([^;]+) from ['\"]" + specifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + "['\"];"))?.[1] : '';
        const names = declaration?.startsWith('{') ? declaration.replace(/[{}\s]/g, '').split(',') : ['default'];
        exports = Object.fromEntries(names.map(name => [name, Object.hasOwn(values, name) ? values[name] : () => {}]));
      }
      const keys = Object.keys(exports);
      const stub = new vm.SyntheticModule(keys, function () { for (const key of keys) this.setExport(key, exports[key]); }, { context });
      modules.set(specifier, stub); return stub;
    });
    return m;
  }
  const module = await load(source, 'recv'); await module.evaluate();
  const logger = { debug() {}, info() {}, trace() {}, warn() {}, error: (...args) => unexpected.push(args) };
  module.namespace.makeMessagesRecvSocket({ logger, retryRequestDelayMs: 0, maxMsgRetryCount: limit, shouldIgnoreJid: () => false });
  return { logs, delivered, attempts, unexpected, async receive(id, good = false) {
    handlers.get('CB:message')({ tag: 'message', attrs: { id, from: 'PRIVATE-JID', good } });
    for (let i = 0; i < 12; i++) await tick();
  } };
}

test('installed receive socket contains recovery rejection and still receives the next message', async () => {
  const h = await harness();
  await h.receive('BAD'); await h.receive('NEXT', true);
  assert.deepEqual(h.delivered, ['BAD', 'NEXT']);
  assert.equal(h.unexpected.length, 0);
  const failed = h.logs.find(log => log.outcome === 'failed');
  assert.equal(failed.serverCode, 479); assert.equal(failed.statusCode, 500);
  assert.equal(failed.failureCount, 1);
  assert.ok(h.logs.some(log => log.stage === 'attempt' && log.attempt === 1));
  const raw = JSON.stringify(h.logs);
  assert.deepEqual(parseRetryLine(JSON.stringify({ ...failed, secret: 'SECRET_FIXTURE', serverCode: 'PRIVATE' })).serverCode, undefined);
  assert.equal(parseRetryLine('2026-12-08T18:51:18Z ' + JSON.stringify(failed)).serverCode, 479);
  assert.ok(!JSON.stringify(parseRetryLine(JSON.stringify({ ...failed, secret: 'SECRET_FIXTURE' }))).includes('SECRET_FIXTURE'));
  for (const secret of ['PRIVATE', 'SECRET_FIXTURE', 'BAD', 'NEXT']) assert.ok(!raw.includes(secret));
});

test('successful recovery and closed socket retain their distinct outcomes', async () => {
  const success = await harness({ fail: false }); await success.receive('ONE');
  assert.equal(success.attempts.length, 1);
  assert.ok(success.logs.some(log => log.outcome === 'request_completed'));
  const closed = await harness({ open: false }); await closed.receive('ONE');
  assert.equal(closed.attempts.length, 0);
  assert.ok(closed.logs.some(log => log.outcome === 'skipped_closed'));
});

test('repeated failed recovery obeys the existing per-message retry limit', async () => {
  const h = await harness({ limit: 2 });
  await h.receive('SAME'); await h.receive('SAME'); await h.receive('SAME');
  assert.ok(h.logs.some(log => log.stage === 'attempt' && log.attempt === 2));
  assert.ok(h.logs.some(log => log.outcome === 'limit'));
  assert.ok(h.logs.some(log => log.limited === true));
  assert.equal(h.delivered.length, 3);
});

test('a detached recovery rejection exits a real child successfully, without a global rejection handler', () => {
  const helper = new URL('../patches/baileys-retry-guard.mjs', import.meta.url).href;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { runRetryGuard } from ${JSON.stringify(helper)}; runRetryGuard({mutex: fn => fn()}, async () => {throw Error('PRIVATE')});`], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.ok(JSON.parse(child.stdout.trim().split('\n').at(-1)).outcome === 'failed');
  assert.ok(!child.stdout.includes('PRIVATE'));
});

test('patch is idempotent and refuses unexpected dependency source', () => {
  const before = fs.readFileSync(recvURL); install();
  assert.deepEqual(fs.readFileSync(recvURL), before);
  assert.throws(() => transform(source + '// unexpected'), /checksum/);
  assert.equal(createHash('sha256').update(before).digest('hex'), 'e00381e706a7b074a0fccc777b468c4e07f4399f99ba158b9821592f32e101be');
});
