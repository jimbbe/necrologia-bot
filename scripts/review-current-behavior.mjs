// Offline audit probes. A reproduced defect is NOT an acceptance-test success.
// External APIs, WhatsApp and the publication browser are replaced with mocks.
// Run: node --experimental-vm-modules scripts/review-current-behavior.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import * as nodeModule from 'node:module';

const root = new URL('../', import.meta.url);
const silent = { log() {}, warn() {}, error() {} };
const tick = () => new Promise(resolve => setImmediate(resolve));
const draft = () => ({
  tipologia: 'partecipazione', cognome_defunto: 'Collaudo', nome_defunto: 'Prova',
  nome_visualizzato: 'PROVA', testo_apertura: 'Testo iniziale invariato.',
  testo_chiusura: 'Ricordandone le parole originali.\nCiao Prova.', localita: 'Nulvi',
});
function context() {
  return vm.createContext({ Buffer, console: silent, setTimeout() { return 1; }, clearTimeout() {} });
}
async function sourceModule(file, imports, ctx) {
  const typescript = await fs.readFile(new URL(file, root), 'utf8');
  const source = nodeModule.stripTypeScriptTypes
    ? nodeModule.stripTypeScriptTypes(typescript)
    : (await import('typescript')).transpileModule(typescript, {
        compilerOptions: { module: 99, target: 9 },
      }).outputText;
  const mod = new vm.SourceTextModule(source, { context: ctx, identifier: file });
  await mod.link(async name => {
    const value = imports[name];
    assert.ok(value, 'Unexpected dependency: ' + name);
    if (typeof value.evaluate === 'function') return value;
    return new vm.SyntheticModule(Object.keys(value), function () {
      for (const [key, item] of Object.entries(value)) this.setExport(key, item);
    }, { context: ctx });
  });
  await mod.evaluate();
  return mod;
}
const aiConfig = { XAI_API_KEY: 'offline-test', AI_MODEL: 'offline-test', MAX_HISTORY: 30 };
const prompt = { getSystemPrompt: () => 'Offline test.', NECROLOGIO_COMPLETE_TAG: '[NECROLOGIO_COMPLETO]' };
async function aiHarness(replies) {
  let calls = 0;
  class OfflineAI {
    chat = { completions: { create: async () => ({ choices: [{ message: { content: replies[calls++] } }] }) } };
  }
  const mod = await sourceModule('src/ai/chat.ts', {
    openai: { default: OfflineAI }, '../config.js': { config: aiConfig }, './prompt.js': prompt,
  }, context());
  return { api: mod.namespace, get calls() { return calls; } };
}
async function handlerHarness(options = {}) {
  const ctx = context();
  const config = { PREVIEW_ONLY: options.preview !== false, DRY_RUN: options.preview !== false, SESSION_TIMEOUT_MS: 1800000 };
  const session = await sourceModule('src/session.ts', {
    './config.js': { config }, './events.js': { bus: { emit() {} } },
  }, ctx);
  const preview = await sourceModule('src/preview.ts', {}, ctx);
  const messages = [];
  let submits = 0;
  const mod = await sourceModule('src/handler.ts', {
    './whatsapp.js': {
      sendMessage: async (_jid, text) => { messages.push(text); return options.textOk !== false; },
      sendImage: async () => options.imageOk !== false,
    },
    './ai/chat.js': { chat: options.chat || (async () => draft()), clearChatHistory() {} },
    './session.js': session,
    './browser/form.js': { fillFormAndScreenshot: async () => Buffer.from('offline-preview'), submitForm: async () => { submits++; } },
    './browser/cancel.js': { cancelNecrologio: async () => { throw new Error('Unexpected deletion'); } },
    './browser/helpers.js': { closeBrowser: async () => {} },
    './preview.js': preview, './config.js': { config }, './events.js': { bus: { emit() {} } },
  }, ctx);
  return { api: mod.namespace, session: session.namespace, messages, get submits() { return submits; } };
}
const tag = data => '[NECROLOGIO_COMPLETO]\n' + JSON.stringify(data);
const results = [];

const renderer = await sourceModule('src/preview.ts', {}, context());
const rendered = renderer.namespace.generateTextPreview(draft());
assert.ok(rendered.includes(draft().testo_chiusura));
assert.ok(rendered.includes('*PROVA*'));
results.push('CONTROL: preview retains supplied closing paragraphs and display name.');
{
  const h = await aiHarness([tag(draft())]);
  const result = await h.api.chat('offline-test', 'Preserva il nome PROVA.');
  assert.equal(result.nome_visualizzato, 'Prova');
  results.push('REPRODUCED: AI adapter changes supplied uppercase display name in code.');
}
{
  const h = await aiHarness([tag({ ...draft(), tipologia: 'unsupported-type' })]);
  const result = await h.api.chat('offline-test', 'Offline validation test.');
  assert.equal(result.tipologia, 'unsupported-type');
  results.push('REPRODUCED: unsupported publication type is accepted as complete data.');
}
{
  const h = await aiHarness([tag({ cognome_defunto: 'Collaudo', tipologia: 'partecipazione' }), tag(draft())]);
  const result = await h.api.chat('offline-test', 'Offline missing-field test.');
  assert.equal(h.calls, 2);
  assert.equal(typeof result, 'string');
  assert.ok(result.includes('[NECROLOGIO_COMPLETO]'));
  results.push('REPRODUCED: validation retry returns internal tagged JSON as user-facing text.');
}
{
  const h = await handlerHarness({ textOk: false });
  await h.api.handleMessage('offline-test', '#necro dati di prova');
  assert.equal(h.session.getSession('offline-test').state, 'confirming');
  results.push('REPRODUCED: confirming state is enabled after failed text-preview delivery.');
}
{
  const h = await handlerHarness({ preview: false, textOk: false, imageOk: false });
  await h.api.handleMessage('offline-test', '#necro dati di prova');
  await h.api.handleMessage('offline-test', '#conferma');
  assert.equal(h.submits, 1);
  results.push('REPRODUCED WITH MOCKS ONLY: submit permitted after both previews fail delivery.');
}
{
  let resolve;
  const pending = new Promise(r => { resolve = r; });
  const h = await handlerHarness({ chat: async () => pending });
  const handling = h.api.handleMessage('offline-test', '#necro dati di prova');
  await tick();
  assert.equal(await h.api.cancelSessionFromAdmin('offline-test'), true);
  const afterCancel = h.messages.length;
  resolve(draft());
  await handling;
  assert.equal(h.session.getSession('offline-test'), undefined);
  assert.ok(h.messages.slice(afterCancel).some(text => text.includes('ANTEPRIMA')));
  results.push('REPRODUCED: pending AI response sends a new preview after admin cancellation.');
}
{
  let calls = 0;
  const h = await handlerHarness({ chat: async () => calls++ === 0 ? draft() : 'Il testo è nella bozza.' });
  await h.api.handleMessage('offline-test', '#necro dati di prova');
  await h.api.handleMessage('offline-test', 'Dove si trova il paragrafo finale?');
  assert.equal(h.session.getSession('offline-test').state, 'collecting');
  assert.equal(h.session.getSession('offline-test').data, null);
  results.push('REPRODUCED: a question clears the saved draft and restarts collection.');
}
{
  const { default: ActualOpenAI } = await import(new URL('node_modules/openai/index.mjs', root));
  let requests = 0;
  class OfflineOpenAI extends ActualOpenAI {
    constructor(options) {
      super({ ...options, fetch: async () => {
        requests++;
        return new Response('{"error":{"message":"offline simulated failure"}}', {
          status: 500, headers: { 'content-type': 'application/json', 'retry-after-ms': '1' },
        });
      } });
    }
  }
  const ctx = vm.createContext({ Buffer, console: silent, setTimeout(fn) { queueMicrotask(fn); return 1; }, clearTimeout() {} });
  const mod = await sourceModule('src/ai/chat.ts', {
    openai: { default: OfflineOpenAI }, '../config.js': { config: aiConfig }, './prompt.js': prompt,
  }, ctx);
  await assert.rejects(mod.namespace.chat('offline-test', 'Offline retry test.'));
  assert.equal(requests, 9);
  results.push('REPRODUCED: nested retries perform nine HTTP attempts on repeated 500 responses (all fetches mocked).');
}
console.log(JSON.stringify({ probeCount: results.length, networkCalls: 0, realPublications: 0, results }, null, 2));
