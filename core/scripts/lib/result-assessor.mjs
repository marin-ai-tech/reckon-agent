// SPDX-License-Identifier: AGPL-3.0-or-later
import { withModelStage } from "./model-stage.mjs";
// Audit A09: bounded independent criterion groups, not one 800-token verdict for twenty obligations.
import { buildAssessorPrompt, parseAssessorReply, criterionNeedsSemantic, checkLanguage, assessorEvidenceGrounded, criterionLanguageApplies, needsProseArtifactProof } from './task-result-contract.mjs';
import { remainingRunTime } from './run-deadline.mjs';
import { currentRunBudget } from './run-cost-budget.mjs';

export function assessmentBatches(contract, response, material = []) {
  const criteria = contract.criteria.filter(c => {
    if (!['response', 'artifact'].includes(c.verification) || c.visual) return false;
    const body = c.verification === 'response' ? response : material.find(m => m.ids?.includes(c.id))?.text;
    if (typeof body !== 'string' || !body.trim()) return false;
    return criterionNeedsSemantic(c) || Boolean(contract.output_language) && criterionLanguageApplies(c) && checkLanguage(body, contract.output_language).ok === null;
  });
  const batches = [];
  for (let i = 0; i < criteria.length; i += 4) batches.push({ ...contract, criteria: criteria.slice(i, i + 4) });
  return batches;
}

export const MAX_ASSESSOR_TOKENS = 8192;
export function assessorMaxTokens(batch) {
  return Math.min(MAX_ASSESSOR_TOKENS, 1024 + batch.criteria.reduce((total, criterion) => total + (needsProseArtifactProof(criterion) ? 2400 : 1024), 0));
}

export async function assessContractSemantics({ contract, response, material = [], call, onIssue = () => {}, onRecovery = () => {} }) {
  const verdicts = new Map();
  let recoveryUsed=false;
  for (const batch of assessmentBatches(contract, response, material)) {
    if (currentRunBudget()?.stopped || remainingRunTime() <= 1000) { onIssue('the run clock or budget is spent'); break; }
    const ids = new Set(batch.criteria.map(c => c.id));
    const relevant = material.filter(m => !m.ids || m.ids.some(id => ids.has(id)));
    try {
      const options={ messages: [{ role: 'user', content: buildAssessorPrompt(batch, response, { material: relevant }) }],
        thinking: { type: 'disabled' },
        // Harness study 2026-12-07: 4 of 6 "malformed" verdicts were replies cut at 512 + 512 per criterion, with
        // both providers; ordinary replies took 400-900 tokens. Unused room costs nothing.
        maxTokens: assessorMaxTokens(batch),
        timeoutMs: Math.min(60000, remainingRunTime()) };
      let reply=await withModelStage("acceptance", () => call(options));
      let parsed = parseAssessorReply(String(reply?.message?.content ?? ''), batch);
      if (!parsed && reply?.finishReason === 'length' && options.maxTokens < MAX_ASSESSOR_TOKENS && !currentRunBudget()?.stopped && remainingRunTime() > 1000) {
        // A reply cut at its length limit is not a judgment; one retry with twice the room, same prompt.
        onRecovery('assessor length recovery: the reply was cut at its length limit; one retry with more room');
        const longer = { ...options, maxTokens: Math.min(MAX_ASSESSOR_TOKENS, options.maxTokens * 2), timeoutMs: Math.min(60000, remainingRunTime()) };
        reply = await withModelStage("acceptance", () => call(longer));
        parsed = parseAssessorReply(String(reply?.message?.content ?? ''), batch);
      }
      if (!parsed && reply?.finishReason !== 'length' && String(reply?.message?.content ?? '').trim() && !currentRunBudget()?.stopped && remainingRunTime() > 1000) {
        // Harness study 2026-12-09: a complete passing verdict wrote `""` unescaped inside a JSON string, the parse
        // failed, and a correct change was NOT VERIFIED. A whole reply that is not valid JSON gets one retry, same
        // prompt, with the format named; the judgment itself is asked again, never repaired by the engine.
        onRecovery('assessor JSON recovery: the reply was not valid JSON; one retry asking for strict JSON');
        reply = await withModelStage("acceptance", () => call({ ...options, timeoutMs: Math.min(60000, remainingRunTime()), messages: [{ role: 'user', content: options.messages[0].content +
          '\n\nJSON FORMAT RECOVERY (one attempt): your previous reply was not valid JSON. Reply with ONLY the JSON object. Inside every string escape each double quote as \\" and each backslash as \\\\; do not use raw line breaks inside strings.' }] }));
        parsed = parseAssessorReply(String(reply?.message?.content ?? ''), batch);
      }
      if (!parsed) { onIssue(reply?.finishReason === 'length' ? 'the assessor reply was cut at its length limit' : 'the assessor reply was malformed'); continue; }
      for (const [id, verdict] of parsed.verdicts) verdicts.set(id, verdict);
      const retryCriteria = batch.criteria.filter((criterion) => {
        const verdict = parsed.verdicts.get(criterion.id);
        return verdict?.pass && !assessorEvidenceGrounded(criterion, verdict, response, relevant);
      });
      if(retryCriteria.length&&!recoveryUsed&&!currentRunBudget()?.stopped&&remainingRunTime()>1000) {
        recoveryUsed=true;
        const retryBatch = { ...batch, criteria: retryCriteria };
        const retryIds = new Set(retryCriteria.map(c => c.id));
        const retryMaterial = relevant.filter(m => !m.ids || m.ids.some(id => retryIds.has(id)));
        const retryPrompt = buildAssessorPrompt(retryBatch, response, { material: retryMaterial });
        onRecovery('assessor evidence-format recovery: retrying unsupported quotations against the unchanged result');
        const repaired=await withModelStage("evidence-recovery", () => call({...options,timeoutMs:Math.min(60000,remainingRunTime()),messages:[{role:'user',content:retryPrompt+
          '\n\nEVIDENCE FORMAT RECOVERY (one attempt for this assessment): the previous positive judgment had no nonempty reason or no supporting quotation in the required deliverable. Reassess the listed criteria and unchanged deliverable. Copy each exact continuous quotation of at most 300 characters, without paraphrase, added ellipses or Markdown transformations. An artifact needs its own substantive excerpts. Do not invent evidence or change requirements to obtain a pass.'}]}));
        const repairedVerdicts = parseAssessorReply(String(repaired?.message?.content ?? ''), retryBatch)?.verdicts;
        if (repairedVerdicts) for (const [id, verdict] of repairedVerdicts) verdicts.set(id, verdict);
      }
    } catch (error) { onIssue(String(error?.message ?? error).slice(0, 160)); }
  }
  return verdicts.size ? { verdicts } : null;
}
