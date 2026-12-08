import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceHarness, sample } from './source-harness.mjs';
const { api } = await sourceHarness('draft.ts');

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
test('runtime validation rejects wrong enums, types, dates and missing participation content', () => {
  for (const change of [
    { tipologia: 'unknown' }, { cognome_defunto: 3 }, { nome_visualizzato: '' }, { testo_apertura: '' },
    { localita: '' }, { data_morte: '31/02/2026' }, { simbolo: 'unknown' }, { foto_colonne: '1' }, { extra: 'hidden' },
  ]) assert.throws(() => api.validateDraft({ ...sample(), ...change }));
  assert.doesNotThrow(() => api.validateDraft({ ...sample(), data_morte: '29/02/2024' }));
});

for (const request of ['Togli nulvi sotto lieve', "Dopo la parola lieve. C'è scritto Nulvi, eliminalo", 'Togli il doppio Nulvi']) {
  test(`delete resolves the screenshot instruction without rewriting: ${request}`, () => {
    const bad = { ...sample(), testo_chiusura: sample().testo_chiusura + '\nNulvi' };
    const result = api.applyEdits(bad, [{ op: 'delete', field: 'testo_chiusura', text: 'nulvi', before_context: 'LIEVE.' }], request);
    assert.deepEqual({ ...result }, sample());
  });
}

test('deletion requires unique context, preserves other occurrences and understands case', () => {
  const current = { ...sample(), testo_chiusura: 'A Nulvi\nCiao, lieve.\nNulvi' };
  assert.throws(() => api.applyEdits(current, [{ op: 'delete', field: 'testo_chiusura', text: 'nulvi' }], 'Togli Nulvi'), error => error.reason === 'ambiguous');
  const changed = api.applyEdits(current, [{ op: 'delete', field: 'testo_chiusura', text: 'NULVI', before_context: 'lieve.' }], 'Dopo lieve, eliminalo');
  assert.equal(changed.testo_chiusura, 'A Nulvi\nCiao, lieve.');
  assert.equal(changed.localita, 'Nulvi');
  assert.throws(() => api.applyEdits(current, [{ op: 'delete', field: 'testo_chiusura', text: 'Nulvi', before_context: 'inesistente' }], 'Togli Nulvi'), error => error.reason === 'target_missing');
});

test('deletion preserves surrounding text, line breaks and CRLF', () => {
  for (const [text, target, expected] of [
    ['Nulvi\r\nCiao.', 'Nulvi', 'Ciao.'],
    ['Ciao.\r\nNulvi', 'Nulvi', 'Ciao.'],
    ['A\nNulvi\nB', 'Nulvi', 'A\nB'],
    ['Ciao Nulvi, ciao.', 'Nulvi', 'Ciao , ciao.'],
  ]) {
    const value = api.applyEdits({ ...sample(), testo_chiusura: text }, [{ op: 'delete', field: 'testo_chiusura', text: target }], 'Togli Nulvi');
    assert.equal(value.testo_chiusura, expected);
  }
});


test('requested rewording accepts model-written text while preserving every other field', () => {
  const before = sample();
  const after = api.applyEdits(before, [{ op: 'set', field: 'testo_apertura', before: before.testo_apertura,
    value: 'Il gruppo ricorda con affetto Prova.' }], 'Rendilo più affettuoso');
  assert.equal(after.testo_apertura, 'Il gruppo ricorda con affetto Prova.');
  assert.deepEqual({ ...after, testo_apertura: before.testo_apertura }, before);
});

test('technical preconditions reject stale, unsupported and non-changing edits atomically', () => {
  const before = sample();
  for (const ops of [
    [{ op: 'set', field: 'nome_visualizzato', before: 'old', value: 'Prova' }],
    [{ op: 'set', field: '__proto__', before: '', value: 'x' }],
    [{ op: 'move', from: 'testo_chiusura', to: 'nome_visualizzato', text: 'Ciao' }],
    [{ op: 'delete', field: 'localita', text: 'Nulvi' }],
    [{ op: 'replace', field: 'localita', before: 'Nulvi', after: 'Nulvi' }],
  ]) assert.throws(() => api.applyEdits(before, ops, 'Una richiesta naturale'));
  assert.deepEqual(before, sample());
});
