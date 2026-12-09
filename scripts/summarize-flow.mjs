// Read Docker logs from stdin. Output only allowlisted technical flow events.
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';

const stages = new Set(['turn.received', 'turn.started', 'turn.route', 'turn.end', 'turn.error', 'turn.stale',
  'session.start', 'session.end', 'ai.request', 'ai.http', 'ai.response', 'ai.validation', 'ai.error',
  'draft.repaired', 'draft.validated', 'draft.validation', 'photo.received', 'edit.operation', 'edit.result', 'preview.start', 'preview.text',
  'preview.form', 'preview.image', 'preview.ready', 'preview.error', 'confirmation', 'publication', 'delivery', 'cancellation']);
const reasons = new Set(['invalid_draft', 'required_field', 'source_missing', 'source_invented', 'source_overlap',
  'invalid_response', 'invalid_operation', 'edit_not_authorized', 'target_missing', 'ambiguous', 'stale_draft',
  'new_text_missing', 'unchanged', 'intent_unresolved', 'full_redraft', 'api_error', 'aborted', 'internal_error',
  'preview_failed', 'delivery_failed', 'stale_confirmation', 'test_mode', 'no_session', 'timeout', 'user_cancel', 'admin_cancel', 'connection_error', 'cleanup', 'browser_busy']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const numeric = ['revision', 'previewRevision', 'nextRevision', 'queueMs', 'durationMs', 'inputChars', 'sourceCount',
  'sourceChars', 'attempt', 'inputTokens', 'outputTokens', 'totalTokens', 'cachedTokens', 'reasoningTokens',
  'operationCount', 'operationIndex', 'matchCount', 'removedChars', 'addedChars', 'changedFields', 'statusCode'];
const labels = {
  rule: new Set(['unknown_field', 'columns', 'string', 'enum', 'required', 'name', 'municipality', 'date']),
  mode: new Set(['create', 'edit']),
  outcome: new Set(['ok', 'failed', 'blocked', 'ignored', 'applied', 'unchanged', 'clarification', 'cancelled', 'uncertain']),
  action: new Set(['ask', 'show', 'draft', 'edit']), operation: new Set(['delete', 'replace', 'set', 'move', 'remove_surname']),
  phase: new Set(['proposal', 'apply']), state: new Set(['collecting', 'confirming', 'submitting', 'uncertain']),
  route: new Set(['new', 'confirm', 'preview', 'cancel', 'delete_publication', 'read_only', 'ai', 'local_surname', 'unknown_command', 'no_session']),
  field: new Set(['tipologia', 'cognome_defunto', 'nome_defunto', 'nome_visualizzato', 'comune_nascita', 'comune_morte',
    'data_morte', 'data_anniversario', 'simbolo', 'foto_tipo', 'foto_colonne', 'titolo_necrologio', 'versetto',
    'testo_apertura', 'titolo_defunto', 'sottotitolo_defunto', 'testo_centrale', 'testo_chiusura', 'localita', 'onoranze_funebri']),
};

export function parseFlowLine(line) {
  // Accept plain JSON or a docker --timestamps prefix; never echo other lines.
  const json = line.replace(/^\d{4}-\d\d-\d\dT\S+\s+/, '');
  let raw;
  try { raw = JSON.parse(json); } catch { return null; }
  if (!raw || raw.event !== 'flow' || raw.schema !== 1 || !stages.has(raw.stage) || !uuid.test(raw.traceId || '')) return null;
  const safe = { stage: raw.stage, traceId: raw.traceId };
  for (const key of ['runId', 'sessionId']) if (uuid.test(raw[key] || '')) safe[key] = raw[key];
  if (typeof raw.at === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(raw.at)) safe.at = raw.at;
  for (const key of numeric) if (typeof raw[key] === 'number' && Number.isFinite(raw[key]) && raw[key] >= 0) safe[key] = raw[key];
  for (const [key, allowed] of Object.entries(labels)) if (allowed.has(raw[key])) safe[key] = raw[key];
  for (const key of ['previewOnly', 'dryRun', 'hasImage', 'hasPhoto', 'hasDraft']) if (typeof raw[key] === 'boolean') safe[key] = raw[key];
  if (reasons.has(raw.reason)) safe.reason = raw.reason;
  if (typeof raw.model === 'string' && /^grok-[a-zA-Z0-9._-]{1,100}$/.test(raw.model)) safe.model = raw.model;
  return safe;
}

export function parseRetryLine(line) {
  let raw;
  try { raw = JSON.parse(line.replace(/^\d{4}-\d\d-\d\dT\S+\s+/, '')); } catch { return null; }
  if (!raw || raw.event !== 'wa.retry' || raw.schema !== 1 || !uuid.test(raw.transportRunId || '') || !uuid.test(raw.recoveryId || '')
    || !['queued', 'started', 'attempt', 'end'].includes(raw.stage)) return null;
  const safe = { event: 'wa.retry', transportRunId: raw.transportRunId, recoveryId: raw.recoveryId, stage: raw.stage };
  if (typeof raw.at === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(raw.at)) safe.at = raw.at;
  for (const key of ['queuedCount', 'completedCount', 'failureCount', 'queueMs', 'durationMs', 'attempt', 'maxAttempts', 'serverCode', 'statusCode']) {
    if (typeof raw[key] === 'number' && Number.isFinite(raw[key]) && raw[key] >= 0) safe[key] = raw[key];
  }
  if (['failed', 'limit', 'request_completed', 'skipped_closed', 'skipped_unavailable'].includes(raw.outcome)) safe.outcome = raw.outcome;
  if (['Error', 'TypeError', 'RangeError', 'SyntaxError', 'Other'].includes(raw.errorType)) safe.errorType = raw.errorType;
  if (['ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ECONNREFUSED', 'ENOTFOUND'].includes(raw.networkCode)) safe.networkCode = raw.networkCode;
  if (typeof raw.limited === 'boolean') safe.limited = raw.limited;
  return safe;
}

export function parseConnectionLine(line) {
  let raw;
  try { raw = JSON.parse(line.replace(/^\d{4}-\d\d-\d\dT\S+\s+/, '')); } catch { return null; }
  if (!raw || raw.event !== 'wa.connection' || raw.schema !== 1 || !uuid.test(raw.connectionRunId || '') ||
    !['connecting', 'closed', 'retry_scheduled', 'open', 'stopped', 'manual_reconnect', 'manual_new_qr',
      'credentials_saved', 'credentials_failed'].includes(raw.stage)) return null;
  const safe = { event: 'wa.connection', connectionRunId: raw.connectionRunId, stage: raw.stage };
  if (typeof raw.at === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(raw.at)) safe.at = raw.at;
  for (const key of ['generation', 'retryAttempt', 'code', 'delayMs', 'downtimeMs']) {
    if (typeof raw[key] === 'number' && Number.isFinite(raw[key]) && raw[key] >= 0) safe[key] = raw[key];
  }
  if (['unknown', 'conflict', 'replaced', 'restart required', 'bad-session', 'not-authorized', 'logged-out',
    'timeout', 'device_removed', 'logged_out', 'terminal', 'version_rejected', 'invalid_version'].includes(raw.reason)) safe.reason = raw.reason;
  if (typeof raw.authPreserved === 'boolean') safe.authPreserved = raw.authPreserved;
  return safe;
}

const bump = (map, key) => { map[key] = (map[key] || 0) + 1; };
const percentile = (values, fraction) => values.length ? [...values].sort((a, b) => a - b)[Math.ceil(values.length * fraction) - 1] : null;
export function summarizeFlow(events) {
  const result = { turnsReceived: 0, turnsCompleted: 0, outcomes: {}, stages: {}, reasons: {}, httpStatuses: {},
    aiLogicalRequests: 0, aiHttpAttempts: 0, aiResponses: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0,
    cachedTokens: 0, reasoningTokens: 0, models: {}, incompleteTraceIds: [], completedWithoutReceipt: 0, latencyMs: {} };
  const received = new Set(), completed = new Set(), durations = {};
  for (const event of events) {
    bump(result.stages, event.stage);
    if (event.reason) bump(result.reasons, `${event.stage}:${event.reason}`);
    if (event.durationMs !== undefined) (durations[event.stage] ||= []).push(event.durationMs);
    if (event.stage === 'turn.received') { result.turnsReceived++; received.add(event.traceId); }
    if (event.stage === 'turn.end') { result.turnsCompleted++; completed.add(event.traceId); bump(result.outcomes, event.outcome || 'unknown'); }
    if (event.stage === 'ai.request') result.aiLogicalRequests++;
    if (event.stage === 'ai.http') { result.aiHttpAttempts++; bump(result.httpStatuses, String(event.statusCode ?? 'transport_error')); }
    if (event.stage === 'ai.response') {
      result.aiResponses++;
      if (event.model) bump(result.models, event.model);
      for (const key of ['inputTokens', 'outputTokens', 'totalTokens', 'cachedTokens', 'reasoningTokens']) result[key] += event[key] || 0;
    }
  }
  result.incompleteTraceIds = [...received].filter(id => !completed.has(id));
  result.completedWithoutReceipt = [...completed].filter(id => !received.has(id)).length;
  for (const [stage, values] of Object.entries(durations)) result.latencyMs[stage] = {
    count: values.length, p50: percentile(values, .5), p95: percentile(values, .95), max: values.reduce((max, value) => Math.max(max, value), 0),
  };
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const eventsMode = process.argv[2] === '--events' && process.argv.length === 3;
  const target = process.argv[2] === '--trace' ? process.argv[3] : undefined;
  if ((process.argv.length > 2 && !target && !eventsMode) || (target && !uuid.test(target))) {
    console.error('Usage: node scripts/summarize-flow.mjs [--events | --trace UUID] < docker-logs');
    process.exitCode = 1;
  } else {
    const events = [], transportEvents = [];
    let truncated = false;
    for await (const line of readline.createInterface({ input: process.stdin, crlfDelay: Infinity })) {
      const retry = !target && (parseRetryLine(line) || parseConnectionLine(line));
      if (retry) {
        if (transportEvents.length < 100000) transportEvents.push(retry); else truncated = true;
        continue;
      }
      const event = parseFlowLine(line);
      if (!event || (target && event.traceId !== target)) continue;
      if (events.length < 100000) events.push(event); else truncated = true;
    }
    console.log(JSON.stringify(target || eventsMode ? { ...(target ? { traceId: target } : {}), truncated, events,
      ...(!target ? { transportEvents } : {}) } : { truncated, ...summarizeFlow(events),
      transport: { queued: transportEvents.filter(e => e.stage === 'queued').length,
        completed: transportEvents.filter(e => e.stage === 'end' && e.outcome === 'request_completed').length,
        failed: transportEvents.filter(e => e.outcome === 'failed').length,
        limited: transportEvents.filter(e => e.outcome === 'limit').length,
        serverCodes: transportEvents.filter(e => e.outcome === 'failed').reduce((codes, event) => {
          bump(codes, String(event.serverCode ?? event.networkCode ?? 'unknown')); return codes;
        }, {}),
        connection: { closes: transportEvents.filter(e => e.event === 'wa.connection' && e.stage === 'closed').length,
          reconnectsScheduled: transportEvents.filter(e => e.stage === 'retry_scheduled').length,
          opens: transportEvents.filter(e => e.event === 'wa.connection' && e.stage === 'open').length,
          stopped: transportEvents.filter(e => e.stage === 'stopped').length,
          credentialWriteFailures: transportEvents.filter(e => e.stage === 'credentials_failed').length,
          closeCodes: transportEvents.filter(e => e.event === 'wa.connection' && e.stage === 'closed').reduce((codes, event) => {
            bump(codes, String(event.code ?? 'unknown')); return codes;
          }, {}) } } }, null, 2));
  }
}
