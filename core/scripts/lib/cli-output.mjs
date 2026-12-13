// SPDX-License-Identifier: AGPL-3.0-or-later
// Tiny CLI output helpers, shared by the companion and the job-orchestration module. A leaf (no local imports).

// Write a command result: pretty JSON when --json, else the pre-rendered human string straight to stdout.
export function outputResult(value, asJson) {
  if (asJson) {
    console.log(JSON.stringify(value, null, 2));
  } else {
    process.stdout.write(value);
  }
}

// Pick the JSON payload or the rendered string by the --json flag, then output it.
export function outputCommandResult(payload, rendered, asJson) {
  outputResult(asJson ? payload : rendered, asJson);
}
