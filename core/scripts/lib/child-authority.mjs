// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED from coddy-agent (MIT, Pavel Rykov), whose subagent Definition says of the child's permission mode:
// "it can only narrow the parent's mode". The rule is worth more than the feature it guards.
//
// A delegated run must never hold an authority its parent lacks, nor clear a restriction its parent set.
// Reckon delegates in four shapes — Boomerang's decomposition pass and its per-slice runs, best-of-N's
// per-candidate worktrees, and the evolution loop's seeds — and every one is spelled
// `runAgent({ ...runOptions, <overrides> })`. A spread plus an override is precisely the shape that widens
// quietly: one `write: true` in a child of a read-only parent and the delegation has left the authority the
// operator granted, with nothing in the output saying so.
//
// The algebra is one line per field, and it IS the feature:
//
//   capability  (write)                   held only if BOTH parent and child have it   → AND
//   restriction (patchOnly, protectTests)  sticks once EITHER side sets it              → OR
//
// Everything else passes through untouched, and the exclusions are deliberate:
//   * budget (maxIterations) and routing (model, baseUrl, apiKey) are not authority;
//   * `plan` is the plan-then-edit STAGE, not a permission — a slice that skips it can do nothing it could
//     not already do, so Boomerang's `plan: false` per slice is a quality choice, not an escalation;
//   * `workspaceRoot` is not an authority FIELD — it is where the child acts rather than what it may do, so it
//     passes through this table untouched. v3.123.0 also claimed a containment rule "would fire on the honest
//     case"; that claim was wrong and is retracted — see classifyChildRoot below, which separates the honest
//     relocations from the rest and reports the difference.

import fs from "node:fs";
import path from "node:path";

import { runCommand } from "./process.mjs";
import { renderContractContext } from "./task-result-contract.mjs";

export const CAPABILITIES = ["write"];
export const RESTRICTIONS = ["patchOnly", "protectTests"];

// ── where a child may act ───────────────────────────────────────────────────────────────────────────────────
// v3.123.0 left this alone and said why: "best-of-N legitimately hands each candidate a worktree outside the
// parent's root; a containment rule there would fire on the honest case."
//
// THAT CLAIM WAS WRONG, and the QA harness disproved it by building the rig I did not: real `git init` trees
// and real `git worktree add --detach`. The honest case IS distinguishable — a registered worktree of the
// parent's own repository is admitted, and a sibling directory in the same `os.tmpdir()`, differing from it
// ONLY in not being a worktree, is refused. That fifth row is what makes the fourth mean anything: a
// discriminator keyed on "is it under tmpdir" would admit the honest case and be worthless.
//
// Three wrong implementations came first over there, and each one "confirmed" my objection — the failure worth
// carrying is the second: on Windows `fs.realpathSync` does NOT expand an 8.3 short name (it returns
// `C:\Users\ADMINI~1\…`) while `realpathSync.native` does, and git prints the long form. Reproduced here in one
// command before writing a line of this. A rule that genuinely fires on the honest case and a rule implemented
// wrongly are indistinguishable from the outside, and the wrong implementation is the one that agrees with what
// everyone already believed.
//
// This REPORTS; it never refuses. The honest set is enumerated from one version's source, and a future
// legitimate relocation would break at the worst possible moment under a rule that refuses, where a rule that
// reports costs one line in a log. Same conservative shape as escalationAttempts above: nothing today trips it.

/** Real path with Windows 8.3 short names expanded, tolerating a path that does not exist yet. */
export function realRoot(p) {
  let cur = path.resolve(String(p ?? ""));
  const tail = [];
  for (;;) {
    try {
      // `.native` is the half that expands ADMINI~1 -> Administrator; plain realpathSync does not, and git's
      // output is always long. Falling back keeps this working where native is unavailable.
      const real = (fs.realpathSync.native ?? fs.realpathSync)(cur);
      return tail.length ? path.join(real, ...tail) : real;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(String(p ?? ""));
      tail.unshift(path.basename(cur));
      cur = parent;
    }
  }
}

/**
 * Every worktree registered to the repository containing `root`, real-pathed. null when it is not a repo.
 *
 * NOT memoised, and that is the whole point of this comment. v3.130.0 cached this in a module-level Map keyed
 * by the parent root with nothing to invalidate it — and a worktree list is not a static fact: THIS ENGINE
 * changes it during the run. best-of-N is addWorktree → run the child → removeWorktree, once per sample, so
 * the list captured while sample 0 held its worktree went on to judge every later sample. Reproduced against
 * the shipped code before this was written: sample 0 `worktree-of-parent`, samples 1 and 2 `foreign` — each
 * one a "Delegation relocated…" report about a worktree the engine had created seconds earlier. On a default
 * best-of-N that is N−1 of N samples, and it is a false claim about the operator's own run produced by the
 * feature written to prevent exactly that.
 *
 * The cost of not caching is one `git worktree list` (~100 ms) on the ONLY path that calls it — a child root
 * genuinely outside the parent's, a handful of times per run. An invalidation hook on add/removeWorktree would
 * work too and would be a second thing to remember; this is the version with nothing to remember.
 */
export function gitWorktreesOf(root) {
  const key = realRoot(root);
  const result = runCommand("git", ["-C", key, "worktree", "list", "--porcelain"], { maxBuffer: 1024 * 1024 });
  if (result.error || result.status !== 0) return null;
  return String(result.stdout)
    .split(/\r?\n/)
    .filter((l) => l.startsWith("worktree "))
    .map((l) => realRoot(l.slice("worktree ".length).trim()));
}

const inside = (parent, child) => {
  const rel = path.relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
};

/**
 * Where a delegated child was pointed, relative to its parent. Cheap answers first, so a parent without git
 * still decides everything git is not needed for and `git worktree list` runs only when a child's root is
 * genuinely outside the parent's.
 *
 * "inherited" | "same-root" | "narrowed" | "worktree-of-parent" | "undecidable" | "foreign"
 */
export function classifyChildRoot(parentRoot, childRoot, { worktreesOf = gitWorktreesOf } = {}) {
  if (childRoot == null || String(childRoot).trim() === "") return "inherited";
  if (parentRoot == null || String(parentRoot).trim() === "") return "undecidable";
  const parent = realRoot(parentRoot);
  const child = realRoot(childRoot);
  if (parent === child) return "same-root";
  if (inside(parent, child)) return "narrowed"; // less reach, not more
  const worktrees = worktreesOf(parent);
  if (worktrees == null) return "undecidable"; // not a repository — we cannot tell a worktree from a stranger
  return worktrees.includes(child) ? "worktree-of-parent" : "foreign";
}

// An override that does not mention a field inherits it; only a field the child actually names is a request.
const requested = (overrides, key, parent) => (key in overrides ? Boolean(overrides[key]) : Boolean(parent[key]));

// A key nobody mentioned is left OUT rather than emitted as an explicit `false`. Today the two are identical —
// runAgent destructures all three with `= false` — but an explicit false is a decision and an absent key is
// not, and the difference lands the day a default flips: a parent that never named `protectTests` would hand
// every delegated child an explicit `false` and strip oracle-file protection, the narrowing helper loosening
// the very thing it exists to tighten. Emitting only what one side actually named keeps this deferential to
// runAgent's defaults. (Hazard raised by the QA harness as CC3 on v3.123.0 — a tripwire, not a defect.)
export function narrowAuthority(parent = {}, overrides = {}) {
  const out = {};
  for (const key of CAPABILITIES) {
    if (!(key in parent) && !(key in overrides)) continue;
    out[key] = Boolean(parent[key]) && requested(overrides, key, parent);
  }
  for (const key of RESTRICTIONS) {
    if (!(key in parent) && !(key in overrides)) continue;
    out[key] = Boolean(parent[key]) || requested(overrides, key, parent);
  }
  return out;
}

// The fields where the child asked for MORE than the parent held. Empty on every honest delegation. Non-empty
// is worth surfacing rather than swallowing: a silently downgraded child is how a caller learns nothing about
// a bug in its own wiring.
export function escalationAttempts(parent = {}, overrides = {}) {
  const out = [];
  for (const key of CAPABILITIES) {
    if (!parent[key] && key in overrides && Boolean(overrides[key])) out.push(key);
  }
  for (const key of RESTRICTIONS) {
    if (parent[key] && key in overrides && !overrides[key]) out.push(key);
  }
  return out;
}

// The one way to build a delegated run's options. Every runAgent call that spreads a parent's options goes
// through here — a spawn site that skips it is what core/tests/child-authority.test.mjs scans for, so a
// delegation added later cannot quietly opt out of the rule.
//
// The alarm lives INSIDE the narrowing on purpose. Its first version was an exported `escalationAttempts` that
// the engine never called: unit-tested, correct, and unreachable — a pass that cannot tell "the guard works"
// from "the guard is never asked" (QA harness, CC1 on v3.123.0; the same vacuous-pass class we scan the
// operator's tests for). Wiring it at the eight call sites would have left the ninth free to forget it, so it
// is not at the call sites: taking the narrowing now means taking the alarm with it.
export function childRunOptions(parent = {}, overrides = {}) {
  const report = overrides.onProgress ?? parent.onProgress;
  // Where the child was pointed. Reported, never refused — see classifyChildRoot. `undecidable` says nothing:
  // a parent outside git cannot tell a worktree from a stranger, and absent evidence is not a finding.
  if ("workspaceRoot" in overrides) {
    const where = classifyChildRoot(parent.workspaceRoot, overrides.workspaceRoot);
    if (where === "foreign") {
      report?.({
        message:
          `Delegation relocated: the child run's workspace root is ${overrides.workspaceRoot}, which is outside ` +
          `${parent.workspaceRoot} and is not a registered worktree of it. Nothing was blocked — this is a report. ` +
          "Note its limit: workspaceRoot bounds the FILE TOOLS (they all route through withinWorkspace), not the " +
          "run — a process started by run_command writes wherever the OS permits.",
        phase: null
      });
    }
  }
  const denied = escalationAttempts(parent, overrides);
  if (denied.length) {
    report?.({
      message:
        `Delegation narrowed: a child run asked for ${denied.join(", ")} beyond what this run holds, and was ` +
        `refused. Nothing was lost — but this is a wiring bug in the delegating engine, not a model action.`,
      phase: null
    });
  }
  const child = { ...parent, ...overrides, ...narrowAuthority(parent, overrides) };
  // task-result-contract (field category, fresh Boomerang/evolution contexts): replacing initialMessages used to
  // retain only the first system message, dropping the separately reviewed human answers and result criteria.
  // A child's draft cannot replace its parent's human contract; restore its exact reminder without duplicating it.
  if (parent.resultContract) {
    child.resultContract = parent.resultContract;
    const reminder = renderContractContext(parent.resultContract);
    const messages = Array.isArray(child.initialMessages) ? child.initialMessages : [];
    if (!messages.some((m) => m?.role === "system" && m.content === reminder)) {
      child.initialMessages = [...messages, { role: "system", content: reminder }];
    }
  }
  return child;
}
