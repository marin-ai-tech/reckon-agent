// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Shared helpers for the live-API end-to-end tests.
 *
 * These spawn the real reckon-companion CLI against the real DeepSeek API. They are OPT-IN: `RECKON_E2E=1`
 * (`npm run test:e2e`) arms them, and a missing key then skips them with a distinct reason.
 *
 * ADOPTED FROM waku-agent (`evals/helpers.py` — its test factory pins feature flags off so a test "describes its
 * own world": "a test that reads the developer's machine is not deterministic"). Ours did the opposite and it was
 * a real defect: the arming condition was the PRESENCE OF A KEY, and `npm test` globs `core/tests/*.test.mjs`,
 * which matches the e2e files — so on any machine with `RECKON_API_KEY` configured (i.e. every real user of the
 * plugin, and the maintainer) the default gate silently became a live, billable, minutes-long run that can flake
 * on the model's output. It did flake, once, mid-campaign. CONTRIBUTING.md meanwhile promised these were
 * "excluded from the default gate" — the doc described the intent, the code did the opposite. Opting IN is now
 * the only way to arm them, so the default gate is hermetic by construction rather than by remembering a flag.
 */

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const COMPANION = fileURLToPath(
  new URL("../scripts/reckon-companion.mjs", import.meta.url)
);

export function e2eSkip(env = process.env) {
  const flag = String(env?.RECKON_E2E ?? "").trim().toLowerCase();
  if (!["1", "true", "on", "yes"].includes(flag)) {
    return { skip: true, reason: "live e2e is opt-in — set RECKON_E2E=1 (or run `npm run test:e2e`)" };
  }
  if (!env?.RECKON_API_KEY) {
    return { skip: true, reason: "RECKON_API_KEY not set" };
  }
  return { skip: false };
}

export function gitInit(cwd) {
  const init = spawnSync("git", ["init", "--initial-branch=main"], { cwd, encoding: "utf8" });
  if (init.status !== 0) {
    throw new Error(`git init failed: ${init.stderr || init.stdout}`);
  }
  spawnSync("git", ["config", "user.email", "e2e@test.local"], { cwd });
  spawnSync("git", ["config", "user.name", "DeepSeek E2E"], { cwd });
}

export function runCompanion(args, options = {}) {
  const result = spawnSync(process.execPath, [COMPANION, ...args], {
    cwd: options.cwd,
    env: options.env ?? process.env,
    encoding: "utf8",
    timeout: options.timeout ?? 4 * 60 * 1000,
    maxBuffer: 8 * 1024 * 1024
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error
  };
}

/** Best-effort: pull a JSON object out of mixed CLI stdout (handles ``` fences and trailing footers). */
export function extractJson(stdout) {
  const stripped = String(stdout ?? "")
    .trim()
    .replace(/^Thread:.*$/gm, "")
    .replace(/^Resume:.*$/gm, "")
    .trim();
  const fenced = stripped.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : stripped;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) {
    return null;
  }
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}
