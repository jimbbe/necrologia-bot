import OpenAI from "openai";
import { config } from "../config.js";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import type { NecrologioData } from "../session.js";
import { validateDraft, applyEdits, type DraftEdit } from "../draft.js";
import { getSystemPrompt } from "./prompt.js";
import { FlowError } from "../errors.js";
import { trace } from "../telemetry.js";

// Only the SDK retries transient transport failures (at most two HTTP attempts).
const client = new OpenAI({ apiKey: config.XAI_API_KEY, baseURL: "https://api.x.ai/v1", timeout: 45000, maxRetries: 1,
  fetch: async (input, init) => {
    const started = Date.now();
    try {
      const response = await fetch(input, init);
      trace("ai.http", { durationMs: Date.now() - started, statusCode: response.status, outcome: response.ok ? "ok" : "failed" });
      return response;
    } catch {
      trace("ai.http", { durationMs: Date.now() - started, outcome: "failed", reason: init?.signal?.aborted ? "aborted" : "api_error" });
      throw new FlowError(init?.signal?.aborted ? "aborted" : "api_error", "Trasporto IA non disponibile.");
    }
  } });
const history = new Map<string, ChatCompletionMessageParam[]>();
export type AiResponse = { action: "ask"; text: string } | { action: "draft"; data: NecrologioData }
  | { action: "edit"; operations: DraftEdit[] } | { action: "show" };
export interface ChatContext { sources: readonly string[]; draft: NecrologioData | null; hasPhoto?: boolean; signal: AbortSignal }

export function clearChatHistory(jid: string): void { history.delete(jid); }

export function parseAiResponse(reply: string): AiResponse {
  const raw = JSON.parse(reply.replace(/^\s*```(?:json)?\s*/i, "").replace(/\s*```\s*$/, ""));
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Risposta non valida.");
  if (raw.action === "draft") return { action: "draft", data: validateDraft(raw.data) };
  if (raw.action === "show") return { action: "show" };
  if (raw.action === "ask" && typeof raw.text === "string" && raw.text.trim() && raw.text.length <= 1500
    && !/NECROLOGIO_COMPLETO|"action"\s*:/.test(raw.text)) return { action: "ask", text: raw.text };
  if (raw.action === "edit" && Array.isArray(raw.operations) && raw.operations.length > 0 && raw.operations.length <= 8) {
    return { action: "edit", operations: raw.operations };
  }
  throw new Error("Formato della risposta non valido.");
}

export async function chat(jid: string, message: string, context: ChatContext): Promise<AiResponse> {
  const mode = context.draft ? "edit" : "create";
  const turns = [...(history.get(jid) || []), { role: "user" as const, content: message }]
    .slice(-Math.max(2, config.MAX_HISTORY));
  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: getSystemPrompt() },
    { role: "user", content: JSON.stringify({ mode, receivedMessages: context.sources, currentDraft: context.draft, hasPhoto: !!context.hasPhoto }) },
    ...turns,
  ];
  // A single bounded repair for malformed/incomplete output. Both responses use the same validator.
  for (let attempt = 0; attempt < 2; attempt++) {
    context.signal.throwIfAborted();
    const started = Date.now();
    trace("ai.request", { mode, hasDraft: !!context.draft, hasPhoto: !!context.hasPhoto, attempt: attempt + 1, model: config.AI_MODEL, sourceCount: context.sources.length,
      sourceChars: context.sources.reduce((count, source) => count + source.length, 0) });
    let response;
    try {
      response = await client.chat.completions.create({ model: config.AI_MODEL, messages }, { signal: context.signal });
    } catch (error) {
      const status = error && typeof error === "object" && "status" in error && typeof error.status === "number" ? error.status : undefined;
      const reason = context.signal.aborted ? "aborted" : "api_error";
      trace("ai.error", { attempt: attempt + 1, durationMs: Date.now() - started, statusCode: status, reason, outcome: "failed" });
      throw new FlowError(reason, "Il servizio IA non è disponibile. La bozza è conservata.");
    }
    trace("ai.response", { attempt: attempt + 1, durationMs: Date.now() - started, model: response.model,
      inputTokens: response.usage?.prompt_tokens, outputTokens: response.usage?.completion_tokens,
      totalTokens: response.usage?.total_tokens, cachedTokens: response.usage?.prompt_tokens_details?.cached_tokens,
      reasoningTokens: response.usage?.completion_tokens_details?.reasoning_tokens });
    context.signal.throwIfAborted();
    const reply = response.choices[0]?.message?.content || "";
    const validationStarted = Date.now();
    try {
      const result = parseAiResponse(reply);
      if (result.action === "draft") {
        if (context.draft) throw new FlowError("full_redraft", "Usa operazioni puntuali, non una nuova bozza.");
        result.data = validateDraft(result.data);
      }
      if (result.action === "edit") {
        if (!context.draft) throw new FlowError("invalid_operation", "Manca la bozza da modificare.");
        applyEdits(context.draft, result.operations, message, "proposal");
      }
      if (result.action === "show" && !context.draft) throw new FlowError("invalid_operation", "Non esiste ancora una bozza da mostrare.");
      trace("ai.validation", { mode, hasDraft: !!context.draft, attempt: attempt + 1, action: result.action, outcome: "ok", durationMs: Date.now() - validationStarted });
      history.set(jid, [...turns, { role: "assistant" as const, content: reply }].slice(-Math.max(2, config.MAX_HISTORY)));
      return result;
    } catch (error) {
      const reason = error instanceof FlowError ? error.reason : "invalid_response";
      const details = error instanceof FlowError ? { field: error.field, rule: error.rule } : {};
      trace("ai.validation", { mode, hasDraft: !!context.draft, ...details, attempt: attempt + 1, outcome: "failed", reason, durationMs: Date.now() - validationStarted });
      if (attempt) throw new FlowError(reason, "Non ho potuto interpretare la modifica. La bozza precedente è conservata.");
      messages.push({ role: "assistant", content: reply }, { role: "user", content:
        `Formato o operazione non validi (${reason}). Dettagli: ${JSON.stringify(details)}. Modalità ${mode}. Correggi il formato del campo indicato usando i valori del contratto; non chiedere di nuovo dati o preferenze già forniti. ${context.draft
          ? "La bozza corrente è nei dati: correggi solo l'operazione richiesta, oppure rispondi naturalmente per chiarire."
          : "Non esiste ancora una bozza: prepara l'annuncio dai dati della conversazione; se manca un dato chiedi quello, non chiedere quale modifica fare."} Non cambiare dati non richiesti. Rispondi con il contratto JSON.` });
    }
  }
  throw new Error("Risposta non valida.");
}
