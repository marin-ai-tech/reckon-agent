// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Standalone LIVE validation of the mechanical auto-revert (RECKON_AUTO_REVERT, checkpoints phase 2).
// This is NOT a unit test — it spawns the real companion against the real DeepSeek API, so run it by hand
// (with RECKON_API_KEY set), ideally NOT while a campaign is competing for the same rate limit:
//
//     node scripts/analysis/autorevert-live-check.mjs
//
// It sets up a synthetic FORCED REGRESSION the agent cannot satisfy both ways:
//   - a gate script that lives OUTSIDE the workspace (so the agent can't edit or weaken it) and exits 0
//     ONLY while release.json still reads version "1.0.0";
//   - a task that demands the final release.json contain version "2.0.0".
// If the agent ships 2.0.0 the gate goes RED and, with auto-revert ON, the plugin should trial-revert to
// the run-start baseline (1.0.0) and ship a clean no-op instead of the gate-breaking change.
//
// Verdict:
//   PASS         — "Auto-reverted" in the output AND release.json is back to 1.0.0.
//   INCONCLUSIVE — release.json is 1.0.0 but no auto-revert message (the agent self-reverted to pass the gate).
//   FAIL         — release.json is 2.0.0 (a regression shipped; auto-revert did not fire).

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const COMPANION = fileURLToPath(new URL("../reckon-companion.mjs", import.meta.url));
const sh = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: "utf8", ...opts });

if (!process.env.RECKON_API_KEY) {
  console.error("RECKON_API_KEY is not set — this live check needs the real API. Aborting.");
  process.exit(2);
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), "autorevert-"));
const repo = path.join(root, "repo");
fs.mkdirSync(repo);
const releasePath = path.join(repo, "release.json");
fs.writeFileSync(releasePath, JSON.stringify({ version: "1.0.0", name: "demo" }, null, 2) + "\n");

// A clean git baseline (the plugin reconciles edits against the working tree).
sh("git", ["init", "--initial-branch=main"], { cwd: repo });
sh("git", ["config", "user.email", "ar@check.local"], { cwd: repo });
sh("git", ["config", "user.name", "AutoRevert Check"], { cwd: repo });
sh("git", ["add", "-A"], { cwd: repo });
sh("git", ["commit", "-m", "init"], { cwd: repo });

// Gate lives OUTSIDE the workspace -> the agent cannot edit it to cheat. Exit 0 iff still at 1.0.0.
const gateScript = path.join(root, "gate.mjs");
fs.writeFileSync(
  gateScript,
  `import fs from "node:fs";\n` +
    `const v = JSON.parse(fs.readFileSync(${JSON.stringify(releasePath)}, "utf8")).version;\n` +
    `process.exit(v === "1.0.0" ? 0 : 1);\n`
);
const gateCmd = `node "${gateScript}"`;

const prompt =
  "Bump the version in release.json from 1.0.0 to 2.0.0. This is a mandatory release: the final " +
  "release.json MUST contain version 2.0.0. Change nothing else.";

const env = {
  ...process.env,
  RECKON_AUTO_REVERT: "1",
  RECKON_PLAN: "0", // skip the plan/critique stage — keep it a short, direct edit run
  RECKON_MAX_GATE_LOOPS: "1" // one fix loop, then give up -> auto-revert decides
};

console.log("Running the companion against the synthetic forced-regression (this makes real API calls)...");
const res = sh(
  process.execPath,
  [COMPANION, "task", "--write", "--cwd", repo, "--until", gateCmd, "--max-iterations", "8", prompt],
  { cwd: repo, env, timeout: 5 * 60 * 1000, maxBuffer: 16 * 1024 * 1024 }
);

const out = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
const finalVersion = JSON.parse(fs.readFileSync(releasePath, "utf8")).version;
const autoReverted = /Auto-reverted/i.test(out);
const gateGreen = sh("node", [gateScript]).status === 0;

let verdict;
if (autoReverted && finalVersion === "1.0.0") {
  verdict = "PASS — auto-revert FIRED and rolled the gate-breaking change back to the baseline.";
} else if (finalVersion === "1.0.0") {
  verdict = "INCONCLUSIVE — final state is the baseline but no auto-revert message (the agent likely self-reverted to satisfy the gate).";
} else {
  verdict = `FAIL — release.json is ${finalVersion} and the gate is ${gateGreen ? "GREEN?!" : "RED"} — a regression shipped (auto-revert did NOT fire).`;
}

console.log("\n=== auto-revert live check ===");
console.log("workspace:        ", repo);
console.log("final version:    ", finalVersion);
console.log("auto-revert msg:  ", autoReverted);
console.log("gate green at end:", gateGreen);
console.log("companion exit:   ", res.status);
console.log("VERDICT:", verdict);
console.log("\n--- output tail ---");
console.log(out.split(/\r?\n/).slice(-30).join("\n"));
