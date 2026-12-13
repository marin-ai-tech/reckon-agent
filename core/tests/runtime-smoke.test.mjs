// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { smokeLoad, isHallucinatedSymbolError } from "../scripts/lib/runtime-smoke.mjs";

// IDEA #4: a sandboxed headless smoke that catches a top-level ReferenceError (a hallucinated symbol
// that passes node --check), complementing the static undeclared-call scanner with execution.

test("smokeLoad: a hallucinated bare symbol referenced at load time throws ReferenceError", () => {
  const r = smokeLoad(`const canvas = document.getElementById("g"); const x = HALLUCINATED_THING + 1;`);
  assert.equal(r.ok, false);
  assert.equal(r.error.name, "ReferenceError");
  assert.match(r.error.message, /HALLUCINATED_THING is not defined/);
  assert.equal(isHallucinatedSymbolError(r), true);
});

test("smokeLoad: a hallucinated function CALL at load time throws (the CH5 case)", () => {
  assert.equal(isHallucinatedSymbolError(smokeLoad(`playDenySound();`)), true);
});

test("smokeLoad: valid browser-style game top-level loads cleanly (no false positive)", () => {
  const code =
    `let lives = 3;\n` +
    `const c = document.getElementById("c");\n` +
    `const g = c.getContext("2d");\n` +
    `function loop(){ g.fillRect(0,0,1,1); requestAnimationFrame(loop); }\n` +
    `addEventListener("keydown", () => {});\n` +
    `localStorage.setItem("k", "v");\n` +
    `requestAnimationFrame(loop);`;
  const r = smokeLoad(code);
  assert.equal(r.ok, true);
  assert.equal(isHallucinatedSymbolError(r), false);
});

test("smokeLoad: defined functions and stub member access do not trip the smoke", () => {
  assert.equal(smokeLoad(`function f(){return 1} const y = f();`).ok, true);
  assert.equal(smokeLoad(`document.totallyMadeUp.bar().baz;`).ok, true, "member access on a stub is masked by design");
  assert.equal(smokeLoad("").ok, true);
});

test("isHallucinatedSymbolError: only ReferenceErrors count (other throws are low-signal)", () => {
  assert.equal(isHallucinatedSymbolError({ ok: false, error: { name: "TypeError", message: "x" } }), false);
  assert.equal(isHallucinatedSymbolError({ ok: true }), false);
});
