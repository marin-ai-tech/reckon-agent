// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { _internals } from "../scripts/lib/agent.mjs";
import { redactSecrets, redactSecretsCounted, collectEnvSecretValues } from "../scripts/lib/redact.mjs";
import { withTempWorkspace } from "./helpers.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

// FEEDBACK (audit P2 — secret in command output): a command can print a secret (cat .env, credential file, tool
// echoing a token) that then re-enters the model context. redactSecrets scrubs high-precision secret shapes.
test("redactSecrets: scrubs the literal value of a secret-named env var (the crown jewel)", () => {
  const env = { RECKON_API_KEY: "sk-abcdEFGH1234567890zzzz", PATH: "/usr/bin" };
  const out = redactSecrets("error: auth failed with sk-abcdEFGH1234567890zzzz here", env);
  assert.ok(!out.includes("sk-abcdEFGH1234567890zzzz"), "the real key value is gone");
  assert.ok(out.includes("***REDACTED***"));
});

test("redactSecrets: scrubs known token shapes without needing them in env", () => {
  const env = { PATH: "/usr/bin" };
  const cases = [
    "openai sk-proj-ABCDEFGHIJKLMNOP1234567890",
    "token=ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
    "aws AKIAIOSFODNN7EXAMPLE done",
    "Authorization: Bearer aVeryLongOpaqueToken12345",
  ];
  for (const c of cases) {
    const out = redactSecrets(c, env);
    assert.ok(out.includes("***REDACTED***"), `should redact in: ${c}`);
  }
  // JWT
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N";
  assert.ok(redactSecrets(`header ${jwt}`, env).includes("***REDACTED***"), "JWT redacted");
});

test("redactSecrets: assignment form keeps the NAME, redacts a value that LOOKS like a secret", () => {
  const out = redactSecrets("MY_API_KEY=supersecretvalue123\nDB_PASSWORD: 'hunter2hunter2x99'", { PATH: "/x" });
  assert.ok(out.includes("MY_API_KEY="), "name preserved so the model still sees WHAT leaked");
  assert.ok(!out.includes("supersecretvalue123"), "value gone");
  assert.ok(!out.includes("hunter2hunter2x99"), "quoted value gone");
  // QA v3.97 §2 — the stated bias: a value must be ≥16 chars with a mixed alphabet to count as a secret.
  // A short or all-letter password in an assignment now passes UNREDACTED; that trade is deliberate, because
  // the old rule corrupted ordinary source (193 hits across parse5) and cost the benchmark a wrong headline.
  const short = "DB_PASSWORD: 'hunter2hunter2'";
  assert.equal(redactSecrets(short, { PATH: "/x" }), short, "a 14-char value no longer trips the assignment rule");
});

// FEEDBACK (QA v3.97 §2, verbatim shapes from the A3 tree): the assignment rule fired on IDENTIFIERS —
// `token` is the central noun of every parser/lexer/auth library, the separator matched a TS type-annotation
// colon, and the "value" swallowed the type name plus the following comma. 193 corruptions across parse5;
// the model was told `hasNonWhitespacePendingCharacterToken = ***REDACTED***` where the author wrote `false`.
test("A3 verbatim: identifiers are not credentials — type annotations, booleans and calls survive intact", () => {
  const env = { PATH: "/x" };
  const lines = [
    "hasNonWhitespacePendingCharacterToken = false;",
    "_err(token: Token, code: ERR, beforeToken?: boolean): void {",
    "_appendElement(token: TagToken, namespaceURI: NS): void {",
    "const currentToken = getNextToken();",
    "if (this.currentToken.type === TokenType.START_TAG) {",
    "secret: SomeVeryLongTypeNameHere,",
    // v3.195.0: mixed characters beyond a value delimiter belong to the call/type, not to a credential.
    'const token=thread.forkLineage??randomBytes(16).toString("hex");',
    "const token = someVeryLongFunctionName(123);",
    "secret: SomeVeryLongTypeNameHere, version123;"
  ];
  for (const line of lines) assert.equal(redactSecrets(line, env), line, line);
  // …while a secret-shaped value in the exact same positions still goes:
  assert.ok(!redactSecrets("token = 9f8a7b6c5d4e3f2a1b0c", env).includes("9f8a7b6c"), "a 20-char mixed value is still redacted");
  assert.ok(redactSecrets('API_KEY: "sk-live-a1b2c3d4e5f6g7h8"', env).includes("***REDACTED***"));
  assert.ok(redactSecrets("token = abcd1234efgh5678, ordinaryFunction(16)", env).includes("***REDACTED***"));
});

test("the separator stays on one line — `…TOKEN)` at line end cannot fuse with the next line's `=`", () => {
  const text = "…API_?KEY|APIKEY|TOKEN)\n  = defaults16chars1x;";
  assert.equal(redactSecrets(text, { PATH: "/x" }), text, "the phantom cross-line assignment is gone");
});

test("redactSecretsCounted: says when it fires — the count callers surface as a notice", () => {
  const { text, count } = redactSecretsCounted("API_KEY=abcd1234efgh5678ij\ntoken: Token,", { PATH: "/x" });
  assert.equal(count, 1);
  assert.ok(text.includes("token: Token,"), "the identifier half is untouched");
  assert.equal(redactSecretsCounted("plain source", {}).count, 0);
  assert.equal(redactSecretsCounted(null, {}).count, 0);
});

test("TRIPWIRE: the engine never redacts its own source tree", () => {
  // The A3 measurement included a number the report did not: the engine reading ITSELF took 65 redactions
  // across 26 files (scripts + tests). After the fix the shipped tree must be self-clean — a new pattern
  // that fires on the engine's own modules fails here, not in an operator's field run.
  let total = 0;
  const offenders = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".mjs")) {
        const n = redactSecretsCounted(fs.readFileSync(p, "utf8"), {}).count;
        if (n > 0) {
          total += n;
          offenders.push(`${e.name}: ${n}`);
        }
      }
    }
  };
  walk(path.join(ROOT, "core", "scripts"));
  assert.equal(total, 0, `engine modules self-redact: ${offenders.join(", ")}`);
});

test("read_file carries the redaction notice on all exits that inspected credentials", () =>
  withTempWorkspace((workspaceRoot) => {
    const key = "sk-abcdefghijklmnopqrstuvwxyz0123456789";
    const body = `const api_key = "${key}";\n`;
    fs.writeFileSync(path.join(workspaceRoot, "small.js"), body);
    fs.writeFileSync(path.join(workspaceRoot, "large.js"), body + "// filler\n".repeat(1500));

    const read = (args) => _internals.executeReadFile(args, { workspaceRoot });
    const whole = read({ path: "small.js" });
    const range = read({ path: "small.js", start_line: 1, end_line: 1 });
    const invalid = read({ path: "small.js", start_line: 5 });
    const outline = read({ path: "large.js" });
    assert.match(whole.content, /REDACTED/);
    assert.match(range.content, /REDACTED/);
    assert.match(invalid.error, /range is outside/);
    assert.equal(outline.outline_only, true);
    for (const result of [whole, range, invalid, outline]) {
      assert.match(result.redacted, /1 CREDENTIAL-shaped value/);
      assert.match(result.redacted, /do not re-read hoping for different content/);
      assert.ok(!JSON.stringify(result).includes(key));
    }
  }));

test("redactSecrets: leaves ordinary output untouched (precision over recall)", () => {
  const text = "Compiled 42 files. PASS tests/foo.test.js (1.2s). Coverage: 88%. export PATH=/usr/local/bin";
  assert.equal(redactSecrets(text, { PATH: "/usr/bin" }), text, "no false positives on normal build output");
});

test("redactSecrets: non-string / empty input is passed through", () => {
  assert.equal(redactSecrets("", {}), "");
  assert.equal(redactSecrets(null, {}), null);
  assert.equal(redactSecrets(undefined, {}), undefined);
});

test("collectEnvSecretValues: only secret-named, sufficiently-long values, longest first", () => {
  const vals = collectEnvSecretValues({
    RECKON_API_KEY: "sk-longenoughvalue1234",
    SHORT_TOKEN: "abc",              // too short -> skipped
    HOME: "/home/u",                 // not secret-named -> skipped
    DB_PASSWORD: "mediumpassword12",
  });
  assert.ok(vals.includes("sk-longenoughvalue1234"));
  assert.ok(vals.includes("mediumpassword12"));
  assert.ok(!vals.includes("abc"));
  assert.ok(!vals.includes("/home/u"));
  assert.equal(vals[0].length >= vals[vals.length - 1].length, true, "sorted longest-first");
});

// FEEDBACK (QA v3.100 §2 residual): BEARER_RE redacted any 12+-letter English word after "Bearer" — B1's one
// documented sentence about the /bearer endpoint reached the model as "bearer ***REDACTED***". Same
// shape-check as the assignment rule: a token carries a mixed alphabet, an English word does not.
test("bearer prose survives; bearer tokens still go — the tester's 10/10 table", () => {
  const env = { PATH: "/x" };
  const keep = [
    "Prompts the user for authorization using bearer authentication.",
    "Bearer configuration notes",
    "the Bearer implementation detail",
    "Bearer documentation"
  ];
  for (const t of keep) assert.equal(redactSecrets(t, env), t, t);
  const cut = [
    "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.abc123def456",
    "Bearer ghp_AbCdEfGhIjKlMnOpQrStUvWxYz012345",
    "Bearer AbCdEf1234567890"
  ];
  for (const t of cut) assert.ok(redactSecrets(t, env).includes("***REDACTED***"), t);
});
