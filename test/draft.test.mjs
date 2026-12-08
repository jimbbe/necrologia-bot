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

test('one source occurrence cannot be reused for locality and closing', () => {
  const bad = { ...sample(), testo_chiusura: sample().testo_chiusura + '\nNulvi' };
  assert.throws(() => api.validateSourceFidelity(bad, [original()]), error => error.reason === 'source_overlap');
  const repaired = api.prepareInitialDraft(bad, [original()]);
  assert.equal(repaired.testo_chiusura, sample().testo_chiusura);
  assert.equal(repaired.localita, 'Nulvi');
  assert.equal(bad.testo_chiusura.endsWith('\nNulvi'), true);
});

test('intentional repeated locality and locality inside a sentence are retained', () => {
  for (const closing of [sample().testo_chiusura + '\nNulvi', 'Il gruppo di Nulvi ricorda Prova.']) {
    const data = { ...sample(), testo_chiusura: closing };
    assert.equal(api.prepareInitialDraft(data, [original(data)]).testo_chiusura, closing);
  }
  const data = { ...sample(), testo_chiusura: sample().testo_chiusura + '\nNulvi' };
  assert.equal(api.prepareInitialDraft(data, [original(data).replace(/Nulvi$/, 'località: Nulvi')]).testo_chiusura, data.testo_chiusura);
});

test('display identity supplied only in the header remains usable without copying the instruction into prose', () => {
  const data = { ...sample(), nome_visualizzato: 'Prova Collaudo' };
  const source = original(data).replace('\nProva Collaudo\n', '\n');
  assert.equal(api.prepareInitialDraft(data, [source]).nome_visualizzato, 'Prova Collaudo');
});

test('overlap protection also covers arbitrary visible fields and repeated whole paragraphs', () => {
  for (const changed of [
    { ...sample(), versetto: 'Il gruppo' },
    { ...sample(), testo_centrale: sample().testo_chiusura },
  ]) assert.throws(() => api.prepareInitialDraft(changed, [original()]));
});

for (const request of ['Togli nulvi sotto lieve', "Dopo la parola lieve. C'è scritto Nulvi, eliminalo", 'Togli il doppio Nulvi']) {
  test(`delete resolves the screenshot instruction without rewriting: ${request}`, () => {
    const bad = { ...sample(), testo_chiusura: sample().testo_chiusura + '\nNulvi' };
    assert.equal(api.isEditRequest(request), true);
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

test('no-op, mandatory locality removal, queries and full set rewrites fail atomically', () => {
  const data = sample();
  for (const [ops, request, reason] of [
    [[{ op: 'replace', field: 'localita', before: 'Nulvi', after: 'Nulvi' }], 'Togli il doppio Nulvi', 'unchanged'],
    [[{ op: 'delete', field: 'localita', text: 'Nulvi' }], 'Togli Nulvi', 'required_field'],
    [[{ op: 'delete', field: 'testo_chiusura', text: 'Ciao' }], 'Dove è il testo?', 'edit_not_authorized'],
    [[{ op: 'delete', field: 'testo_chiusura', text: 'Ciao' }], 'Non togliere Ciao', 'edit_not_authorized'],
    [[{ op: 'set', field: 'testo_chiusura', before: data.testo_chiusura, value: 'Ciao Prova, che la terra ti sia lieve.' }], 'Togli ricordandone', 'new_text_missing'],
  ]) assert.throws(() => api.applyEdits(data, ops, request), error => error.reason === reason);
  assert.deepEqual(data, sample());
});

test('already satisfied checks do not confuse another surname occurrence with display name', () => {
  const data = sample();
  assert.equal(api.requestAlreadySatisfied(data, 'Togli Collaudo'), true);
  assert.equal(api.requestAlreadySatisfied(data, 'Togli Collaudo dal finale'), false);
  assert.equal(api.requestAlreadySatisfied(data, 'Togli il doppio Nulvi'), true);
  assert.equal(api.requestAlreadySatisfied({ ...data, testo_chiusura: data.testo_chiusura + '\nNulvi' }, 'Togli il doppio Nulvi'), false);
});

test('duplicate removal must achieve its postcondition and cannot change another field or leave partial locality text', () => {
  const data = { ...sample(), testo_chiusura: sample().testo_chiusura + '\nNulvi' };
  for (const op of [
    { op: 'delete', field: 'testo_chiusura', text: 'N', before_context: 'lieve.' },
    { op: 'set', field: 'nome_visualizzato', before: 'PROVA', value: 'Nulvi' },
  ]) assert.throws(() => api.applyEdits(data, [op], 'Togli il doppio Nulvi'), error => error.reason === 'intent_unresolved');
  assert.equal(data.testo_chiusura.endsWith('\nNulvi'), true);
});
