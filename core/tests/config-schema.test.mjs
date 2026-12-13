// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { validateValue, validateEnvAgainst, isFlagEnabled, renderCatalog } from "../scripts/lib/config-schema.mjs";

// FEEDBACK (audit B — config sprawl): a declarative schema drives validation of the 72 flags. These pin the pure
// validator/renderer against a small fixture schema (independent of the full catalog).
const FIXTURE = [
  { name: "RECKON_FLAG_BOOL", type: "bool", default: false, group: "core", purpose: "a boolean" },
  { name: "RECKON_FLAG_INT", type: "int", default: 3, min: 1, max: 8, group: "orchestration", purpose: "an int 1..8" },
  { name: "RECKON_FLAG_ENUM", type: "enum", values: ["off", "spec", "check", "on"], default: "off", group: "metamorphic", purpose: "an enum" },
  { name: "RECKON_FLAG_DEP", type: "bool", default: false, group: "core", purpose: "needs BOOL", depends: ["RECKON_FLAG_BOOL"] },
];

test("validateValue: bool accepts 1/0/true/off, rejects garbage", () => {
  const spec = FIXTURE[0];
  for (const ok of ["1", "0", "true", "FALSE", "on", "off"]) assert.equal(validateValue(spec, ok), null, `${ok} should pass`);
  const bad = validateValue(spec, "maybe");
  assert.equal(bad?.level, "error");
});

test("validateValue: int rejects non-int, warns (not errors) on out-of-range (it clamps)", () => {
  const spec = FIXTURE[1];
  assert.equal(validateValue(spec, "5"), null);
  assert.equal(validateValue(spec, "abc")?.level, "error");
  assert.equal(validateValue(spec, "1.5")?.level, "error");
  assert.equal(validateValue(spec, "99")?.level, "warn", "over-max is a clamp warning, not an error");
  assert.equal(validateValue(spec, "0")?.level, "warn", "under-min is a clamp warning");
});

test("validateValue: enum enforces the allowed set (case-insensitive)", () => {
  const spec = FIXTURE[2];
  assert.equal(validateValue(spec, "spec"), null);
  assert.equal(validateValue(spec, "CHECK"), null);
  assert.equal(validateValue(spec, "banana")?.level, "error");
});

test("isFlagEnabled: unset/empty/false-ish is off; any other value is on", () => {
  assert.equal(isFlagEnabled({}, "X"), false);
  assert.equal(isFlagEnabled({ X: "" }, "X"), false);
  assert.equal(isFlagEnabled({ X: "off" }, "X"), false);
  assert.equal(isFlagEnabled({ X: "0" }, "X"), false);
  assert.equal(isFlagEnabled({ X: "1" }, "X"), true);
  assert.equal(isFlagEnabled({ X: "npm test" }, "X"), true, "a gate command string counts as set");
});

test("validateEnvAgainst: flags unknown RECKON_ vars, bad types, and unmet dependencies", () => {
  const problems = validateEnvAgainst(FIXTURE, {
    RECKON_FLAG_INT: "notanint",   // type error
    RECKON_FLAG_DEP: "1",          // dep unmet (FLAG_BOOL not set)
    RECKON_TYPOED_FLAG: "1",       // unknown
    HOME: "/home/u",                 // non-RECKON, ignored
  });
  const byName = (n) => problems.filter((p) => p.name === n);
  assert.equal(byName("RECKON_FLAG_INT")[0]?.level, "error");
  assert.ok(byName("RECKON_FLAG_DEP").some((p) => /no effect unless/.test(p.msg)), "unmet dep warned");
  assert.ok(byName("RECKON_TYPOED_FLAG").some((p) => /unknown/.test(p.msg)), "typo flagged");
  assert.equal(byName("HOME").length, 0, "non-RECKON vars ignored");
});

test("validateEnvAgainst: a satisfied dependency produces no warning", () => {
  const problems = validateEnvAgainst(FIXTURE, { RECKON_FLAG_BOOL: "1", RECKON_FLAG_DEP: "1" });
  assert.equal(problems.filter((p) => /no effect/.test(p.msg)).length, 0);
});

test("renderCatalog: groups flags and shows type/default/range, hides hidden unless opts.all", () => {
  const schema = [...FIXTURE, { name: "RECKON_SECRET_DEBUG", type: "bool", default: false, group: "debug", purpose: "internal", hidden: true }];
  const out = renderCatalog(schema);
  assert.ok(out.includes("RECKON_FLAG_INT"));
  assert.ok(out.includes("range 1..8"));
  assert.ok(!out.includes("RECKON_SECRET_DEBUG"), "hidden excluded by default");
  assert.ok(renderCatalog(schema, { all: true }).includes("RECKON_SECRET_DEBUG"), "opts.all includes hidden");
});
