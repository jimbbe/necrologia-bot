import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceHarness, sample, original, tick } from './source-harness.mjs';

const config = { XAI_API_KEY: 'offline-only', AI_MODEL: 'grok-4-1-fast', MAX_HISTORY: 30 };
const context = () => ({ sources: [original()], draft: null, signal: new AbortController().signal });
async function harness(replies) {
  const calls = [];
  let options;
  class OfflineAI {
    constructor(value) { options = value; }
    chat = { completions: { create: async (...args) => {
      calls.push(args);
      const reply = replies[calls.length - 1];
      if (reply instanceof Error) throw reply;
      const value = typeof reply === 'function' ? await reply(...args) : reply;
      return { id: 'offline-id', model: config.AI_MODEL, usage: { total_tokens: 1 }, choices: [{ message: { content: value } }] };
    } } };
  }
  const h = await sourceHarness('ai/chat.ts', { openai: { default: OfflineAI }, 'config.ts': { config } });
  return { ...h, calls, options };
}
const response = data => JSON.stringify({ action: 'draft', data });

test('model is unchanged and literal uppercase and paragraphs survive the AI adapter', async () => {
  const h = await harness([response(sample())]);
  const result = await h.api.chat('test', original(), context());
  assert.equal(result.action, 'draft');
  assert.equal(result.data.nome_visualizzato, 'PROVA');
  assert.equal(result.data.testo_chiusura, sample().testo_chiusura);
  assert.equal(h.calls[0][0].model, 'grok-4-1-fast');
  assert.equal(h.options.maxRetries, 1);
  assert.equal(h.options.timeout, 45000);
});
test('a validation retry parses the second JSON instead of leaking an internal protocol', async () => {
  const h = await harness([response({ tipologia: 'unknown' }), response(sample())]);
  const result = await h.api.chat('test', original(), context());
  assert.equal(h.calls.length, 2);
  assert.equal(result.action, 'draft');
});
test('natural metadata and an instruction containing a locality are accepted without source-line copying', async () => {
  const data = { ...sample(), nome_visualizzato: 'Prova Collaudo.' };
  const sources = ['Fai una partecipazione per Prova Collaudo Castelsardo', 'Il nome da mostrare è Prova Collaudo.', 'La località è Nulvi'];
  const h = await harness([response(data)]);
  const result = await h.api.chat('test', sources.join('\n'), { ...context(), sources });
  assert.equal(result.action, 'draft');
  assert.equal(h.calls.length, 1);
  const supplied = JSON.parse(h.calls[0][0].messages[1].content);
  assert.equal(supplied.mode, 'create');
  assert.equal(supplied.currentDraft, null);
  assert.deepEqual(supplied.receivedMessages, sources);
});

test('two invalid responses fail safely and plain text/internal tags are never forwarded', async () => {
  const h = await harness(['[NECROLOGIO_COMPLETO]{invalid}', response({ ...sample(), nome_visualizzato: null })]);
  await assert.rejects(h.api.chat('test', original(), context()));
  assert.equal(h.calls.length, 2);
});
test('JSON strings containing braces are parsed without truncation', async () => {
  const data = { ...sample(), testo_chiusura: 'Testo {letterale} e "citazione".' };
  const h = await harness([response(data)]);
  const result = await h.api.chat('test', original(data), { ...context(), sources: [original(data)] });
  assert.equal(result.data.testo_chiusura, data.testo_chiusura);
});
test('API authentication errors are not repeated by an outer retry loop', async () => {
  const h = await harness([new Error('offline 401')]);
  await assert.rejects(h.api.chat('test', original(), context()));
  assert.equal(h.calls.length, 1);
});
test('cancellation invalidates a late AI response', async () => {
  let resolve;
  const pending = new Promise(r => { resolve = r; });
  const h = await harness([async () => pending]);
  const controller = new AbortController();
  const handling = h.api.chat('test', original(), { ...context(), signal: controller.signal });
  const rejected = assert.rejects(handling);
  await tick();
  controller.abort();
  resolve(response(sample()));
  await rejected;
});
test('the installed SDK performs only two HTTP attempts on repeated 500s, with fetch fully mocked', async () => {
  const { default: ActualOpenAI } = await import('openai');
  let requests = 0;
  class OfflineAI extends ActualOpenAI {
    constructor(options) { super({ ...options, fetch: async () => {
      requests++;
      return new Response('{"error":{"message":"offline failure"}}', {
        status: 500, headers: { 'content-type': 'application/json', 'retry-after-ms': '1' },
      });
    } }); }
  }
  const h = await sourceHarness('ai/chat.ts', { openai: { default: OfflineAI }, 'config.ts': { config } });
  await assert.rejects(h.api.chat('test', original(), context()));
  assert.equal(requests, 2);
});

test('HTTP telemetry sees SDK retries without logging headers or request bodies', async () => {
  const { default: ActualOpenAI } = await import('openai');
  const logs = [];
  let requests = 0;
  const h = await sourceHarness('ai/chat.ts', { openai: { default: ActualOpenAI }, 'config.ts': { config } }, {
    console: { log: line => logs.push(JSON.parse(line)), error() {}, warn() {} },
    fetch: async () => {
      requests++;
      return new Response(JSON.stringify(requests === 1 ? { error: { message: 'SECRET SERVER MESSAGE' } } : {
        model: 'grok-4.3', usage: { total_tokens: 30 }, choices: [{ message: { content: response(sample()) } }],
      }), { status: requests === 1 ? 500 : 200, headers: { 'content-type': 'application/json', 'retry-after-ms': '1' } });
    },
  });
  await h.api.chat('PRIVATE-JID', original(), context());
  assert.equal(requests, 2);
  assert.equal(logs.filter(log => log.stage === 'ai.http').length, 2);
  assert.equal(logs.filter(log => log.stage === 'ai.request').length, 1);
  assert.ok(!JSON.stringify(logs).includes('SECRET'));
  assert.ok(!JSON.stringify(logs).includes('offline-only'));
});
