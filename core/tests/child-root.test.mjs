// SPDX-License-Identifier: AGPL-3.0-or-later
// WHERE a delegated child may act. v3.123.0 left this unconstrained and stated why: "best-of-N legitimately
// hands each candidate a worktree outside the parent's root, so a containment rule here would fire on the
// honest case." The QA harness disproved that by building the rig I had not — real repositories and real
// `git worktree add --detach` — and the claim is retracted.
//
// The row that carries the whole rule is the sibling directory: best-of-N's worktrees live in `os.tmpdir()`,
// so a discriminator keyed on "is it under tmpdir" would admit the honest case and be worthless. A sibling in
// the same tmpdir, differing ONLY in not being a worktree, is what separates the rule from that accident.
//
// These use real git because the honest case IS a worktree; a fixture of strings would measure my idea of one.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

import { classifyChildRoot, realRoot, childRunOptions } from "../scripts/lib/child-authority.mjs";

const git = (dir, ...args) => spawnSync("git", args, { cwd: dir, encoding: "utf8" });
const tmp = (label) => fs.mkdtempSync(path.join(os.tmpdir(), `cr-${label}-`));

function repo(label) {
  const d = tmp(label);
  git(d, "init", "-q");
  git(d, "config", "user.email", "p@example.com");
  git(d, "config", "user.name", "probe");
  fs.writeFileSync(path.join(d, "a.txt"), "x\n", "utf8");
  git(d, "add", "-A");
  git(d, "commit", "-qm", "base");
  return d;
}

test("the honest relocations are admitted, and the rest are not", (t) => {
  const parent = repo("parent");
  const wt = path.join(os.tmpdir(), `cr-wt-${process.pid}-${Date.now()}`);
  const added = git(parent, "worktree", "add", "--detach", wt);
  if (added.status !== 0) {
    t.skip(`git worktree unavailable: ${added.stderr?.trim()}`);
    return;
  }
  t.after(() => git(parent, "worktree", "remove", "--force", wt));

  const sub = path.join(parent, "nested", "deeper");
  fs.mkdirSync(sub, { recursive: true });

  // Admitted.
  assert.equal(classifyChildRoot(parent, null), "inherited", "slices and continuations name no root");
  assert.equal(classifyChildRoot(parent, undefined), "inherited");
  assert.equal(classifyChildRoot(parent, parent), "same-root");
  assert.equal(classifyChildRoot(parent, sub), "narrowed", "a subdirectory is LESS reach, not more");
  assert.equal(classifyChildRoot(parent, path.join(parent, "nope", "not-yet")), "narrowed", "…even before it exists");
  assert.equal(classifyChildRoot(parent, wt), "worktree-of-parent", "the honest case: best-of-N's own worktree");

  // Refused — and the first is the one that makes the last admit mean anything.
  const sibling = tmp("sibling"); // same tmpdir as the worktree, differing only in not being one
  assert.equal(classifyChildRoot(parent, sibling), "foreign");
  assert.equal(classifyChildRoot(parent, path.dirname(parent)), "foreign", "the parent's own parent");
  assert.equal(classifyChildRoot(parent, os.homedir()), "foreign");
  assert.equal(classifyChildRoot(parent, path.parse(parent).root), "foreign", "the filesystem root");
});

// FEEDBACK (QA harness, CF1): a worktree list is not a static fact — THIS ENGINE changes it during the run.
// best-of-N is addWorktree → run the child → removeWorktree, once per sample, so a list memoised while sample 0
// held its worktree went on to judge every later sample: samples 1..N−1 reported "Delegation relocated … not a
// registered worktree" about worktrees the engine had created seconds earlier. Reproduced against the shipped
// code before the fix — sample 0 `worktree-of-parent`, samples 1 and 2 `foreign`. The cache is gone; this is
// the guard that keeps it gone, and it is deliberately driven the way best-of-N drives it rather than by
// asserting anything about caching.
test("each best-of-N sample is judged against the worktrees that exist NOW, not a snapshot", (t) => {
  const parent = repo("bestofn");
  const seen = [];
  for (let sample = 0; sample < 3; sample += 1) {
    const wt = path.join(os.tmpdir(), `cr-bon${sample}-${process.pid}-${Date.now()}`);
    if (git(parent, "worktree", "add", "--detach", wt).status !== 0) {
      if (sample === 0) {
        t.skip("git worktree unavailable");
        return;
      }
      break;
    }
    seen.push(classifyChildRoot(parent, wt));
    git(parent, "worktree", "remove", "--force", wt);
  }
  assert.ok(seen.length >= 2, "the whole point is the SECOND sample — one alone proves nothing");
  assert.deepEqual(
    [...new Set(seen)],
    ["worktree-of-parent"],
    `every sample is a worktree this engine just created; got ${seen.join(", ")}`
  );
});

test("a worktree of a DIFFERENT repository is foreign", (t) => {
  const parent = repo("parent2");
  const other = repo("other");
  const foreignWt = path.join(os.tmpdir(), `cr-fwt-${process.pid}-${Date.now()}`);
  if (git(other, "worktree", "add", "--detach", foreignWt).status !== 0) {
    t.skip("git worktree unavailable");
    return;
  }
  t.after(() => git(other, "worktree", "remove", "--force", foreignWt));
  assert.equal(classifyChildRoot(parent, foreignWt), "foreign", "being SOMEONE's worktree is not being the parent's");
});

test("a parent outside git abstains — it cannot tell a worktree from a stranger", () => {
  const notARepo = tmp("norepo");
  const elsewhere = tmp("elsewhere");
  assert.equal(classifyChildRoot(notARepo, elsewhere), "undecidable", "absent evidence is not a finding");
  // The cheap answers still work without git, which is why they come first.
  assert.equal(classifyChildRoot(notARepo, notARepo), "same-root");
  assert.equal(classifyChildRoot(notARepo, path.join(notARepo, "sub")), "narrowed");
  assert.equal(classifyChildRoot(notARepo, null), "inherited");
  assert.equal(classifyChildRoot(null, elsewhere), "undecidable", "no parent root, nothing to compare against");
});

// The trap that made three implementations "confirm" the objection before the harness got past it.
test("Windows 8.3 short names are expanded — git prints the long form", () => {
  const real = realRoot(os.tmpdir());
  assert.equal(path.isAbsolute(real), true);
  assert.doesNotMatch(real, /~\d/, "a short name here would make every git comparison miss");
  // Two spellings of one directory must land on one answer, whichever way they are handed in.
  assert.equal(realRoot(os.tmpdir()), realRoot(real));
  // And a path that does not exist still resolves, tail re-attached.
  const ghost = path.join(os.tmpdir(), `cr-ghost-${process.pid}`, "deep", "leaf.txt");
  assert.equal(realRoot(ghost).endsWith(path.join("deep", "leaf.txt")), true);
});

// ── the wiring ──────────────────────────────────────────────────────────────────────────────────────────────
test("childRunOptions REPORTS a foreign root and never refuses it", () => {
  const seen = [];
  const parent = { workspaceRoot: tmp("p"), onProgress: (e) => seen.push(e) };
  const stranger = tmp("stranger");
  const child = childRunOptions(parent, { workspaceRoot: stranger });

  assert.equal(child.workspaceRoot, stranger, "the relocation still happens — this reports, it does not block");
  // Neither root is a repository here, so the classification abstains and nothing is said.
  assert.deepEqual(seen, [], "undecidable says nothing");
});

test("the report fires on a foreign root, and states the limit of what it means", () => {
  const parent = repo("reporting");
  const stranger = tmp("stranger2");
  const seen = [];
  const child = childRunOptions(
    { workspaceRoot: parent, onProgress: (e) => seen.push(e) },
    { workspaceRoot: stranger }
  );
  assert.equal(child.workspaceRoot, stranger, "still not blocked");
  assert.equal(seen.length, 1);
  assert.match(seen[0].message, /Delegation relocated/);
  assert.match(seen[0].message, /is not a registered worktree of it/);
  assert.match(seen[0].message, /Nothing was blocked/);
  // Overstating a guarantee is the finding the harness reported on v3.123.0; this must not repeat it.
  assert.match(seen[0].message, /bounds the FILE TOOLS/);
  assert.match(seen[0].message, /not the run/);
  assert.match(seen[0].message, /run_command writes wherever the OS permits/);
});

test("the honest delegations stay silent — an alarm that always fires reports nothing", (t) => {
  const parent = repo("silent");
  const wt = path.join(os.tmpdir(), `cr-swt-${process.pid}-${Date.now()}`);
  if (git(parent, "worktree", "add", "--detach", wt).status !== 0) {
    t.skip("git worktree unavailable");
    return;
  }
  t.after(() => git(parent, "worktree", "remove", "--force", wt));

  const sub = path.join(parent, "inner");
  fs.mkdirSync(sub, { recursive: true });
  for (const root of [wt, parent, sub]) {
    const seen = [];
    childRunOptions({ workspaceRoot: parent, onProgress: (e) => seen.push(e) }, { workspaceRoot: root });
    assert.deepEqual(seen, [], `${root} is an honest relocation and must not be reported`);
  }
  // A delegation that names no root at all never reaches the classifier.
  const seen = [];
  childRunOptions({ workspaceRoot: parent, onProgress: (e) => seen.push(e) }, { maxIterations: 50 });
  assert.deepEqual(seen, []);
});
