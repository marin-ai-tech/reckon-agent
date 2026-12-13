// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.194.0 (ENG-13): the PRODUCER chooses a stable semantic code. Never classify a model's prose.
// Existing explicit plan/tool/question/gate events win; old/foreign producers keep the classifier's log fallback.
export const ENGINE_NOTICE_CODES = Object.freeze(["agent-guidance", "background-task", "cache-telemetry", "completeness-progress", "desktop-checklist", "diff-advisory", "edit-diagnostics", "finish-hold", "finish-progress", "global-test-stub", "iteration-progress", "mcp-discovery", "memory-guidance", "operator-control", "oracle-diagnostic", "paint-path-check", "plan-milestone", "policy-refusal", "port-coverage", "project-rules", "provider-failure", "provider-recovery", "provider-request", "provider-stream", "removal-oracle-conflict", "reproduction-evidence", "result-verification", "review-progress", "run-budget", "run-continuity", "run-cost", "scratch-cleanup", "serializer-key-without-test", "skill-guidance", "task-lifecycle", "task-preparation", "task-progress", "task-result", "test-location", "tool-dispatch", "tool-result", "unwired-export", "verification-progress"]);

export function engineProgress(onProgress, code, value) {
  if(typeof onProgress!=="function")return;
  const progress=typeof value==="string"?{message:value}:value;
  if(!progress||typeof progress!=="object")return;
  const event=progress.event??(progress.counters?{type:"counters",counters:progress.counters}:
    {type:"notice",level:"info",code,text:String(progress.message??"")});
  if(!progress.event && event.type === "notice" && !ENGINE_NOTICE_CODES.includes(event.code)) throw new Error("Unknown source notice code");
  onProgress({...progress,event});
}

export function engineNotice(onProgress, code, message, phase=null, extra={}) {
  if(!message)return;
  // Preserve the legacy one-line log envelope; an explicit block in extra still takes priority.
  engineProgress(onProgress,code,{message,phase,...extra,logBody:extra?.logBody??null});
}
