// SPDX-License-Identifier: AGPL-3.0-or-later
// Process-local observation only. Model/source text is never consulted or persisted here.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

const stages = new Set(['preparation', 'schema-recovery', 'consistency', 'execution', 'correction', 'acceptance', 'evidence-recovery', 'auxiliary']);
const scope = new AsyncLocalStorage();
const trace = new AsyncLocalStorage();
const observers = new AsyncLocalStorage();
export const currentModelStage = () => scope.getStore() ?? 'auxiliary';
export const currentModelCall = () => trace.getStore()?.identity ?? null;
export function withModelStage(stage, fn) {
  if (!stages.has(stage)) throw Error('Unknown model stage');
  return scope.run(stage, fn);
}
export function observeModelCalls(observer, fn) {
  return observers.run(typeof observer === 'function' ? observer : null, fn);
}
function emit(event) {
  // Observation is optional and must not turn an otherwise valid task into a failure.
  try { observers.getStore()?.(Object.freeze(event))?.catch?.(() => {}); } catch { /* observer failure is isolated */ }
}
function usageCopy(usage) {
  try { return usage ? structuredClone(usage) : null; } catch { return null; }
}
export async function traceModelCall(fn) {
  const identity = Object.freeze({ callId: randomUUID(), stage: currentModelStage() });
  const state = { identity, attempts: 0 };
  const started = performance.now();
  return trace.run(state, async () => {
    emit({ ...identity, type: 'call-start' });
    try {
      const result = await fn();
      emit({ ...identity, type: 'call-end', outcome: 'completed', elapsedMs: performance.now() - started,
        attempts: state.attempts, usage: usageCopy(result?.usage) });
      return result;
    } catch (error) {
      emit({ ...identity, type: 'call-end', outcome: 'failed', elapsedMs: performance.now() - started,
        attempts: state.attempts, usage: null });
      throw error;
    }
  });
}
export async function traceModelAttempt(fn) {
  const state = trace.getStore();
  if (!state) return fn();
  const attempt = ++state.attempts, started = performance.now();
  emit({ ...state.identity, type: 'attempt-start', attempt });
  try {
    const response = await fn();
    emit({ ...state.identity, type: 'attempt-headers', attempt, status: response.status, headersMs: performance.now() - started });
    return response;
  } catch (error) {
    emit({ ...state.identity, type: 'attempt-error', attempt, headersMs: performance.now() - started });
    throw error;
  }
}
