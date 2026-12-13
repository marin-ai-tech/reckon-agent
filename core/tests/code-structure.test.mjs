// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM jcode, v3.39.0 — two halves of "the model should not have to re-read to know what it is looking at":
// its "agent grep" returns file STRUCTURE with the matches, and its swarm layer tells an agent when a file it read
// has been rewritten under it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { definitionIndex, enclosingDefinition, describeEnclosing } from "../scripts/lib/code-structure.mjs";
import { stampRead, restampAfterWrite, detectStaleReads, staleReadsMessage } from "../scripts/lib/file-freshness.mjs";
import { _internals } from "../scripts/lib/agent.mjs";

const PY = [
  "import os",                      // 1
  "",                               // 2
  "CACHE_VERSION = 2",              // 3
  "",                               // 4
  "class SearchIndex:",             // 5
  "    def __init__(self, root):",  // 6
  "        self.root = root",       // 7
  "",                               // 8
  "    def build(self):",           // 9
  "        for f in self.root:",    // 10
  "            index(f)",           // 11
  "        return self",            // 12
  "",                               // 13
  "def helper(a):",                 // 14
  "    return a"                    // 15
];

test("definitionIndex: python defs/classes with their indent", () => {
  assert.deepEqual(
    definitionIndex(PY).map((d) => `${d.kind}:${d.name}@${d.line}/${d.indent}`),
    ["class:SearchIndex@5/0", "def:__init__@6/4", "def:build@9/4", "def:helper@14/0"]
  );
});

test("enclosingDefinition: containment by indentation, span to the next definition at that level", () => {
  const at = (line) => describeEnclosing(enclosingDefinition(definitionIndex(PY), line, PY));
  assert.equal(at(11), "def build (9-13)", "a nested body line belongs to the method, not the class");
  assert.equal(at(7), "def __init__ (6-8)");
  assert.equal(at(15), "def helper (14-15)");
  assert.equal(at(5), "class SearchIndex (5-13)", "the definition line itself resolves to that definition");
  assert.equal(at(1), null, "module-level code is not inside anything — say nothing rather than guess");
  assert.equal(at(3), null);
});

test("enclosingDefinition: a one-line arrow encloses NOTHING below it", () => {
  // Without this, every later line of a function reports the little helper defined above it instead of the
  // function it is actually in — worse than saying nothing.
  const js = [
    "export function build(opts) {",            // 1
    "  const add = (a, b) => a + b;",           // 2
    "  const total = add(1, 2);",               // 3
    "  return total;",                          // 4
    "}",                                        // 5
    "",                                         // 6
    "export function other() {",                // 7
    "  return 1;",                              // 8
    "}"                                         // 9
  ];
  const defs = definitionIndex(js);
  assert.deepEqual(defs.map((d) => d.name), ["build", "other"], "the one-liner is not a container");
  assert.equal(describeEnclosing(enclosingDefinition(defs, 3, js)), "build (1-6)");
  assert.equal(describeEnclosing(enclosingDefinition(defs, 8, js)), "other (7-9)");
});

test("search_text: every hit carries its enclosing definition and span", () => {
  const { executeSearchText } = _internals;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-struct-"));
  try {
    fs.mkdirSync(path.join(root, "src"));
    fs.writeFileSync(path.join(root, "src", "index.py"), `${PY.join("\n")}\n`, "utf8");
    const res = executeSearchText({ query: "index(f)" }, { workspaceRoot: root, write: false, touchedFiles: new Set() });
    assert.equal(res.matches.length, 1);
    assert.equal(res.matches[0].in, "def build (9-13)", "a bare file:line hit forces a read; this is what removes it");

    // Module-level hits carry no `in` at all rather than an invented one.
    const top = executeSearchText({ query: "CACHE_VERSION" }, { workspaceRoot: root, write: false, touchedFiles: new Set() });
    assert.equal(top.matches[0].in, undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ── the file you read changed under you ───────────────────────────────────────────────────────────

function ws() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "reckon-fresh-"));
}

test("detectStaleReads: an OUTSIDE writer is reported once, and identical bytes never are", () => {
  const root = ws();
  try {
    const file = path.join(root, "a.py");
    fs.writeFileSync(file, "value = 1\n", "utf8");
    const stamps = new Map();
    stampRead(stamps, root, "a.py", "value = 1\n");
    assert.deepEqual(detectStaleReads(stamps, root), [], "nothing happened -> nothing to say");

    // Someone else rewrites it (the operator, another job, a formatter the gate ran).
    fs.writeFileSync(file, "value = 2\n", "utf8");
    fs.utimesSync(file, new Date(), new Date(Date.now() + 1000));
    assert.deepEqual(detectStaleReads(stamps, root), [{ path: "a.py", kind: "changed" }]);
    assert.deepEqual(detectStaleReads(stamps, root), [], "reported ONCE per change, not every iteration");

    // A touch that leaves the bytes identical (a formatter rewriting a file that was already formatted) is the
    // classic mtime false positive — the hash gate is what keeps it out of the model's context.
    fs.writeFileSync(file, "value = 2\n", "utf8");
    fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
    assert.deepEqual(detectStaleReads(stamps, root), []);

    // Deletion is its own kind: an edit anchored to it cannot be retried by re-reading.
    fs.rmSync(file);
    assert.deepEqual(detectStaleReads(stamps, root), [{ path: "a.py", kind: "deleted" }]);
    assert.equal(stamps.has("a.py"), false, "a deleted file stops being tracked, not reported forever");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("restampAfterWrite: the run never reports ITSELF as the outside writer", () => {
  const root = ws();
  try {
    const file = path.join(root, "a.py");
    fs.writeFileSync(file, "value = 1\n", "utf8");
    const stamps = new Map();
    stampRead(stamps, root, "a.py", "value = 1\n");
    // The agent's own edit tool writes the file and records the edit.
    fs.writeFileSync(file, "value = 42\n", "utf8");
    restampAfterWrite(stamps, root, "a.py");
    assert.deepEqual(detectStaleReads(stamps, root), [], "our own edit is not an external change");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("staleReadsMessage: says what to do about it, and separates changed from deleted", () => {
  assert.equal(staleReadsMessage([]), null);
  const msg = staleReadsMessage([
    { path: "src/a.py", kind: "changed" },
    { path: "src/b.py", kind: "deleted" }
  ]);
  assert.equal(msg.role, "user");
  assert.match(msg.content, /CHANGED ON DISK.*`src\/a\.py`/s);
  assert.match(msg.content, /DELETED.*`src\/b\.py`/s);
  assert.match(msg.content, /re-read/i);
  // The reasoning half is the point: a stale copy poisons a report or a summary, not just an edit anchor.
  assert.match(msg.content, /re-check any conclusion/i);
  assert.match(msg.content, /formatter/, "naming the likeliest writer saves the operator a hunt");
});

test("stampRead: the tracked set stays bounded", () => {
  const root = ws();
  try {
    const stamps = new Map();
    for (let i = 0; i < 80; i += 1) {
      fs.writeFileSync(path.join(root, `f${i}.py`), `x = ${i}\n`, "utf8");
      stampRead(stamps, root, `f${i}.py`, `x = ${i}\n`);
    }
    assert.ok(stamps.size <= 64, `bounded working set, got ${stamps.size}`);
    assert.ok(stamps.has("f79.py"), "the most recent read survives");
    assert.ok(!stamps.has("f0.py"), "the oldest is dropped");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
