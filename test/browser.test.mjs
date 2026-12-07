import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceHarness, sample } from './source-harness.mjs';

async function helpers() {
  return sourceHarness('browser/helpers.ts', {
    puppeteer: { default: {}, Browser: class {}, Page: class {} }, 'config.ts': { config: {} },
  });
}
function element(value = '') { return { value, dispatchEvent() {}, async click() {}, async evaluate(fn, ...args) { return fn(this, ...args); } }; }
test('missing nonempty fields fail; absent optional empty fields are tolerated', async () => {
  const h = await helpers();
  const page = { $: async () => null };
  await assert.rejects(h.api.fillTextarea(page, '#closing', 'original paragraph'));
  await assert.rejects(h.api.fillInput(page, '#name', 'PROVA'));
  assert.equal(await h.api.fillTextarea(page, '#optional', ''), false);
});
test('empty inputs are actually cleared and values are read back', async () => {
  const h = await helpers();
  const el = element('stale value');
  await h.api.fillInput({ $: async () => el }, '#subtitle', '');
  assert.equal(el.value, '');
  await h.api.fillTextarea({ $: async () => el }, '#closing', sample().testo_chiusura);
  assert.equal(el.value, sample().testo_chiusura);
});
test('site mutations and missing required empty fields fail DOM verification', async () => {
  const h = await helpers();
  await assert.rejects(h.api.verifyFields({ $: async () => element('changed') }, [{ selectors: ['#closing'], value: 'original' }]));
  await assert.rejects(h.api.verifyFields({ $: async () => null }, [{ selectors: ['#name'], value: '', required: true }]));
});
test('DOM verification tolerates only CRLF/LF, preserving case and punctuation', async () => {
  const h = await helpers();
  await h.api.verifyFields({ $: async () => element('A\r\nB') }, [{ selectors: ['#closing'], value: 'A\nB' }]);
  await assert.rejects(h.api.verifyFields({ $: async () => element('a\nB') }, [{ selectors: ['#closing'], value: 'A\nB' }]));
});

// Exercise the real form workflow with a tiny in-memory site. No browser, network or save is real.
async function formHarness(options = {}) {
  let stage = 'blank', saves = 0, launches = 0;
  const elements = new Map();
  const handlers = new Map();
  const config = { AMC_BASE_URL: 'https://offline.invalid', AMC_USERNAME: 'offline', AMC_PASSWORD: 'offline',
    PREVIEW_ONLY: options.preview === true, DRY_RUN: options.dry === true };
  const fieldNames = ['CENTER_1_82_nome-defunto-obbligatorio', 'RIGHT_1_76_ver', 'LEFT_1_90_tes',
    'CENTER_1_79_tit', 'LEFT_1_87_tes', 'LEFT_1_88_loc', 'CENTER_1_437_sot', 'LEFT_1_89_tes', 'LEFT_1_84_ono-funebri'];
  for (const name of fieldNames) if (name !== options.missing) elements.set(name, element());
  const typeSelect = { value: '', options: [{ text: 'partecipazione', value: 'participation' }], dispatchEvent() {} };
  const doc = {
    body: { children: [{}], get innerText() {
      return [...elements.values()].map(e => e.value).join('\n');
    } },
    querySelector(selector) { return selector === 'select[name="tipologia"]' ? typeSelect : null; },
    querySelectorAll(selector) {
      if (selector !== 'a') return [];
      if (stage === 'dashboard') return [{ href: config.AMC_BASE_URL + '/inserisci' }];
      if (stage === 'similar') return [{ textContent: 'qui', click() { stage = 'editor'; } }];
      return [];
    },
  };
  const popup = {
    isClosed: () => false, async close() {}, url: () => config.AMC_BASE_URL + '/anteprima',
    async waitForSelector() {}, $: async () => null,
    async evaluate() { return options.badPreview ? 'wrong page' : doc.body.innerText; },
    async screenshot() { return Buffer.from('fake screenshot'); },
  };
  const page = {
    isClosed: () => false, url: () => config.AMC_BASE_URL + '/' + stage,
    async setViewport() {}, on(event, listener) { handlers.set(event, listener); }, off(event) { handlers.delete(event); },
    async goto(url) { stage = url.endsWith('/inserisci') ? 'testata' : 'login'; },
    async waitForSelector() {}, async waitForFunction(fn) { fn(); }, async waitForNetworkIdle() {},
    async waitForNavigation() { if (options.uncertain && stage === 'save') throw new Error('offline timeout after click'); },
    async $(selector) {
      if (selector === 'input[name="user"]') return stage === 'login' ? element() : null;
      const name = /\[name="([^"]+)"\]/.exec(selector)?.[1];
      if (stage === 'defunto' && ['cognome_defunto', 'nome_defunto', 'data_morte'].includes(name)) {
        if (name === options.missing) return null;
        if (!elements.has(name)) elements.set(name, element());
        return elements.get(name);
      }
      if (stage === 'editor' && elements.has(name)) return elements.get(name);
      return null;
    },
    async type() {}, async select() {}, async evaluate(fn, ...args) { return fn(...args); },
    async click(selector) {
      if (selector.includes('invia')) stage = 'dashboard';
      else if (selector.includes('bottone')) stage = 'defunto';
      else if (selector === '#btnContinua') stage = 'similar';
      else if (selector.includes('Anteprima')) {
        handlers.get('popup')?.(popup);
        if (options.mutateOnPreview) elements.get('LEFT_1_87_tes').value = 'silently changed';
      } else if (selector.includes('Conferma')) stage = 'riferimento';
      else if (selector === '#Button1') stage = 'save';
      else if (selector === '#idBtnSalva') saves++;
    },
    async content() { return 'INSERITA CORRETTAMENTE'; },
  };
  const browser = { connected: true, async newPage() { return page; }, process: () => ({ pid: 0 }) };
  const h = await sourceHarness('browser/form.ts', {
    puppeteer: { default: { launch: async () => { launches++; return browser; } }, Page: class {}, Browser: class {} },
    'config.ts': { config }, 'browser/media.ts': { step_simbolo: async () => {}, step_foto: async () => {} },
  }, { document: doc, setTimeout(fn, ms) { if (ms < 15000) queueMicrotask(fn); return 1; }, clearTimeout() {} });
  return { ...h, elements, get saves() { return saves; }, get launches() { return launches; } };
}
test('a verified form submits once and preserves the closing field exactly', async () => {
  const h = await formHarness();
  await h.api.fillFormAndScreenshot(sample());
  assert.equal(h.elements.get('LEFT_1_87_tes').value, sample().testo_chiusura);
  await h.api.submitForm(sample());
  assert.equal(h.saves, 1);
  await assert.rejects(h.api.submitForm(sample()));
  assert.equal(h.saves, 1);
});
test('missing closing destination or an invalid preview cannot prepare a submittable form', async () => {
  for (const options of [{ missing: 'LEFT_1_87_tes' }, { missing: 'nome_defunto' }, { badPreview: true }, { mutateOnPreview: true }]) {
    const h = await formHarness(options);
    await assert.rejects(h.api.fillFormAndScreenshot(sample()));
    await assert.rejects(h.api.submitForm(sample()));
    assert.equal(h.saves, 0);
  }
});
test('changed draft or changed DOM invalidates a previously prepared form', async () => {
  for (const mutate of [false, true]) {
    const h = await formHarness();
    await h.api.fillFormAndScreenshot(sample());
    if (mutate) h.elements.get('LEFT_1_87_tes').value = 'lost paragraph';
    await assert.rejects(h.api.submitForm(mutate ? sample() : { ...sample(), nome_visualizzato: 'Prova' }));
    assert.equal(h.saves, 0);
  }
});
test('preview blocks all site interaction; dry run blocks final save at the browser boundary', async () => {
  const preview = await formHarness({ preview: true });
  await assert.rejects(preview.api.fillFormAndScreenshot(sample()));
  await assert.rejects(preview.api.submitForm(sample()));
  assert.equal(preview.launches, 0);
  const dry = await formHarness({ dry: true });
  await dry.api.fillFormAndScreenshot(sample());
  await assert.rejects(dry.api.submitForm(sample()));
  assert.equal(dry.saves, 0);
});
test('a navigation failure after Salva is explicitly uncertain and cannot be resubmitted', async () => {
  const h = await formHarness({ uncertain: true });
  await h.api.fillFormAndScreenshot(sample());
  await assert.rejects(h.api.submitForm(sample()), error => error instanceof h.api.PublicationUncertainError);
  assert.equal(h.saves, 1);
  await assert.rejects(h.api.submitForm(sample()));
  assert.equal(h.saves, 1);
});
