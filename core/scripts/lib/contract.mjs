// SPDX-License-Identifier: AGPL-3.0-or-later
// VECTOR 3 (tester proposal — conform to a PROVIDED external reference/contract): the agent follows the task's
// prose precisely but cannot "guess" conformance to an external reference it never saw — the tester's
// ZYMTRACE_UUID drift (the prose's contract differed from the real Rust reference). When a reference/contract
// artifact is provided (`--contract <file>` or RECKON_CONTRACT), inject it into the cacheable prefix as a HARD
// constraint: match its names/signatures/formats/IDs verbatim; the contract wins over instinct or repo drift.
// This extends P3 (detect the repo's OWN architecture and follow it) outward to "conform to an EXTERNAL contract".
import fs from "node:fs";
import path from "node:path";

const MAX_CONTRACT_CHARS = 12000;

// Resolve the contract path from the explicit flag or RECKON_CONTRACT; null when none is configured.
export function resolveContractPath(explicit, env = process.env) {
  const p = String(explicit ?? "").trim() || String(env?.RECKON_CONTRACT ?? "").trim();
  return p || null;
}

// Read the contract file (relative to the workspace unless absolute). Returns { path, content } or null when the
// path is empty/unreadable/blank — a missing contract must never throw, just inject nothing.
export function readContract(explicitPath, workspaceRoot = ".", readFileImpl = fs.readFileSync) {
  const p = String(explicitPath ?? "").trim();
  if (!p) return null;
  const abs = path.isAbsolute(p) ? p : path.join(workspaceRoot, p);
  try {
    const content = String(readFileImpl(abs, "utf8")).trim();
    return content ? { path: p, content } : null;
  } catch {
    return null;
  }
}

// Build the contract directive for the cacheable prefix, or "" when no contract is provided.
export function renderContractPreamble(contract) {
  if (!contract || !contract.content) return "";
  const body =
    contract.content.length > MAX_CONTRACT_CHARS
      ? contract.content.slice(0, MAX_CONTRACT_CHARS) + "\n…[contract truncated]"
      : contract.content;
  return [
    `EXTERNAL CONTRACT (\`${contract.path}\`) — a provided reference your implementation MUST conform to EXACTLY.`,
    "This is the authoritative interface/protocol/format. Match its names, signatures, types, field & JSON keys,",
    "message/payload shapes, enum values, IDs and constants VERBATIM. Where your instinct, the task's prose, or",
    "the repo's existing code DIFFERS from this contract, the CONTRACT WINS — do not invent an alternative or",
    "carry a drift. Before finishing, re-check every public surface you touched against the contract token-for-token.",
    "",
    "--- CONTRACT BEGIN ---",
    body,
    "--- CONTRACT END ---"
  ].join("\n");
}

// Short label for the run report; "" when none.
export function contractSummary(contract) {
  return contract && contract.content ? { path: contract.path, bytes: contract.content.length } : null;
}
