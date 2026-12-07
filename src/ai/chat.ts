import OpenAI from "openai";
import { config } from "../config.js";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import type { NecrologioData } from "../session.js";
import { validateDraft, validateSourceFidelity, type DraftEdit } from "../draft.js";
import { getSystemPrompt } from "./prompt.js";

// Only the SDK retries transient transport failures (at most two HTTP attempts).
const client = new OpenAI({ apiKey: config.XAI_API_KEY, baseURL: "https://api.x.ai/v1", timeout: 45000, maxRetries: 1 });
const history = new Map<string, ChatCompletionMessageParam[]>();
export type AiResponse = { action: "ask"; text: string } | { action: "draft"; data: NecrologioData }
  | { action: "edit"; operations: DraftEdit[] } | { action: "show" };
export interface ChatContext { sources: readonly string[]; draft: NecrologioData | null; signal: AbortSignal }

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
  const turns = [...(history.get(jid) || []), { role: "user" as const, content: message }]
    .slice(-Math.max(2, config.MAX_HISTORY));
  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: getSystemPrompt() },
    { role: "user", content: JSON.stringify({ originalMessages: context.sources, currentDraft: context.draft }) },
    ...turns,
  ];
  // A single bounded repair for malformed/incomplete output. Both responses use the same validator.
  for (let attempt = 0; attempt < 2; attempt++) {
    context.signal.throwIfAborted();
    const started = Date.now();
    const response = await client.chat.completions.create({ model: config.AI_MODEL, messages }, { signal: context.signal });
    context.signal.throwIfAborted();
    console.log(JSON.stringify({ event: "ai:usage", model: response.model, responseId: response.id,
      latencyMs: Date.now() - started, validationAttempt: attempt + 1, usage: response.usage }));
    const reply = response.choices[0]?.message?.content || "";
    try {
      const result = parseAiResponse(reply);
      if (result.action === "draft" && !context.draft) validateSourceFidelity(result.data, context.sources);
      history.set(jid, [...turns, { role: "assistant" as const, content: reply }].slice(-Math.max(2, config.MAX_HISTORY)));
      return result;
    } catch (error) {
      if (attempt) throw new Error("Non ho potuto interpretare i dati. La bozza precedente è conservata.");
      messages.push({ role: "assistant", content: reply }, { role: "user", content:
        `Risposta non valida: ${error instanceof Error ? error.message : "formato"}. Rispondi con il contratto JSON. Se mancano dati usa action ask. Non riscrivere il testo.` });
    }
  }
  throw new Error("Risposta non valida.");
}
