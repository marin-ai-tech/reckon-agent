// SPDX-License-Identifier: AGPL-3.0-or-later
// Delegated runs and the authority they inherit. The algebra is small; the value is that no spawn site can
// skip it, which the structural scan at the bottom is what actually enforces — a delegation added next year
// spreads a parent's options and fails here until it goes through childRunOptions.
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { narrowAuthority, escalationAttempts, childRunOptions, CAPABILITIES, RESTRICTIONS } from "../scripts/lib/child-authority.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPTS = path.join(REPO, "core", "scripts");

test("a capability is granted by both or by neither — a child of a read-only parent cannot write", () => {
  assert.equal(narrowAuthority({ write: false }, { write: true }).write, false, "the child does not get what the parent lacks");
  assert.equal(narrowAuthority({ write: true }, { write: true }).write, true);
  assert.equal(narrowAuthority({ write: true }, { write: false }).write, false, "a child may still ask for less");
  assert.equal(narrowAuthority({ write: true }, {}).write, true, "an override that says nothing inherits");
  assert.equal(narrowAuthority({}, { write: true }).write, false, "a capability nobody held is still denied");
});

// CC3 (QA harness, v3.123.0): explicit-false and absent are the same thing only while runAgent's defaults are
// false. Emitting a key nobody named would strip protection the day one of those defaults flips.
test("a key neither side named is left to runAgent's own default, not overwritten with false", () => {
  const out = narrowAuthority({}, {});
  for (const key of [...CAPABILITIES, ...RESTRICTIONS]) {
    assert.equal(key in out, false, `${key}: absent stays absent`);
  }
  assert.equal("write" in narrowAuthority({ write: false }, {}), true, "a parent that named it gets a decision");
  assert.equal("protectTests" in narrowAuthority({}, { protectTests: false }), true, "so does an override that named it");
  const child = childRunOptions({ model: "m" }, { maxIterations: 3 });
  assert.deepEqual(Object.keys(child).sort(), ["maxIterations", "model"], "no authority key invented from nothing");
});

test("the runAgent defaults this relies on are still false", () => {
  // If this fails, narrowAuthority is silently loosening the flag it exists to tighten — see the note above.
  const agent = fs.readFileSync(path.join(SCRIPTS, "lib", "agent.mjs"), "utf8");
  for (const key of [...CAPABILITIES, ...RESTRICTIONS]) {
    assert.match(agent, new RegExp(`^\\s*${key} = false\\b`, "m"), `runAgent destructures ${key} with = false`);
  }
});

test("a restriction sticks once either side sets it", () => {
  for (const key of RESTRICTIONS) {
    assert.equal(narrowAuthority({ [key]: true }, { [key]: false })[key], true, `${key}: a child cannot clear it`);
    assert.equal(narrowAuthority({ [key]: false }, { [key]: true })[key], true, `${key}: a child may add it`);
    assert.equal(narrowAuthority({ [key]: true }, {})[key], true, `${key}: inherited when unmentioned`);
  }
});

// CC1 (QA harness, v3.123.0): the previous version computed this, tested it, and never called it — correct
// behaviour the system could not reach. The alarm is now inside childRunOptions, so it fires on the real path.
test("a refused escalation is REPORTED, not just narrowed away", () => {
  const seen = [];
  const parent = { write: false, onProgress: (e) => seen.push(e) };
  const child = childRunOptions(parent, { write: true });
  assert.equal(child.write, false, "still refused");
  assert.equal(seen.length, 1, "and said out loud — a silent downgrade teaches the caller nothing");
  assert.match(seen[0].message, /asked for write beyond what this run holds/);
  assert.match(seen[0].message, /wiring bug in the delegating engine, not a model action/);
});

test("an honest delegation stays silent", () => {
  const seen = [];
  const parent = { write: true, onProgress: (e) => seen.push(e) };
  childRunOptions(parent, { workspaceRoot: "/tmp/wt", maxIterations: 50, plan: false });
  childRunOptions(parent, { write: false });
  assert.deepEqual(seen, [], "narrowing down and non-authority fields raise nothing");
});

test("the alarm survives a parent with no progress channel", () => {
  assert.equal(childRunOptions({ write: false }, { write: true }).write, false, "no onProgress, no throw");
  const seen = [];
  // A delegation that carries its own reporter is heard through that one.
  childRunOptions({ write: false }, { write: true, onProgress: (e) => seen.push(e) });
  assert.equal(seen.length, 1);
});

test("escalationAttempts names what the child asked for and did not get", () => {
  assert.deepEqual(escalationAttempts({ write: false }, { write: true }), ["write"]);
  assert.deepEqual(escalationAttempts({ patchOnly: true }, { patchOnly: false }), ["patchOnly"]);
  assert.deepEqual(escalationAttempts({ protectTests: true, write: false }, { protectTests: false, write: true }).sort(), ["protectTests", "write"]);
  // The honest delegations the engines actually perform raise nothing.
  assert.deepEqual(escalationAttempts({ write: true }, { workspaceRoot: "/tmp/wt" }), []);
  assert.deepEqual(escalationAttempts({ write: true }, { write: false, plan: false }), [], "asking for LESS is not an escalation");
});

test("childRunOptions carries everything else through untouched", () => {
  const parent = { write: true, model: "deepseek-v4", maxIterations: 30, workspaceRoot: "/repo", apiKey: "k", plan: true };
  const child = childRunOptions(parent, { workspaceRoot: "/tmp/wt", maxIterations: 50, plan: false });
  assert.equal(child.model, "deepseek-v4");
  assert.equal(child.apiKey, "k");
  assert.equal(child.workspaceRoot, "/tmp/wt", "a worktree is where it acts, not what it may do");
  assert.equal(child.maxIterations, 50, "budget is not authority");
  assert.equal(child.plan, false, "the plan/critique stage is a quality stage, not a permission");
  assert.equal(child.write, true);
});

test("childRunOptions cannot be talked out of the narrowing by override order", () => {
  // The overrides are spread BEFORE the narrowed authority precisely so this holds.
  const child = childRunOptions({ write: false, patchOnly: true }, { write: true, patchOnly: false });
  assert.equal(child.write, false);
  assert.equal(child.patchOnly, true);
});

// ── the part that closes the category ───────────────────────────────────────────────────────────────────────
// Extract the argument text of every runAgent(...) call by walking brackets, so a multi-line object literal is
// read whole rather than by a regex that stops at the first brace.
// Comments first. A scanner that reads prose as code fires on the module's own header, where the widening
// shape is written out to explain what is forbidden — and a check that cannot tell an example from an
// instance is not a check. Whole-line `//`, JSDoc continuations and /* */ blocks go; strings and regex
// literals are left completely alone, so no real call site can be swallowed by a parser guess.
function codeOnly(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => {
      const t = line.trimStart();
      return !t.startsWith("//") && !t.startsWith("*");
    })
    .join("\n");
}

function runAgentCallArgs(source) {
  const src = codeOnly(source);
  const out = [];
  const re = /\brunAgent\(/g;
  let m;
  while ((m = re.exec(src))) {
    let i = m.index + m[0].length;
    const start = i;
    let depth = 1;
    while (i < src.length && depth > 0) {
      const ch = src[i];
      if (ch === "(" || ch === "{" || ch === "[") depth += 1;
      else if (ch === ")" || ch === "}" || ch === "]") depth -= 1;
      i += 1;
    }
    out.push(src.slice(start, i - 1));
  }
  return out;
}

// Object literals assigned to a name — `const opts = { ...runOptions, write: true }` — collected per file so
// a name in one module cannot implicate another. The first draft of this scan read ONLY the text of the call's
// own argument, so moving the spread one line up defeated it entirely; the QA harness reproduced the scanner
// and fed it that shape (v3.123.0 note, finding 2). It is not evasion — it is what a maintainer writes the
// moment a conditional has to sit between building the options and spawning the run.
function spreadDerivedNames(src) {
  const names = new Set();
  const re = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*\{/g;
  let m;
  while ((m = re.exec(src))) {
    const open = m.index + m[0].length - 1;
    let i = open + 1;
    let depth = 1;
    while (i < src.length && depth > 0) {
      const ch = src[i];
      if (ch === "{" || ch === "[" || ch === "(") depth += 1;
      else if (ch === "}" || ch === "]" || ch === ")") depth -= 1;
      i += 1;
    }
    // Only a LEADING spread counts — `{ ...runOptions, … }`, the clone-then-override idiom that a widening is
    // actually written in. A literal that lists its own fields and happens to spread something later is a
    // root options object, not a child of one: reckon-companion's own runOptions ends with a conditional
    // `...(runDeadline != null ? …)`, and treating that as derived turned every root run into a false
    // positive on this scan's first widened draft.
    if (src.slice(open + 1, i - 1).trim().startsWith("...")) names.add(m[1]);
  }
  return names;
}

// A run built FROM another run's options, by any of the routes a maintainer actually takes: spread inline in
// the call, spread into a local that is then passed, or Object.assign onto a copy. Each must go through
// childRunOptions instead.
//
// Stated honestly, because the last claim was stronger than the check: this scans the SHAPE of a spawn site,
// not the authority of a run. A helper function that returns a spread object, or options threaded through a
// parameter, still passes. What it guarantees is that no delegation reaches runAgent by the routes below
// without the narrowing — not that no child can ever exceed its parent.
function unnarrowedSpawns(src) {
  const derived = spreadDerivedNames(codeOnly(src));
  return runAgentCallArgs(src).filter((raw) => {
    const arg = raw.trim();
    if (arg.startsWith("{") && arg.includes("...")) return true;
    if (/^Object\.assign\s*\(/.test(arg)) return true;
    return /^[A-Za-z_$][\w$]*$/.test(arg) && derived.has(arg);
  });
}

function walkMjs(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkMjs(abs));
    else if (abs.endsWith(".mjs")) out.push(abs);
  }
  return out;
}

test("every runAgent call that spreads a parent's options goes through childRunOptions", () => {
  const offenders = [];
  for (const abs of walkMjs(SCRIPTS)) {
    for (const arg of unnarrowedSpawns(fs.readFileSync(abs, "utf8"))) {
      offenders.push(`${path.relative(REPO, abs)}: runAgent({ ${arg.trim().slice(1, 60).trim()}… }`);
    }
  }
  assert.deepEqual(offenders, [], "wrap these in childRunOptions(parent, { … })");
});

test("the scan FAILS on a spawn site that skips the narrowing", () => {
  // Calibration in-test — no file is mutated, the scanner is simply shown the shape it exists to catch.
  const bad = `const r = await runAgent({ ...runOptions, write: true, workspaceRoot: wt });`;
  const good = `const r = await runAgent(childRunOptions(runOptions, { write: true, workspaceRoot: wt }));`;
  const plain = `const r = await runAgent(runOptions);`;
  const fresh = `const r = await runAgent({ workspaceRoot, initialMessages, write: false });`;
  assert.equal(unnarrowedSpawns(bad).length, 1, "a bare spread is caught");
  assert.equal(unnarrowedSpawns(good).length, 0, "the wrapped form is not");
  assert.equal(unnarrowedSpawns(plain).length, 0, "passing a variable whole cannot widen anything");
  assert.equal(unnarrowedSpawns(fresh).length, 0, "a root run built from scratch has no parent to exceed");
  // The multi-line shape the engines actually use, which a brace-stopping regex would miss.
  const multiline = `await runAgent({\n  ...runOptions,\n  initialMessages: [{ role: "user", content: x }],\n  write: true\n});`;
  assert.equal(unnarrowedSpawns(multiline).length, 1, "nested braces do not hide the spread");
  // And the prose the module's own header carries, which is an example of the ban, not a breach of it.
  const commented = `// a spawn site is spelled runAgent({ ...runOptions, write: true })\nconst r = await runAgent(runOptions);`;
  assert.equal(unnarrowedSpawns(commented).length, 0, "a comment describing the shape is not the shape");
  const blockComment = `/*\n  runAgent({ ...runOptions, write: true })\n*/\nawait runAgent(childRunOptions(runOptions, {}));`;
  assert.equal(unnarrowedSpawns(blockComment).length, 0);
  // Code on a line that also carries a trailing comment is still read.
  assert.equal(unnarrowedSpawns(`await runAgent({ ...runOptions, write: true }); // resume`).length, 1);
});

// The shapes the QA harness fed a replica of this scanner (v3.123.0 note, finding 2). The first two are what
// a maintainer writes when a conditional has to sit between building the options and spawning; they defeated
// the first draft completely. The last two are contrived and the harness did not weight them — Object.assign
// is cheap to catch so it is caught; a helper returning a spread is not, and the guarantee is worded to admit
// it rather than to imply a reach the scan does not have.
test("the scan catches a spread that moved one line up", () => {
  const viaLocal = `const opts = { ...runOptions, write: true };\nawait runAgent(opts);`;
  assert.equal(unnarrowedSpawns(viaLocal).length, 1, "a local built from a parent's options is the same widening");

  const viaLocalThenMutated = `const opts = { ...runOptions, workspaceRoot: wt };\nif (x) opts.write = true;\nawait runAgent(opts);`;
  assert.equal(unnarrowedSpawns(viaLocalThenMutated).length, 1, "the conditional shape that motivates the local");

  assert.equal(unnarrowedSpawns(`await runAgent(Object.assign({}, runOptions, { write: true }));`).length, 1);

  // Not caught, and said so out loud rather than left as an implied guarantee.
  const viaHelper = `const forSlice = (p) => ({ ...p, write: true });\nawait runAgent(forSlice(runOptions));`;
  assert.equal(unnarrowedSpawns(viaHelper).length, 0, "a helper returning a spread is outside this scan's reach");
});

test("the widened scan does not fire on options built without a parent", () => {
  // The REAL shape, not an invented one: reckon-companion builds its root runOptions field by field and ends
  // with a conditional spread. An earlier draft of this test used a spread-free root, passed, and let the
  // widened scan ship a false positive on every root run.
  const root =
    `const runOptions = {\n  workspaceRoot,\n  model: runtime.model,\n  write: Boolean(request.write),\n` +
    `  ...(runDeadline != null ? { runDeadline } : {})\n};\nawait runAgent(runOptions);`;
  assert.deepEqual(unnarrowedSpawns(root), [], "a trailing spread does not make an options object someone's child");
  // A spread-derived local in a file that never spawns is nobody's business.
  assert.deepEqual(unnarrowedSpawns(`const gateOpts = { ...options, env: e };\nrunGateChain(gateOpts);`), []);
  // And the name is scoped per file: same name, different module, no runAgent call here.
  assert.deepEqual(unnarrowedSpawns(`const opts = { ...base };\nconsole.log(opts);`), []);
});

test("the delegation engines really do spawn children (the scan is not passing on an empty set)", () => {
  const engines = fs.readFileSync(path.join(SCRIPTS, "lib", "task-engines.mjs"), "utf8");
  const wrapped = engines.match(/runAgent\(childRunOptions\(/g) ?? [];
  assert.ok(wrapped.length >= 5, `best-of-N, evolution ×2, Boomerang decompose + slice — found ${wrapped.length}`);
  assert.ok(CAPABILITIES.includes("write"));
});
