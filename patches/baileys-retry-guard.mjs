import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

const transportRunId = randomUUID();
const context = new AsyncLocalStorage();
let queuedCount = 0, completedCount = 0, failureCount = 0;
const safeCode = value => {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined;
  if (!/^\d{1,5}$/.test(String(value))) return undefined;
  return Number(value);
};

// Never serialize the error, message key, node, JID or credentials.
function emit(stage, metrics = {}) {
  const current = context.getStore();
  try {
    console.log(JSON.stringify({ event: 'wa.retry', schema: 1, at: new Date().toISOString(),
      transportRunId, recoveryId: current?.recoveryId, stage, queuedCount, completedCount,
      failureCount, ...metrics }));
  } catch { /* A diagnostics sink must not detach another rejected promise. */ }
}

export function recordRetryAttempt(attempt, maxAttempts, limited = false) {
  const current = context.getStore();
  if (!current) return;
  current.limited = limited;
  emit('attempt', { attempt: safeCode(attempt), maxAttempts: safeCode(maxAttempts), limited });
}

// Only the detached decryption-retry task is contained here. Normal sends and
// application exceptions keep their existing error handling.
export function runRetryGuard(mutex, task) {
  return context.run({ recoveryId: randomUUID(), limited: false }, async () => {
    const queuedAt = Date.now();
    queuedCount++;
    emit('queued');
    try {
      const result = await mutex.mutex(async () => {
        emit('started', { queueMs: Date.now() - queuedAt });
        return task();
      });
      completedCount++;
      const outcome = context.getStore().limited ? 'limit' :
        ['skipped_closed', 'skipped_unavailable'].includes(result) ? result : 'request_completed';
      emit('end', { outcome, durationMs: Date.now() - queuedAt });
      return outcome;
    } catch (error) {
      failureCount++;
      emit('end', { outcome: 'failed', durationMs: Date.now() - queuedAt,
        serverCode: safeCode(error?.data), statusCode: safeCode(error?.output?.statusCode),
        errorType: ['Error', 'TypeError', 'RangeError', 'SyntaxError'].includes(error?.name) ? error.name : 'Other',
        networkCode: ['ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ECONNREFUSED', 'ENOTFOUND'].includes(error?.code) ? error.code : undefined });
      return 'failed';
    }
  });
}
