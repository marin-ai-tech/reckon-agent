// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { detectSecrets, detectAddedSecrets, containsSecret, maskSecrets } from "../scripts/lib/secret-scan.mjs";

// FEEDBACK (Cursor-port operator v2.57 P2): a real API key read from a config file was quoted verbatim in a report.
test("maskSecrets: redacts a credential's VALUE, keeps the surrounding config, leaves ordinary text alone", () => {
  const key = "sk-abcdefghijklmnopqrstuvwxyz0123456789"; // OpenAI/DashScope(Qwen)-shaped key
  const masked = maskSecrets(`api_key: "${key}"\nmodel: qwen-max`);
  assert.ok(!masked.includes(key), "the raw key value is gone");
  assert.match(masked, /api_key:/, "the surrounding config line survives — the model can still note a key exists");
  assert.match(masked, /\[REDACTED OpenAI API key\]/);
  assert.match(masked, /model: qwen-max/, "non-secret content untouched");
  // high-precision: ordinary code / short placeholders are not touched
  assert.equal(maskSecrets("const timeout = 3000; // sk-not-a-real-key"), "const timeout = 3000; // sk-not-a-real-key");
  assert.equal(maskSecrets(""), "");
});


test("detectSecrets: flags distinctive credential shapes", () => {
  assert.deepEqual(detectSecrets("const k = 'AKIA1234567890ABCDEF';").map((r) => r.kind), ["AWS access key id"]);
  assert.ok(detectSecrets("sk-ant-api03-" + "a".repeat(40)).some((r) => r.kind === "Anthropic API key"));
  assert.ok(detectSecrets("key=AIza" + "B".repeat(35)).some((r) => r.kind === "Google API key"));
  assert.ok(detectSecrets("ghp_" + "c".repeat(36)).some((r) => r.kind === "GitHub token"));
  assert.ok(detectSecrets("token: xoxb-1234567890-abcdEFGH").some((r) => r.kind === "Slack token"));
  assert.ok(detectSecrets("sk_live_" + "d".repeat(24)).some((r) => r.kind === "Stripe secret key"));
  assert.ok(detectSecrets("-----BEGIN OPENSSH PRIVATE KEY-----").some((r) => r.kind === "private key block"));
  assert.ok(containsSecret("glpat-" + "e".repeat(20)));
});

test("detectSecrets: ordinary code / short placeholders are NOT flagged", () => {
  assert.deepEqual(detectSecrets("const apiKey = process.env.RECKON_API_KEY;"), []);
  assert.deepEqual(detectSecrets("RECKON_API_KEY=sk-test"), [], "short placeholder is not a real key");
  assert.deepEqual(detectSecrets("function skew(a, b) { return a - b; }"), []);
  assert.deepEqual(detectSecrets("// set your key with sk-ant-<your-key>"), [], "angle-bracket placeholder too short");
  assert.deepEqual(detectSecrets("const AKIA = 'not a key';"), [], "AKIA without the 16-char body");
  assert.equal(containsSecret("no secrets here, just code"), false);
});

test("detectAddedSecrets: only NET-added secrets count", () => {
  const withKey = "x = 'AKIA1234567890ABCDEF'\n";
  assert.deepEqual(detectAddedSecrets(withKey, withKey), [], "pre-existing secret not re-flagged");
  assert.deepEqual(detectAddedSecrets("", withKey).map((r) => r.kind), ["AWS access key id"]);
  assert.deepEqual(detectAddedSecrets(null, withKey).map((r) => r.kind), ["AWS access key id"], "new file counts all");
  assert.deepEqual(detectAddedSecrets(withKey, "x = 'redacted'\n"), [], "removing a secret is not flagged");
});
