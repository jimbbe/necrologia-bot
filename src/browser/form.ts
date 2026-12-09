import { Page } from "puppeteer";
import type { NecrologioData } from "../session.js";
import { ensureBrowser, getPage, fillTextarea, fillInput, login, verifyFields } from "./helpers.js";
import { config } from "../config.js";
import { draftFingerprint, textFields, validateDraft } from "../draft.js";
import { editorFields, type EditorField } from "./fields.js";
import { step_simbolo } from "./media.js";
import { step_foto } from "./media.js";

let prepared: { page: Page; fingerprint: string; fields: EditorField[] } | null = null;
export class PublicationUncertainError extends Error {}

async function navigateToInserisci(pg: Page): Promise<void> {
  console.log("📝 Navegando a inserisci...");
  const inserisciLink = await pg.evaluate(() => {
    const links = Array.from(document.querySelectorAll("a"));
    const link = links.find((a) => a.href && a.href.includes("inserisci"));
    return link ? link.href : null;
  });
  if (!inserisciLink) {
    throw new Error("No se encontró el link de inserisci en el dashboard");
  }
  await pg.goto(inserisciLink, { waitUntil: "networkidle2", timeout: 30000 });
}

// Step 1: select testata + tipologia
async function step1_testata(pg: Page, data: NecrologioData): Promise<void> {
  console.log(`📋 Paso 1: Seleccionando testata y tipologia (${data.tipologia})...`);
  await pg.waitForSelector('select[name="testata"]', { timeout: 10000 });

  await pg.select('select[name="testata"]', "41");
  await new Promise((r) => setTimeout(r, 1500));

  const tipValue = data.tipologia;
  await pg.evaluate((val: string) => {
    const sel = document.querySelector('select[name="tipologia"]') as HTMLSelectElement | null;
    if (!sel) throw new Error("Selettore tipologia assente.");
    const normalizedVal = val.replace(/[_-]/g, " ").toLowerCase();
    const opts = Array.from(sel.options);
    const opt = opts.find((o) => {
      const normalizedText = o.text.replace(/[_-]/g, " ").toLowerCase();
      return !!normalizedText.trim() && (normalizedText.includes(normalizedVal) || normalizedVal.includes(normalizedText));
    });
    if (!opt) throw new Error("Tipologia non disponibile sul sito.");
    if (opt) {
      sel.value = opt.value;
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }, tipValue);

  await Promise.all([
    pg.waitForNavigation({ waitUntil: "networkidle2", timeout: 20000 }),
    pg.click('input[name="bottone"]'),
  ]);
}

// Step 2: cognome, nome, parentela + extras for annuncio_famiglia
async function step2_defunto(pg: Page, data: NecrologioData): Promise<void> {
  console.log("📋 Paso 2: Datos del difunto...");
  await pg.waitForSelector('input[name="cognome_defunto"]', { timeout: 10000 });

  console.log(`   cognome_defunto: "${data.cognome_defunto}"`);
  console.log(`   nome_defunto: "${data.nome_defunto}"`);
  await fillInput(pg, 'input[name="cognome_defunto"]', data.cognome_defunto);
  await fillInput(pg, 'input[name="nome_defunto"]', data.nome_defunto);

  if (data.tipologia === "annuncio_famiglia") {
    console.log(`   annuncio_famiglia extras: comune_nascita=${data.comune_nascita || "N/A"}, comune_morte=${data.comune_morte || "N/A"}, data_morte=${data.data_morte || "N/A"}`);
    if (data.comune_nascita) {
      await pg.select('select[name="comune_nascita"]', data.comune_nascita);
      await verifyFields(pg, [{ selectors: ['select[name="comune_nascita"]'], value: data.comune_nascita, required: true }]);
    }
    if (data.comune_morte) {
      await pg.select('select[name="comune_morte"]', data.comune_morte);
      await verifyFields(pg, [{ selectors: ['select[name="comune_morte"]'], value: data.comune_morte, required: true }]);
    }
    if (data.data_morte) {
      await fillInput(pg, 'input[name="data_morte"]', data.data_morte);
    }
  }

  await pg.select('select[name="parentela"]', "146");

  console.log(`   URL pre-btnContinua: ${pg.url()}`);
  try {
    await Promise.all([
      pg.waitForNavigation({ waitUntil: "networkidle2", timeout: 30000 }),
      pg.click("#btnContinua"),
    ]);
    console.log(`   URL post-btnContinua: ${pg.url()}`);
  } catch (error) {
    // Diagnóstico: qué hay en la página cuando falla
    const url = pg.url();
    const pageInfo = await pg.evaluate(() => {
      const alerts = document.querySelectorAll(".alert, .error, .errore, [class*='error']");
      const alertTexts = Array.from(alerts).map((a) => a.textContent?.trim()).filter(Boolean);
      const bodySnippet = document.body?.innerText?.substring(0, 400) || "";
      return { alertTexts, bodySnippet };
    });
    console.error(`❌ Step 2 navigation failed — URL: ${url}`);
    console.error(`   Alertas en página: ${pageInfo.alertTexts.join(" | ") || "ninguna"}`);
    console.error(`   Body snippet: ${pageInfo.bodySnippet.substring(0, 300)}`);
    throw error;
  }
}

// Step 3: click "qui" link (skip similarity)
async function step3_skipSimilar(pg: Page): Promise<void> {
  console.log("📋 Paso 3: Saltando página de similaridad...");
  await Promise.all([
    pg.waitForNavigation({ waitUntil: "networkidle2", timeout: 15000 }),
    pg.evaluate(() => {
      const link = Array.from(document.querySelectorAll("a")).find(a => a.textContent?.trim().toLowerCase() === "qui");
      if (!link) throw new Error("Link per continuare assente.");
      link.click();
    }),
  ]);
}

// Wait for the editor's main textarea, with diagnostic logging on failure
async function waitForEditor(pg: Page, context: string): Promise<void> {
  // First wait for body to have some content (page might be loading via JS)
  try {
    await pg.waitForFunction(
      () => (document.body?.children?.length ?? 0) > 0,
      { timeout: 10000 },
    );
  } catch {
    console.warn(`⚠️ Body vacío después de 10s (${context}), intentando de todas formas...`);
  }

  try {
    await pg.waitForSelector('textarea[name="CENTER_1_82_nome-defunto-obbligatorio"]', { timeout: 20000 });
  } catch {
    // Diagnostics: log URL, frames, and what exists on the page
    const url = pg.url();
    const frames = pg.frames();
    const pageInfo = await pg.evaluate(() => {
      const textareas = Array.from(document.querySelectorAll("textarea")).map((t) => t.name).filter(Boolean);
      const inputs = Array.from(document.querySelectorAll("input")).map((i) => i.name).filter(Boolean);
      const bodySnippet = document.body?.innerText?.substring(0, 300) || "";
      const htmlLength = document.documentElement?.outerHTML?.length ?? 0;
      const frameElements = document.querySelectorAll("frame, iframe");
      const frameInfo = Array.from(frameElements).map((f) => (f as HTMLFrameElement).src || (f as HTMLIFrameElement).src || "no-src");
      return { textareas, inputs: inputs.slice(0, 20), bodySnippet, htmlLength, frameInfo };
    });
    console.error(`❌ Editor textarea no encontrado (${context})`);
    console.error(`   URL: ${url}`);
    console.error(`   Frames totales: ${frames.length} (${frames.map((f) => f.url()).join(", ")})`);
    console.error(`   Frame/iframe elements: ${pageInfo.frameInfo.join(", ") || "ninguno"}`);
    console.error(`   HTML length: ${pageInfo.htmlLength} bytes`);
    console.error(`   Textareas en página: ${pageInfo.textareas.join(", ") || "NINGUNO"}`);
    console.error(`   Inputs en página: ${pageInfo.inputs.join(", ") || "NINGUNO"}`);
    console.error(`   Body snippet: ${pageInfo.bodySnippet.substring(0, 200)}`);
    throw new Error(`Editor textarea no encontrado después de ${context}. URL: ${url}`);
  }
}

// Step 4: fill editor fields + Anteprima
async function step4_editor(pg: Page, data: NecrologioData, photoBuffer?: Buffer): Promise<Buffer> {
  console.log("📋 Paso 4: Llenando editor...");
  await waitForEditor(pg, "carga inicial del editor");

  // If simbolo requested, handle it BEFORE filling fields (navigation might reload the page)
  if (data.simbolo) {
    await step_simbolo(pg, data.simbolo);
    await waitForEditor(pg, "vuelta de ins_simbolo");
  }

  // If photo provided, upload it
  if (photoBuffer && data.foto_tipo) {
    await step_foto(pg, photoBuffer, data.foto_tipo, data.foto_colonne || 1);
    await waitForEditor(pg, "vuelta de ins_foto");
  }

  const fields = editorFields(data);
  for (const field of fields) {
    let found = false;
    for (const selector of field.selectors) {
      if (!(await pg.$(selector))) continue;
      await fillTextarea(pg, selector, field.value);
      found = true;
      break;
    }
    if (!found && (field.required || field.value)) throw new Error(`Campo necessario assente: ${field.selectors[0]}`);
  }
  await verifyFields(pg, fields);
  const ordGeo = await pg.$('select[name="ord_geo"]');
  if (ordGeo) await pg.select('select[name="ord_geo"]', "1");

  let resolvePopup: (page: Page | null) => void;
  const popupPromise = new Promise<Page | null>(resolve => { resolvePopup = resolve; });
  const onPopup = (popup: Page | null) => resolvePopup(popup);
  pg.on("popup", onPopup);
  const timer = setTimeout(() => resolvePopup(null), 15000);
  let popup: Page | null = null;
  try {
    await pg.click('input[value="Anteprima"]');
    popup = await popupPromise;
    const preview = popup || pg;
    await preview.waitForSelector("body", { timeout: 10000 });
    if (new URL(preview.url()).origin !== new URL(config.AMC_BASE_URL).origin
      || await preview.$('[name="CENTER_1_82_nome-defunto-obbligatorio"]')) throw new Error("La pagina non è un'anteprima valida.");
    const body = await preview.evaluate(() => document.body.innerText);
    const compact = (value: string) => value.replace(/\s+/gu, " ").trim();
    for (const field of textFields) {
      if (data[field] && !compact(body).includes(compact(data[field]!))) throw new Error(`Testo assente nell'anteprima: ${field}`);
    }
    const screenshot = Buffer.from(await preview.screenshot({ fullPage: true }));
    if (!popup) {
      const close = await pg.$('input[value="Chiudi"]');
      await Promise.all([
        pg.waitForNavigation({ waitUntil: "networkidle2", timeout: 15000 }),
        close ? close.click() : pg.goBack({ waitUntil: "networkidle2" }),
      ]);
      await waitForEditor(pg, "ritorno dall'anteprima");
    }
    await verifyFields(pg, fields);
    return screenshot;
  } finally {
    clearTimeout(timer);
    pg.off("popup", onPopup);
    if (popup && !popup.isClosed()) await popup.close();
  }
}

export async function fillFormAndScreenshot(data: NecrologioData, photoBuffer?: Buffer, signal?: AbortSignal): Promise<Buffer> {
  if (config.PREVIEW_ONLY) throw new Error("Interazione col sito bloccata in PREVIEW_ONLY.");
  validateDraft(data);
  prepared = null;
  const check = () => signal?.throwIfAborted();
  check();
  const pg = await ensureBrowser();
  check(); await login(pg);
  check(); await navigateToInserisci(pg);
  check(); await step1_testata(pg, data);
  check(); await step2_defunto(pg, data);
  check(); await step3_skipSimilar(pg);
  check(); const screenshot = await step4_editor(pg, data, photoBuffer);
  check();
  prepared = { page: pg, fingerprint: draftFingerprint(data), fields: editorFields(data) };
  return screenshot;
}

export async function submitForm(data: NecrologioData, signal?: AbortSignal): Promise<void> {
  if (config.PREVIEW_ONLY || config.DRY_RUN) throw new Error("Pubblicazione bloccata in modo prova.");
  signal?.throwIfAborted();
  const candidate = prepared;
  prepared = null; // Every prepared form is single use, even after a failed attempt.
  const page = getPage();
  if (!candidate || !page || page.isClosed() || page !== candidate.page
    || candidate.fingerprint !== draftFingerprint(data)) throw new Error("Serve una nuova anteprima verificata.");
  await verifyFields(page, candidate.fields);
  signal?.throwIfAborted();
  await Promise.all([
    page.waitForNavigation({ waitUntil: "networkidle2", timeout: 20000 }),
    page.click('input[value="Conferma"]'),
  ]);
  signal?.throwIfAborted();
  await page.waitForSelector('select[name="riferimento_s"]', { timeout: 10000 });
  await page.select('select[name="riferimento_s"]', "472096");
  await Promise.all([
    page.waitForNavigation({ waitUntil: "networkidle2", timeout: 20000 }), page.click("#Button1"),
  ]);
  signal?.throwIfAborted();
  await page.waitForSelector("#idBtnSalva", { timeout: 10000 });
  signal?.throwIfAborted();
  try {
    await Promise.all([
      page.waitForNavigation({ waitUntil: "networkidle2", timeout: 20000 }), page.click("#idBtnSalva"),
    ]);
    const content = await page.content();
    if (!content.includes("INSERITA CORRETTAMENTE")) throw new Error("Conferma assente.");
  } catch {
    throw new PublicationUncertainError("Esito dopo Salva non confermato: verificare sul sito prima di riprovare.");
  }
}
