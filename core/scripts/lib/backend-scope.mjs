// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (field testing in Cursor): a run on a SINGLE-language project logged that cross-backend parity
// testing was on, and — worse than the log line — was handed the integration/parity directive telling it to
// assert parity across two backends that do not exist.
//
// The cause was the predicate, which asked the PROSE:
//
//     /\b(python|\.py|both backends?|parity|mirror)\b/i.test(prompt)
//
// A bare `python` anywhere in the brief made a project dual-backend. Reproduced on realistic briefs: five of
// seven single-language prompts tripped it — "add a retry to the python client", "fix the import in utils.py",
// "mirror the sidebar layout", "check bit parity in the checksum", "upgrade to Python 3.13". `mirror` and
// `parity` are ordinary English, and naming your language is not a claim about your architecture.
//
// Whether a project has two backends is a FACT ABOUT THE TREE, so it is read from the tree — the same
// discipline as `detectHarnessEntryPoints` (learn the entry point from sibling tests) and the test-collection
// scan (learn the naming convention from the directory). The brief can then SCOPE that fact, never create it:
// no second backend on disk, no cross-backend directive, whatever the wording.
import fs from "node:fs";
import path from "node:path";

// Directory pairs that are the same backend twice, by convention. Checked as a pair — `server/` alone is one
// backend, and `server/` beside `server-py/` is two.
const MIRRORED_DIR_SUFFIXES = ["-py", "-python", "_py", "_python"];
const PY_RE = /\.py$/i;
const JS_RE = /\.[cm]?[jt]sx?$/i;
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "venv", ".venv", "__pycache__", "vendor", "target", ".reckon"]);

/** Only an explicit phrase about backends counts from the prose. Naming a language does not. */
// `\b` is defined on [A-Za-z0-9_], so a Cyrillic letter is a NON-word character and `\bобо` can never match —
// the Russian half of this pattern was dead on arrival. The project idiom for this (see methodology.mjs) is a
// Unicode lookaround, and it is used here for the same reason.
const EXPLICIT_DUAL_RE =
  /\b(?:both\s+backends?|cross[-\s]?backend|dual[-\s]?backend|two\s+backends?)\b|(?<![\p{L}\p{N}_])(?:обо(?:их|им)|оба|двум?)\s+бэкенд\p{L}*(?![\p{L}\p{N}_])/iu;

export function briefNamesBothBackends(taskText) {
  return EXPLICIT_DUAL_RE.test(String(taskText ?? ""));
}

/**
 * Does the workspace actually carry two mirrored backends? Two independent signals, either sufficient:
 *   (a) a directory pair by convention — `server/` + `server-py/`;
 *   (b) mirrored FILES — the same basename as both `.py` and `.mjs/.js/.ts` in sibling trees, at least twice,
 *       because one coincidental pair (`setup.py` beside `setup.js`) is not an architecture.
 * Bounded and fail-closed: an unreadable tree returns false, so an unknown project does not get a directive
 * about a structure nobody could see.
 */
export function detectDualBackend(workspaceRoot, { fsImpl = fs, maxEntries = 4000 } = {}) {
  if (!workspaceRoot) return { dual: false, why: null, evidence: [] };
  let topLevel = [];
  try {
    topLevel = fsImpl.readdirSync(workspaceRoot, { withFileTypes: true });
  } catch {
    return { dual: false, why: null, evidence: [] };
  }
  const dirNames = new Set(topLevel.filter((e) => e.isDirectory() && !SKIP_DIRS.has(e.name)).map((e) => e.name));

  // (a) the conventional pair
  for (const name of dirNames) {
    for (const suffix of MIRRORED_DIR_SUFFIXES) {
      if (!name.endsWith(suffix)) continue;
      const base = name.slice(0, -suffix.length);
      if (base && dirNames.has(base)) {
        return { dual: true, why: `mirrored backend directories \`${base}/\` and \`${name}/\``, evidence: [base, name] };
      }
    }
  }

  // (b) mirrored basenames across the tree
  const pyStems = new Map();
  const jsStems = new Map();
  let seen = 0;
  const walk = (dir, depth) => {
    if (seen >= maxEntries || depth > 4) return;
    let entries = [];
    try {
      entries = fsImpl.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (seen >= maxEntries) return;
      if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
        continue;
      }
      seen += 1;
      const stem = entry.name.replace(/\.[^.]+$/, "").toLowerCase();
      if (PY_RE.test(entry.name)) pyStems.set(stem, full);
      else if (JS_RE.test(entry.name)) jsStems.set(stem, full);
    }
  };
  walk(workspaceRoot, 0);

  const pairs = [];
  for (const [stem, pyPath] of pyStems) {
    const jsPath = jsStems.get(stem);
    // A pair only counts when the two live in DIFFERENT directories: `foo.py` and `foo.js` side by side is a
    // script and its wrapper far more often than it is two backends.
    if (jsPath && path.dirname(jsPath) !== path.dirname(pyPath)) pairs.push(stem);
    if (pairs.length >= 2) break;
  }
  if (pairs.length >= 2) {
    return { dual: true, why: `mirrored implementations for ${pairs.map((s) => `\`${s}\``).join(" and ")}`, evidence: pairs };
  }
  return { dual: false, why: null, evidence: [] };
}

/**
 * The decision the companion makes. The tree is the authority; the brief and the semantic classifier can only
 * agree with it. `scopedTo` (an explicit "python only") turns it off even on a genuinely dual project, because
 * the operator said so.
 */
export function resolveBackendScope({ workspaceRoot, taskText, semanticScope = null, scopedTo = null, detect = detectDualBackend } = {}) {
  if (scopedTo) return { dual: false, why: `the brief scopes this task to ${scopedTo} only`, source: "brief-scope" };
  const tree = detect(workspaceRoot);
  if (!tree.dual) {
    // The honest asymmetry: prose cannot conjure a backend. If the classifier or the brief says "both" and the
    // tree has one, the tree wins and the reason is recorded — that is the whole bug being fixed.
    const claimed = semanticScope === "both" || briefNamesBothBackends(taskText);
    return {
      dual: false,
      why: claimed ? "the brief mentions two backends, but this workspace has only one — no parity directive" : null,
      source: claimed ? "tree-overrides-brief" : "single-backend"
    };
  }
  return { dual: true, why: tree.why, source: "tree" };
}
