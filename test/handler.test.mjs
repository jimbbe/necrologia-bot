import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceHarness, sample, original, tick } from './source-harness.mjs';

async function harness(options = {}) {
  const sent = [];
  let calls = 0, fills = 0, submits = 0;
  class Uncertain extends Error {}
  const h = await sourceHarness('handler.ts', {
    'config.ts': { config: { PREVIEW_ONLY: options.preview !== false, DRY_RUN: options.dry !== false, SESSION_TIMEOUT_MS: 1800000 } },
    'events.ts': { bus: { emit() {} } },
    'ai/chat.ts': { clearChatHistory() {}, chat: async (...args) => {
      calls++; return options.chat ? options.chat(...args) : { action: 'draft', data: sample() };
    } },
    'whatsapp.ts': {
      sendMessage: async (_jid, text) => { sent.push(text); return options.textOk !== false; },
      sendImage: async () => options.imageOk !== false,
    },
    'browser/helpers.ts': { closeBrowser: async () => {} },
    'browser/form.ts': {
      PublicationUncertainError: Uncertain,
      fillFormAndScreenshot: async () => { fills++; return Buffer.from('offline verified preview'); },
      submitForm: async () => { submits++; if (options.uncertain) throw new Uncertain(); },
    },
    'browser/cancel.ts': { cancelNecrologio: async () => { throw new Error('Must never delete in this test'); } },
  });
  return { ...h, sent, session: h.module('session.ts'), get calls() { return calls; }, get fills() { return fills; }, get submits() { return submits; } };
}
const start = h => h.api.handleMessage('test', '#necro ' + original());

test('first complete text goes straight to one canonical preview and explicit final confirmation', async () => {
  const h = await harness();
  await start(h);
  const session = h.session.getSession('test');
  assert.equal(session.state, 'confirming');
  assert.equal(session.previewRevision, session.revision);
  assert.equal(session.originalMessages[0], original());
  assert.equal(session.originalData.nome_visualizzato, 'PROVA');
  assert.ok(h.sent[0].includes(sample().testo_chiusura));
  assert.equal(h.calls, 1);
  await h.api.handleMessage('test', '#conferma');
  assert.equal(h.submits, 0);
  assert.equal(h.fills, 0);
  assert.equal(h.session.getSession('test'), undefined);
  assert.ok(h.sent.at(-1).includes('[PREVIEW] PROVA:'));
});
test('questions, complaints and ok preserve data and never ask AI to rewrite', async () => {
  const h = await harness();
  await start(h);
  const session = h.session.getSession('test');
  const before = JSON.stringify(session.data);
  const revision = session.revision;
  for (const message of ['Dove è finito il paragrafo?', 'Hai modificato di nuovo il testo.', 'Ok']) await h.api.handleMessage('test', message);
  assert.equal(JSON.stringify(session.data), before);
  assert.equal(session.revision, revision);
  assert.equal(h.calls, 1);
  assert.equal(session.state, 'confirming');
  assert.equal(h.submits, 0);
});
test('surname removal uses code, keeps all paragraphs and does not reappear in completion', async () => {
  const data = { ...sample(), nome_visualizzato: 'Prova Collaudo' };
  const h = await harness({ chat: async () => ({ action: 'draft', data }) });
  await h.api.handleMessage('test', '#necro ' + original(data));
  await h.api.handleMessage('test', 'Togli Collaudo');
  const session = h.session.getSession('test');
  assert.equal(session.data.nome_visualizzato, 'Prova');
  assert.equal(session.data.cognome_defunto, 'Collaudo');
  assert.equal(session.data.testo_chiusura, data.testo_chiusura);
  assert.equal(h.calls, 1);
  await h.api.handleMessage('test', '#conferma');
  assert.ok(!h.sent.at(-1).includes('Collaudo'));
});
test('an omitted paragraph from AI is refused while the original remains available', async () => {
  const h = await harness({ chat: async () => ({ action: 'draft', data: { ...sample(), testo_chiusura: '' } }) });
  await start(h);
  assert.equal(h.session.getSession('test').data, null);
  assert.equal(h.session.getSession('test').originalMessages[0], original());
  assert.equal(h.session.getSession('test').state, 'collecting');
  assert.ok(!h.sent.some(s => s.includes('ANTEPRIMA')));
});
test('asking about an incomplete draft does not add the question to the original text', async () => {
  const h = await harness({ chat: async () => ({ action: 'ask', text: 'Qual è la località?' }) });
  await start(h);
  await h.api.handleMessage('test', 'Dove è il testo originale?');
  assert.equal(h.calls, 1);
  assert.equal(h.session.getSession('test').originalMessages.length, 1);
  assert.ok(h.sent.at(-1).includes(original()));
});
test('a full redraft after an edit is rejected and the previous draft remains confirmable', async () => {
  let n = 0;
  const h = await harness({ chat: async () => ({ action: 'draft', data: n++ ? { ...sample(), testo_chiusura: 'Inventato' } : sample() }) });
  await start(h);
  const before = JSON.stringify(h.session.getSession('test').data);
  await h.api.handleMessage('test', 'Cambia il finale');
  assert.equal(JSON.stringify(h.session.getSession('test').data), before);
  assert.equal(h.session.getSession('test').state, 'confirming');
});
test('AI failure during editing retains the draft and original', async () => {
  let n = 0;
  const h = await harness({ chat: async () => { if (n++) throw new Error('offline failure'); return { action: 'draft', data: sample() }; } });
  await start(h);
  await h.api.handleMessage('test', 'Cambia il finale');
  assert.equal(h.session.getSession('test').data.testo_chiusura, sample().testo_chiusura);
  assert.equal(h.session.getSession('test').originalMessages[0], original());
});
test('failed text delivery never permits confirmation or starts a browser', async () => {
  const h = await harness({ preview: false, dry: false, textOk: false });
  await start(h);
  await h.api.handleMessage('test', '#conferma');
  assert.equal(h.session.getSession('test').previewRevision, null);
  assert.equal(h.fills, 0);
  assert.equal(h.submits, 0);
});
test('failed screenshot delivery preserves draft but blocks publication', async () => {
  const h = await harness({ preview: false, dry: false, imageOk: false });
  await start(h);
  await h.api.handleMessage('test', '#conferma');
  assert.equal(h.session.getSession('test').state, 'collecting');
  assert.equal(h.session.getSession('test').data.nome_visualizzato, 'PROVA');
  assert.equal(h.submits, 0);
});
test('stale preview revision cannot authorize publication', async () => {
  const h = await harness({ preview: false, dry: false });
  await start(h);
  h.session.getSession('test').revision++;
  await h.api.handleMessage('test', '#conferma');
  assert.equal(h.submits, 0);
});
test('confirmation received while an edit is pending cannot approve the later preview', async () => {
  let resolve;
  let calls = 0;
  const pending = new Promise(r => { resolve = r; });
  const h = await harness({ preview: false, dry: false, chat: async () => calls++ ? pending : { action: 'draft', data: sample() } });
  await start(h);
  const edit = h.api.handleMessage('test', 'Sostituisci gruppo con comitato');
  await tick();
  const confirm = h.api.handleMessage('test', '#conferma');
  resolve({ action: 'edit', operations: [{ op: 'replace', field: 'testo_apertura', before: 'gruppo', after: 'comitato' }] });
  await Promise.all([edit, confirm]);
  assert.equal(h.submits, 0);
  assert.equal(h.session.getSession('test').data.testo_apertura, sample().testo_apertura.replace('gruppo', 'comitato'));
  await h.api.handleMessage('test', '#conferma');
  assert.equal(h.submits, 1);
});
test('DRY_RUN can prepare a form but never submits or deletes', async () => {
  const h = await harness({ preview: false });
  await start(h);
  await h.api.handleMessage('test', '#conferma');
  await h.api.handleMessage('test', '#elimina');
  assert.equal(h.fills, 1);
  assert.equal(h.submits, 0);
  assert.ok(h.sent.some(s => s.includes('[DRY_RUN] PROVA:')));
});
for (const admin of [false, true]) test(`pending AI cannot send a preview after ${admin ? 'admin' : 'user'} cancellation`, async () => {
  let resolve;
  let signal;
  const pending = new Promise(r => { resolve = r; });
  const h = await harness({ chat: async (_jid, _text, context) => { signal = context.signal; return pending; } });
  const handling = start(h);
  await tick();
  if (admin) assert.equal(await h.api.cancelSessionFromAdmin('test'), true);
  else await h.api.handleMessage('test', '#cancella');
  assert.equal(signal.aborted, true);
  const count = h.sent.length;
  resolve({ action: 'draft', data: sample() });
  await handling;
  assert.equal(h.sent.length, count);
  assert.equal(h.session.getSession('test'), undefined);
});
test('timeout invalidates an outstanding AI reply', async () => {
  let resolve;
  const pending = new Promise(r => { resolve = r; });
  const h = await harness({ chat: async () => pending });
  const handling = start(h);
  await tick();
  [...h.timers.values()].at(-1)();
  await tick();
  resolve({ action: 'draft', data: sample() });
  await handling;
  assert.equal(h.session.getSession('test'), undefined);
  assert.ok(!h.sent.some(s => s.includes('ANTEPRIMA')));
});
test('uncertain final save cannot trigger a duplicate submit or a new session', async () => {
  const h = await harness({ preview: false, dry: false, uncertain: true });
  await start(h);
  await h.api.handleMessage('test', '#conferma');
  assert.equal(h.session.getSession('test').state, 'uncertain');
  await h.api.handleMessage('test', '#conferma');
  await h.api.handleMessage('test', '#necro ' + original());
  assert.equal(h.submits, 1);
  assert.ok(h.sent.some(s => s.includes('potrebbe essere già pubblicato')));
});
