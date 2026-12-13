// SPDX-License-Identifier: AGPL-3.0-or-later
// Optional measurement; never an authority to change or disable a guard.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';

const storage = new AsyncLocalStorage();
const sha = text => createHash('sha256').update(text).digest('hex');
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export function observeFinishHolds(observer, fn) {
  return storage.run(typeof observer === 'function' ? { observer, count: 0 } : null, fn);
}
export const finishHoldObservationActive = () => Boolean(storage.getStore());
function fingerprint(value) {
  try { const text = JSON.stringify(value ?? null); return Buffer.byteLength(text) <= 262144 ? sha(text) : null; } catch { return null; }
}
export function recordFinishHold(id, candidate) {
  const state = storage.getStore();
  if (!state || state.count++ >= 128) return;
  try {
    const data = candidate();
    let summary = null;
    try { const parsed = JSON.parse(data.arguments); if (typeof parsed.summary === 'string') summary = parsed.summary; } catch { /* unknown candidate */ }
    const bounded = summary !== null && Buffer.byteLength(summary) <= 32768;
    const event = Object.freeze({ v: 1, id, iteration: data.iteration, summary: bounded ? summary : null,
      summarySha256: bounded ? sha(summary) : null, commandEvidenceSha256: fingerprint(data.commandEvidence), planSha256: fingerprint(data.plan) });
    state.observer(event)?.catch?.(() => {});
  } catch { /* an observer cannot change the hold or task */ }
}

// Labels describe the held candidate, not causation or a terminal task refusal.
// Later task success, the model's own verdict and mere co-occurrence are not labels.
export function evaluateGuardObservations(rows) {
  if (!Array.isArray(rows) || rows.length > 4096) throw Error('Bounded guard observations required');
  const guards = Object.create(null), groups = new Map();
  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || !/^[a-z][a-z-]{2,63}$/.test(row.id)) continue;
    const count = guards[row.id] ??= { observed: 0, rejectedCandidateHeld: 0, acceptedCandidateHeld: 0, unknown: 0 };
    count.observed++;
    const complete = ['sourceSha256', 'contractSha256', 'summarySha256', 'commandEvidenceSha256', 'planSha256'].every(k => hex(row[k]));
    const identity = complete ? fingerprint(Object.fromEntries(['sourceSha256', 'contractSha256', 'summarySha256', 'commandEvidenceSha256', 'planSha256'].map(k => [k, row[k]]))) : null;
    const independent = row.independent;
    const labelled = identity && independent?.scope === 'all-agreed-requirements' && independent.candidateSha256 === identity && hex(independent.evidenceSha256) && typeof independent.accepted === 'boolean';
    count[labelled ? independent.accepted ? 'acceptedCandidateHeld' : 'rejectedCandidateHeld' : 'unknown']++;
    if (identity) { const ids = groups.get(identity) ?? new Set(); ids.add(row.id); groups.set(identity, ids); }
  }
  return { guards, overlappingCandidates: [...groups].filter(([, ids]) => ids.size > 1).map(([candidateSha256, ids]) => ({ candidateSha256, guards: [...ids].sort(), decision: 'review-only; same candidate does not prove redundant protection' })),
    decision: 'retain guards without independently reviewed category evidence; no automatic removal', automaticChanges: false };
}
