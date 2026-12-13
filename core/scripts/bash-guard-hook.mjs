#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// PreToolUse guard for the HOST's own Bash calls (Claude Code plugin hook).
//
// We already classify destructive commands for the delegated run (`command-risk.mjs`, v3.38.0 — attacked by the
// harness with sixteen undocumented shapes, no miss and no false block). That classifier never saw the operator's
// OWN session: `rm -rf ~`, `rd /s /q C:\Windows` or a delete inside `~/.ssh` typed by the host agent went past it,
// because it only guards `run_command` inside our engine. Claude Code's PreToolUse hook can return
// `permissionDecision: "deny"`, so the same deterministic check can cover the host too.
//
// TWO deliberate limits, both about not overreaching into someone else's session:
//
//   * INERT UNLESS ASKED. A plugin that starts refusing the operator's own commands the moment it is installed is
//     a change of footprint nobody signed up for — even when the refusal is right. Without `RECKON_GUARD_BASH=1`
//     this exits 0 and says nothing.
//   * ONLY THE CATASTROPHIC TIER — the machine, a drive root, the home directory, a device node, a credential
//     store. NOT our policy list: "do not stage the user's git index" is correct for a delegated DeepSeek run and
//     WRONG here, where `git add` is the operator's own business. NOT the `outside`/`undecidable` tiers either —
//     an operator legitimately works outside the workspace and legitimately uses globs.
//
// Any failure — bad input, an unreadable env, a throw — exits 0 silently. A guard that breaks the host is worse
// than the command it was meant to stop.

import fs from "node:fs";
import os from "node:os";
import process from "node:process";

import { assessCommandRisk } from "./lib/command-risk.mjs";
import { resolveBoolFlag } from "./lib/env.mjs";

function main() {
  if (!resolveBoolFlag(process.env, "RECKON_GUARD_BASH")) return; // inert by default

  let input;
  try {
    const raw = fs.readFileSync(0, "utf8").trim();
    if (!raw) return;
    input = JSON.parse(raw);
  } catch {
    return; // unreadable hook input is not grounds to block anything
  }

  if (input?.tool_name !== "Bash") return;
  const command = String(input?.tool_input?.command ?? "").trim();
  if (!command) return;

  let risk;
  try {
    risk = assessCommandRisk(command, {
      workspaceRoot: String(input?.cwd ?? process.cwd()),
      home: os.homedir()
    });
  } catch {
    return;
  }
  if (!risk?.blocked || risk.level !== "catastrophic") return; // every other verdict is the operator's call

  process.stdout.write(
    `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason:
          `${risk.reason} (blocked by the Reckon Bash guard — RECKON_GUARD_BASH is on; unset it to disable this ` +
          "check entirely). If this is genuinely what you meant, run it yourself outside the agent."
      }
    })}\n`
  );
}

try {
  main();
} catch {
  /* never break the host over a guard */
}
process.exit(0);
