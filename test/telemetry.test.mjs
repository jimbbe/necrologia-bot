import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceHarness } from './source-harness.mjs';
import { parseFlowLine, parseConnectionLine, summarizeFlow } from '../scripts/summarize-flow.mjs';

test('photo and field-validation metrics survive filtering without arbitrary values or rules', async () => {
  const logs = [];
  const { api } = await sourceHarness('telemetry.ts', {}, { console: { log: line => logs.push(JSON.parse(line)) } });
  api.withTrace(() => {
    api.trace('photo.received', { hasPhoto: true, revision: 3, raw: 'PRIVATE' });
    api.trace('draft.validation', { field: 'foto_colonne', rule: 'columns', outcome: 'failed', reason: 'invalid_draft', value: 'PRIVATE' });
    api.trace('draft.validation', { field: 'PRIVATE', rule: 'PRIVATE' });
  });
  const events = logs.map(e => parseFlowLine(JSON.stringify(e)));
  assert.equal(events[0].hasPhoto, true);
  assert.equal(events[1].field, 'foto_colonne');
  assert.equal(events[1].rule, 'columns');
  assert.ok(!JSON.stringify(logs).includes('PRIVATE'));
  assert.ok(!JSON.stringify(events).includes('PRIVATE'));
});

test('telemetry rejects arbitrary fields, raw error objects and untrusted model labels at runtime', async () => {
  const logs = [];
  const { api } = await sourceHarness('telemetry.ts', {}, { console: { log: line => logs.push(JSON.parse(line)) } });
  await api.withTrace(async () => {
    api.trace('turn.received', { inputChars: 20 });
    api.trace('edit.operation', { operation: 'PRIVATE', field: 'PRIVATE', reason: 'PRIVATE', inputTokens: -1, error: 'SECRET', model: 'PRIVATE/SECRET', statusCode: Infinity });
    api.trace('PRIVATE', { reason: 'PRIVATE' });
    api.trace('turn.error', { reason: 'ambiguous', outcome: 'failed' });
    api.trace('turn.end');
  });
  assert.equal(logs.length, 4);
  assert.ok(!JSON.stringify(logs).includes('PRIVATE'));
  assert.ok(!JSON.stringify(logs).includes('SECRET'));
  assert.equal(logs[3].outcome, 'failed');
  assert.equal(new Set(logs.map(log => log.traceId)).size, 1);
});

test('summary filters non-flow logs and reports tokens, retry attempts, latency, outcomes and incomplete traces', () => {
  const traceId = '12345678-1234-4234-8234-123456789012';
  const second = '12345678-1234-4234-8234-123456789013';
  const base = { event: 'flow', schema: 1, traceId };
  const lines = [
    'PRIVATE MESSAGE', JSON.stringify({ event: 'ai:usage', message: 'SECRET' }),
    ...[
      { stage: 'turn.received', message: 'SECRET' },
      { stage: 'ai.request', attempt: 1 },
      { stage: 'ai.http', statusCode: 500, durationMs: 50 },
      { stage: 'ai.http', statusCode: 200, durationMs: 100 },
      { stage: 'ai.response', model: 'grok-4.3', inputTokens: 20, outputTokens: 10, totalTokens: 30, durationMs: 200 },
      { stage: 'ai.validation', reason: 'ambiguous' },
      { stage: 'turn.end', outcome: 'clarification', durationMs: 300 },
      { stage: 'turn.received', traceId: second },
    ].map(event => '2026-12-08T17:00:00.123456789Z ' + JSON.stringify({ ...base, ...event })),
  ];
  const events = lines.map(parseFlowLine).filter(Boolean);
  assert.equal(events.length, 8);
  const result = summarizeFlow(events);
  assert.equal(result.aiLogicalRequests, 1);
  assert.equal(result.aiHttpAttempts, 2);
  assert.equal(result.totalTokens, 30);
  assert.equal(result.latencyMs['ai.http'].p95, 100);
  assert.equal(result.outcomes.clarification, 1);
  assert.equal(result.reasons['ai.validation:ambiguous'], 1);
  assert.deepEqual(result.incompleteTraceIds, [second]);
  assert.ok(!JSON.stringify(events).includes('SECRET'));
});

test('connection log reader retains recovery codes and timing without auth or raw errors', () => {
  const line = JSON.stringify({ event: 'wa.connection', schema: 1,
    connectionRunId: '12345678-1234-4234-8234-123456789012', stage: 'closed', code: 500,
    generation: 2, retryAttempt: 1, downtimeMs: 5000, authPreserved: true,
    reason: 'PRIVATE_JID', error: { message: 'PRIVATE_MESSAGE' }, auth: 'SECRET' });
  const value = parseConnectionLine('2026-12-09T12:00:00.123Z ' + line);
  assert.equal(value.code, 500);
  assert.equal(value.downtimeMs, 5000);
  assert.equal(value.authPreserved, true);
  assert.equal(value.reason, undefined);
  assert.ok(!JSON.stringify(value).includes('PRIVATE'));
  assert.ok(!JSON.stringify(value).includes('SECRET'));
  assert.equal(parseConnectionLine(line.replace('wa.connection', 'untrusted')), null);
});
