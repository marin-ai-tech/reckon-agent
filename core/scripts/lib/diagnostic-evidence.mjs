// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.193.0 (field51f9f6dc): a diagnostic report needs captured outcome data, not a model's earlier promise.
import { redactSecrets } from "./redact.mjs";

function excerpt(value, limit) {
  const text = String(value ?? "");
  if (text.length <= limit) return { output: text, outputTruncated: false };
  if (limit === 0) return { output: "", outputTruncated: true };
  const marker = "\n...[output truncated]...\n", available = Math.max(0, limit - marker.length);
  return { output: text.slice(0, Math.ceil(available / 2)) + marker + (available > 1 ? text.slice(-Math.floor(available / 2)) : ""), outputTruncated: true };
}

export function captureDiagnosticEvidence(step, env = process.env) {
  return { command: step.command, executed: step.executed === true, exitCode: step.exitCode, passed: step.passed, timedOut: Boolean(step.timedOut), testsRan: step.testsRan, ...excerpt(redactSecrets(`${step.stdout ?? ""}\n${step.stderr ?? ""}`, env), 1800) };
}

export function diagnosticMaterial(evidence) {
  // Every agreed command retains its complete identity/outcome, even when output excerpts share a smaller budget.
  let cap = 1800;
  for (;;) {
    const text = JSON.stringify(evidence.map(row => {
      const bounded = excerpt(row.output, cap);
      return { ...row, ...bounded, outputTruncated: Boolean(row.outputTruncated || bounded.outputTruncated) };
    }));
    if (text.length <= 12000) return text;
    if (cap === 0) {
      if (text.length > 48000) throw new Error("diagnostic metadata exceeds its bounded material budget");
      return text; // Escaped command identities can exceed12KiB; retain all of them within the48KiB hard bound.
    }
    cap = cap <= 30 ? 0 : Math.floor(cap / 2);
  }
}
