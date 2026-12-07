import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceHarness, sample, original } from './source-harness.mjs';

const { api } = await sourceHarness('draft.ts');
test('literal draft retains uppercase, closing paragraphs and intentional names', () => {
  const data = api.validateDraft(sample());
  api.validateSourceFidelity(data, [original()]);
  assert.equal(data.nome_visualizzato, 'PROVA');
  assert.equal(data.testo_chiusura, sample().testo_chiusura);
});
test('omitted closing, rewritten greeting, and changed case are rejected', () => {
  for (const changed of [
    { ...sample(), testo_chiusura: '' },
    { ...sample(), testo_chiusura: 'ricordandone la memoria.' },
    { ...sample(), nome_visualizzato: 'Prova' },
    { ...sample(), testo_apertura: sample().testo_apertura.replace('gruppo', 'Gruppo') },
  ]) assert.throws(() => api.validateSourceFidelity(changed, [original()]));
});
test('source paragraphs cannot silently move before the central name', () => {
  const data = { ...sample(), testo_apertura: sample().testo_apertura + '\n' + sample().testo_chiusura, testo_chiusura: '' };
  assert.throws(() => api.validateSourceFidelity(data, [original()]));
});
test('an administrative surname cannot replace or duplicate a standalone literal first name', () => {
  assert.throws(() => api.validateSourceFidelity({ ...sample(), nome_visualizzato: 'Prova Collaudo' }, [original()]));
  assert.throws(() => api.validateSourceFidelity({ ...sample(), testo_apertura: sample().testo_apertura + '\nPROVA' }, [original()]));
});
test('short metadata answers do not become obituary paragraphs', () => {
  api.validateSourceFidelity(sample(), [original(), 'Collaudo', 'Prova', 'partecipazione']);
  api.validateSourceFidelity({ ...sample(), tipologia: 'annuncio_famiglia', comune_nascita: '090064', comune_morte: '090046', data_morte: '07/12/2026' },
    [original(), 'comune nascita: Sassari', 'comune morte: Nulvi', 'data morte: 07/12/2026']);
});
test('surname removal changes only the display name and survives subsequent edits', () => {
  const first = { ...sample(), nome_visualizzato: 'Prova Collaudo' };
  const removed = api.applyEdits(first, [{ op: 'remove_surname' }], 'Togli Collaudo');
  assert.equal(removed.nome_visualizzato, 'Prova');
  assert.equal(removed.cognome_defunto, 'Collaudo');
  assert.equal(removed.testo_chiusura, first.testo_chiusura);
  assert.equal(first.nome_visualizzato, 'Prova Collaudo');
  const edited = api.applyEdits(removed, [{ op: 'replace', field: 'testo_apertura', before: 'gruppo', after: 'comitato' }], 'Sostituisci gruppo con comitato');
  assert.equal(edited.nome_visualizzato, 'Prova');
  assert.equal(edited.testo_chiusura, first.testo_chiusura);
});
test('moving a paragraph copies it literally and does not remove an internal name', () => {
  const first = { ...sample(), testo_apertura: sample().testo_apertura + '\n' + sample().testo_chiusura, testo_chiusura: '' };
  const moved = api.applyEdits(first, [{ op: 'move', from: 'testo_apertura', to: 'testo_chiusura', text: sample().testo_chiusura }], 'Sposta ricordandone dopo il nome');
  assert.equal(moved.testo_chiusura, sample().testo_chiusura);
  assert.ok(moved.testo_chiusura.includes('Ciao Prova'));
});
test('moving a paragraph below the name puts it before an existing farewell', () => {
  const paragraph = 'ricordandone con profonda stima il servizio per la comunità.';
  const first = { ...sample(), testo_apertura: sample().testo_apertura + '\n' + paragraph, testo_chiusura: 'Ciao Prova, che la terra ti sia lieve.' };
  const moved = api.applyEdits(first, [{ op: 'move', from: 'testo_apertura', to: 'testo_chiusura', text: paragraph, position: 'start' }], 'Sposta ricordandone subito dopo il nome');
  assert.equal(moved.testo_chiusura, sample().testo_chiusura);
});
test('ambiguous, stale, invented and unsupported operations never mutate a draft', () => {
  for (const [ops, request] of [
    [[{ op: 'set', field: 'nome_visualizzato', before: 'older draft', value: 'PROVA' }], 'Metti PROVA'],
    [[{ op: 'set', field: 'testo_chiusura', before: sample().testo_chiusura, value: 'Inventato' }], 'Cambia il finale'],
    [[{ op: 'remove_surname' }], 'Dove si trova il cognome?'],
    [[{ op: 'set', field: '__proto__', before: '', value: 'x' }], 'Metti x'],
    [[{ op: 'move', from: 'testo_chiusura', to: 'nome_visualizzato', text: 'Ciao' }], 'Sposta Ciao'],
  ]) assert.throws(() => api.applyEdits(sample(), ops, request));
});
test('runtime validation rejects wrong enums, types, dates and missing participation content', () => {
  for (const change of [
    { tipologia: 'unknown' }, { cognome_defunto: 3 }, { nome_visualizzato: '' }, { testo_apertura: '' },
    { localita: '' }, { data_morte: '31/02/2026' }, { simbolo: 'unknown' }, { foto_colonne: '1' }, { extra: 'hidden' },
  ]) assert.throws(() => api.validateDraft({ ...sample(), ...change }));
  assert.doesNotThrow(() => api.validateDraft({ ...sample(), data_morte: '29/02/2024' }));
});
