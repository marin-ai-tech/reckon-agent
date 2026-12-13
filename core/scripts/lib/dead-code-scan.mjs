// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK BI3: a write run can leave dead code that is syntactically valid (so node --check and the
// other structural nets are silent) but semantically useless — e.g. `savedTickMs` declared and reset
// every frame but never read (the restore path used recalcTickMs instead). Catch the common, reliable
// case programmatically: a variable the run NEWLY declares and only ever WRITES (declaration +
// assignments) but never READS in the same file. Structural + advisory, the same HEAD-vs-current move
// as BD1/BE2; conservative so it does not cry wolf on a var that is exported or read elsewhere.

import { stripCommentsAndStrings } from "./code-text.mjs";
import { captureSet } from "./regex-count.mjs";

// The name introduced by a `let`/`const`/`var` declaration. Captures the first declared identifier of
// each statement; comma-lists with initializers (`let a=1, b=2`) only yield `a`, which is fine — a
// missed name is a conservative false negative, never a false positive.
const DECL_RE = /\b(?:let|const|var)\s+([A-Za-z_$][\w$]*)/g;

export function declaredVars(text) {
  if (typeof text !== "string" || !text) return new Set();
  return captureSet(text, DECL_RE);
}

// True when `name` is only ever written (declared / assigned) and never read in `text`. Property
// accesses (`obj.name`) are ignored — they are not this top-level variable.
export function isWriteOnly(text, name) {
  const re = new RegExp(`\\b${name}\\b`, "g");
  let m;
  let reads = 0;
  let total = 0;
  while ((m = re.exec(text)) !== null) {
    const before = text.slice(Math.max(0, m.index - 16), m.index);
    if (/\.\s*$/.test(before)) continue; // property access — not our variable
    total += 1;
    const after = text.slice(m.index + name.length);
    const isDecl = /(?:\b(?:let|const|var)\s+(?:[\w$]+\s*,\s*)*)$/.test(before);
    const assign = /^\s*(=)(?!=)/.test(after); // plain `=` (not ==/=>/===); compound += counts as a read
    if (isDecl || assign) {
      // write-only occurrence
    } else {
      reads += 1;
    }
  }
  return total > 0 && reads === 0;
}

function isExported(text, name) {
  return new RegExp(`\\bexport\\b[^\\n;]*\\b${name}\\b|\\b${name}\\b\\s*:[^\\n]*\\bexports\\b|exports\\.${name}\\b`).test(text);
}

// Variables the run NEWLY declares that are written but never read in the file. Returns a sorted array
// of { name, kind:'variable' }. Best-effort and advisory; a brand-new file (before="") still reports.
// One detector, parameterised. `detectAddedUnusedFunctions` was created by copying `detectAddedUnusedVars` when
// FEEDBACK BL2 extended the scan from variables to functions, and the copy carried the two clauses that keep this
// scanner honest: `before.has(name)` (pre-existing code is not this run's doing) and `isExported` (an exported
// name has callers this file cannot see). Both are FALSE-POSITIVE SUPPRESSORS, and this engine has twice shipped
// a fix for accusing a run of something it did not do. A third kind added by copying a third time would be a
// third place to forget them; here they are stated once and every kind gets them.
function detectAddedUnused(beforeRaw, afterRaw, { declared, isUnused, kind }) {
  // FEEDBACK BV3: strip comments/strings so a name in one isn't read as a declaration/use.
  const beforeText = stripCommentsAndStrings(beforeRaw);
  const afterText = stripCommentsAndStrings(afterRaw);
  const before = declared(beforeText);
  const out = [];
  for (const name of declared(afterText)) {
    if (before.has(name)) continue; // pre-existing — not this run's doing
    if (isExported(afterText, name)) continue; // an exported name has callers this file cannot see
    if (isUnused(afterText, name)) out.push({ name, kind });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function detectAddedUnusedVars(beforeRaw, afterRaw) {
  return detectAddedUnused(beforeRaw, afterRaw, { declared: declaredVars, isUnused: isWriteOnly, kind: "variable" });
}

// FEEDBACK BL2: dead-code-scan only caught write-only VARIABLES; a run also left a declared-but-never-
// called FUNCTION (`spawnMagnetPickup` — magnet spawned inline instead). Extend to functions.
// Names of functions declared in `text`: `function NAME(`, `const NAME = (…) =>`, `const NAME = function`.
const FN_DECL_RE =
  /\bfunction\s+([A-Za-z_$][\w$]*)\s*\(|\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/g;

export function declaredFunctions(text) {
  if (typeof text !== "string" || !text) return new Set();
  return captureSet(text, FN_DECL_RE, (m) => m[1] ?? m[2]);
}

// A function is unused when its name never appears outside its own declaration — neither called
// (`NAME(`) nor passed as a reference (`onClick={NAME}`, `setTimeout(NAME)`). Conservative: any second
// mention at all counts as used.
export function isUncalled(text, name) {
  const re = new RegExp(`\\b${name}\\b`, "g");
  let m;
  let mentions = 0;
  while ((m = re.exec(text)) !== null) {
    const before = text.slice(Math.max(0, m.index - 24), m.index);
    if (/\.\s*$/.test(before)) continue; // a property of the same name, not this function
    mentions += 1;
    if (mentions > 1) return false;
  }
  return mentions === 1; // only its own declaration
}

// Functions the run NEWLY declares that are never called or referenced. { name, kind:'function' }.
export function detectAddedUnusedFunctions(beforeRaw, afterRaw) {
  return detectAddedUnused(beforeRaw, afterRaw, { declared: declaredFunctions, isUnused: isUncalled, kind: "function" });
}

// Combined: write-only variables + never-called functions the run added. { name, kind }.
export function detectAddedDeadCode(beforeText, afterText) {
  return [...detectAddedUnusedVars(beforeText, afterText), ...detectAddedUnusedFunctions(beforeText, afterText)].sort(
    (a, b) => a.name.localeCompare(b.name)
  );
}
