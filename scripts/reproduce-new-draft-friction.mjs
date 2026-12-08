// Historical diagnostic: assertions describe current defects, not acceptance criteria.
// Uses fictional text and hypothetical AI replies; no network or publication.
import assert from 'node:assert/strict';
import { sourceHarness, sample } from '../test/source-harness.mjs';

const data = { ...sample(), nome_visualizzato: 'Prova Collaudo.',
  testo_apertura: 'Il gruppo di Nulvi è vicino alla famiglia.', testo_chiusura: '', localita: 'Castelsardo' };
const body = `${data.testo_apertura}\n${data.nome_visualizzato}\n${data.localita}`;
const normal = `Fai una partecipazione per Prova Collaudo\n\n${body}`;
const withCity = `Fai una partecipazione per Prova Collaudo Castelsardo\n\n${body}`;
const draft = await sourceHarness('draft.ts');
draft.api.prepareInitialDraft(data, [normal]);
assert.throws(() => draft.api.prepareInitialDraft(data, [withCity]), error => error.reason === 'source_missing');

const logs = [], sent = [], calls = [];
class OfflineAI {
  chat = { completions: { create: async (...args) => {
    calls.push([{ ...args[0], messages: JSON.parse(JSON.stringify(args[0].messages)) }]);
    const response = calls.length % 2 === 1 ? { action: 'draft', data }
      : { action: 'ask', text: 'Quale modifica o correzione desideri?' };
    return { model: 'grok-4.3', usage: { total_tokens: 1 }, choices: [{ message: { content: JSON.stringify(response) } }] };
  } } };
}
const h = await sourceHarness('handler.ts', {
  openai: { default: OfflineAI },
  'config.ts': { config: { AI_MODEL: 'grok-4-1-fast', MAX_HISTORY: 30, PREVIEW_ONLY: true, DRY_RUN: true, SESSION_TIMEOUT_MS: 1800000 } },
  'events.ts': { bus: { emit() {} } },
  'whatsapp.ts': { sendMessage: async (_jid, text) => { sent.push(text); return true; }, sendImage: async () => { throw new Error('No image'); } },
  'browser/helpers.ts': { closeBrowser: async () => {} },
  'browser/form.ts': { PublicationUncertainError: class extends Error {}, fillFormAndScreenshot: async () => { throw new Error('No browser'); }, submitForm: async () => { throw new Error('No publication'); } },
  'browser/cancel.ts': { cancelNecrologio: async () => { throw new Error('No deletion'); } },
}, { console: { log: line => logs.push(JSON.parse(line)), warn() {}, error() {} } });
await h.api.handleMessage('offline', '#necro');
await h.api.handleMessage('offline', withCity);
const session = h.module('session.ts').getSession('offline');
assert.equal(session.data, null);
assert.equal(session.revision, 0);
assert.equal(session.originalMessages[0], withCity);
assert.equal(sent.at(-1), 'Quale modifica o correzione desideri?');
assert.equal(calls.length, 2);
assert.ok(logs.some(log => log.stage === 'ai.validation' && log.reason === 'source_missing' && log.attempt === 1));
assert.ok(calls[1][0].messages.at(-1).content.includes('Se non puoi applicare la modifica usa ask'));
await h.api.handleMessage('offline', 'Nessuna delle due');
assert.equal(session.originalMessages.length, 2);
assert.equal(session.originalMessages[1], 'Nessuna delle due');
assert.equal(sent.at(-1), 'Quale modifica o correzione desideri?');
await h.api.handleMessage('offline', '#cancella');
assert.equal(h.module('session.ts').getSession('offline'), undefined);
await h.api.handleMessage('offline', '#necro');
const fresh = h.module('session.ts').getSession('offline');
assert.notEqual(fresh, session);
assert.equal(fresh.data, null);
assert.equal(fresh.originalMessages.length, 0);
const freshCallIndex = calls.length;
await h.api.handleMessage('offline', withCity);
assert.equal(calls[freshCallIndex][0].messages.some(message => message.role === 'assistant'), false);
assert.equal(calls.length, 6);
assert.equal(logs.filter(log => log.stage === 'ai.validation' && log.reason === 'source_missing').length, 3);

console.log(JSON.stringify({ networkCalls: 0, publications: 0, checks: [
  'CONTROL: a faithful standalone name ending in a period is accepted with the normal header.',
  'CONFIRMED: appending the explicitly supplied locality to the instruction header rejects the same faithful draft as source_missing.',
  'HYPOTHETICAL REPLAY: the generic validation repair followed by action ask creates an editing question although no draft exists.',
  'CONFIRMED: an answer rejecting that question is appended to originalMessages as if it were announcement content.',
  'CONTROL: cancellation and new session clear draft state, original messages and AI history; code does not require a previous session to reproduce the failure.',
] }, null, 2));
