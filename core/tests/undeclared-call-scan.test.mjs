// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { detectAddedUndeclaredCalls } from "../scripts/lib/undeclared-call-scan.mjs";

// FEEDBACK CH5/CK2: a call to a symbol not declared in the file (a hallucinated function) passes
// node --check but throws at runtime. Catch the common case: a NEW bare call to an undeclared,
// non-global symbol.

const BEFORE = `function playWallHitSound(){}\nfunction render(){}\nfunction tick(){ render(); }`;

test("detectAddedUndeclaredCalls: flags a hallucinated function call (the real CH5 case)", () => {
  const after = BEFORE + `\nfunction onDeny(){ if (charges<=0) { playDenySound(); return; } }`;
  assert.deepEqual(detectAddedUndeclaredCalls(BEFORE, after), [{ name: "playDenySound", kind: "undeclared-call" }]);
});

test("detectAddedUndeclaredCalls: declared functions, globals, methods, keywords, params are not flagged", () => {
  const after =
    BEFORE +
    `\nfunction y(cb){ playWallHitSound(); setTimeout(()=>{}, 10); Math.floor(1.2); obj.foo(); cb(); if (a) {} requestAnimationFrame(tick); }`;
  assert.deepEqual(detectAddedUndeclaredCalls(BEFORE, after), []);
});

test("detectAddedUndeclaredCalls: a call that already existed before the run is not flagged (conservative)", () => {
  const before = BEFORE + `\nfunction p(){ legacyFn(); }`;
  const after = before + `\nfunction q(){ legacyFn(); }`;
  assert.deepEqual(detectAddedUndeclaredCalls(before, after), []);
});

test("detectAddedUndeclaredCalls: a name only in a comment/string is not a call (strip)", () => {
  const after = BEFORE + `\n// ghostFn() would be nice\nconst s = "alsoMissing()";`;
  assert.deepEqual(detectAddedUndeclaredCalls(BEFORE, after), []);
});

test("detectAddedUndeclaredCalls: CSS functions in a <style> block are not flagged (FEEDBACK DE3)", () => {
  const before = "<html><head></head><body><script>function f(){}</script></body></html>";
  const after =
    "<html><head><style>.box{ box-shadow: 0 0 4px rgba(0,0,0,.5); background: linear-gradient(red, blue); }</style></head>" +
    "<body><script>function f(){ realMissing(); }</script></body></html>";
  // rgba / linear-gradient (CSS in <style>) must NOT be flagged; a genuine undeclared JS call still is.
  assert.deepEqual(detectAddedUndeclaredCalls(before, after), [{ name: "realMissing", kind: "undeclared-call" }]);
});

test("detectAddedUndeclaredCalls: bare CSS functions (inline / CSS-in-JS) are whitelisted (FEEDBACK DE3)", () => {
  const after = "function f(){ const c = rgba(0,0,0,1); const g = translateX(4); }";
  assert.deepEqual(detectAddedUndeclaredCalls("function f(){}", after), []);
});

test("detectAddedUndeclaredCalls: ESM import bindings are declarations, not hallucinated calls (FEEDBACK DH #1)", () => {
  const after =
    "import { readFile, writeFile, rename } from 'node:fs/promises';\n" +
    "import express from 'express';\n" +
    "import * as helpers from './helpers.mjs';\n" +
    "async function save(){ await writeFile('x','y'); await rename('a','b'); express(); helpers.run(); }";
  assert.deepEqual(detectAddedUndeclaredCalls("", after), []);
  // a named import aliased with `as` binds the local name.
  assert.deepEqual(detectAddedUndeclaredCalls("", "import { foo as bar } from 'm';\nfunction f(){ bar(); }"), []);
});

test("detectAddedUndeclaredCalls: modern Web-API globals are not flagged (FEEDBACK DH #2)", () => {
  const after = "function f(){ const es = new EventSource('/api/events'); const c = new AbortController(); new WebSocket('x'); }";
  assert.deepEqual(detectAddedUndeclaredCalls("", after), []);
});

test("detectAddedUndeclaredCalls: dynamic import() is a language construct, not a call (FEEDBACK DO3)", () => {
  assert.deepEqual(detectAddedUndeclaredCalls("", "function load(){ return import('./ecs/systems.mjs').then(m => m.run()); }"), []);
  assert.deepEqual(detectAddedUndeclaredCalls("", "async function f(){ const m = await import('./x.mjs'); }"), []);
  // a genuine hallucinated call alongside a dynamic import is still caught.
  assert.deepEqual(
    detectAddedUndeclaredCalls("", "async function f(){ await import('./x.mjs'); playDenySound(); }"),
    [{ name: "playDenySound", kind: "undeclared-call" }]
  );
});

test("detectAddedUndeclaredCalls: destructured bindings are declarations (FEEDBACK DV3/DW3)", () => {
  // `const { Name, Power } = await import(...)` then `Power(...)` — the destructured names are declared.
  const imp = "const { Name, Adjacency, Power } = await import('./c.mjs');\nconst p = { f: () => Power(true), g: () => Adjacency([]) };";
  assert.deepEqual(detectAddedUndeclaredCalls("", imp), []);
  // require() destructuring + plain object destructuring.
  assert.deepEqual(detectAddedUndeclaredCalls("", "const { bar } = require('x'); bar();"), []);
  assert.deepEqual(detectAddedUndeclaredCalls("", "const { foo } = obj; foo();"), []);
  // rename `a: A`, default, and rest bind the LOCAL name; a non-bound name is still caught.
  assert.deepEqual(
    detectAddedUndeclaredCalls("", "const { a: A, b = 1, ...rest } = obj; A(); rest(); B();"),
    [{ name: "B", kind: "undeclared-call" }]
  );
});

test("detectAddedUndeclaredCalls: the `async` keyword before () is not a call (FEEDBACK DS3)", () => {
  // test('…', async () => {…}) — `async` precedes the arrow; it is a keyword, not a hallucinated symbol.
  const after = "registerTest('x', async () => { doThing(); });\nasync function g(){ return 1; }";
  assert.deepEqual(
    detectAddedUndeclaredCalls("function doThing(){} function registerTest(){}", after),
    [],
    "async / registerTest / doThing are all declared or keywords"
  );
});

// FEEDBACK (QA v3.3 §3, FP #3): `throw new TypeError(...)` — an always-present ECMAScript global —
// was flagged as a hallucinated symbol on the agent's own correct output.
test("standard Error subclasses are known globals, not hallucinated symbols", () => {
  const added = [
    "throw new TypeError('parse expects a string');",
    "throw new RangeError('out of range');",
    "if (bad) throw new SyntaxError('nope');",
    "throw new ReferenceError('missing');",
    "throw new AggregateError([e1, e2], 'both failed');"
  ].join("\n");
  assert.deepEqual(detectAddedUndeclaredCalls("", added), [], "no FP on standard error constructors");
});
