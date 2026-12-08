// Diagnostic reproductions for the deployed cffd973 text workflow.
// These assertions describe defects, NOT desired acceptance behavior.
// AI replies in the handler replay are hypothetical; they are not recovered VPS logs.
// No network, credentials, WhatsApp client or publication browser is used.
import assert from 'node:assert/strict';
import { sourceHarness, sample, original } from '../test/source-harness.mjs';

const data = { ...sample(), nome_visualizzato: 'PROVA COLLAUDO',
  testo_apertura: 'Il gruppo di prova è vicino alla famiglia.',
  testo_chiusura: 'ricordandone con profonda stima il servizio per la comunità.\nCiao Prova, che la terra ti sia lieve.' };
const input = original(data);
const duplicated = { ...data, testo_chiusura: data.testo_chiusura + '\nNulvi' };
const h = await sourceHarness('preview.ts');
const draft = h.module('draft.ts');
const results = [];

draft.validateDraft(duplicated);
draft.validateSourceFidelity(duplicated, [input]);
assert.equal((input.match(/Nulvi/g) || []).length, 1);
assert.equal((h.api.generateTextPreview(duplicated).match(/Nulvi/g) || []).length, 2);
results.push('CONFIRMED: source has one Nulvi, validator accepts two visible copies.');

assert.equal(draft.isEditRequest('Togli nulvi sotto lieve'), true);
assert.equal(draft.isEditRequest("Dopo la parola lieve. C'è scritto Nulvi, eliminalo"), false);
assert.equal(draft.isEditRequest('Togli il doppio Nulvi'), true);
results.push('CONFIRMED: the contextual imperative starting with Dopo is rejected by the local intent gate.');

assert.throws(() => draft.applyEdits(duplicated, [{ op: 'set', field: 'testo_chiusura',
  before: duplicated.testo_chiusura, value: data.testo_chiusura }], 'Togli nulvi sotto lieve'));
results.push('CONFIRMED POSSIBLE REJECTION: setting the faithfully shortened field is rejected because its result was not typed in the request.');

assert.throws(() => draft.applyEdits(duplicated, [{ op: 'replace', field: 'testo_chiusura',
  before: 'nulvi', after: '' }], 'Togli nulvi sotto lieve'));
results.push('CONFIRMED POSSIBLE REJECTION: a lowercase target fails against the actual uppercase-initial Nulvi.');

assert.throws(() => draft.applyEdits(duplicated, [{ op: 'replace', field: 'localita',
  before: 'Nulvi', after: '' }], 'Togli il doppio Nulvi'));
results.push('CONFIRMED POSSIBLE REJECTION: deleting the locality field fails the mandatory-field check.');

const exactDelete = [{ op: 'replace', field: 'testo_chiusura', before: 'Nulvi', after: '' }];
const corrected = draft.applyEdits(duplicated, exactDelete, 'Togli nulvi sotto lieve');
assert.equal(corrected.localita, 'Nulvi');
assert.equal((h.api.generateTextPreview(corrected).match(/Nulvi/g) || []).length, 1);
results.push('CONTROL: deleting the exact occurrence from the closing field works and retains locality.');

const unchanged = draft.applyEdits(duplicated, [{ op: 'replace', field: 'localita',
  before: 'Nulvi', after: 'Nulvi' }], 'Togli il doppio Nulvi');
assert.equal(JSON.stringify(unchanged), JSON.stringify(duplicated));
results.push('CONFIRMED: a no-op replacement is accepted as a valid edit.');

let aiCalls = 0;
const replies = [
  { action: 'draft', data: duplicated },
  { action: 'edit', operations: [{ op: 'set', field: 'testo_chiusura', before: duplicated.testo_chiusura, value: data.testo_chiusura }] },
  { action: 'show' },
];
const sent = [];
const handler = await sourceHarness('handler.ts', {
  'config.ts': { config: { PREVIEW_ONLY: true, DRY_RUN: true, SESSION_TIMEOUT_MS: 1800000 } },
  'events.ts': { bus: { emit() {} } },
  'ai/chat.ts': { clearChatHistory() {}, chat: async () => replies[aiCalls++] },
  'whatsapp.ts': { sendMessage: async (_jid, text) => { sent.push(text); return true; }, sendImage: async () => { throw new Error('Unexpected image'); } },
  'browser/helpers.ts': { closeBrowser: async () => {} },
  'browser/form.ts': { PublicationUncertainError: class extends Error {},
    fillFormAndScreenshot: async () => { throw new Error('Unexpected browser'); },
    submitForm: async () => { throw new Error('Unexpected publication'); } },
  'browser/cancel.ts': { cancelNecrologio: async () => { throw new Error('Unexpected deletion'); } },
});
await handler.api.handleMessage('offline', '#necro ' + input);
await handler.api.handleMessage('offline', 'Togli nulvi sotto lieve');
assert.ok(sent.at(-1).includes('Non ho applicato la modifica'));
assert.equal(aiCalls, 2);
await handler.api.handleMessage('offline', "Dopo la parola lieve. C'è scritto Nulvi, eliminalo");
assert.equal(aiCalls, 2);
assert.equal((sent.at(-1).match(/Nulvi/g) || []).length, 2);
await handler.api.handleMessage('offline', 'Togli il doppio Nulvi');
assert.equal(aiCalls, 3);
assert.equal((sent.at(-1).match(/Nulvi/g) || []).length, 2);
results.push('HYPOTHETICAL AI REPLAY: set-rejection, local bypass and action show recreate the displayed sequence. Actual AI actions need telemetry that was not logged.');
console.log(JSON.stringify({ networkCalls: 0, realPublications: 0, checks: results }, null, 2));
