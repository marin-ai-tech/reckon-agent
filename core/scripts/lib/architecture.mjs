// SPDX-License-Identifier: AGPL-3.0-or-later
// BACKLOG P3: detect the repo's EXISTING architecture and tell the agent to FOLLOW it (consistency beats
// introducing a foreign pattern) — the active "detect & follow" the proposal asks for, and the lever for the
// cross-repo / unfamiliar-code frontier (FH3). Web-researched caveat (Agent-README study): an auto-GENERATED
// architecture doc can HURT (~3% lower success, +20% cost) unless it is SHORT and limited to high-signal,
// non-inferable facts — so this stays lean (path-signal detection, a few lines, named style only when
// confident) and leads with the facts the campaign actually got wrong (dual-backend parity, god-file growth).
// Risk to avoid is OVER-ENGINEERING: the directive explicitly allows "no new pattern" (YAGNI/KISS).

import fs from "node:fs";
import path from "node:path";
import { IGNORE_DIRS } from "./scan-filters.mjs";
import { detectDualBackend } from "./backend-scope.mjs";

const JS_SRC_RE = /\.[cm]?[jt]sx?$/i;
const JS_TEST_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const PY_TEST_RE = /^test_.*\.py$|_test\.py$/i;

function truncate(text, max) {
  const s = String(text ?? "");
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

// RECKON_ARCH=0/false/off disables architecture detection.
export function architectureEnabled(env = process.env) {
  return !/^(0|false|off)$/i.test(String(env?.RECKON_ARCH ?? "").trim());
}

// Infer the project's dominant architecture from cheap PATH signals (dir names + file basenames). Bounded.
// Conservative: returns null unless there is a confident signal (a known style OR dual-backend), so we never
// inject a misleading guess. No heavy content reads — keep it deterministic and cheap.
export function detectArchitecture(workspaceRoot, { maxEntries = 6000 } = {}) {
  const dirNames = new Set();
  const baseNames = [];
  let jsSrc = 0, pySrc = 0, nodeTest = 0, pyTest = 0, sysFiles = 0, scanned = 0;

  const walk = (abs, depth) => {
    if (depth > 4 || scanned > maxEntries) return;
    let entries;
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (scanned > maxEntries) return;
      const name = e.name;
      const lower = name.toLowerCase();
      if (e.isDirectory()) {
        if (IGNORE_DIRS.has(name) || name.startsWith(".")) continue;
        dirNames.add(lower);
        walk(path.join(abs, name), depth + 1);
      } else if (e.isFile()) {
        scanned += 1;
        if (/\.py$/i.test(lower)) {
          pySrc += 1;
          if (PY_TEST_RE.test(lower)) pyTest += 1;
        } else if (JS_SRC_RE.test(lower)) {
          jsSrc += 1;
          if (JS_TEST_RE.test(lower)) nodeTest += 1;
        }
        if (/(?:^|[^a-z])system\.(?:[cm]?[jt]s|py)$/i.test(lower)) sysFiles += 1;
        if (baseNames.length < 4000) baseNames.push(lower);
      }
    }
  };
  walk(workspaceRoot, 0);

  const has = (...names) => names.some((n) => dirNames.has(n));
  // FEEDBACK (field, reported twice by the same operator): this was `jsSrc > 0 && pySrc > 0` — PRESENCE, not
  // proportion — so a Python desktop app carrying a `qa-sandbox/` with two .js files was announced as a
  // "dual Node+Python" architecture, injected as a directive, and repeated by the model as a finding about
  // the operator's project. The run's own numbers in that log were 420 Python tests against ONE JS test. A
  // dual backend is a claim about BALANCE: the smaller side must be a real share of the larger, not a
  // sighting. The counts ride along in the signals, so a wrong claim is obvious at a glance instead of
  // needing an operator to know better.
  const minSrc = Math.min(jsSrc, pySrc);
  const maxSrc = Math.max(jsSrc, pySrc);
  // Balanced languages alone also describe unrelated asset/build utilities. Use the same runtime
  // mirror evidence as acceptance guidance, so two independent detectors cannot contradict each other.
  const dualBackend = minSrc > 0 && minSrc * 5 >= maxSrc && detectDualBackend(workspaceRoot, { maxEntries }).dual;
  const signals = [];
  if (dualBackend) signals.push(`dual backend: ${jsSrc} JS / ${pySrc} PY source files`);
  const archDirs = []; // the directory names that DEFINE the detected style (used for change-engagement, FEEDBACK MD)
  const noteDir = (...names) => {
    for (const n of names) if (dirNames.has(n) && !archDirs.includes(n)) archDirs.push(n);
  };
  let style = null;

  if (has("components", "component") && has("systems", "system")) {
    style = "ECS";
    signals.push("components/ + systems/");
    noteDir("components", "component", "systems", "system");
  } else if (has("models") && has("views") && has("controllers")) {
    style = "MVC";
    signals.push("models/ + views/ + controllers/");
    noteDir("models", "views", "controllers");
  } else if (has("ports") && has("adapters")) {
    style = "hexagonal (ports/adapters)";
    signals.push("ports/ + adapters/");
    noteDir("ports", "adapters");
  } else if (has("controllers", "controller") && has("services", "service", "repositories", "repository")) {
    style = "layered";
    signals.push("controllers/ + services|repositories/");
    noteDir("controllers", "controller", "services", "service", "repositories", "repository");
  }
  if (!style && sysFiles >= 3) {
    style = "ECS";
    signals.push(`${sysFiles} *System files`);
  }
  if (!style) {
    const hasServer = baseNames.some((b) => /^server\.[cm]?[jt]s$/.test(b));
    const hasClient = baseNames.includes("index.html") || baseNames.some((b) => /^app\.[cm]?[jt]s$/.test(b)) || dirNames.has("public");
    if (hasServer && hasClient) {
      style = "client-server (HTTP server + web client)";
      signals.push("server.* + web client");
    }
  }

  const testIdiom =
    nodeTest > 0 && pyTest > 0 ? "node:test + pytest" : nodeTest > 0 ? "node:test" : pyTest > 0 ? "pytest" : null;

  if (!style && !dualBackend) return null; // not confident -> inject nothing (avoid a misleading guess)
  return { style, dualBackend, testIdiom, signals, dirs: archDirs };
}

// FEEDBACK MD (V10): the architecture is detected from the WHOLE repo, so on a warm-start / cross-domain build the
// footer claimed the change "followed" an architecture (e.g. "ECS, dual Node+Python") the standalone build never
// touched — the footer echoed warm-start priors rather than what was built. This decides whether the RUN'S changed
// files actually ENGAGED the detected architecture, so the footer can tell "followed it" from "detected but not
// followed (new/standalone code)". Positive signals only: a change under an architecture directory, OR (for a
// dual-backend repo) a change that actually spans BOTH backends. Returns false when nothing was built.
// FEEDBACK (QA v3.24 appendix — the classifier contradicted itself in one run): a PYTHON-only cleanup
// (editing the existing prototypes.py + adding a unittest test exactly like the repo's other 84) was
// judged "did not follow it (new/standalone code)" because the dual-backend rule demanded the change
// span BOTH backends and the arch-dir rule missed. The tester's rule: judge by the LANGUAGE of the
// touched files — on a repo whose architecture is literally "dual Node+Python", every single-side
// change would otherwise misread forever. The strongest signal is simpler still: a run that MODIFIED a
// pre-existing file engaged the existing structure by definition — only an all-new-files change (the
// V10 standalone-build case this check exists for) still needs the dir/dual-span rules.
export function architectureEngagedByChanges(archInfo, changedFiles, { createdFiles } = {}) {
  if (!archInfo) return false;
  const norm = (f) => String(f ?? "").toLowerCase().replace(/\\/g, "/");
  const files = (Array.isArray(changedFiles) ? changedFiles : []).map(norm).filter(Boolean);
  if (files.length === 0) return false;
  if (Array.isArray(createdFiles)) {
    const created = new Set(createdFiles.map(norm));
    if (files.some((f) => !created.has(f))) return true; // edited a pre-existing file -> engaged
  }
  if (archInfo.dualBackend) {
    const hasJs = files.some((f) => /\.[cm]?[jt]sx?$/.test(f));
    const hasPy = files.some((f) => /\.py$/.test(f));
    if (hasJs && hasPy) return true; // the change mirrored across both backends
  }
  if (Array.isArray(archInfo.dirs) && archInfo.dirs.length) {
    if (files.some((f) => f.split("/").some((seg) => archInfo.dirs.includes(seg)))) return true;
  }
  return false;
}

// A SHORT, high-signal preamble telling the agent to follow the detected architecture, leading with the facts
// the campaign actually got wrong (dual-backend parity, god-file growth) and an explicit anti-over-engineering
// line. "" when nothing confident was detected.
export function renderArchitecturePreamble(arch) {
  if (!arch || (!arch.style && !arch.dualBackend)) return "";
  const lines = [
    "PROJECT ARCHITECTURE (detected — FOLLOW the existing structure; matching it beats introducing a new pattern):"
  ];
  if (arch.style) {
    lines.push(
      `- Pattern: ${arch.style}${arch.signals?.length ? ` (from ${arch.signals.join(", ")})` : ""} — add new ` +
        "functionality the way this pattern already does it, not as a foreign structure."
    );
  }
  if (arch.dualBackend) {
    lines.push(
      "- DUAL BACKEND: logic is mirrored in BOTH Node (JS) and Python — a change in one backend MUST be " +
        "mirrored AND tested in the other."
    );
  }
  if (arch.testIdiom) lines.push(`- Tests use ${arch.testIdiom} — match the existing idiom.`);
  lines.push(
    "- Put NEW functionality in its own cohesive module (a new component/system/file), not a god-file " +
      "(SRP/OCP). Do NOT add a new pattern or abstraction unless the task genuinely needs new structure — " +
      "otherwise keep it simple (YAGNI/KISS)."
  );
  return truncate(lines.join("\n"), 800);
}

// P3 (tester — architecture-pattern catalog + SOLID): when NO architecture is detected, there is nothing to
// "follow", so for genuinely-new-structure work (a tdd/ddd feature) offer a pattern CATALOG as a LENS, not a
// mandate. The tester's explicit risk is OVER-ENGINEERING, so restraint leads (YAGNI first; most features need
// no pattern). Only for new-feature methodologies — a bugfix/reproduce against existing code gets nothing.
const NEW_FEATURE_METHODS = new Set(["tdd", "ddd"]);
export function renderDesignPatternPreamble(methodId) {
  if (!NEW_FEATURE_METHODS.has(methodId)) return "";
  return [
    "DESIGN (no existing architecture detected — you may be adding new structure). A LENS, not a mandate:",
    "- Prefer the SIMPLEST thing that works — MOST features need NO new pattern (YAGNI/KISS). Over-engineering is",
    "  the main risk; do not add a pattern the task doesn't need.",
    "- If the structure GENUINELY needs it, pick ONE fitting pattern and apply it consistently: layered / hexagonal",
    "  (ports-adapters) / event-driven / CQRS / ECS for the macro shape; a GoF pattern for an object-level need.",
    "- Keep SOLID as a lens (SRP/OCP first); put new functionality in its own cohesive module, never a god-file."
  ].join("\n");
}

// A compact summary for the log + footer + payload (observability — validate it fired on cross-repo runs).
export function architectureSummary(arch) {
  if (!arch || (!arch.style && !arch.dualBackend)) return null;
  const bits = [];
  if (arch.style) bits.push(arch.style);
  if (arch.dualBackend) bits.push("dual Node+Python");
  if (arch.testIdiom) bits.push(arch.testIdiom);
  return {
    style: arch.style ?? null,
    dualBackend: Boolean(arch.dualBackend),
    label: bits.join(", "),
    dirs: Array.isArray(arch.dirs) ? arch.dirs : []
  };
}
