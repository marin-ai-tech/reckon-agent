// GENERATED from core/port-kit/review-analysis.mjs — do NOT edit here.
// Edit the canonical file, then run: node core/port-kit/sync.mjs
// SPDX-License-Identifier: AGPL-3.0-or-later
// IDE-7: the review already owns vector counts and debate outcomes. Carry bounded facts to the UI;
// never reconstruct a finding, a judge outcome or a passing verdict from report prose.
export function reviewAnalysis(payload, sanitize = text => text) {
  if (!payload || !Array.isArray(payload.vectors) && !payload.debate) return null;
  let truncated = payload.truncated === true;
  const text = (value, max = 240) => {
    if (typeof value !== "string") return null;
    const clean = sanitize(value); if (clean.length > max) truncated = true;
    return clean.slice(0, max);
  };
  const number = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const boolean = value => typeof value === "boolean" ? value : null;
  const list = (value, cap, map) => {
    if (!Array.isArray(value)) return null;
    if (value.length > cap) truncated = true;
    return value.slice(0, cap).map(map);
  };
  const vectors = list(payload.vectors, 20, entry => ({
    key:text(entry?.key,80), required:number(entry?.required), accounted:number(entry?.accounted),
    findingsOk:number(entry?.findingsOk), examinedOk:number(entry?.examinedOk), shortfall:boolean(entry?.shortfall),
    rejectedCount:payload.v===1 ? number(entry?.rejectedCount) : Array.isArray(entry?.rejected) ? entry.rejected.length : null,
    rejected:list(entry?.rejected,5,item=>({index:number(item?.index),reason:text(item?.reason,80)}))
  }));
  const transcript = value => list(value,3,round=>({round:number(round?.round),
    points:list(round?.points,4,point=>({id:text(point?.id,16),text:text(point?.text)})),
    reply:round?.reply ? {concede:boolean(round.reply.concede),
      items:list(round.reply.items,8,item=>({to:text(item?.to,16),text:text(item?.text),kind:text(item?.kind,40),
        reason:text(item?.reason,80),evidenceStatus:text(item?.evidenceStatus,40),
        evidence:item?.evidence ? {file:text(item.evidence.file,300),line_start:number(item.evidence.line_start),
          line_end:number(item.evidence.line_end),quote:text(item.evidence.quote)} : null})),
      unanswered:list(round.reply.unanswered,8,value=>text(value,16))} : null
  }));
  const debate = payload.debate ? {enabled:boolean(payload.debate.enabled),skipped:text(payload.debate.skipped),
    rounds:number(payload.debate.rounds),calls:number(payload.debate.calls),ceiling:number(payload.debate.ceiling),
    findings:list(payload.debate.findings,5,finding=>({index:number(finding?.index),title:text(finding?.title),
      severity:text(finding?.severity,40),outcome:text(finding?.outcome,40),ended:text(finding?.ended,40),
      rationale:text(finding?.rationale),critic_quality:number(finding?.critic_quality),defender_quality:number(finding?.defender_quality),
      rounds:number(finding?.rounds),calls:number(finding?.calls),unverifiedEvidence:number(finding?.unverifiedEvidence),
      nonAnswers:list(finding?.nonAnswers,12,item=>({round:number(item?.round),to:text(item?.to,16),reason:text(item?.reason,80)})),
      unanswered:list(finding?.unanswered,12,value=>text(value,16)),transcript:transcript(finding?.transcript)}))} : null;
  return {v:1,vectors,debate,truncated};
}
