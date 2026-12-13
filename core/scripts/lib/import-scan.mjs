// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK FC2: a stuck-without-tests agent shipped Node source that PASSED the green gate (node 296/296)
// but threw ReferenceError at runtime — a cross-module symbol was USED in a file yet never IMPORTED there
// (Mutagen in prototypes.mjs, MAX_POTENCY in systems.mjs), and no test exercised that path so the gate never
// ran the broken code. This scanner catches that class structurally: an identifier USED in a JS module that
// is (a) neither imported nor declared locally, yet (b) EXPORTED by another file in the project — i.e. it
// should have been imported. The "exported elsewhere" gate makes it high-precision; advisory, FP-biased.
// JS/ESM only (Python's NameError is a separate, far more FP-prone pattern — globals, star-imports).

import fs from "node:fs";
import { captureSet, forEachMatch } from "./regex-count.mjs";
import path from "node:path";
import { IGNORE_DIRS } from "./scan-filters.mjs";

const JS_RE = /\.(?:[cm]?jsx?|[cm]?tsx?)$/i;

// A cross-module symbol worth importing is PascalCase (a class/prototype) or UPPER_SNAKE (a constant).
// lowerCamel locals are excluded — they're rarely the forgotten-import class and would raise FPs.
const PASCAL = /^[A-Z][A-Za-z0-9]*$/;
const UPPER_SNAKE = /^[A-Z][A-Z0-9_]*$/;
function looksImportable(name) {
  return name.length >= 2 && (PASCAL.test(name) || UPPER_SNAKE.test(name));
}

// Globals / built-ins that are legitimately referenced without an import — never flag these even if some
// project file happens to export the same name.
const GLOBAL_NAMES = new Set([
  "Object", "Array", "String", "Number", "Boolean", "Symbol", "BigInt", "Function", "Math", "JSON", "Date",
  "RegExp", "Error", "TypeError", "RangeError", "SyntaxError", "ReferenceError", "EvalError", "URIError",
  "Promise", "Map", "Set", "WeakMap", "WeakSet", "Proxy", "Reflect", "Intl", "Buffer", "Infinity", "NaN",
  "Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array",
  "Float32Array", "Float64Array", "BigInt64Array", "BigUint64Array", "ArrayBuffer", "SharedArrayBuffer",
  "DataView", "TextEncoder", "TextDecoder", "URL", "URLSearchParams", "AbortController", "AbortSignal",
  "Event", "EventTarget", "Window", "Document", "Element", "Node", "Image", "Worker", "Blob", "FileReader",
  "FormData", "Headers", "Request", "Response", "WebSocket", "XMLHttpRequest", "Audio", "Path2D"
]);

// Strip comments and string/template literals so identifiers inside them aren't read as code references.
// FEEDBACK (QA BLOCK 10 §3.6 — eight false positives in one message): the old regex pipeline stripped
// strings BEFORE line comments, and the quote regexes matched ACROSS newlines — so one apostrophe inside
// a comment ("the artist's path") inverted string/code parity for the whole rest of the file, and every
// ECS name in quotes (`world.query('CrewMember')`) then read as a bare code identifier. A single-pass
// lexer walks the source in lexical order, so a quote inside a comment is comment text and a comment
// marker inside a string is string text — parity cannot be poisoned. Exported for reuse by sibling
// scanners (the whole category is "an identifier counted inside a string or comment").
export function stripCommentsAndStrings(src) {
  const s = String(src ?? "");
  let out = "";
  let i = 0;
  const n = s.length;
  while (i < n) {
    const c = s[i];
    const d = i + 1 < n ? s[i + 1] : "";
    if (c === "/" && d === "/") {
      while (i < n && s[i] !== "\n") i += 1;
      continue; // the newline itself is kept by the outer loop
    }
    if (c === "/" && d === "*") {
      i += 2;
      while (i < n && !(s[i] === "*" && s[i + 1] === "/")) i += 1;
      i += 2;
      out += " ";
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      i += 1;
      while (i < n && s[i] !== c) {
        if (s[i] === "\\") i += 1;
        // a template literal may span lines; keep the newlines so line-anchored callers stay aligned
        if (s[i] === "\n") out += "\n";
        i += 1;
      }
      i += 1;
      out += " ";
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

// Names exported by a file: `export const/function/class X`, and `export { a, b as c }` (the EXPORTED name).
const EXPORT_DECL_RE = /\bexport\s+(?:default\s+)?(?:async\s+)?(?:abstract\s+)?(?:function\s*\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/g;
const EXPORT_LIST_RE = /\bexport\s*\{([^}]*)\}/g;
export function collectExportedNames(rawContent) {
  // Strip comments/strings first so an `export …` written INSIDE a string literal or comment (a codegen
  // template, a doc example, or this scanner's own test fixtures) does not pollute the export index and cause
  // a downstream false positive. The export regexes below don't depend on the import path quotes, so this is
  // safe here (unlike collectInScopeNames, whose import parser needs the `from '…'` quotes).
  const content = stripCommentsAndStrings(rawContent);
  const out = captureSet(content, EXPORT_DECL_RE);
  forEachMatch(content, EXPORT_LIST_RE, (m) => {
    for (const raw of m[1].split(",")) {
      const part = raw.trim();
      if (!part) continue;
      const asMatch = part.match(/\bas\s+([A-Za-z_$][\w$]*)/);
      const name = asMatch ? asMatch[1] : part.split(/\s+/)[0];
      if (/^[A-Za-z_$][\w$]*$/.test(name)) out.add(name);
    }
  });
  return out;
}

// Names that are in scope in a file without needing a cross-module import: imported bindings + locally
// declared names. Deliberately OVER-collects (a missed binding source would be a false positive).
export function collectInScopeNames(content) {
  const out = new Set();
  const add = (n) => { if (/^[A-Za-z_$][\w$]*$/.test(n)) out.add(n); };

  // import bindings
  const importRe = /\bimport\s+([^;'"]*?)\s+from\s*['"][^'"]*['"]/g;
  let m;
  while ((m = importRe.exec(content))) {
    const clause = m[1];
    const def = clause.match(/^\s*([A-Za-z_$][\w$]*)/);
    if (def && !/^[{*]/.test(clause.trim())) add(def[1]);
    const ns = clause.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/);
    if (ns) add(ns[1]);
    const braced = clause.match(/\{([^}]*)\}/);
    if (braced) {
      for (const raw of braced[1].split(",")) {
        const part = raw.trim();
        if (!part) continue;
        const asMatch = part.match(/\bas\s+([A-Za-z_$][\w$]*)/);
        add(asMatch ? asMatch[1] : part.split(/\s+/)[0]);
      }
    }
  }

  // local declarations: function / class / const|let|var (incl. destructuring patterns)
  let d;
  const fnClassRe = /\b(?:function\s*\*?|class)\s+([A-Za-z_$][\w$]*)/g;
  while ((d = fnClassRe.exec(content))) add(d[1]);
  const declRe = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*|\{[^}]*\}|\[[^\]]*\])/g;
  while ((d = declRe.exec(content))) {
    const head = d[1];
    if (head[0] === "{" || head[0] === "[") {
      for (const raw of head.slice(1, -1).split(",")) {
        // `name`, `name = default`, `key: local`, `key: local = default`, `...rest` — the BINDING is the
        // local name (after a `:` for an object alias), never the source key.
        let nm = raw.trim().replace(/^\.\.\./, "").split("=")[0];
        if (nm.includes(":")) nm = nm.split(":").pop();
        nm = nm.trim().match(/^[A-Za-z_$][\w$]*/)?.[0];
        if (nm) add(nm);
      }
    } else {
      add(head);
    }
  }
  return out;
}

// Build a project-wide index of exported symbol -> the files that export it. Bounded walk.
export function buildExportIndex(workspaceRoot, { maxFiles = 8000, maxFileBytes = 600_000 } = {}) {
  const index = new Map();
  let scanned = 0;
  const walk = (absDir, rel) => {
    if (scanned > maxFiles) return;
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const name = e.name;
      const relPath = rel ? `${rel}/${name}` : name;
      if (e.isDirectory()) {
        if (IGNORE_DIRS.has(name) || name.startsWith(".")) continue;
        walk(path.join(absDir, name), relPath);
      } else if (e.isFile() && JS_RE.test(name)) {
        scanned += 1;
        if (scanned > maxFiles) return;
        let content;
        try {
          if (fs.statSync(path.join(absDir, name)).size > maxFileBytes) continue;
          content = fs.readFileSync(path.join(absDir, name), "utf8");
        } catch {
          continue;
        }
        for (const exp of collectExportedNames(content)) {
          if (!looksImportable(exp)) continue;
          let set = index.get(exp);
          if (!set) index.set(exp, (set = new Set()));
          set.add(relPath);
        }
      }
    }
  };
  walk(workspaceRoot, "");
  return index;
}

// An identifier is a real variable REFERENCE (the thing that can ReferenceError) only when it is neither a
// member-access property nor an object-literal/label key — the same distinction ESLint's scope analysis makes
// (a `.Name` property and a non-computed `{ Name: … }` key are NOT references). We approximate that without an
// AST: exclude `.Name` via a lookbehind on `.`, and exclude a `Name:` key/label via the trailing-colon group.
// FEEDBACK FD3: `import * as Comp` + `{ Name: … }` serialization maps were falsely flagged because object keys
// read as free uses; the colon exclusion fixes that while still catching a bare `Mutagen(…)` / `MAX_POTENCY`.
const FREE_REF_RE = /(?<![\w$.])([A-Z][\w$]*)(\s*:)?/g;
export function findUnresolvedImports(content, selfRel, exportIndex) {
  if (!exportIndex || exportIndex.size === 0) return [];
  const inScope = collectInScopeNames(content);
  const code = stripCommentsAndStrings(content);
  // Collect names that appear at least once as a genuine free reference (not a property/key occurrence).
  const referenced = new Set();
  forEachMatch(code, FREE_REF_RE, (m) => {
    if (m[2]) return; // immediately followed by `:` => object key / label / case / type annotation, not a ref
    const name = m[1];
    if (looksImportable(name)) referenced.add(name);
  });
  const out = [];
  for (const name of referenced) {
    if (GLOBAL_NAMES.has(name) || inScope.has(name)) continue;
    const exporters = exportIndex.get(name);
    if (!exporters) continue;
    const external = [...exporters].filter((f) => f !== selfRel);
    if (external.length === 0) continue;
    out.push({ name, file: selfRel, exportedBy: external.slice(0, 3) });
  }
  return out;
}

// Scan the changed JS files (current content) against the project export index. fileChanges: [{file, after}].
export function scanUnresolvedImports(fileChanges, exportIndex) {
  const out = [];
  for (const fc of fileChanges) {
    if (!fc || typeof fc.after !== "string" || !JS_RE.test(fc.file)) continue;
    for (const hit of findUnresolvedImports(fc.after, fc.file, exportIndex)) out.push(hit);
  }
  return out;
}
