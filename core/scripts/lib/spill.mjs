// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM deepseek-harness (`packages/spill`, docs/subsystems/spill.md — "bounded preview and retrieval
// locator"): an oversized tool result is persisted and the model gets a preview plus an opaque handle it can
// retrieve, instead of a truncation that destroys the data.
//
// Our distiller kept a head, a tail and the diagnostic lines it could recognise from the middle — and threw the
// rest away for good. On a gate run that is exactly where the useful part often is: the traceback under a pytest
// summary, the first compiler error of two hundred, the assertion diff. The model could not ask for it, because
// nothing held it any more.
//
// Two differences from dsh, both because of what we already have:
//   * the locator is a WORKSPACE-RELATIVE PATH, not an opaque key — so `read_file` / `search_text` retrieve it with
//     no new tool and no new seam. Workspace containment already covers it (a path under `.reckon/`).
//   * spills land in `.reckon/spill/`, which `computeDiskChanges` and IGNORE_DIRS already exclude, so a spill can
//     never pollute the changed-file set, the NO-OP verdict or a scanner.
// Secrets are redacted BEFORE the write, exactly as they are on the inline surface — a spill the model can read
// back must not be a way around redaction.

import fs from "node:fs";
import path from "node:path";

import { redactSecrets } from "./redact.mjs";

const SPILL_DIRNAME = ".reckon/spill";
const DEFAULT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // a spill outlives its run for post-mortem, not forever

/** `.reckon/spill/<runSlug>` — one directory per run, so a sweep can drop whole runs by age. */
export function spillDirFor(workspaceRoot, runId) {
  return path.join(String(workspaceRoot ?? ""), ...SPILL_DIRNAME.split("/"), safeSegment(runId));
}

function safeSegment(value) {
  const s = String(value ?? "run").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return s.slice(0, 48) || "run";
}

/**
 * Persist `content` for later retrieval and return the model-facing reference.
 * Returns null on ANY failure — a spill that cannot be written falls back to the inline result (dsh's rule:
 * "save failures gracefully fall back to inline results rather than failing the tool call").
 */
export function saveSpill(workspaceRoot, { runId, tool, label, content, seq } = {}) {
  const text = typeof content === "string" ? content : String(content ?? "");
  if (!workspaceRoot || !text) return null;
  try {
    const dir = spillDirFor(workspaceRoot, runId);
    fs.mkdirSync(dir, { recursive: true });
    // A self-ignoring artifact directory: `.reckon/` itself is committable (skills live there), spills are not.
    const ignore = path.join(dir, "..", ".gitignore");
    if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, "*\n", "utf8");
    const name = `${String(seq ?? 1).padStart(3, "0")}-${safeSegment(tool || "tool")}${label ? `-${safeSegment(label)}` : ""}.txt`;
    const abs = path.join(dir, name);
    const redacted = redactSecrets(text);
    fs.writeFileSync(abs, redacted, { encoding: "utf8", mode: 0o600 });
    const locator = path
      .relative(String(workspaceRoot), abs)
      .split(path.sep)
      .join("/");
    return { locator, bytes: Buffer.byteLength(redacted, "utf8") };
  } catch {
    return null;
  }
}

/**
 * The line that replaces what was dropped. It sits AT the elision, names the byte count and tells the model the
 * two tools that read it back — a locator nobody knows how to use is the same as no locator.
 */
export function spillNote(ref, { elidedChars = 0 } = {}) {
  if (!ref?.locator) {
    return elidedChars > 0 ? `...[${elidedChars} chars elided]` : "";
  }
  const kb = ref.bytes >= 1024 ? `${Math.round(ref.bytes / 1024)} KB` : `${ref.bytes} B`;
  return (
    `...[${elidedChars} chars elided — the FULL output (${kb}) was saved to \`${ref.locator}\`: ` +
    "`read_file` it (use offset/limit) or `search_text` it for the part you need]"
  );
}

/** Drop spill directories older than `maxAgeMs`. Best-effort; never throws. */
export function sweepSpills(workspaceRoot, maxAgeMs = DEFAULT_MAX_AGE_MS, now = Date.now()) {
  let removed = 0;
  try {
    const root = path.join(String(workspaceRoot ?? ""), ...SPILL_DIRNAME.split("/"));
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const abs = path.join(root, entry.name);
      try {
        if (now - fs.statSync(abs).mtimeMs <= maxAgeMs) continue;
        fs.rmSync(abs, { recursive: true, force: true });
        removed += 1;
      } catch {
        /* a locked/vanished directory is not worth failing a run over */
      }
    }
  } catch {
    return removed; // no spill root yet — nothing to sweep
  }
  return removed;
}
