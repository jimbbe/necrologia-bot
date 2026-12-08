import { sendMessage as sendText, sendImage as sendPhoto } from "./whatsapp.js";
import { chat, clearChatHistory } from "./ai/chat.js";
import {
  getSession, hasSession, startSession, setConfirming, updateDraft, deleteSession,
  startSessionTimeout, clearSessionTimeout, setLastPublished, getLastPublished, setPhoto,
  getPhoto, getActiveSessionJids, type Session,
} from "./session.js";
import { applyEdits, isEditRequest, isReadOnlyRequest, prepareInitialDraft, requestAlreadySatisfied, visibleName } from "./draft.js";
import { FlowError, failureReason, type FailureReason } from "./errors.js";
import { trace, withTrace, bindTraceSession } from "./telemetry.js";
import { fillFormAndScreenshot, submitForm, PublicationUncertainError } from "./browser/form.js";
import { cancelNecrologio } from "./browser/cancel.js";
import { closeBrowser } from "./browser/helpers.js";
import { generateTextPreview } from "./preview.js";
import { config } from "./config.js";
import { bus } from "./events.js";

let browserOwner: { jid: string; session: Session } | null = null;
let deleting = false;
const processingLock = new Map<string, Promise<void>>();
const active = (jid: string, session: Session, revision = session.revision) =>
  getSession(jid) === session && !session.controller.signal.aborted && session.revision === revision;
const instructions = "\n\nControlla questa bozza: #conferma per confermare, oppure scrivi una modifica precisa. #rifiuta per scartare.";

async function sendMessage(jid: string, text: string): Promise<boolean> {
  const started = Date.now();
  try {
    const sent = await sendText(jid, text);
    trace("delivery", { durationMs: Date.now() - started, outcome: sent ? "ok" : "failed", ...(sent ? {} : { reason: "delivery_failed" }) });
    return sent;
  } catch (error) {
    trace("delivery", { durationMs: Date.now() - started, outcome: "failed", reason: "delivery_failed" });
    throw error;
  }
}

function editFailure(reason: FailureReason): string {
  const messages: Partial<Record<FailureReason, string>> = {
    ambiguous: "Il passaggio compare più volte. Indica le parole immediatamente prima o dopo quello da cambiare.",
    target_missing: "Non trovo quel passaggio nella bozza corrente. Indica il frammento da cambiare.",
    required_field: "La modifica toglierebbe un dato obbligatorio. Se vuoi eliminare un duplicato, indica la copia nel testo da togliere; la località deve restare.",
    new_text_missing: "Per una sostituzione indica il nuovo testo. Per eliminare basta dire quale frammento togliere.",
    unchanged: "La modifica proposta non cambia il testo. Indica quale passaggio deve essere diverso.",
    intent_unresolved: "Non ho individuato una modifica applicabile. Quale frammento vuoi togliere o sostituire?",
    api_error: "Il servizio IA non risponde. Puoi ripetere la richiesta: il testo è conservato.",
  };
  return "Bozza invariata. " + (messages[reason] || "Non ho potuto applicare la modifica. Indica quale passaggio vuoi cambiare; non serve riscrivere tutto.");
}

async function releaseBrowser(session: Session): Promise<void> {
  if (browserOwner?.session !== session) return;
  await closeBrowser();
  if (browserOwner?.session === session) {
    browserOwner = null;
    bus.emit("browser:busy", null);
  }
}

async function cleanupSession(jid: string, reason = "cleanup"): Promise<void> {
  const session = getSession(jid);
  if (session) bindTraceSession(session);
  trace("session.end", { reason, revision: session?.revision, state: session?.state });
  clearChatHistory(jid);
  deleteSession(jid, reason);
  if (session) await releaseBrowser(session);
}

function resetTimeout(jid: string, session: Session): void {
  startSessionTimeout(jid, () => {
    if (!active(jid, session) || session.state === "submitting") return;
    const uncertain = session.state === "uncertain";
    void cleanupSession(jid, "timeout").then(() => sendMessage(jid, uncertain
      ? "Sessione chiusa. L'esito della pubblicazione resta da verificare sul sito prima di riprovare."
      : "Sessione scaduta per inattività. Nessun necrologio è stato pubblicato. Invia #necro per ricominciare."))
      .catch(() => console.error("Session timeout cleanup failed"));
  });
}

async function presentDraft(jid: string, session: Session): Promise<void> {
  if (!session.data || !active(jid, session)) return;
  const revision = session.revision;
  const started = Date.now();
  trace("preview.start", { revision, previewOnly: config.PREVIEW_ONLY, dryRun: config.DRY_RUN });
  const data = { ...session.data };
  session.state = "collecting";
  session.previewRevision = null;
  await releaseBrowser(session);
  if (!active(jid, session, revision)) return;
  const sent = await sendMessage(jid, generateTextPreview(data) + (config.PREVIEW_ONLY ? instructions : ""));
  trace("preview.text", { revision, outcome: sent ? "ok" : "failed" });
  if (!active(jid, session, revision)) return;
  if (!sent) {
    trace("preview.error", { revision, reason: "delivery_failed", outcome: "blocked", durationMs: Date.now() - started });
    await sendMessage(jid, "Anteprima non inviata: la conferma è bloccata. Invia #anteprima per riprovare; la bozza è conservata.");
    return;
  }
  if (config.PREVIEW_ONLY) {
    setConfirming(jid, data, Buffer.alloc(0));
    trace("preview.ready", { revision, previewRevision: session.previewRevision ?? undefined, outcome: "ok", durationMs: Date.now() - started });
    resetTimeout(jid, session);
    return;
  }
  if (browserOwner || deleting) {
    trace("preview.error", { revision, outcome: "blocked", reason: "browser_busy" });
    await sendMessage(jid, "Il browser è occupato. La bozza è conservata: invia #anteprima fra poco.");
    return;
  }
  browserOwner = { jid, session };
  bus.emit("browser:busy", jid);
  try {
    const screenshot = await fillFormAndScreenshot(data, getPhoto(jid), session.controller.signal);
    trace("preview.form", { revision, outcome: "ok", durationMs: Date.now() - started });
    if (!active(jid, session, revision)) return;
    const delivered = await sendPhoto(jid, screenshot, "Anteprima verificata dal sito" + instructions);
    trace("preview.image", { revision, outcome: delivered ? "ok" : "failed" });
    if (!active(jid, session, revision)) return;
    if (!delivered) throw new Error("Anteprima non inviata.");
    setConfirming(jid, data, screenshot);
    trace("preview.ready", { revision, previewRevision: session.previewRevision ?? undefined, outcome: "ok", durationMs: Date.now() - started });
    resetTimeout(jid, session);
  } catch {
    trace("preview.error", { revision, reason: "preview_failed", outcome: "blocked", durationMs: Date.now() - started });
    await releaseBrowser(session);
    if (active(jid, session, revision)) await sendMessage(jid,
      "Non ho potuto verificare o inviare l'anteprima del sito. La conferma è bloccata e la bozza è conservata. Invia #anteprima per riprovare.");
  }
}

async function handleConfirm(jid: string, session: Session): Promise<void> {
  trace("confirmation", { revision: session.revision, previewRevision: session.previewRevision ?? undefined, state: session.state });
  if (!session.data || session.state !== "confirming" || session.previewRevision !== session.revision) {
    await sendMessage(jid, "Serve l'anteprima aggiornata prima di confermare. Invia #anteprima.");
    return;
  }
  const data = session.data;
  const name = visibleName(data);
  if (config.PREVIEW_ONLY || config.DRY_RUN) {
    trace("publication", { outcome: "blocked", reason: "test_mode", previewOnly: config.PREVIEW_ONLY, dryRun: config.DRY_RUN });
    const mode = config.PREVIEW_ONLY ? "PREVIEW" : "DRY_RUN";
    await cleanupSession(jid);
    await sendMessage(jid, `[${mode}] ${name}: prova completata, nessuna pubblicazione. Invia #necro per un'altra prova.`);
    return;
  }
  if (browserOwner?.session !== session) {
    session.previewRevision = null;
    session.state = "collecting";
    await sendMessage(jid, "Il modulo non è più disponibile. Invia #anteprima per verificarlo di nuovo.");
    return;
  }
  session.state = "submitting";
  trace("publication", { outcome: "ok", state: session.state });
  clearSessionTimeout(jid);
  try {
    await submitForm(data, session.controller.signal);
    trace("publication", { outcome: "applied" });
    setLastPublished(jid, data.cognome_defunto, data.nome_defunto);
    await cleanupSession(jid);
    await sendMessage(jid, `${name}: pubblicato correttamente su amcannunci.it.`);
  } catch (error) {
    session.previewRevision = null;
    session.state = error instanceof PublicationUncertainError ? "uncertain" : "collecting";
    trace("publication", { outcome: session.state === "uncertain" ? "uncertain" : "failed", state: session.state });
    await releaseBrowser(session);
    resetTimeout(jid, session);
    await sendMessage(jid, session.state === "uncertain"
      ? "Il sito non ha confermato l'esito dopo l'invio. Il necrologio potrebbe essere già pubblicato: verifica sul sito prima di riprovare. Non invierò una seconda pubblicazione."
      : "Pubblicazione interrotta prima del salvataggio finale. La bozza è conservata; invia #anteprima per verificarla di nuovo.");
  }
}

async function cancelSession(jid: string, admin = false): Promise<boolean> {
  const session = getSession(jid);
  if (session) bindTraceSession(session);
  trace("cancellation", { state: session?.state, reason: admin ? "admin_cancel" : "user_cancel" });
  if (!session) return false;
  if (session.state === "submitting") {
    trace("cancellation", { outcome: "blocked", state: session.state });
    await sendMessage(jid, "Invio al sito in corso: non posso annullarlo con certezza. Attendi l'esito.");
    return false;
  }
  const uncertain = session.state === "uncertain";
  await cleanupSession(jid, admin ? "admin_cancel" : "user_cancel");
  trace("cancellation", { outcome: "cancelled" });
  await sendMessage(jid, uncertain
    ? "Sessione chiusa. Verifica sul sito l'esito dell'invio precedente prima di creare un altro annuncio."
    : "Sessione cancellata. Nessun necrologio è stato pubblicato.");
  return true;
}

async function handleMessageInternal(jid: string, text: string, imageBuffer?: Buffer): Promise<void> {
  const lower = text.toLocaleLowerCase("it").trim();
  const isNew = /^#necro(?:\s|$)/i.test(text.trim());
  let session = getSession(jid);
  if (session?.state === "uncertain") {
    await sendMessage(jid, "Prima verifica l'esito sul sito. Dopo la verifica, #cancella chiude questa sessione.");
    return;
  }
  if (lower === "#elimina") {
    trace("turn.route", { route: "delete_publication" });
    if (config.PREVIEW_ONLY || config.DRY_RUN) {
      await sendMessage(jid, "Modo prova: cancellazione sul sito bloccata.");
      return;
    }
    const last = getLastPublished(jid);
    if (!last || browserOwner || deleting) {
      await sendMessage(jid, "Nessun annuncio recente disponibile oppure browser occupato. Verifica dal pannello del sito.");
      return;
    }
    deleting = true;
    bus.emit("browser:busy", jid);
    try {
      const result = await cancelNecrologio(last.cognome, last.nome);
      await sendMessage(jid, result.message);
    } catch {
      await sendMessage(jid, "Cancellazione non confermata: verifica sul sito prima di riprovare.");
    } finally {
      await closeBrowser();
      deleting = false;
      bus.emit("browser:busy", null);
    }
    return;
  }
  if (isNew) {
    if (session) await cleanupSession(jid);
    startSession(jid);
    session = getSession(jid)!;
    bindTraceSession(session);
    trace("session.start", { revision: session.revision });
    trace("turn.route", { route: "new" });
    text = text.trim().slice("#necro".length).trim();
    if (!text) {
      resetTimeout(jid, session);
      await sendMessage(jid, "Sessione aperta. Invia il testo esatto, anche in più messaggi. Lo conserverò senza riscriverlo. #cancella per chiudere.");
      return;
    }
  }
  if (!session) { trace("turn.route", { route: "no_session", outcome: "ignored" }); return; }
  resetTimeout(jid, session);
  if (lower === "#conferma") { trace("turn.route", { route: "confirm" }); await handleConfirm(jid, session); return; }
  if (lower === "#anteprima") {
    trace("turn.route", { route: "preview" });
    if (session.data) await presentDraft(jid, session);
    else await sendMessage(jid, "Non c'è ancora una bozza completa: invia testo, nome e località.");
    return;
  }
  if (!session.data && session.originalMessages.length && !isEditRequest(text)
    && (/\?\s*$/.test(text) || /^(?:dove|che testo|qual[eè] testo|mostra(?:mi)?|fammi vedere)\b/iu.test(text.trim()))) {
    await sendMessage(jid, "Originale conservato:\n\n" + session.originalMessages.join("\n\n")
      + "\n\nLa bozza non è ancora completa. #riprova per rielaborare l'originale, oppure rispondi alla domanda sui dati mancanti.");
    return;
  }
  if (lower.startsWith("#") && !isNew && lower !== "#riprova") {
    trace("turn.route", { route: "unknown_command" });
    await sendMessage(jid, "Comandi disponibili: #anteprima, #riprova, #conferma, #cancella, #necro.");
    return;
  }
  if (imageBuffer) {
    setPhoto(jid, imageBuffer);
    if (session.data) {
      updateDraft(jid, session.data);
      await releaseBrowser(session);
    }
    if (text === "[foto]") {
      await sendMessage(jid, "Foto ricevuta. Per aggiungerla alla bozza scrivi «usa foto colore» oppure «usa foto bn».");
      return;
    }
  }
  if (session.data && isReadOnlyRequest(text)) {
    trace("turn.route", { route: "read_only", outcome: "unchanged" });
    // Questions, complaints and "ok" do not authorize any write or publication.
    const sent = await sendMessage(jid, generateTextPreview(session.data) + (session.state === "confirming"
      ? instructions : "\n\nBozza conservata. Invia #anteprima per preparare la conferma."));
    if (!sent) await sendMessage(jid, "Bozza conservata. Invia #anteprima per riprovare l'invio.");
    return;
  }
  const revision = session.revision;
  try {
    if (session.data && requestAlreadySatisfied(session.data, text)) {
      trace("edit.result", { outcome: "unchanged", reason: "unchanged", revision });
      await sendMessage(jid, "Nessuna modifica necessaria: la richiesta è già soddisfatta nella bozza corrente.\n\n" + generateTextPreview(session.data) + instructions);
      return;
    }
    const removal = /^(?:no[,.:!]?\s*)?(?:togli|rimuovi|elimina|leva|ometti)\s+(.+?)[.!]?$/iu.exec(text.trim());
    if (session.data && removal && ["cognome", "il cognome", session.data.cognome_defunto.toLocaleLowerCase("it")]
      .includes(removal[1].toLocaleLowerCase("it"))) {
      trace("turn.route", { route: "local_surname" });
      const updated = applyEdits(session.data, [{ op: "remove_surname" }], text);
      updateDraft(jid, updated);
      await presentDraft(jid, session);
      return;
    }
    const retry = lower === "#riprova";
    if (!session.data && !retry) {
      if (session.originalMessages.join("").length + text.length > 30000 || session.originalMessages.length >= 100) {
        await sendMessage(jid, "Il testo supera il limite della sessione. L'originale ricevuto è conservato; usa #cancella per ripartire con un testo più breve.");
        return;
      }
      session.originalMessages.push(text);
    }
    trace("turn.route", { route: "ai", revision, sourceCount: session.originalMessages.length });
    const response = await chat(jid, retry ? "Prepara di nuovo la bozza usando l'originale conservato, senza modificarlo." : text,
      { sources: session.originalMessages, draft: session.data, signal: session.controller.signal });
    if (!active(jid, session, revision)) { trace("turn.stale", { reason: "aborted", outcome: "ignored", revision }); return; }
    trace("turn.route", { action: response.action });
    if (response.action === "ask") { trace("edit.result", { outcome: "clarification", revision }); await sendMessage(jid, (session.data ? "Bozza invariata.\n\n" : "") + response.text); return; }
    if (response.action === "show") {
      if (session.data && isEditRequest(text) && !requestAlreadySatisfied(session.data, text)) throw new FlowError("intent_unresolved", "La modifica non è stata interpretata.");
      trace("edit.result", { outcome: "unchanged", revision });
      await sendMessage(jid, session.data ? generateTextPreview(session.data) + instructions : "Invia il testo esatto da preparare.");
      return;
    }
    if (response.action === "draft") {
      if (session.data) throw new FlowError("full_redraft", "La riscrittura completa non è una modifica puntuale.");
      updateDraft(jid, prepareInitialDraft(response.data, session.originalMessages));
      trace("draft.validated", { revision, nextRevision: session.revision, outcome: "ok" });
    } else {
      if (!session.data) throw new FlowError("invalid_operation", "Manca la bozza da modificare.");
      updateDraft(jid, applyEdits(session.data, response.operations, text));
      trace("edit.result", { revision, nextRevision: session.revision, outcome: "applied" });
    }
    await presentDraft(jid, session);
  } catch (error) {
    const reason = failureReason(error);
    trace("turn.error", { reason, revision, outcome: "failed" });
    if (active(jid, session, revision)) await sendMessage(jid, session.data
      ? editFailure(reason)
      : "Non ho potuto preparare una bozza fedele. L'originale è conservato: #riprova per rielaborarlo senza riscriverlo, oppure specifica i dati mancanti come nome: ..., cognome: ..., località: ... .");
  }
}

export async function handleMessage(jid: string, text: string, imageBuffer?: Buffer): Promise<void> {
  return withTrace(async () => {
    const started = Date.now();
    const receivedSession = getSession(jid);
    if (receivedSession) bindTraceSession(receivedSession);
    trace("turn.received", { inputChars: text.length, hasImage: !!imageBuffer, revision: receivedSession?.revision,
      state: receivedSession?.state, previewOnly: config.PREVIEW_ONLY, dryRun: config.DRY_RUN });
    try {
      if (["#cancella", "#rifiuta"].includes(text.trim().toLowerCase())) { await cancelSession(jid); return; }
      const receivedRevision = receivedSession?.revision;
      const confirming = text.trim().toLowerCase() === "#conferma";
      const confirmationEligible = receivedSession?.state === "confirming"
        && receivedSession.previewRevision === receivedRevision && !processingLock.has(jid);
      const previous = processingLock.get(jid) ?? Promise.resolve();
      const current = previous.then(async () => {
        trace("turn.started", { queueMs: Date.now() - started });
        if (confirming && (!confirmationEligible || getSession(jid) !== receivedSession || getSession(jid)?.revision !== receivedRevision)) {
          trace("confirmation", { outcome: "blocked", reason: "stale_confirmation" });
          await sendMessage(jid, "Conferma non applicata: controlla l'ultima anteprima pronta e invia di nuovo #conferma.");
          return;
        }
        if (receivedSession && getSession(jid) !== receivedSession && !/^#necro(?:\s|$)/i.test(text.trim())) { trace("turn.stale", { outcome: "ignored", reason: "aborted" }); return; }
        await handleMessageInternal(jid, text, imageBuffer);
      }).catch(error => {
        trace("turn.error", { outcome: "failed", reason: failureReason(error) });
      });
      processingLock.set(jid, current);
      try { await current; } finally { if (processingLock.get(jid) === current) processingLock.delete(jid); }
    } catch (error) {
      trace("turn.error", { outcome: "failed", reason: failureReason(error) });
    } finally {
      const session = getSession(jid);
      trace("turn.end", { durationMs: Date.now() - started, revision: session?.revision, state: session?.state });
    }
  });
}

export async function cancelSessionFromAdmin(jid: string): Promise<boolean> {
  return withTrace(() => cancelSession(jid, true));
}

export async function handleConnectionError(): Promise<void> {
  for (const jid of getActiveSessionJids()) {
    const session = getSession(jid)!;
    if (session.state === "submitting" || session.state === "uncertain") continue;
    await withTrace(() => cleanupSession(jid, "connection_error"));
  }
}
