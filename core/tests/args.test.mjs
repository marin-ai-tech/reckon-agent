// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { normalizeArgs, parseArgs, splitRawArgumentString } from "../scripts/lib/args.mjs";

test("parseArgs: positional only", () => {
  const { options, positionals } = parseArgs(["foo", "bar baz"]);
  assert.deepEqual(options, {});
  assert.deepEqual(positionals, ["foo", "bar baz"]);
});

test("parseArgs: --boolean flag becomes true", () => {
  const { options } = parseArgs(["--wait"], { booleanOptions: ["wait"] });
  assert.equal(options.wait, true);
});

test("parseArgs: --boolean=false sets false", () => {
  const { options } = parseArgs(["--wait=false"], { booleanOptions: ["wait"] });
  assert.equal(options.wait, false);
});

test("parseArgs: --value with following token", () => {
  const { options } = parseArgs(["--base", "main"], { valueOptions: ["base"] });
  assert.equal(options.base, "main");
});

test("parseArgs: --value=inline", () => {
  const { options } = parseArgs(["--base=develop"], { valueOptions: ["base"] });
  assert.equal(options.base, "develop");
});

test("parseArgs: short flag with alias", () => {
  const { options } = parseArgs(["-m", "deepseek-chat"], {
    valueOptions: ["model"],
    aliasMap: { m: "model" }
  });
  assert.equal(options.model, "deepseek-chat");
});

test("parseArgs: missing value throws", () => {
  assert.throws(
    () => parseArgs(["--base"], { valueOptions: ["base"] }),
    /Missing value for --base/
  );
});

test("parseArgs: passthrough after --", () => {
  const { positionals } = parseArgs(["foo", "--", "--wait", "extra"], {
    booleanOptions: ["wait"]
  });
  assert.deepEqual(positionals, ["foo", "--wait", "extra"]);
});

test("parseArgs: unknown long option goes to positionals", () => {
  const { options, positionals } = parseArgs(["--unknown", "value"]);
  assert.deepEqual(options, {});
  assert.deepEqual(positionals, ["--unknown", "value"]);
});

test("splitRawArgumentString: basic whitespace", () => {
  assert.deepEqual(splitRawArgumentString("foo bar baz"), ["foo", "bar", "baz"]);
});

test("splitRawArgumentString: single quotes", () => {
  assert.deepEqual(splitRawArgumentString("foo 'one two' bar"), ["foo", "one two", "bar"]);
});

test("splitRawArgumentString: double quotes", () => {
  assert.deepEqual(splitRawArgumentString('foo "one two" bar'), ["foo", "one two", "bar"]);
});

test("splitRawArgumentString: backslash escape", () => {
  assert.deepEqual(splitRawArgumentString("foo\\ bar baz"), ["foo bar", "baz"]);
});

test("splitRawArgumentString: empty input", () => {
  assert.deepEqual(splitRawArgumentString(""), []);
});

test("normalizeArgs: single pre-joined string is fully split", () => {
  assert.deepEqual(
    normalizeArgs(["--max-iterations 2 fix the bug"]),
    ["--max-iterations", "2", "fix", "the", "bug"]
  );
});

test("normalizeArgs: empty single arg -> []", () => {
  assert.deepEqual(normalizeArgs([""]), []);
  assert.deepEqual(normalizeArgs(["   "]), []);
});

test("normalizeArgs: multi-arg with a flag bundled in a quoted prompt is split", () => {
  // The reported bug: ["--json", "do it --max-iterations 5"] dropped the flag.
  assert.deepEqual(
    normalizeArgs(["--json", "do it --max-iterations 5"]),
    ["--json", "do", "it", "--max-iterations", "5"]
  );
  const { options } = parseArgs(normalizeArgs(["--json", "do it --max-iterations 5"]), {
    valueOptions: ["max-iterations"],
    booleanOptions: ["json"]
  });
  assert.equal(options["max-iterations"], "5");
  assert.equal(options.json, true);
});

test("normalizeArgs: a value-option's value with embedded --flags is NOT split (FEEDBACK CW3)", () => {
  const config = { valueOptions: ["until", "model"], booleanOptions: ["json", "write"] };
  // The reported bug: `--until "node --test x"` was truncated to `node` (a bare node exits 0 -> false PASS).
  for (const cmd of ["node --test x", "pytest --maxfail=1", "eslint . --max-warnings=0", "cargo test --quiet", "tsc --noEmit"]) {
    const { options, positionals } = parseArgs(normalizeArgs(["--write", "--until", cmd, "fix the bug"], config), config);
    assert.equal(options.until, cmd, `--until value must survive intact: ${cmd}`);
    assert.deepEqual(positionals, ["fix the bug"], "the value must not leak into positionals");
  }
  // Inline form `--until=<value with --flags>` as its own argv element is also preserved.
  const inline = parseArgs(normalizeArgs(["--write", "--until=go test ./... -run X"], config), config);
  assert.equal(inline.options.until, "go test ./... -run X");
});

test("parseArgs: a listOption accumulates repeated flags into an array (chain gate --until-all)", () => {
  const config = { listOptions: ["until-all"], booleanOptions: ["write"] };
  const { options, positionals } = parseArgs(
    normalizeArgs(["--write", "--until-all", "lint=npm run lint", "--until-all", "test=node --test x", "do it"], config),
    config
  );
  assert.deepEqual(options["until-all"], ["lint=npm run lint", "test=node --test x"]);
  assert.equal(options.write, true);
  assert.deepEqual(positionals, ["do it"]);
  // a single occurrence still yields a one-element array.
  const one = parseArgs(normalizeArgs(["--until-all", "test=node --test x"], config), config);
  assert.deepEqual(one.options["until-all"], ["test=node --test x"]);
});

test("normalizeArgs: value-awareness still splits a genuinely bundled flag in a prompt (regression intact)", () => {
  // The original heuristic must keep working: a flag bundled in the PROMPT (not a value-option value) splits.
  const config = { valueOptions: ["until", "max-iterations"], booleanOptions: ["json"] };
  const { options } = parseArgs(normalizeArgs(["--json", "do it --max-iterations 5"], config), config);
  assert.equal(options["max-iterations"], "5");
  assert.equal(options.json, true);
});

test("normalizeArgs: a path value with spaces is NOT split (no --flag inside)", () => {
  assert.deepEqual(
    normalizeArgs(["--cwd", "C:\\My Folder\\repo", "investigate the bug"]),
    ["--cwd", "C:\\My Folder\\repo", "investigate the bug"]
  );
  const { options, positionals } = parseArgs(
    normalizeArgs(["--cwd", "C:\\My Folder\\repo", "investigate the bug"]),
    { valueOptions: ["cwd"] }
  );
  assert.equal(options.cwd, "C:\\My Folder\\repo");
  assert.deepEqual(positionals, ["investigate the bug"]);
});

test("normalizeArgs: plain multi-word prompt without flags is left intact", () => {
  assert.deepEqual(normalizeArgs(["--write", "fix the bug"]), ["--write", "fix the bug"]);
});

test("normalizeArgs: separate flag args are untouched", () => {
  assert.deepEqual(
    normalizeArgs(["--max-iterations", "2", "do", "stuff"]),
    ["--max-iterations", "2", "do", "stuff"]
  );
});
