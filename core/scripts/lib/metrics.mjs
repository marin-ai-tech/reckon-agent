// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK ET (extended, operator design): keep a stored baseline of the project's QUANTITATIVE metrics (plus
// a human-maintained QUALITATIVE notes section) so the agent is told the current state and asked not to
// worsen it — ideally improve it. Tracked: largest file (lines) + total LOC + code-file count + per-backend
// test counts. Advisory only: a regression (largest file grew, a test count dropped) is surfaced in the
// footer and to the agent, never a hard failure (a legitimate large feature can grow the numbers). Stored at
// `.reckon/metrics.json`; the `notes` array is preserved across updates for the human to edit.

import fs from "node:fs";
import { countMatches } from "./regex-count.mjs";
import path from "node:path";
import { CODE_FILE_RE as CODE_RE, IGNORE_DIRS } from "./scan-filters.mjs";

const METRICS_PATH = path.join(".reckon", "metrics.json");
const JS_TEST_RE = /(?:^|[\/\\])(?:tests?|__tests__|spec|specs)[\/\\]|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const PY_TEST_RE = /(?:^|[\/\\])test_[^\/\\]+\.py$|_test\.py$|(?:^|[\/\\])tests?[\/\\].*\.py$/i;

function metricsFilePath(workspaceRoot) {
  return path.join(workspaceRoot, METRICS_PATH);
}

// Walk the workspace's code files and compute size + test-count metrics. Bounded (ignore dirs + a file cap)
// so it stays cheap even on a large repo. Pure-ish (reads disk, no writes).
export function computeProjectMetrics(workspaceRoot, { maxFiles = 8000 } = {}) {
  let files = 0;
  let loc = 0;
  let jsTests = 0;
  let pyTests = 0;
  let maxFile = { path: null, lines: 0 };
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
      } else if (e.isFile() && CODE_RE.test(name)) {
        scanned += 1;
        if (scanned > maxFiles) return;
        let content;
        try {
          content = fs.readFileSync(path.join(absDir, name), "utf8");
        } catch {
          continue;
        }
        const lineCount = content.split(/\r?\n/).length;
        files += 1;
        loc += lineCount;
        if (lineCount > maxFile.lines) maxFile = { path: relPath, lines: lineCount };
        if (/\.py$/i.test(name)) {
          if (PY_TEST_RE.test(relPath)) pyTests += countMatches(content, [/^[ \t]*def\s+test_\w+\s*\(/gm]);
        } else if (JS_TEST_RE.test(relPath)) {
          jsTests += countMatches(content, [/^[ \t]*(?:test|it)\s*\(/gm]);
        }
      }
    }
  };
  walk(workspaceRoot, "");
  return { files, loc, maxFile, tests: { js: jsTests, py: pyTests } };
}

export function loadMetrics(workspaceRoot) {
  try {
    return JSON.parse(fs.readFileSync(metricsFilePath(workspaceRoot), "utf8"));
  } catch {
    return null;
  }
}

// Persist the computed metrics, PRESERVING the human-edited `notes` (qualitative section) from any existing
// file. Best-effort: a write failure is swallowed (metrics are advisory).
export function saveMetrics(workspaceRoot, metrics) {
  const prev = loadMetrics(workspaceRoot);
  const notes = Array.isArray(prev?.notes) ? prev.notes : [];
  const payload = { ...metrics, notes };
  try {
    fs.mkdirSync(path.dirname(metricsFilePath(workspaceRoot)), { recursive: true });
    fs.writeFileSync(metricsFilePath(workspaceRoot), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  } catch {
    /* advisory — never fail the run on a metrics write */
  }
  return payload;
}

// Compare a before/after metrics pair and return human-readable regressions (things this run WORSENED).
// LOC growth alone is NOT a regression (a real feature adds code); we flag the largest file growing and any
// test-count drop — the signals the operator wants held or improved.
export function compareMetrics(before, after) {
  if (!before || !after) return [];
  const out = [];
  if ((after.maxFile?.lines ?? 0) > (before.maxFile?.lines ?? 0)) {
    out.push(
      `largest file grew ${before.maxFile?.lines ?? 0} → ${after.maxFile.lines} lines (${after.maxFile.path}) — ` +
        "consider splitting new concerns into their own module"
    );
  }
  if ((after.tests?.js ?? 0) < (before.tests?.js ?? 0)) {
    out.push(`Node test count dropped ${before.tests.js} → ${after.tests.js}`);
  }
  if ((after.tests?.py ?? 0) < (before.tests?.py ?? 0)) {
    out.push(`Python test count dropped ${before.tests.py} → ${after.tests.py}`);
  }
  return out;
}

// A compact preamble telling the agent the current metrics + the don't-worsen rule, plus any qualitative
// notes. `notes` is the human-maintained array from the stored file.
export function renderMetricsPreamble(metrics, notes = []) {
  if (!metrics) return "";
  const m = metrics;
  const parts = [
    "Current project metrics — do NOT worsen them, ideally improve them:",
    `- largest file: ${m.maxFile?.path ?? "n/a"} (${m.maxFile?.lines ?? 0} lines)`,
    `- code files: ${m.files ?? 0}; total LOC: ${m.loc ?? 0}`,
    `- tests: Node ${m.tests?.js ?? 0} · Python ${m.tests?.py ?? 0}`,
    "Keep the largest file from growing (split new concerns into new files) and NEVER reduce the test counts."
  ];
  if (Array.isArray(notes) && notes.length > 0) {
    parts.push(`Project notes (qualitative): ${notes.join("; ")}`);
  }
  return parts.join("\n");
}

// Disabled with RECKON_METRICS=0 (on by default) — a very large repo can turn the walk off.
export function metricsEnabled(env = process.env) {
  return !/^(0|false|off)$/i.test(String(env?.RECKON_METRICS ?? "").trim());
}
