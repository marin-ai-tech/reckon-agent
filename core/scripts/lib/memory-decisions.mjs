// SPDX-License-Identifier: AGPL-3.0-or-later
import {canonicalWorkspace, dropReceipt, findReceipt, loadTrustStore, recordReceipt, saveTrustStore, trustStorePath} from './trust.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {memoryDigest, memorySourcePath, memorySourceReader} from './memory-source.mjs';
import {redactSecrets} from './redact.mjs';

const KIND = 'memory-decision';
const digestPattern = /^[a-f0-9]{64}$/;

export function memoryHypothesisId(lesson) {
  return memoryDigest(JSON.stringify([lesson.kind ?? null, lesson.text]));
}

function decisionDigest(decision) {
  return memoryDigest(JSON.stringify([decision.id, decision.text, decision.scope, decision.scopeSha256,
    decision.evidence, decision.evidenceSha256, decision.excerptSha256]));
}

const receiptName = decision => `${decision.id}:${memoryDigest(decision.scope)}`;

export function prepareMemoryDecision(root, hypothesis, {scope, evidence = scope, excerpt, env = process.env} = {}) {
  if (!hasExternalReceiptStore(canonicalWorkspace(root), env)) {
    throw new Error('Memory decision receipts must be stored outside the workspace.');
  }
  const scopeFile = memorySourcePath(scope);
  const evidenceFile = memorySourcePath(evidence);
  if (!scopeFile || !evidenceFile) throw new Error('Memory confirmation requires workspace-relative scope and evidence files.');
  if (typeof excerpt !== 'string' || excerpt.trim().length < 8 || excerpt.length > 512) {
    throw new Error('Provide an exact evidence excerpt of 8 to 512 characters.');
  }
  const read = memorySourceReader(root);
  const source = read(scopeFile);
  const proof = read(evidenceFile);
  if (!source || !proof?.text.includes(excerpt)) throw new Error('The evidence excerpt was not found in current readable source, or the scope is unavailable.');
  if (redactSecrets(hypothesis.text, env) !== hypothesis.text) throw new Error('The hypothesis contains redacted content and cannot be confirmed.');
  return {
    id: memoryHypothesisId(hypothesis), text: hypothesis.text, scope: scopeFile, scopeSha256: source.sha256,
    evidence: evidenceFile, evidenceSha256: proof.sha256, excerptSha256: memoryDigest(excerpt)
  };
}

function hasExternalReceiptStore(workspace, env) {
  const outside = target => {
    const relative = path.relative(workspace, target);
    return relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative);
  };
  let target = path.resolve(trustStorePath(env));
  if (!outside(target)) return false;
  while (!fs.existsSync(target) && path.dirname(target) !== target) target = path.dirname(target);
  return outside(canonicalWorkspace(target));
}

export function approveMemoryDecision(root, decision, env) {
  const workspace = canonicalWorkspace(root);
  if (!hasExternalReceiptStore(workspace, env)) {
    throw new Error('Memory decision receipts must be stored outside the workspace.');
  }
  const store = loadTrustStore(env);
  recordReceipt(store, {workspace, kind: KIND, name: receiptName(decision), digest: decisionDigest(decision), subject: 'Operator confirmed a project memory hypothesis against current source.'});
  saveTrustStore(store, env);
}

export function revokeMemoryDecisions(root, decisions, env = process.env) {
  const workspace = canonicalWorkspace(root);
  if (!decisions.length || !hasExternalReceiptStore(workspace, env)) return;
  const store = loadTrustStore(env);
  let changed = false;
  for (const decision of decisions.filter(decisionIsValid)) {
    changed = dropReceipt(store, {workspace, kind: KIND, name: receiptName(decision)}) || changed;
  }
  if (changed) saveTrustStore(store, env);
}

function decisionIsValid(decision) {
  return typeof decision?.text === 'string' && decision.text.length > 0 && decision.text.length <= 1000 &&
    [decision.id, decision.scopeSha256, decision.evidenceSha256, decision.excerptSha256].every(value => typeof value === 'string' && digestPattern.test(value)) &&
    typeof decision.scope === 'string' && memorySourcePath(decision.scope) === decision.scope &&
    typeof decision.evidence === 'string' && memorySourcePath(decision.evidence) === decision.evidence;
}

function namesScope(task, scope) {
  const escaped = scope.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?<![\\p{L}\\p{N}_.\\/-])${escaped}(?![\\p{L}\\p{N}_\\/-]|\\.[\\p{L}\\p{N}_\\/-])`, process.platform === 'win32' ? 'iu' : 'u');
  return match.test(String(task).replaceAll('\\', '/').replace(/(^|[\s`"'])\.\//g, '$1'));
}

export function inspectMemoryDecisions(root, decisions, {task, env = process.env, read = memorySourceReader(root), limit = 24} = {}) {
  const candidates = decisions.filter(decision => decisionIsValid(decision) && (task === undefined || namesScope(task, decision.scope))).slice(0, limit);
  if (!candidates.length) return [];
  const workspace = canonicalWorkspace(root);
  const store = hasExternalReceiptStore(workspace, env) ? loadTrustStore(env) : null;
  return candidates.map(decision => {
    const receipt = findReceipt(store, {workspace, kind: KIND, name: receiptName(decision)});
    let status = 'unconfirmed';
    if (receipt?.digest === decisionDigest(decision)) {
      const current = read(decision.scope)?.sha256 === decision.scopeSha256 && read(decision.evidence)?.sha256 === decision.evidenceSha256;
      status = current ? 'confirmed' : 'needs-review';
    }
    return {...decision, status};
  });
}
