// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (reckon-office field campaign §5.25 / Z41 — "green unit tests ≠ production wired", P0): a run added
// `class GraphSearchIndex: def __init__(self, graph: GraphKB, kb_root)` in `kb_graph.py` and, in the SAME change,
// wired the UI with `GraphSearchIndex(str(kb_root_path))` — ONE argument. Every call site raised TypeError, the
// surrounding `except Exception` swallowed it, and the code fell back to the old flat index: the graph feature was
// DEAD in production while 37 unit tests stayed green (the tests constructed the class themselves, with the RIGHT
// arity, so they never crossed the broken seam).
//
// The existing arity advisory (arity-scan.mjs) cannot see this: it compares a new call against the CONVENTION of
// existing calls in the same file, and here there was no existing call — the definition and its call sites arrived
// together. The decisive comparison is against the DECLARATION itself, which the run also wrote, so it is right
// there in the changed set. In Python an argument count outside the signature's [min, max] is a guaranteed
// TypeError at the first real call — not a style opinion — so this is stated as a defect, not a maybe.
//
// PYTHON ONLY, deliberately: JavaScript does not throw on arity (missing args are `undefined`, extra ones are
// ignored), so the same check there would be an opinion with false positives, not a proof. The precision guards
// keep it to the provable shape: bare-name calls of a TOP-LEVEL def/class declared exactly once in the changed
// set, no decorators (they rewrite arity), no `*`/`**` unpacking at the call, no call we cannot close.

import path from "node:path";

const MAX_FINDINGS = 4;

// Length-PRESERVING mask of Python comments and string literals: offsets and line numbers stay valid, so a call
// found in the masked text can be located in the raw source. (code-text.mjs is JS-shaped — `//`, `/* */` — and
// collapses what it strips, so neither half of it works here.)
export function maskPython(source) {
  const s = String(source ?? "");
  const n = s.length;
  let out = "";
  let i = 0;
  while (i < n) {
    const ch = s[i];
    if (ch === "#") {
      while (i < n && s[i] !== "\n") {
        out += " ";
        i += 1;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      const triple = s.slice(i, i + 3);
      const quote = triple === '"""' || triple === "'''" ? triple : ch;
      out += " ".repeat(quote.length);
      i += quote.length;
      while (i < n) {
        if (s[i] === "\\") {
          out += " ";
          i += 1;
          if (i < n) {
            out += s[i] === "\n" ? "\n" : " ";
            i += 1;
          }
          continue;
        }
        if (s.startsWith(quote, i)) {
          out += " ".repeat(quote.length);
          i += quote.length;
          break;
        }
        if (s[i] === "\n" && quote.length === 1) break; // unterminated single-line string
        out += s[i] === "\n" ? "\n" : " ";
        i += 1;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function indentOf(line) {
  const m = /^[\t ]*/.exec(String(line ?? ""));
  return m ? m[0].length : 0;
}

// Depth-aware split of a parameter/argument list (already masked, so there are no strings to worry about).
function splitTopLevel(text) {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") depth -= 1;
    else if (ch === "," && depth === 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out;
}

// Is there an `=` at depth 0 of this parameter (a DEFAULT), as opposed to one inside an annotation's brackets?
function hasDefault(param) {
  let depth = 0;
  for (let i = 0; i < param.length; i += 1) {
    const ch = param[i];
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") depth -= 1;
    else if (ch === "=" && depth === 0 && param[i + 1] !== "=" && !"=!<>".includes(param[i - 1] ?? "")) return true;
  }
  return false;
}

/**
 * Accepted argument counts for a parameter list. `min` = params with no default (keyword-only ones included —
 * they are still REQUIRED); `max` = every named param, or Infinity when `*args`/`**kwargs` can absorb more.
 */
export function countParams(paramText, { dropSelf = false } = {}) {
  const parts = splitTopLevel(String(paramText ?? ""));
  let min = 0;
  let max = 0;
  let variadic = false;
  let first = true;
  for (const raw of parts) {
    const p = raw.trim();
    if (!p) continue;
    const name = p.split(/[:=]/)[0].trim();
    if (first) {
      first = false;
      if (dropSelf && (name === "self" || name === "cls")) continue;
    }
    if (p === "*" || p === "/") continue; // keyword-only / positional-only markers
    if (p.startsWith("*")) {
      variadic = true; // *args or **kwargs
      continue;
    }
    max += 1;
    if (!hasDefault(p)) min += 1;
  }
  return { min, max: variadic ? Infinity : max };
}

// Read a parenthesised span starting at `openIdx` (the `(`), across lines. Returns { text, end }, or null when it
// never closes (undecidable — never a finding).
function readParenSpan(text, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") {
      depth -= 1;
      if (depth === 0) return { text: text.slice(openIdx + 1, i), end: i };
    }
  }
  return null;
}

// The line above a def/class (skipping blanks) is a decorator — decorators rewrite arity at will
// (`@staticmethod`, `@lru_cache`, `@app.route`, any custom wrapper), so the declaration is undecidable.
function isDecorated(lines, idx) {
  for (let i = idx - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    return /^[\t ]*@/.test(line);
  }
  return false;
}

// Every decorator immediately above a declaration, outermost first. No decorator -> [].
function decoratorsAbove(lines, idx) {
  const out = [];
  for (let i = idx - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    if (!/^[\t ]*@/.test(line)) break;
    out.unshift(line.trim());
  }
  return out;
}

// `@dataclass`, `@dataclass(frozen=True)`, `@dataclasses.dataclass` — the one decorator family whose generated
// `__init__` is DERIVABLE from the class body (that is its entire contract), so a wrong-arity construction of one
// is as provable as any other TypeError. Every other decorator stays undecidable.
// (Surfaced by the labelled scanner corpus: this was the single accepted miss holding signature-scan at 0.75.)
function isDataclassDecorator(decorator) {
  return /^@(?:dataclasses\.)?dataclass\b/.test(decorator);
}

// Byte offset of line `idx` (masking preserves length, so this maps to the raw source too).
function lineOffsets(lines) {
  const starts = [];
  let acc = 0;
  for (const line of lines) {
    starts.push(acc);
    acc += line.length + 1;
  }
  return starts;
}

/**
 * TOP-LEVEL declarations of a Python module: `def name(...)` and `class Name` (through its own `__init__`), as
 * name -> { min, max, kind }. A class with no own `__init__` (inherited) and any decorated declaration are
 * omitted: undecidable, never a finding.
 */
export function pythonSignatures(source) {
  const masked = maskPython(source);
  const lines = masked.split(/\n/);
  const starts = lineOffsets(lines);
  const out = new Map();
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const def = /^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(line);
    if (def) {
      if (isDecorated(lines, i)) continue;
      const span = readParenSpan(masked, starts[i] + line.indexOf("("));
      if (span) out.set(def[1], { ...countParams(span.text), kind: "def" });
      continue;
    }
    const cls = /^class\s+([A-Za-z_]\w*)\s*([(:])/.exec(line);
    if (!cls) continue;
    // A decorator rewrites arity at will, so a decorated class is undecidable — EXCEPT a dataclass, whose
    // signature is derived from the annotated fields below.
    const decorators = decoratorsAbove(lines, i);
    const dataclassOnly = decorators.length > 0 && decorators.every(isDataclassDecorator);
    if (decorators.length > 0 && !dataclassOnly) continue;
    // Scan the class body (until the next line with content at column 0) for its OWN `__init__` — and, for a
    // dataclass, for the annotated fields its generated `__init__` takes.
    let init = null;
    let fields = null;
    for (let j = i + 1; j < lines.length; j += 1) {
      const body = lines[j];
      if (!body.trim()) continue;
      if (indentOf(body) === 0) break; // the class body ended
      if (/^[\t ]+(?:async\s+)?def\s+__init__\s*\(/.test(body)) {
        if (isDecorated(lines, j)) break;
        const span = readParenSpan(masked, starts[j] + body.indexOf("("));
        if (span) init = countParams(span.text, { dropSelf: true });
        break; // an explicit __init__ wins over anything synthesized
      }
      if (!dataclassOnly) continue;
      const field = /^[\t ]+([A-Za-z_]\w*)\s*:\s*([^=]+?)(\s*=\s*.+)?$/.exec(body);
      // A ClassVar is documentation on the class, not a constructor parameter.
      if (field && !/\bClassVar\b/.test(field[2])) {
        fields ??= { min: 0, max: 0 };
        fields.max += 1;
        if (!field[3]) fields.min += 1;
      }
    }
    if (
      !init &&
      dataclassOnly &&
      fields &&
      cls[2] === ":" && // BASE-LESS only: an inherited dataclass also takes its parent's fields, which are not in
      // view here, so a synthesized count would under-read the signature and accuse a correct call of passing too many
      !decorators.some((d) => /\binit\s*=\s*False\b/.test(d)) // @dataclass(init=False) generates nothing
    ) {
      init = fields;
    }
    if (init) out.set(cls[1], { ...init, kind: "class" });
  }
  return out;
}

// A BARE call `name(` — not `obj.name(`, and not a declaration.
const BARE_CALL_RE = /(?<![\w$.])([A-Za-z_]\w*)\s*\(/g;

/**
 * Is line `idx` inside a `try:` block? Walk OUTWARD (strictly decreasing indent) so a call nested in
 * `try: / if: / for:` is still recognised. This is what makes the defect SILENT: the TypeError is caught and the
 * code falls back, so nothing turns red — the whole reason the field case survived releases.
 */
export function insideTryBlock(lines, idx) {
  let cursor = indentOf(lines[idx] ?? "");
  for (let i = idx - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    const ind = indentOf(line);
    if (ind >= cursor) continue;
    const head = line.trim();
    if (/^try\s*:/.test(head)) return true;
    if (/^(?:def|class)\b/.test(head)) return false; // left the enclosing function — stop
    cursor = ind;
    if (cursor === 0) break;
  }
  return false;
}

// `from mod import Name` in the CALLING file that resolves somewhere OTHER than the defining module means the
// bare name is a different symbol — undecidable, so skip it.
function importedFromElsewhere(maskedCaller, name, definingFile) {
  const stem = path.basename(String(definingFile ?? "").replace(/\\/g, "/"), ".py");
  for (const m of maskedCaller.matchAll(/^\s*from\s+([\w.]+)\s+import\s+(.*)$/gm)) {
    const names = m[2]
      .split(",")
      .map((s) => s.trim().replace(/[()]/g, "").split(/\s+as\s+/)[0].trim());
    if (!names.includes(name)) continue;
    if (m[1].split(".").pop() !== stem) return true;
  }
  return false;
}

/**
 * Workspace-relative files a Python module imports FROM the project (`from kb_graph import X`, `import kb_graph`),
 * resolved the same way `projectImportSpecifiers` probes: from the importing file's directory upward, a
 * `<base>/<mod>.py` or `<base>/<mod>/__init__.py` that exists. Third-party and stdlib names simply fail the probe.
 * Injected `fileExists` keeps this module pure (no fs).
 */
export function resolvePyImportTargets(content, fromPath, fileExists) {
  const exists = typeof fileExists === "function" ? fileExists : () => false;
  const dirParts = String(fromPath ?? "").replace(/\\/g, "/").split("/").slice(0, -1);
  const out = [];
  const masked = maskPython(content);
  for (const m of masked.matchAll(/^\s*(?:from\s+([\w.]+)\s+import\b|import\s+([\w.]+))/gm)) {
    const spec = (m[1] ?? m[2] ?? "").trim();
    if (!spec || !/^[A-Za-z_][\w.]*$/.test(spec)) continue;
    const modPath = spec.replace(/\./g, "/");
    for (let up = 0; up <= Math.min(dirParts.length, 4); up += 1) {
      const base = dirParts.slice(0, dirParts.length - up).join("/");
      const prefix = base ? `${base}/` : "";
      let hit = null;
      try {
        if (exists(`${prefix}${modPath}.py`)) hit = `${prefix}${modPath}.py`;
        else if (exists(`${prefix}${modPath}/__init__.py`)) hit = `${prefix}${modPath}/__init__.py`;
      } catch {
        hit = null;
      }
      if (hit) {
        if (!out.includes(hit)) out.push(hit);
        break;
      }
    }
  }
  return out;
}

/**
 * Calls, on the run's ADDED lines, whose argument count cannot match the callee's DECLARED signature — where the
 * declaration is one of the run's own changed files.
 *
 * files: [{ file, content, addedLines, existing? }] — `content` is the post-change file, `addedLines` the diff's
 * `+` lines. An `existing: true` entry is a module the change only IMPORTS (no added lines): its declarations are
 * read so a new call against PRE-EXISTING code is checked too, but nothing in it is scanned for calls.
 * Returns [{ name, args, min, max, kind, file, definedIn, line, silent }], capped at 4.
 */
export function signatureViolations(files) {
  const list = (Array.isArray(files) ? files : []).filter((f) => f && /\.py$/i.test(String(f.file ?? "")));
  const defs = new Map();
  for (const f of list) {
    for (const [name, sig] of pythonSignatures(f.content)) {
      const known = defs.get(name);
      if (known) {
        known.ambiguous = true; // two changed files declare it — we cannot know which one a call means
        continue;
      }
      defs.set(name, { ...sig, file: String(f.file), existing: Boolean(f.existing) });
    }
  }
  if (defs.size === 0) return [];

  const out = [];
  for (const f of list) {
    const added = new Set(
      (Array.isArray(f.addedLines) ? f.addedLines : []).map((l) => String(l).trim()).filter(Boolean)
    );
    if (added.size === 0) continue;
    const raw = String(f.content ?? "");
    const masked = maskPython(raw);
    const rawLines = raw.split(/\r?\n/);
    const starts = lineOffsets(masked.split(/\n/));
    const lineAt = (offset) => {
      let lo = 0;
      let hi = starts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= offset) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    };
    const seen = new Set();
    for (const m of masked.matchAll(BARE_CALL_RE)) {
      const name = m[1];
      const sig = defs.get(name);
      if (!sig || sig.ambiguous) continue;
      const idx = lineAt(m.index);
      const rawLine = rawLines[idx] ?? "";
      if (!added.has(rawLine.trim())) continue; // not a call this run wrote
      if (/^\s*(?:async\s+)?(?:def|class)\s/.test(rawLine)) continue; // a declaration, not a call
      const key = `${name}:${idx}`;
      if (seen.has(key)) continue;
      const span = readParenSpan(masked, m.index + m[0].length - 1);
      if (!span) continue; // the call never closes — undecidable
      if (/(?:^|[\s,(])\*/.test(span.text)) continue; // *args / **kwargs unpacking at the call site
      const args = span.text.trim() ? splitTopLevel(span.text).filter((a) => a.trim()).length : 0;
      if (args >= sig.min && args <= sig.max) continue;
      if (importedFromElsewhere(masked, name, sig.file)) continue;
      seen.add(key);
      out.push({
        name,
        args,
        min: sig.min,
        max: sig.max,
        kind: sig.kind,
        existing: Boolean(sig.existing),
        file: String(f.file),
        definedIn: sig.file,
        line: idx + 1,
        silent: insideTryBlock(rawLines, idx)
      });
      if (out.length >= MAX_FINDINGS) return out;
    }
  }
  return out;
}

/** One operator-facing line per violation (the wording the companion emits). */
export function describeSignatureViolation(v) {
  const takes =
    v.max === Infinity ? `at least ${v.min}` : v.min === v.max ? `exactly ${v.min}` : `${v.min}–${v.max}`;
  const where = v.definedIn === v.file ? "in the same file" : `in ${v.definedIn}`;
  const noun = v.kind === "class" ? "class" : "function";
  const what = v.existing ? `${noun} declared` : `${noun} this run declared`;
  const silent = v.silent
    ? " The call sits inside a `try/except`, so the TypeError is SWALLOWED and the code silently falls back to the " +
      "old path — nothing turns red, and unit tests that construct it themselves (with the right arity) stay GREEN " +
      "while production never runs the new code."
    : "";
  return (
    `⛔ Wiring gap in ${v.file}:${v.line} — \`${v.name}(\` is called with ${v.args} argument(s), but the ${what} ` +
    `${where} takes ${takes}. This call raises TypeError the first time production reaches it.${silent} Fix the ` +
    "call site (or add a factory that takes what the caller actually has), and cover it with one test that drives " +
    "the SAME entry point production uses."
  );
}
