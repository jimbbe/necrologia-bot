export type FailureReason = "invalid_draft" | "required_field" | "source_missing" | "source_invented"
  | "source_overlap" | "invalid_response" | "invalid_operation" | "edit_not_authorized"
  | "target_missing" | "ambiguous" | "stale_draft" | "new_text_missing" | "unchanged"
  | "intent_unresolved" | "full_redraft" | "api_error" | "aborted" | "internal_error";

export class FlowError extends Error {
  readonly reason: FailureReason;
  readonly field?: string;
  readonly rule?: string;
  constructor(reason: FailureReason, message: string, details: { field?: string; rule?: string } = {}) {
    super(message); this.reason = reason; this.field = details.field; this.rule = details.rule;
  }
}

// Never expose/log an arbitrary SDK error message: it may contain request contents.
export function failureReason(error: unknown): FailureReason {
  if (error instanceof FlowError) return error.reason;
  if (error && typeof error === "object" && "name" in error && error.name === "AbortError") return "aborted";
  return "internal_error";
}
