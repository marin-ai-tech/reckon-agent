// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (benchmark sweep 3.75.0, T02): `strength 0/1` — the pipeline mutation went uncaught and the
// self-wired hold never fired, while the companion's post-run audit named the very test at fault. Established
// from the run's own artefacts before any code was written:
//
//   * the audit FIRES on the real tree when given the full sets (reproduced against the sweep's temp workspace);
//   * the final segment created nothing and did not exhaust its budget (19 of 30 iterations);
//   * `ctx.createdFiles` is written in exactly ONE place — `executeWriteFile`;
//   * the run made ONE `write_file` call and produced TWO new test files.
//
// So a file the run brought into existence some other way — a shell redirect, a generator, a scaffold under
// `run_command` — was invisible to every check that asks "what did this run create". The companion sees such a
// file because it asks git; the agent only knew what it wrote through one tool.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { gitUntrackedFiles, reconcileCreatedFiles, reconciledOnly, isCandidateSource } from "../scripts/lib/created-reconcile.mjs";
import { runCreatedFiles } from "../scripts/lib/agent.mjs";
import { withTempWorkspace } from "./helpers.mjs";

test("isCandidateSource admits source and tests, and refuses build output", () => {
  // Measured, not assumed: an UNFILTERED reconciliation against the sweep's own T02 workspace returned the file
  // we were looking for AND 160+ `.pyc` files, because that substrate ships no .gitignore for __pycache__.
  // `--exclude-standard` can only exclude what a project bothered to ignore.
  for (const yes of ["server/crew-distress.test.mjs", "src/a.py", "lib/b.ts", "README.md", "config.yaml", "scripts/run.sh"]) {
    assert.equal(isCandidateSource(yes), true, yes);
  }
  for (const no of [
    "server-py/__pycache__/x.pyc",
    "node_modules/a/b.js",
    "dist/bundle.js",
    "build/out.js",
    ".pytest_cache/v/cache/nodeids",
    "coverage/lcov.info",
    ".venv/lib/x.py",
    ".reckon/spill/x.txt",
    "image.png",
    "notes"
  ]) {
    assert.equal(isCandidateSource(no), false, no);
  }
  assert.equal(isCandidateSource(""), false);
  assert.equal(isCandidateSource(null), false);
  // Windows separators must classify the same, or the filter passes artefacts through on one platform only.
  assert.equal(isCandidateSource("server-py\\__pycache__\\x.pyc"), false);
});

test("reconcileCreatedFiles unions the authored set with git's new files, de-duplicated and order-stable", () => {
  const untracked = ["b.py", "a.mjs", "c.md"];
  const out = reconcileCreatedFiles("/ws", ["a.mjs"], { untracked });
  // The authored set leads — it is what the run is known to have written.
  assert.deepEqual(out, ["a.mjs", "b.py", "c.md"]);
  assert.deepEqual(reconciledOnly("/ws", ["a.mjs"], { untracked }), ["b.py", "c.md"]);

  // Path shapes normalise so a tool-recorded path and a git path for the same file are one entry.
  assert.deepEqual(reconcileCreatedFiles("/ws", ["src\\a.mjs"], { untracked: ["src/a.mjs"] }), ["src/a.mjs"]);
  assert.deepEqual(reconcileCreatedFiles("/ws", ["./a.mjs"], { untracked: ["a.mjs"] }), ["a.mjs"]);

  // A path that escapes the workspace is not this run's creation to answer for.
  assert.deepEqual(reconcileCreatedFiles("/ws", [], { untracked: ["../outside.py", "/abs/x.py", "ok.py"] }), ["ok.py"]);
  assert.deepEqual(reconcileCreatedFiles("/ws", [], { untracked: [] }), []);
});

test("git failure degrades to the authored set — a check that cannot see more behaves exactly as before", () => {
  const fail = () => ({ status: 128, stdout: "" });
  assert.deepEqual(reconcileCreatedFiles("/ws", ["a.mjs"], { run: fail }), ["a.mjs"]);
  assert.deepEqual(gitUntrackedFiles("/ws", { run: fail }), []);
  assert.deepEqual(gitUntrackedFiles("/ws", { run: () => { throw new Error("ENOENT: no git"); } }), []);
  assert.deepEqual(gitUntrackedFiles(null), []);
  // A non-repo workspace must not make the reconciliation throw into the finish path.
  assert.deepEqual(reconcileCreatedFiles(null, ["a.mjs"]), ["a.mjs"]);
});

test("the sweep's own case: a file created outside write_file becomes visible", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, "server"), { recursive: true });
    // What the agent wrote through its tool…
    fs.writeFileSync(path.join(cwd, "server", "authored.test.mjs"), "test(1, () => {});\n", "utf8");
    // …and what appeared some other way, which is the file the T02 hold never saw.
    fs.writeFileSync(path.join(cwd, "server", "crew-distress.test.mjs"), "test(2, () => {});\n", "utf8");
    fs.writeFileSync(path.join(cwd, "server", "artefact.pyc"), "binary", "utf8");

    const untracked = ["server/authored.test.mjs", "server/crew-distress.test.mjs", "server/artefact.pyc"].filter(isCandidateSource);
    const authored = ["server/authored.test.mjs"];
    const added = reconciledOnly(cwd, authored, { untracked });
    assert.deepEqual(added, ["server/crew-distress.test.mjs"], "exactly the file the accounting missed");
  });
});

test("runCreatedFiles reconciles once per authored set and answers from the cache after", () => {
  let calls = 0;
  const run = () => {
    calls += 1;
    return { status: 0, stdout: "extra.mjs\n" };
  };
  // A ctx shaped like the real one; the accessor is what every finish-time check goes through, so this is the
  // single place reconciliation can be added without a consumer being able to forget it.
  const ctx = {
    workspaceRoot: "/ws",
    createdFiles: new Set(["a.mjs"]),
    chainCreatedFiles: new Set(["b.mjs"]),
    _reconciledCreated: reconcileCreatedFiles("/ws", ["a.mjs", "b.mjs"], { run })
  };
  assert.equal(calls, 1);
  assert.deepEqual(runCreatedFiles(ctx).sort(), ["a.mjs", "b.mjs", "extra.mjs"]);
  assert.deepEqual(runCreatedFiles(ctx).sort(), ["a.mjs", "b.mjs", "extra.mjs"]);
  assert.equal(calls, 1, "the finish path asks repeatedly; git is consulted once");

  // Without a workspace there is nothing to reconcile against, and the authored union is returned unchanged.
  assert.deepEqual(runCreatedFiles({ createdFiles: new Set(["x.mjs"]) }), ["x.mjs"]);
  assert.deepEqual(runCreatedFiles({}), []);
  assert.deepEqual(runCreatedFiles(undefined), []);
});
