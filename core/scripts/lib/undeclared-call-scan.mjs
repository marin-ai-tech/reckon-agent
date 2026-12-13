// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK CH5/CK2: an agent generated a call to `playDenySound()` — a function that does not exist in
// the file (hallucinated). `node --check` passes (syntax is valid) and none of the structural scanners
// catch it (it's not dead code / occupancy / reset / a keybind); it surfaces only at runtime as a
// ReferenceError on the deny path. Catch the common case structurally: a bare call `name(...)` that the
// run NEWLY introduced where `name` is not declared in the file, not a parameter, and not a known
// global. Conservative + advisory — same HEAD-vs-current move as the other scanners.

import { stripCommentsAndStrings } from "./code-text.mjs";
import { captureSet, forEachMatch } from "./regex-count.mjs";
import { declaredFunctions } from "./dead-code-scan.mjs";

// FEEDBACK DE3: in a .html file the scanner was reading CSS inside `<style>` and flagging CSS functions
// (e.g. `rgba(...)` in a box-shadow) as "undeclared JS calls" — a false positive. Strip `<style>` blocks
// before scanning, and whitelist the unambiguous CSS functions as a second line of defence (covers inline
// CSS / CSS-in-JS template strings that aren't inside a <style> tag).
function stripStyleBlocks(text) {
  return String(text ?? "").replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, " ");
}
const CSS_FUNCTIONS = new Set([
  "rgb", "rgba", "hsl", "hsla", "hwb", "lab", "lch", "oklab", "oklch", "calc", "var", "env", "attr",
  "counter", "url", "translate", "translateX", "translateY", "translateZ", "translate3d", "scale",
  "scaleX", "scaleY", "scaleZ", "scale3d", "rotate", "rotateX", "rotateY", "rotateZ", "rotate3d",
  "skew", "skewX", "skewY", "matrix", "matrix3d", "perspective", "linear-gradient", "radial-gradient",
  "conic-gradient", "repeating-linear-gradient", "repeating-radial-gradient", "cubic-bezier"
]);

// Host/JS globals and keywords that are legitimately "called" but never declared in-file. Extensible.
const GLOBALS = new Set([
  // language / control-flow keywords that precede `(`
  "if", "for", "while", "switch", "catch", "return", "function", "typeof", "await", "super", "with",
  // FEEDBACK DO3/DS3: language keywords that can sit right before `(` are NOT calls — `import('./m.mjs')`
  // (dynamic import) and `async () => …` / `async function (` (the keyword before an arrow/function). The
  // CALL_RE sees `import(` / `async(` and would otherwise flag the keyword as a hallucinated symbol.
  "import", "async",
  // JS built-ins
  "Math", "JSON", "Object", "Array", "Number", "String", "Boolean", "Date", "Map", "Set", "WeakMap",
  "WeakSet", "Promise", "RegExp", "Error", "Symbol", "BigInt", "Proxy", "Reflect", "parseInt",
  // FEEDBACK (QA v3.3 §3, FP #3): the standard Error SUBCLASSES are always-present ECMAScript globals —
  // `throw new TypeError(...)` was flagged as a hallucinated symbol on the agent's own correct output.
  "TypeError", "RangeError", "SyntaxError", "ReferenceError", "EvalError", "URIError", "AggregateError",
  "parseFloat", "isNaN", "isFinite", "structuredClone", "encodeURIComponent", "decodeURIComponent",
  // browser/host globals
  "console", "window", "document", "localStorage", "sessionStorage", "navigator", "location", "history",
  "setTimeout", "setInterval", "clearTimeout", "clearInterval", "requestAnimationFrame",
  "cancelAnimationFrame", "fetch", "alert", "prompt", "confirm", "Audio", "Image", "performance",
  "AudioContext", "URL", "Blob", "FileReader", "CustomEvent", "Event", "matchMedia", "getComputedStyle",
  // FEEDBACK DH (FP #2): modern Web-API globals the scanner kept mis-flagging as hallucinated (EventSource
  // for SSE was the trigger; same class as the earlier rgba/Web-API gaps).
  "EventSource", "WebSocket", "AbortController", "AbortSignal", "FormData", "Headers", "Request",
  "Response", "TextEncoder", "TextDecoder", "Worker", "SharedWorker", "MessageChannel", "BroadcastChannel",
  "MutationObserver", "ResizeObserver", "IntersectionObserver", "Notification", "DOMParser",
  "XMLHttpRequest", "crypto", "btoa", "atob", "queueMicrotask", "reportError", "structuredClone",
  "OffscreenCanvas", "ImageData", "createImageBitmap", "Path2D", "URLSearchParams", "WebAssembly",
  // CommonJS host functions (a `require('x')` / `module.exports` file is common alongside ESM).
  "require"
]);

// FEEDBACK DV3/DW3: destructuring binds local names that `declaredVars` (which only captures the first
// identifier after let/const/var) misses entirely — `const { Name, Power } = await import('./c.mjs')` then
// `Power(true)` looked like a call to an undeclared `Power`. Extract the local bindings of object/array
// destructuring declarations (covers `= await import(…)`, `= require(…)`, and plain destructuring).
function destructuredNames(text) {
  const names = new Set();
  const re = /\b(?:let|const|var)\s+([{[][\s\S]*?[}\]])\s*=/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    for (const rawPart of m[1].replace(/[{}[\]]/g, " ").split(",")) {
      let p = rawPart.trim();
      if (!p) continue;
      p = p.replace(/=[\s\S]*$/, "").replace(/^\.\.\./, "").trim(); // drop default + rest
      if (p.includes(":")) p = p.slice(p.indexOf(":") + 1).trim(); // `key: local` → the local binding
      const id = (p.match(/[A-Za-z_$][\w$]*/) || [])[0];
      if (id) names.add(id);
    }
  }
  return names;
}

// FEEDBACK DH (FP #1): ESM import bindings are declarations — `import { readFile, writeFile } from '…'`
// makes writeFile a declared symbol, but the scanner only counted let/const/var/function/params and flagged
// imported calls as "hallucinated". Collect default, named (with `as`), and namespace import bindings.
function importedNames(text) {
  const names = new Set();
  let m;
  const re = /\bimport\b\s+([^;]*?)\s+from\b/g;
  while ((m = re.exec(text)) !== null) {
    const clause = m[1];
    for (const nm of clause.matchAll(/\*\s+as\s+([A-Za-z_$][\w$]*)/g)) names.add(nm[1]); // * as ns
    const braced = clause.match(/\{([^}]*)\}/); // { a, b as c }
    if (braced) {
      for (const part of braced[1].split(",")) {
        const t = part.trim();
        if (!t) continue;
        const asM = t.match(/\bas\s+([A-Za-z_$][\w$]*)/);
        const local = asM ? asM[1] : t.replace(/\s.*$/, "");
        if (/^[A-Za-z_$][\w$]*$/.test(local)) names.add(local);
      }
    }
    const def = clause.match(/^\s*([A-Za-z_$][\w$]*)\s*(?:,|$)/); // default import
    if (def) names.add(def[1]);
  }
  return names;
}

const DECL_NAME_RE = /\b(?:let|const|var)\s+([A-Za-z_$][\w$]*)/g;
// Function parameter lists, so a called callback param (`cb(...)`) isn't seen as undeclared.
const PARAM_LIST_RE = /\bfunction\b[^(]*\(([^)]*)\)|\(([^)]*)\)\s*=>/g;
// A bare call `name(` not preceded by `.` or a word char (so method calls obj.name() are skipped).
const CALL_RE = /(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g;

function declaredNames(text) {
  const names = new Set();
  return captureSet(text, DECL_NAME_RE);
}

function parameterNames(text) {
  const names = new Set();
  forEachMatch(text, PARAM_LIST_RE, (m) => {
    const list = m[1] ?? m[2] ?? "";
    for (const raw of list.split(",")) {
      const name = raw.trim().replace(/[=:].*$/, "").replace(/^\.\.\./, "").replace(/[{}[\]]/g, "").trim();
      if (/^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
    }
  });
  return names;
}

function calledNames(text) {
  const names = new Set();
  return captureSet(text, CALL_RE);
}

// Calls the run NEWLY introduced to a symbol that is not declared in the file (a function, a variable,
// a parameter), not a known global, and was not already called before the run. Returns sorted
// { name, kind:'undeclared-call' }.
export function detectAddedUndeclaredCalls(beforeRaw, afterRaw) {
  const after = stripCommentsAndStrings(stripStyleBlocks(afterRaw));
  const before = stripCommentsAndStrings(stripStyleBlocks(beforeRaw));
  const declared = new Set([
    ...declaredFunctions(after),
    ...declaredNames(after),
    ...parameterNames(after),
    ...importedNames(after),
    ...destructuredNames(after)
  ]);
  const beforeCalls = calledNames(before);

  const out = [];
  for (const name of calledNames(after)) {
    if (GLOBALS.has(name) || CSS_FUNCTIONS.has(name) || declared.has(name) || beforeCalls.has(name)) continue;
    out.push({ name, kind: "undeclared-call" });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
