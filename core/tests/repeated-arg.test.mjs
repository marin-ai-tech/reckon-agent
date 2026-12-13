// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (reviewer, ECM Java→Go port): "mTLS broken. `LoadX509KeyPair(path, path)` — the same file passed as
// both cert and key."
//
// Of the four defects that review found, this is the one needing no oracle at all: it is visible from the target
// tree alone, in one line, and no comparison with the source is required. It shipped under a green `go build`
// and a green `go test`, because a TLS identity built from one file is a runtime failure, not a compile one.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { repeatedArgCalls, detectAddedRepeatedArgs, repeatedArgNote } from "../scripts/lib/repeated-arg-scan.mjs";
import { buildTaskFooter } from "../scripts/lib/render.mjs";

test("the field case, verbatim", () => {
  const rows = repeatedArgCalls('cert, err := tls.LoadX509KeyPair(certPath, certPath)');
  assert.deepEqual(rows.map((r) => [r.call, r.arg]), [["tls.LoadX509KeyPair", "certPath"]], "the callee is the whole dotted path");
  assert.equal(rows[0].line, 1);
});

test("what it deliberately does NOT see — every bound bought with a real defect it will miss", () => {
  // Literals: `max(0, 0)` is not evidence of anything.
  assert.deepEqual(repeatedArgCalls('resize(0, 0); f("a", "a"); g(nil, nil)'), []);
  // Short names: a square is `Point(n, n)`, and refusing it would be arguing about geometry.
  assert.deepEqual(repeatedArgCalls("Point(n, n); rect(w, w)"), []);
  // Neutral values, whatever their length.
  assert.deepEqual(repeatedArgCalls("wrap(undefined, undefined); pair(self, self)"), []);
  // A single argument cannot repeat, and a nested call is not flat enough to split honestly.
  assert.deepEqual(repeatedArgCalls("only(certPath)"), []);
  assert.deepEqual(repeatedArgCalls("outer(inner(certPath), certPath)"), [], "nested parens are out of scope, and said so");
});

// v3.143.0 — the harness measured the shape over 5.4M lines and found the dominant legitimate producer: a lookup
// whose default is its own key. Excluded by receiver, which removes most of the base rate and none of the field case.
test("a lookup with the key as its own default is an idiom, not a copy-paste", () => {
  for (const src of [
    "_ATTR2FIELD.get(name, name)",
    "table.get(distro_id, distro_id)",
    "LEGACY_WINDOWS_SUBSTITUTIONS.get(box, box)",
    "aliases.getOrDefault(name, name)",
    "map.GetValueOrDefault(key, key)"
  ]) {
    assert.deepEqual(repeatedArgCalls(src), [], src);
  }
  // Three arguments is not that idiom, and neither is a getter that is not a lookup.
  assert.equal(repeatedArgCalls("cache.get(name, name, name)").length, 1);
  assert.equal(repeatedArgCalls("tls.LoadX509KeyPair(certPath, certPath)").length, 1, "the field case is untouched");
  assert.equal(repeatedArgCalls("getter(name, name)").length, 1, "a name that merely starts with get is not a lookup");
});

test("it fires on the general shape, not just on TLS", () => {
  const rows = repeatedArgCalls("strings.Replace(body, marker, marker, -1)");
  assert.deepEqual(rows.map((r) => r.arg), ["marker"]);
  const three = repeatedArgCalls("copyRange(buffer, offset, offset, offset)");
  assert.equal(three.length, 1, "one row per (call, argument) pair, however many times it repeats");
});

test("only what this run ADDED — a pre-existing repeat is the repository's business", () => {
  const before = "a := f(certPath, certPath)\n";
  const after = "a := f(certPath, certPath)\nb := g(keyPath, keyPath)\n";
  assert.deepEqual(detectAddedRepeatedArgs(before, after).map((r) => r.call), ["g"]);
  assert.deepEqual(detectAddedRepeatedArgs(before, before), [], "unchanged is not new");
  // Moving a line is not a finding: the key is the call and the argument, never the position.
  assert.deepEqual(detectAddedRepeatedArgs("x\na := f(p1, p1)", "a := f(p1, p1)\nx"), []);
  assert.deepEqual(detectAddedRepeatedArgs("", "h(alpha, alpha)").length, 1, "a brand-new file has no HEAD version and is still scanned");
});

test("the note names the case it came from, and stays honest about false positives", () => {
  const note = repeatedArgNote([{ call: "tls.LoadX509KeyPair", arg: "certPath", line: 42, file: "ecm/transport.go" }]);
  assert.match(note, /ecm\/transport\.go:42/);
  assert.match(note, /LoadX509KeyPair\(path, path\)/, "the field case is the argument for reading the line");
  assert.match(note, /mTLS broken under a green\s+build/);
  assert.match(note, /Legitimate when the two really are the same value/, "an advisory that pretends to be certain gets muted");
  assert.equal(repeatedArgNote([]), null, "nothing to say, nothing said");
  assert.equal(repeatedArgNote(null), null);
  const many = repeatedArgNote(Array.from({ length: 7 }, (_, i) => ({ call: `f${i}`, arg: "someArg", line: i, file: "x.go" })));
  assert.match(many, /\(\+4 more\)/, "a footer is not a report");
});

test("the footer carries it, and is silent without it", () => {
  const out = buildTaskFooter({ repeatedArgs: [{ call: "tls.LoadX509KeyPair", arg: "certPath", line: 42, file: "ecm/transport.go" }] }).join("\n");
  assert.match(out, /Same argument passed twice/);
  assert.doesNotMatch(buildTaskFooter({}).join("\n"), /Same argument passed twice/);
});

test("THE WIRING: it runs over files with no HEAD version, which is every file of a port", () => {
  // `scanChangedFiles` skips a file with no committed version, so the uniform registry would never have seen
  // the field defect — it lived in a brand-new `transport.go`. The bespoke loop reads `?? ""` instead.
  const src = fs.readFileSync(new URL("../scripts/reckon-companion.mjs", import.meta.url), "utf8");
  assert.match(src, /detectAddedRepeatedArgs\(before, after\)/);
  assert.match(src, /const before = getFileAtHead\(workspaceRoot, rel\) \?\? "";/, "…in the loop that tolerates a new file");
  assert.ok(src.includes("    repeatedArgs,\n"), "and the rows reach the report");
});
