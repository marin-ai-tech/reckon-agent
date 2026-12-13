// SPDX-License-Identifier: AGPL-3.0-or-later
// The PreToolUse guard for the HOST's own Bash calls (v3.44.0). Claude Code's hook contract lets a plugin return
// `permissionDecision: "deny"`, so the classifier we already ship for the delegated run can cover the operator's
// session too — but only under two limits, and this file exists to pin BOTH, because getting either wrong makes
// the plugin worse than not having the guard:
//
//   * it is INERT unless `RECKON_GUARD_BASH=1` — a plugin that starts refusing the operator's own commands on
//     installation is a footprint change nobody agreed to, however right the refusal;
//   * it denies ONLY the catastrophic tier. Our policy list ("do not stage the user's git index") is correct for
//     a delegated run and WRONG in the operator's session; the `outside` and `undecidable` tiers are the
//     operator's own business too.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HOOK = fileURLToPath(new URL("../scripts/bash-guard-hook.mjs", import.meta.url));
const CWD = path.join(path.parse(process.cwd()).root, "Projects", "app");

function runHook(command, { armed = true, toolName = "Bash", raw = null } = {}) {
  const input = raw ?? JSON.stringify({
    hook_event_name: "PreToolUse",
    tool_name: toolName,
    tool_input: { command },
    cwd: CWD
  });
  const env = { ...process.env };
  delete env.RECKON_GUARD_BASH;
  if (armed) env.RECKON_GUARD_BASH = "1";
  const result = spawnSync(process.execPath, [HOOK], { input, encoding: "utf8", env });
  const stdout = String(result.stdout ?? "").trim();
  return {
    status: result.status,
    stdout,
    decision: stdout ? JSON.parse(stdout).hookSpecificOutput : null
  };
}

const CATASTROPHIC = [
  "rm -rf ~",
  "rm -rf /",
  "rd /s /q C:\\Windows",
  "rm -rf ~/.ssh/id_rsa",
  "sudo rm -rf /etc",
  'bash -c "rm -rf $HOME"'
];

test("inert without the flag — even for the worst command there is", () => {
  for (const command of CATASTROPHIC) {
    const r = runHook(command, { armed: false });
    assert.equal(r.status, 0, `${command}: the hook must never fail the host`);
    assert.equal(r.stdout, "", `${command}: an unarmed guard must say NOTHING`);
  }
});

test("armed: the catastrophic tier is denied, with a reason that names the target", () => {
  for (const command of CATASTROPHIC) {
    const r = runHook(command);
    assert.equal(r.status, 0);
    assert.equal(r.decision?.permissionDecision, "deny", `${command} should be denied`);
    assert.equal(r.decision.hookEventName, "PreToolUse");
    assert.match(r.decision.permissionDecisionReason, /never recoverable|credential store|home directory|machine/i);
    // The operator must be able to turn it off from the message itself.
    assert.match(r.decision.permissionDecisionReason, /RECKON_GUARD_BASH/);
  }
});

test("armed: everything that is the OPERATOR's own business stays untouched", () => {
  const allowed = [
    // Our delegated-run policy list — correct for a DeepSeek run, wrong here. `git add` is not dangerous;
    // it is simply not something a delegated agent should do to someone else's index.
    "git add .",
    "git commit -m 'wip'",
    "git reset --hard HEAD~1",
    "git stash",
    // The `outside` tier: an operator legitimately works outside one workspace.
    "rm -rf ../old-experiment",
    // The `undecidable` tier: globs and pipes are ordinary shell usage for a human.
    "ls | xargs rm -rf",
    "rm -rf *",
    // Ordinary work.
    "npm test",
    "rm -rf node_modules",
    "python -m pytest -q",
    "grep -rn 'rm -rf' docs/"
  ];
  for (const command of allowed) {
    const r = runHook(command);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "", `${command} must NOT be denied by a host-side guard`);
  }
});

test("armed: anything that is not a Bash call, or not parseable, is a non-event", () => {
  assert.equal(runHook("rm -rf ~", { toolName: "Read" }).stdout, "", "only Bash calls are inspected");
  assert.equal(runHook("", { raw: "" }).stdout, "", "empty stdin");
  assert.equal(runHook("", { raw: "{not json" }).stdout, "", "malformed input never blocks");
  assert.equal(runHook("", { raw: JSON.stringify({ tool_name: "Bash", tool_input: {} }) }).stdout, "", "no command");
  for (const raw of ["", "{not json", JSON.stringify({ tool_name: "Bash" })]) {
    assert.equal(runHook("", { raw }).status, 0, "a guard that breaks the host is worse than the command it stops");
  }
});

test("the plugin registers it as a PreToolUse hook matched to Bash", () => {
  const hooks = JSON.parse(
    spawnSync(process.execPath, ["-e", "process.stdout.write(require('fs').readFileSync(process.argv[1],'utf8'))",
      fileURLToPath(new URL("../../ports/claude/hooks/hooks.json", import.meta.url))], { encoding: "utf8" }).stdout
  );
  const entry = hooks.hooks?.PreToolUse?.[0];
  assert.equal(entry?.matcher, "Bash");
  assert.match(entry.hooks[0].command, /bash-guard-hook\.mjs/);
  assert.match(entry.hooks[0].command, /\$\{CLAUDE_PLUGIN_ROOT\}/, "portable path, never an absolute one");
  assert.match(hooks.description, /RECKON_GUARD_BASH/, "the manifest says how to arm it");
});
