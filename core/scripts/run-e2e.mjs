#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Runner for the LIVE end-to-end tests. Its only job is to arm them (`RECKON_E2E=1`) and spawn the test runner.
//
// Why a script instead of an env prefix in the npm script: `RECKON_E2E=1 node --test …` is POSIX-shell syntax that
// cmd.exe does not understand, and the project has NO runtime dependencies (so no cross-env). Seven lines here keep
// `npm run test:e2e` identical on Windows and POSIX — and keep the arming flag in ONE place, next to the tests it
// arms, rather than duplicated across three npm scripts.
//
// Usage: `node core/scripts/run-e2e.mjs [workflow]` — no argument runs both suites, `workflow` only the long one.

import { spawnSync } from "node:child_process";
import process from "node:process";

const ONLY_WORKFLOW = process.argv.slice(2).includes("workflow");
const FILES = ONLY_WORKFLOW
  ? ["core/tests/e2e-workflow.test.mjs"]
  : ["core/tests/e2e.test.mjs", "core/tests/e2e-workflow.test.mjs"];

if (!process.env.RECKON_API_KEY) {
  process.stderr.write(
    "RECKON_API_KEY is not set — the live e2e suite needs a real key (it calls the DeepSeek API and costs money).\n"
  );
  process.exit(1);
}

const result = spawnSync(process.execPath, ["--test", "--test-timeout=900000", ...FILES], {
  stdio: "inherit",
  env: { ...process.env, RECKON_E2E: "1" }
});

process.exit(result.status ?? 1);
