// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM jcode ("agent grep": its search tool returns file STRUCTURE metadata — functions and line offsets —
// alongside the matches). A bare `file:line: text` hit tells the model WHERE a string is and nothing about what it
// is part of, so the next move is almost always a read: either a wide one (expensive, and our paging guard exists
// because of it) or a blind narrow one that lands next to the thing it wanted.
//
// Naming the enclosing definition and its line span turns that follow-up read into a targeted one — or removes it,
// when the symbol name alone answers the question ("is this the caller or the definition?"). It is also exactly the
// input `edit_in_symbol` wants, so a search hit can go straight to a function-scoped edit.
//
// Deliberately heuristic and dependency-free: no parser, no tree-sitter. Indentation decides containment (true for
// Python by language rule, and true for real-world JS/TS in practice), and the span ends where the next definition
// at the same-or-lower indent begins. It is a HINT — the read that follows still shows the truth.

// A definition line: Python `def`/`class`, JS/TS function/class/const-arrow/method shorthand.
const DEF_RE =
  /^(?<indent>[\t ]*)(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:(?<py>def|class)\s+(?<pyname>[A-Za-z_]\w*)|function\s*\*?\s*(?<fnname>[A-Za-z_$][\w$]*)|class\s+(?<clsname>[A-Za-z_$][\w$]*)|(?:const|let|var)\s+(?<constname>[A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)|(?<methname>[A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{\s*$)/;

const KEYWORD_METHODS = new Set(["if", "for", "while", "switch", "catch", "return", "function", "else", "do", "try"]);

/**
 * Every definition in `lines`, in order: { name, kind, line (1-based), indent }.
 * `lines` is the file already split — callers usually have it.
 */
// A definition that CLOSES on its own line encloses nothing below it — `const add = (a, b) => f(a, b);` is the
// common shape, and treating it as a container makes every later line in the function report the one-liner instead
// of the function it is actually in. A real container's line ends open: `{`, `:`, or a signature still to close.
function isContainerLine(line) {
  const code = String(line).replace(/\/\/.*$/, "").replace(/#.*$/, "").trimEnd();
  if (code.endsWith(";")) return false;
  const balanced = (code.match(/\{/g) ?? []).length === (code.match(/\}/g) ?? []).length;
  if (balanced && !code.endsWith("{") && !code.endsWith(":")) return false;
  return true;
}

export function definitionIndex(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const m = DEF_RE.exec(lines[i]);
    if (!m) continue;
    const g = m.groups;
    const name = g.pyname ?? g.fnname ?? g.clsname ?? g.constname ?? g.methname;
    if (!name) continue;
    // `if (x) {` and friends match the method-shorthand shape; they are blocks, not definitions.
    if (g.methname && KEYWORD_METHODS.has(g.methname)) continue;
    if (!isContainerLine(lines[i])) continue;
    const kind = g.py === "class" || g.clsname ? "class" : g.py === "def" ? "def" : "fn";
    out.push({ name, kind, line: i + 1, indent: g.indent.replace(/\t/g, "    ").length });
  }
  return out;
}

/**
 * The definition enclosing 1-based `line`, with its span — or null when the line sits outside every definition
 * (module-level code, imports, a data table). Containment is by indentation: the nearest PRECEDING definition
 * indented LESS than the line itself, and the span runs to the next definition at that indent or shallower.
 */
export function enclosingDefinition(defs, line, lines) {
  if (!Array.isArray(defs) || defs.length === 0) return null;
  const target = lines?.[line - 1];
  const targetIndent = target == null ? 0 : (/^[\t ]*/.exec(target)?.[0] ?? "").replace(/\t/g, "    ").length;
  let best = null;
  for (const def of defs) {
    if (def.line > line) break;
    if (def.line === line) {
      best = def; // the hit IS the definition line
      continue;
    }
    // A blank/whitespace-only target line has no indentation of its own to compare — fall back to "the nearest
    // preceding definition", which is what a reader would assume.
    if (target != null && target.trim() && targetIndent <= def.indent) continue;
    best = def;
  }
  if (!best) return null;
  const next = defs.find((d) => d.line > best.line && d.indent <= best.indent);
  const end = next ? next.line - 1 : (lines?.length ?? best.line);
  return { name: best.name, kind: best.kind, line: best.line, end: Math.max(best.line, end) };
}

/** The compact one-field rendering a search hit carries: `def build_index (400-431)`. */
export function describeEnclosing(enclosing) {
  if (!enclosing?.name) return null;
  const kind = enclosing.kind === "class" ? "class " : enclosing.kind === "def" ? "def " : "";
  return `${kind}${enclosing.name} (${enclosing.line}-${enclosing.end})`;
}
