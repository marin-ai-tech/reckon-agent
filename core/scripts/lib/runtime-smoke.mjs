// SPDX-License-Identifier: AGPL-3.0-or-later
import vm from "node:vm";

// IDEA #4 (chutes-cursor-agent's execute-and-observe philosophy, non-vision): `node --check` validates
// SYNTAX only, so a hallucinated symbol used at load time (e.g. a typo'd global, or a reference to a
// function that doesn't exist) passes it and the structural scanners but throws a ReferenceError at
// runtime. Load the changed file in a sandboxed VM with stubbed browser globals and report a top-level
// throw. Complements the static undeclared-call scanner (which catches CALLS); the smoke catches bare
// references and other load-time crashes on the executed path.
//
// Scope/limits (advisory, opt-in via RECKON_SMOKE): only TOP-LEVEL execution is exercised (the game
// loop is stubbed to a no-op, so code on a conditional/event path is not reached — that still needs the
// project's own tests / live play). The VM has no require/process/fs/network, so running the changed
// code can't touch the host. Member-access on a stub (`document.foo`) is masked by design; bare unknown
// identifiers are NOT, which is the hallucinated-symbol signal we want.

// A benign, chainable stub: callable, constructable, indexable, iterable, and coerces to ""/0 so it
// stands in for any browser host object (`document.getElementById('x').getContext('2d').fillRect()`)
// without throwing spurious coercion errors.
function makeStub() {
  const target = function () {};
  const proxy = new Proxy(target, {
    get(_t, prop) {
      if (prop === Symbol.toPrimitive) return () => "";
      if (prop === Symbol.iterator) return function* () {};
      if (prop === "then") return undefined; // never look like a thenable
      if (prop === Symbol.toStringTag) return "Stub";
      return proxy;
    },
    apply() {
      return proxy;
    },
    construct() {
      return proxy;
    }
  });
  return proxy;
}

function buildSandbox() {
  const stub = makeStub();
  const noop = () => 0;
  const sandbox = {
    // host objects → benign stubs (member access never throws; the loop never runs)
    window: stub,
    document: stub,
    navigator: stub,
    location: stub,
    history: stub,
    localStorage: stub,
    sessionStorage: stub,
    performance: stub,
    screen: stub,
    requestAnimationFrame: noop,
    cancelAnimationFrame: noop,
    setTimeout: noop,
    setInterval: noop,
    clearTimeout: noop,
    clearInterval: noop,
    addEventListener: noop,
    removeEventListener: noop,
    fetch: () => makeStub(),
    alert: noop,
    prompt: noop,
    confirm: noop,
    Audio: function () {
      return makeStub();
    },
    Image: function () {
      return makeStub();
    },
    // a silent console so a smoke run doesn't print
    console: { log: noop, warn: noop, error: noop, info: noop, debug: noop }
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  return sandbox;
}

// Load `code` in a sandboxed VM and report a top-level throw. Returns { ok } or { ok:false, error:
// { name, message } }. Best-effort: a timeout (sync infinite loop) is reported as such.
export function smokeLoad(code, options = {}) {
  if (typeof code !== "string" || !code.trim()) return { ok: true };
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 2000;
  const context = vm.createContext(buildSandbox());
  try {
    vm.runInContext(code, context, { timeout: timeoutMs, filename: options.filename ?? "smoke.js" });
    return { ok: true };
  } catch (error) {
    // A VM-thrown error is from another realm, so `instanceof Error` is false — read name/message off
    // the value directly (both are accessible cross-realm).
    const name = error?.name ?? error?.constructor?.name ?? "Error";
    const message = typeof error?.message === "string" ? error.message : String(error);
    return { ok: false, error: { name, message } };
  }
}

// True when a smoke error is the signal we care about — an undefined symbol reached at load. Other
// throws (e.g. a stub coercion artifact) are not treated as a finding, to keep the advisory low-noise.
export function isHallucinatedSymbolError(result) {
  return Boolean(result && result.ok === false && result.error && result.error.name === "ReferenceError");
}
