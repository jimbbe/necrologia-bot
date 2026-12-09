import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

const runId = randomUUID();
const sessions = new WeakMap<object, string>();
const context = new AsyncLocalStorage<{ traceId: string; sessionId?: string; outcome: string }>();
const stages = ["turn.received", "turn.started", "turn.route", "turn.end", "turn.error", "turn.stale",
  "session.start", "session.end", "ai.request", "ai.http", "ai.response", "ai.validation", "ai.error",
  "draft.repaired", "draft.validated", "draft.validation", "photo.received", "edit.operation", "edit.result", "preview.start", "preview.text",
  "preview.form", "preview.image", "preview.ready", "preview.error", "confirmation", "publication",
  "delivery", "cancellation"] as const;
type Stage = typeof stages[number];
interface Metrics {
  revision?: number; previewRevision?: number; nextRevision?: number; queueMs?: number; durationMs?: number;
  inputChars?: number; sourceCount?: number; sourceChars?: number; hasImage?: boolean; hasPhoto?: boolean; hasDraft?: boolean; mode?: string;
  previewOnly?: boolean; dryRun?: boolean; attempt?: number; inputTokens?: number; outputTokens?: number;
  totalTokens?: number; cachedTokens?: number; reasoningTokens?: number; operationCount?: number;
  operationIndex?: number; matchCount?: number; removedChars?: number; addedChars?: number;
  changedFields?: number; statusCode?: number; model?: string;
  action?: string; operation?: string; field?: string; outcome?: string; reason?: string; route?: string;
  phase?: string; state?: string; rule?: string;
}
const labels: Record<string, ReadonlySet<string>> = {
  rule: new Set(["unknown_field", "columns", "string", "enum", "required", "name", "municipality", "date"]),
  mode: new Set(["create", "edit"]),
  action: new Set(["ask", "show", "draft", "edit"]),
  operation: new Set(["delete", "replace", "set", "move", "remove_surname"]),
  field: new Set(["tipologia", "cognome_defunto", "nome_defunto", "nome_visualizzato", "comune_nascita",
    "comune_morte", "data_morte", "data_anniversario", "simbolo", "foto_tipo", "foto_colonne",
    "titolo_necrologio", "versetto", "testo_apertura", "titolo_defunto", "sottotitolo_defunto",
    "testo_centrale", "testo_chiusura", "localita", "onoranze_funebri"]),
  outcome: new Set(["ok", "failed", "blocked", "ignored", "applied", "unchanged", "clarification", "cancelled", "uncertain"]),
  reason: new Set(["invalid_draft", "required_field", "source_missing", "source_invented", "source_overlap",
    "invalid_response", "invalid_operation", "edit_not_authorized", "target_missing", "ambiguous", "stale_draft",
    "new_text_missing", "unchanged", "intent_unresolved", "full_redraft", "api_error", "aborted", "internal_error",
    "preview_failed", "delivery_failed", "stale_confirmation", "test_mode", "no_session", "timeout",
    "user_cancel", "admin_cancel", "connection_error", "cleanup", "browser_busy"]),
  route: new Set(["new", "confirm", "preview", "cancel", "delete_publication", "read_only", "ai", "local_surname", "unknown_command", "no_session"]),
  phase: new Set(["proposal", "apply"]),
  state: new Set(["collecting", "confirming", "submitting", "uncertain"]),
};
const numeric = new Set(["revision", "previewRevision", "nextRevision", "queueMs", "durationMs", "inputChars",
  "sourceCount", "sourceChars", "attempt", "inputTokens", "outputTokens", "totalTokens", "cachedTokens",
  "reasoningTokens", "operationCount", "operationIndex", "matchCount", "removedChars", "addedChars", "changedFields", "statusCode"]);
const boolean = new Set(["hasImage", "hasPhoto", "hasDraft", "previewOnly", "dryRun"]);

export function bindTraceSession(session: object): void {
  const current = context.getStore();
  if (!current) return;
  if (!sessions.has(session)) sessions.set(session, randomUUID());
  current.sessionId = sessions.get(session);
}

export function withTrace<T>(fn: () => T): T {
  return context.run({ traceId: randomUUID(), outcome: "ok" }, fn);
}

// Runtime allowlist as well as TS types: model replies and SDK objects are untrusted.
export function trace(stage: Stage, metrics: Metrics = {}): void {
  if (!(stages as readonly string[]).includes(stage)) return;
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metrics)) {
    if (numeric.has(key) && typeof value === "number" && Number.isFinite(value) && value >= 0) safe[key] = value;
    else if (boolean.has(key) && typeof value === "boolean") safe[key] = value;
    else if (typeof value === "string" && labels[key]?.has(value)) safe[key] = value;
    else if (key === "model" && typeof value === "string" && /^grok-[a-zA-Z0-9._-]{1,100}$/.test(value)) safe[key] = value;
  }
  const current = context.getStore();
  if (current) {
    if (stage === "turn.error") current.outcome = "failed";
    else if (stage === "preview.error") current.outcome = "blocked";
    else if (["edit.result", "confirmation", "publication", "turn.stale", "turn.route", "cancellation"].includes(stage)
      && typeof safe.outcome === "string") current.outcome = safe.outcome;
    if (stage === "turn.end") safe.outcome = current.outcome;
  }
  console.log(JSON.stringify({ event: "flow", schema: 1, at: new Date().toISOString(), runId,
    traceId: current?.traceId, sessionId: current?.sessionId, stage, ...safe }));
}
