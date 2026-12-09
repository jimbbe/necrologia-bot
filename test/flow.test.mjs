import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceHarness, sample, original, tick } from './source-harness.mjs';

async function harness(replies) {
  const logs = [], sent = [], calls = [];
  class OfflineAI {
    chat = { completions: { create: async (...args) => {
      calls.push(args);
      const reply = replies[calls.length - 1];
      if (reply instanceof Error) throw reply;
      const value = typeof reply === 'function' ? await reply(...args) : reply;
      return { model: 'grok-4.3', usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30,
        prompt_tokens_details: { cached_tokens: 5 }, completion_tokens_details: { reasoning_tokens: 2 } },
        choices: [{ message: { content: JSON.stringify(value) } }] };
    } } };
  }
  const h = await sourceHarness('handler.ts', {
    openai: { default: OfflineAI },
    'config.ts': { config: { PREVIEW_ONLY: true, DRY_RUN: true, AI_MODEL: 'grok-4-1-fast', MAX_HISTORY: 30, SESSION_TIMEOUT_MS: 1800000 } },
    'events.ts': { bus: { emit() {} } },
    'whatsapp.ts': { sendMessage: async (_jid, text) => { sent.push(text); return true; }, sendImage: async () => { throw new Error('No images'); } },
    'browser/helpers.ts': { closeBrowser: async () => {} },
    'browser/form.ts': { PublicationUncertainError: class extends Error {},
      fillFormAndScreenshot: async () => { throw new Error('No browser'); }, submitForm: async () => { throw new Error('No publication'); } },
    'browser/cancel.ts': { cancelNecrologio: async () => { throw new Error('No deletion'); } },
  }, { console: { log: line => logs.push(JSON.parse(line)), error() {}, warn() {} } });
  return { ...h, logs, sent, calls, session: h.module('session.ts') };
}
const draft = data => ({ action: 'draft', data });
const remove = () => ({ action: 'edit', operations: [{ op: 'delete', field: 'testo_chiusura', text: 'nulvi', before_context: 'lieve.' }] });

test('photo reception, conversational preferences, replacement and removal use the real adapter without publication', async () => {
  const initial = { ...sample(), simbolo: 'croce_cristiana' };
  const h = await harness([draft(initial), { action: 'edit', operations: [
    { op: 'set', field: 'foto_tipo', before: null, value: 'colori' },
    { op: 'set', field: 'foto_colonne', before: '', value: '1' },
  ] }, { action: 'edit', operations: [
    { op: 'set', field: 'foto_tipo', before: 'colore', value: 'bianco e nero' },
    { op: 'set', field: 'foto_colonne', before: '1', value: 2 },
  ] }, { action: 'edit', operations: [{ op: 'set', field: 'foto_tipo', before: 'bn', value: '' }] }]);
  await h.api.handleMessage('test', '#necro ' + original());
  const photo = Buffer.from('offline-photo');
  await h.api.handleMessage('test', '[foto]', photo);
  assert.equal(h.calls.length, 1);
  assert.equal(h.session.getPhoto('test'), photo);
  assert.equal(h.session.getSession('test').previewRevision, null);
  await h.api.handleMessage('test', 'A colori, su una colonna');
  const context = JSON.parse(h.calls[1][0].messages[1].content);
  assert.equal(context.hasPhoto, true);
  assert.equal(h.session.getSession('test').data.foto_tipo, 'colore');
  assert.equal(h.session.getSession('test').data.foto_colonne, 1);
  assert.ok(h.sent.at(-1).includes('[FOTO 1 col. colori]'));
  assert.equal(h.session.getSession('test').data.simbolo, 'croce_cristiana');
  const replacement = Buffer.from('offline-replacement');
  await h.api.handleMessage('test', '[foto]', replacement);
  assert.equal(h.session.getPhoto('test'), replacement);
  assert.equal(h.calls.length, 2);
  assert.equal(h.session.getSession('test').previewRevision, h.session.getSession('test').revision);
  await h.api.handleMessage('test', 'Meglio in bianco e nero su due colonne');
  assert.ok(h.sent.at(-1).includes('[FOTO 2 col. B/N]'));
  await h.api.handleMessage('test', 'Togli la foto');
  assert.ok(!h.sent.at(-1).includes('[FOTO'));
  const data = h.session.getSession('test').data;
  assert.equal(data.testo_apertura, initial.testo_apertura);
  assert.equal(data.testo_chiusura, initial.testo_chiusura);
  assert.equal(data.nome_visualizzato, initial.nome_visualizzato);
  assert.equal(h.logs.filter(e => e.stage === 'photo.received').length, 2);
  assert.ok(h.logs.some(e => e.stage === 'ai.request' && e.hasPhoto));
  assert.ok(!h.logs.some(e => e.stage === 'ai.validation' && e.outcome === 'failed'));
  await h.api.handleMessage('test', '#conferma');
  assert.ok(h.logs.some(e => e.stage === 'publication' && e.reason === 'test_mode'));
});

test('photo caption carries attachment state and malformed metadata is repaired with a specific field reason', async () => {
  const h = await harness([draft(sample()), { action: 'edit', operations: [
    { op: 'set', field: 'foto_tipo', before: '', value: 'PRIVATE_INVALID_VALUE' },
  ] }, { action: 'edit', operations: [
    { op: 'set', field: 'foto_tipo', before: '', value: 'colore' },
    { op: 'set', field: 'foto_colonne', before: '', value: 2 },
  ] }]);
  await h.api.handleMessage('test', '#necro ' + original());
  await h.api.handleMessage('test', 'Questa foto a colori su due colonne', Buffer.from('offline-photo'));
  assert.equal(JSON.parse(h.calls[1][0].messages[1].content).hasPhoto, true);
  const repair = h.calls[2][0].messages.at(-1).content;
  assert.ok(repair.includes('foto_tipo'));
  assert.ok(repair.includes('enum'));
  assert.ok(!repair.includes('PRIVATE_INVALID_VALUE'));
  assert.equal(h.session.getSession('test').data.foto_tipo, 'colore');
  assert.equal(h.session.getSession('test').data.foto_colonne, 2);
  assert.ok(h.logs.some(e => e.stage === 'draft.validation' && e.field === 'foto_tipo' && e.rule === 'enum'));
  assert.ok(h.logs.some(e => e.stage === 'ai.validation' && e.outcome === 'failed' && e.field === 'foto_tipo'));
  assert.ok(!JSON.stringify(h.logs).includes('PRIVATE'));
});

test('adapter traces the complete conversational draft/preview/confirmation without content', async () => {
  const data = sample();
  const h = await harness([draft(data)]);
  await h.api.handleMessage('PRIVATE-JID', '#necro ' + original());
  assert.equal(h.calls.length, 1);
  assert.equal((h.sent[0].match(/Nulvi/g) || []).length, 1);
  assert.equal(h.session.getSession('PRIVATE-JID').data.testo_chiusura, data.testo_chiusura);
  await h.api.handleMessage('PRIVATE-JID', '#conferma');
  const first = h.logs.filter(log => log.traceId === h.logs[0].traceId);
  for (const stage of ['turn.received', 'turn.started', 'ai.request', 'ai.response', 'ai.validation', 'draft.validated', 'delivery', 'preview.ready', 'turn.end']) {
    assert.ok(first.some(log => log.stage === stage), stage);
  }
  assert.equal(new Set(h.logs.map(log => log.traceId)).size, 2);
  assert.equal(new Set(h.logs.filter(log => log.sessionId).map(log => log.sessionId)).size, 1);
  assert.ok(h.logs.some(log => log.stage === 'publication' && log.reason === 'test_mode'));
  assert.ok(h.logs.some(log => log.stage === 'ai.response' && log.inputTokens === 20 && log.cachedTokens === 5 && log.reasoningTokens === 2));
  const serialized = JSON.stringify(h.logs);
  for (const privateText of ['PRIVATE-JID', 'Nulvi', 'Collaudo', 'ricordandone', 'famiglia']) assert.ok(!serialized.includes(privateText));
});

for (const instruction of ['Togli nulvi sotto lieve', "Dopo la parola lieve. C'è scritto Nulvi, eliminalo", 'Togli il doppio Nulvi']) {
  test(`existing bad draft is edited through adapter: ${instruction}`, async () => {
    const h = await harness([draft(sample()), remove()]);
    await h.api.handleMessage('test', '#necro ' + original());
    // A historical draft, not a newly accepted duplicate.
    h.session.updateDraft('test', { ...sample(), testo_chiusura: sample().testo_chiusura + '\nNulvi' });
    await h.api.handleMessage('test', instruction);
    assert.equal(h.calls.length, 2);
    assert.equal(h.session.getSession('test').data.testo_chiusura, sample().testo_chiusura);
    assert.equal((h.sent.at(-1).match(/Nulvi/g) || []).length, 1);
    assert.ok(h.logs.some(log => log.stage === 'edit.result' && log.phase === 'apply' && log.changedFields === 1));
  });
}

test('shortened field is accepted without requiring the user to dictate the remaining paragraph', async () => {
  const bad = { ...sample(), testo_chiusura: sample().testo_chiusura + '\nNulvi' };
  const h = await harness([draft(sample()), { action: 'edit', operations: [{ op: 'set', field: 'testo_chiusura', before: bad.testo_chiusura, value: sample().testo_chiusura }] }, { action: 'ask', text: 'Nulvi compare già una sola volta.' }]);
  await h.api.handleMessage('test', '#necro ' + original());
  h.session.updateDraft('test', bad);
  await h.api.handleMessage('test', 'Quello sotto lieve non ci va');
  assert.equal(h.calls.length, 2);
  assert.equal(h.session.getSession('test').data.testo_chiusura, sample().testo_chiusura);
  const revision = h.session.getSession('test').revision;
  await h.api.handleMessage('test', 'Togli il doppio Nulvi');
  assert.equal(h.calls.length, 3);
  assert.equal(h.session.getSession('test').revision, revision);
  assert.ok(h.sent.at(-1).includes('già una sola volta'));
});

test('a technical no-op is repaired into an explanation without changing the draft', async () => {
  const h = await harness([draft(sample()), { action: 'edit', operations: [{ op: 'replace', field: 'localita', before: 'Nulvi', after: 'Nulvi' }] }, { action: 'ask', text: 'Il testo è già così.' }]);
  await h.api.handleMessage('test', '#necro ' + original());
  const revision = h.session.getSession('test').revision;
  await h.api.handleMessage('test', 'Togli il doppio Nulvi');
  assert.equal(h.calls.length, 3);
  assert.equal(h.session.getSession('test').revision, revision);
  assert.ok(h.logs.some(log => log.reason === 'unchanged' && log.stage === 'ai.validation'));
});

test('all natural conversation reaches the model with current draft and edit mode', async () => {
  const h = await harness([draft(sample()), ...Array.from({ length: 4 }, () => ({ action: 'ask', text: 'Ho conservato il paragrafo.' }))]);
  await h.api.handleMessage('test', '#necro ' + original());
  for (const message of ['Quel pezzo alla fine non va bene', 'Dove è finito il testo?', 'Hai modificato il testo.', 'Ok']) await h.api.handleMessage('test', message);
  assert.equal(h.calls.length, 5);
  assert.equal(h.session.getSession('test').revision, 1);
  const context = JSON.parse(h.calls.at(-1)[0].messages[1].content);
  assert.equal(context.mode, 'edit');
  assert.equal(context.currentDraft.testo_chiusura, sample().testo_chiusura);
});

test('API errors are classified and raw SDK contents never reach telemetry', async () => {
  const error = Object.assign(new Error('PRIVATE-REQUEST-AND-KEY'), { status: 401 });
  const h = await harness([draft(sample()), error]);
  await h.api.handleMessage('test', '#necro ' + original());
  await h.api.handleMessage('test', 'Togli Nulvi');
  assert.ok(h.logs.some(log => log.stage === 'ai.error' && log.statusCode === 401 && log.reason === 'api_error'));
  assert.ok(h.logs.some(log => log.stage === 'turn.error' && log.reason === 'api_error'));
  assert.ok(h.sent.at(-1).includes('servizio IA'));
  assert.ok(!JSON.stringify(h.logs).includes('PRIVATE-REQUEST-AND-KEY'));
});

test('concurrent turns retain distinct trace ids, the same session id, and blocked stale confirmation', async () => {
  let resolve;
  const pending = new Promise(r => { resolve = r; });
  const h = await harness([draft(sample()), async () => pending]);
  await h.api.handleMessage('test', '#necro ' + original());
  const edit = h.api.handleMessage('test', 'Sostituisci gruppo con comitato');
  await tick();
  const confirm = h.api.handleMessage('test', '#conferma');
  resolve({ action: 'edit', operations: [{ op: 'replace', field: 'testo_apertura', before: 'gruppo', after: 'comitato' }] });
  await Promise.all([edit, confirm]);
  assert.equal(new Set(h.logs.filter(log => log.stage === 'turn.received').map(log => log.traceId)).size, 3);
  assert.equal(new Set(h.logs.filter(log => log.sessionId).map(log => log.sessionId)).size, 1);
  const blocked = h.logs.find(log => log.reason === 'stale_confirmation');
  assert.ok(blocked);
  assert.ok(!h.logs.some(log => log.traceId === blocked.traceId && log.stage === 'ai.request'));
});

test('progressive natural data, a declined question and header locality lead to a draft without literal-copy rejection', async () => {
  const data = { ...sample(), nome_visualizzato: 'Prova Collaudo.', localita: 'Castelsardo' };
  const h = await harness([
    { action: 'ask', text: 'Come si chiamava e dove vuoi inserirlo?' },
    { action: 'ask', text: 'Va bene, dimmi pure il testo.' },
    draft(data),
  ]);
  await h.api.handleMessage('test', '#necro');
  await h.api.handleMessage('test', 'Mi aiuti a preparare una partecipazione?');
  await h.api.handleMessage('test', 'Nessuna delle due, ti mando il testo');
  await h.api.handleMessage('test', 'Fai una partecipazione per Prova Collaudo Castelsardo\n\n' + data.testo_apertura + '\nProva Collaudo.\n' + data.testo_chiusura + '\nCastelsardo');
  assert.equal(h.calls.length, 3);
  assert.equal(h.session.getSession('test').revision, 1);
  assert.ok(!h.sent.at(-1).includes('Nessuna delle due'));
  assert.equal(h.session.getSession('test').data.localita, 'Castelsardo');
  assert.ok(h.logs.some(log => log.stage === 'ai.request' && log.mode === 'create' && log.hasDraft === false));
});

test('advice is not applied until accepted, and accepted model wording changes only the requested field', async () => {
  const suggestion = 'Il gruppo ricorda Prova con affetto.';
  const h = await harness([draft(sample()), { action: 'ask', text: 'Ti propongo: ' + suggestion },
    { action: 'edit', operations: [{ op: 'set', field: 'testo_apertura', before: sample().testo_apertura, value: suggestion }] }]);
  await h.api.handleMessage('test', '#necro ' + original());
  await h.api.handleMessage('test', 'Che frase più affettuosa mi consigli?');
  assert.equal(h.session.getSession('test').revision, 1);
  await h.api.handleMessage('test', 'Sì, usa quella che hai proposto');
  assert.equal(h.session.getSession('test').revision, 2);
  assert.equal(h.session.getSession('test').data.testo_apertura, suggestion);
  assert.equal(h.session.getSession('test').data.testo_chiusura, sample().testo_chiusura);
  assert.equal(h.session.getSession('test').data.localita, 'Nulvi');
  assert.ok(h.calls.at(-1)[0].messages.some(message => message.role === 'assistant' && message.content.includes(suggestion)));
});

test('two consecutive creations start with separate state and no previous assistant turns', async () => {
  const h = await harness([draft(sample()), draft({ ...sample(), nome_visualizzato: 'Prova Collaudo.' })]);
  await h.api.handleMessage('test', '#necro ' + original());
  await h.api.handleMessage('test', '#conferma');
  await h.api.handleMessage('test', '#necro ' + original());
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1][0].messages.some(message => message.role === 'assistant'), false);
  assert.equal(JSON.parse(h.calls[1][0].messages[1].content).mode, 'create');
  assert.equal(h.session.getSession('test').revision, 1);
});
