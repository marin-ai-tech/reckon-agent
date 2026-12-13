// SPDX-License-Identifier: AGPL-3.0-or-later
// Audit A07: both red is not proof of the same failures. Incomplete output stays unknown.
import { failingTests } from './runner-output.mjs';

export function failureEvidence(output, passed = false) {
  if (passed) return { v: 1, complete: true, ids: [] };
  const text = String(output ?? '').replace(/\x1b\[[0-9;]*m/g, '');
  if (Buffer.byteLength(text) > 262144) return { v: 1, complete: false, ids: [] };
  const ids = failingTests(text).slice(0, 256).map(id => id.slice(0, 512));
  const counts = [...text.matchAll(/(?:^# fail (\d+)\s*$|\b(\d+) failed\b|\b(\d+) failing\s*$|\b(\d+) failures\b)/gm)].map(m => Number(m.slice(1).find(v => v !== undefined)));
  const count = counts.at(-1);
  return { v: 1, complete: ids.length > 0 && ids.length < 256 && count === ids.length, ids };
}

function evidenceOf(result) {
  const value = result?.failureEvidence;
  if (value?.v === 1 && typeof value.complete === 'boolean' && Array.isArray(value.ids) && value.ids.length <= 256 && value.ids.every(id => typeof id === 'string' && id.length <= 512)) return value;
  return failureEvidence(result?.output, result?.passed);
}

export function compareFailures(after, baseline) {
  if (baseline?.passed === true) return { regression: true, comparison: 'baseline-green' };
  if (!baseline) return { regression: null, comparison: 'unknown' };
  const previous = evidenceOf(baseline), current = evidenceOf(after);
  if (!previous.complete) return { regression: null, comparison: 'unknown' };
  const old = new Set(previous.ids), added = current.ids.filter(id => !old.has(id));
  if (added.length) return { regression: true, comparison: 'new-failures', newFailures: added };
  if (!current.complete) return { regression: null, comparison: 'unknown' };
  return { regression: false, comparison: 'no-new-failures' };
}
