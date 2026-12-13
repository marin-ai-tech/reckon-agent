// SPDX-License-Identifier: AGPL-3.0-or-later
// Quote-integrity check for structured review findings (hyperresearch-inspired: a quote that does not
// exist verbatim in the source is not allowed to ship). Review agents' classic failure is the PHANTOM
// ANCHOR — a finding citing a file, a line range, or "quoted code" that does not exist at the cited
// place, which a reader then wastes time chasing. This module verifies each finding's anchors against
// the actual tree and reports what could not be confirmed. Advisory: findings are ANNOTATED, never
// dropped — a real issue with a sloppy citation still deserves attention, flagged as unverified.
import fs from "node:fs";
import path from "node:path";

import { getFileAtRef } from "./git.mjs";

// Inline `code` spans and ```fenced blocks``` quoted in a finding's prose.
const FENCED_RE = /```[a-zA-Z0-9_-]*\n([\s\S]*?)```/g;
const INLINE_RE = /`([^`\n]+)`/g;

export function extractQuotedSnippets(text) {
  const out = [];
  const s = String(text ?? "");
  for (const m of s.matchAll(FENCED_RE)) {
    if (m[1]) out.push(m[1]);
  }
  // Strip fenced blocks before scanning inline spans so a fence's body isn't double-counted.
  for (const m of s.replace(FENCED_RE, "").matchAll(INLINE_RE)) {
    if (m[1]) out.push(m[1]);
  }
  return out;
}

// Whitespace-insensitive matching: the model reflows indentation/line breaks when quoting; that is
// not a lie. Collapse every whitespace run to a single space on both sides before comparing.
export function normalizeForMatch(text) {
  return String(text ?? "").replace(/\s+/g, " ").trim();
}

// Only multi-token, statement-looking snippets are checked. A bare identifier (`myFunc`), a path, or
// a flag name is prose decoration — trivially "present" or never meant as a verbatim quote — and
// checking those would drown real phantom quotes in false positives.
export function snippetWorthChecking(snippet) {
  const norm = normalizeForMatch(snippet);
  if (norm.length < 12) return false;
  if (!/[ ={}();.,:[\]]/.test(norm)) return false; // single token — an identifier, not a statement
  if (/^[\w./\\-]+$/.test(norm)) return false; // a path or dotted name, however long
  // FEEDBACK (QA v3.3 §2): a truth-table ILLUSTRATION (`!true && !false`) is an evaluation the critic
  // wrote, not a quote from the tree — stripping literals/operators leaves no identifier, so skip it.
  if (norm.replace(/\b(?:true|false|null|undefined|NaN)\b/gi, "").replace(/[\s!&|()<>=+\-*/%.,;:'"«»?[\]{}\d]/g, "").length === 0) {
    return false;
  }
  return true;
}

/**
 * Verify one parsed review (schemas/review-output.schema.json shape) against the tree.
 * `io`: { fileExists(rel) -> bool, readFile(rel) -> string|null, readFileOld?(rel) -> string|null }.
 * FEEDBACK (QA v3.3 §2): in a DIFF review a finding legitimately quotes the REMOVED original (the
 * revert target) — absent from the working tree by definition. `readFileOld` supplies the pre-change
 * side; a file/line/quote that holds on EITHER side is a valid anchor, not a phantom. Without
 * `readFileOld` the behavior is the original tree-only check (the injectable-test path).
 * Returns { checked, flagged: [{ index, file, reasons: [...] }] }; flagged is empty when all anchors hold.
 */
export function checkReviewIntegrity(review, io) {
  const findings = Array.isArray(review?.findings) ? review.findings : [];
  const flagged = [];
  const readOld = typeof io.readFileOld === "function" ? io.readFileOld : () => null;
  findings.forEach((finding, index) => {
    const reasons = [];
    const file = typeof finding?.file === "string" ? finding.file.trim() : "";
    let content = null;
    let oldContent = null;
    if (file) {
      content = io.fileExists(file) ? io.readFile(file) : null;
      oldContent = readOld(file);
    }
    if (!file || (content == null && oldContent == null)) {
      reasons.push(`cited file not found in the reviewed tree: ${file || "(empty)"}`);
    } else {
      const lineCounts = [content, oldContent].filter((c) => c != null).map((c) => c.split("\n").length);
      const maxLines = Math.max(...lineCounts);
      const start = Number(finding?.line_start);
      const end = Number(finding?.line_end);
      if (Number.isFinite(start) && start > maxLines) {
        reasons.push(`cited line range ${start}-${Number.isFinite(end) ? end : start} is beyond the file's ${maxLines} lines`);
      }
      const haystacks = [content, oldContent].filter((c) => c != null).map((c) => normalizeForMatch(c));
      const quoted = [finding?.title, finding?.body, finding?.recommendation].flatMap((t) => extractQuotedSnippets(t));
      const missing = quoted.filter((q) => {
        if (!snippetWorthChecking(q)) return false;
        const needle = normalizeForMatch(q);
        return !haystacks.some((h) => h.includes(needle));
      });
      if (missing.length) {
        const shown = normalizeForMatch(missing[0]).slice(0, 60);
        reasons.push(
          `quoted code not found in ${file}: \`${shown}${normalizeForMatch(missing[0]).length > 60 ? "…" : ""}\`` +
            (missing.length > 1 ? ` (+${missing.length - 1} more)` : "")
        );
      }
    }
    if (reasons.length) {
      flagged.push({ index, file, reasons });
    }
  });
  return { checked: findings.length, flagged };
}

// Filesystem+git-backed io over `repoRoot`, refusing any path that escapes it lexically. `ref` is the
// PRE-CHANGE side of the review diff ("HEAD" for a working-tree review; the base ref for a branch one).
function buildFsIo(repoRoot, ref = "HEAD") {
  const root = path.resolve(String(repoRoot ?? "."));
  const resolveInside = (rel) => {
    const abs = path.resolve(root, String(rel ?? ""));
    return abs === root || abs.startsWith(root + path.sep) ? abs : null;
  };
  return {
    fileExists(rel) {
      const abs = resolveInside(rel);
      try {
        return Boolean(abs) && fs.statSync(abs).isFile();
      } catch {
        return false;
      }
    },
    readFile(rel) {
      const abs = resolveInside(rel);
      try {
        return abs ? fs.readFileSync(abs, "utf8") : null;
      } catch {
        return null;
      }
    },
    readFileOld(rel) {
      if (!resolveInside(rel)) {
        return null; // same containment rule for the git side
      }
      try {
        return getFileAtRef(root, ref, String(rel ?? ""));
      } catch {
        return null;
      }
    }
  };
}

/**
 * v3.177.0 (review-debate): the line count of a cited file — the larger of the working tree's and the pre-change
 * side's, so a quote of a removed line is as anchorable as a present one — or null when neither side has the file
 * (or the path escapes the repo). What an `examined` hypothesis of the adversarial-verification accounting is
 * anchored against: a range past the file's last line, or a file that is not there, anchors nothing.
 */
export function fileLineCountFs(repoRoot, rel, options = {}) {
  const io = buildFsIo(repoRoot, options.ref ?? "HEAD");
  const file = typeof rel === "string" ? rel.trim() : "";
  if (!file) return null;
  const counts = [io.fileExists(file) ? io.readFile(file) : null, io.readFileOld(file)]
    .filter((c) => c != null)
    .map((c) => c.split("\n").length);
  return counts.length ? Math.max(...counts) : null;
}

/**
 * v3.177.0 (review-debate): the numbered lines a finding cites, three either side, capped — what the judge reads as the
 * code. Falls back to the pre-change side; "(not available)" when neither has the file or the path escapes the repo.
 */
export function excerptFs(repoRoot, finding, options = {}) {
  const io = buildFsIo(repoRoot, options.ref ?? "HEAD");
  const file = typeof finding?.file === "string" ? finding.file.trim() : "";
  if (!file) return "(not available)";
  const content = (io.fileExists(file) ? io.readFile(file) : null) ?? io.readFileOld(file);
  if (content == null) return "(not available)";
  const lines = content.split(String.fromCharCode(10));
  const start = Math.max(1, (Number(finding.line_start) || 1) - 3);
  const end = Math.min(lines.length, (Number(finding.line_end) || Number(finding.line_start) || 1) + 3);
  return lines
    .slice(start - 1, end)
    .map((l, i) => `${start + i}\t${l}`)
    .join(String.fromCharCode(10))
    .slice(0, options.max ?? 4000);
}

/** Filesystem-backed wrapper: verify against the tree AND the pre-change side (`options.ref`, default HEAD). */
export function checkReviewIntegrityFs(review, repoRoot, options = {}) {
  return checkReviewIntegrity(review, buildFsIo(repoRoot, options.ref ?? "HEAD"));
}

// ---- gap-fetch (hyperresearch): surgical re-anchoring of phantom citations ----------------------
// A finding whose quoted code was NOT found at the cited location often cites REAL code at the WRONG
// place (the model misremembered the file or the line drifted). Instead of regenerating the review,
// search the quote across the candidate files (the changed set) and PATCH the finding's anchor when
// exactly one location matches — patch-never-regenerate applied to the review itself.

// Locate a quote in a file, whitespace-insensitively, by sliding line windows. Returns
// { line_start, line_end } of the first match, plus a count of distinct matches (ambiguity signal).
export function locateSnippet(content, snippet) {
  const lines = String(content ?? "").split("\n");
  const target = normalizeForMatch(snippet);
  if (!target) return { matches: 0 };
  const snippetLines = Math.max(1, String(snippet ?? "").trim().split("\n").length);
  const maxWindow = Math.min(snippetLines + 2, 8);
  // Smallest window that contains the quote = the tightest anchor; distinct start lines at that
  // window size = the ambiguity count (2+ means the quote is duplicated — don't guess).
  for (let window = 1; window <= maxWindow; window += 1) {
    let first = null;
    let matches = 0;
    for (let i = 0; i + window <= lines.length; i += 1) {
      if (normalizeForMatch(lines.slice(i, i + window).join("\n")).includes(target)) {
        matches += 1;
        if (!first) first = { line_start: i + 1, line_end: i + window };
      }
    }
    if (first) return { ...first, matches };
  }
  return { matches: 0 };
}

/**
 * Gap-fetch pass: for each finding flagged by checkReviewIntegrity, try to re-anchor its first
 * checkable quote across `candidateFiles`. Exactly ONE file matching -> the finding is surgically
 * patched (file + line range corrected, provenance note appended). Ambiguous or missing -> left
 * flagged for the human. Returns { review, reanchored, integrity } with a FRESH integrity result.
 */
export function reanchorFindings(review, io, candidateFiles = []) {
  const before = checkReviewIntegrity(review, io);
  if (before.flagged.length === 0) {
    return { review, reanchored: [], integrity: before };
  }
  const findings = (Array.isArray(review?.findings) ? review.findings : []).map((f) => ({ ...f }));
  const reanchored = [];
  for (const flag of before.flagged) {
    const finding = findings[flag.index];
    if (!finding) continue;
    const quotes = [finding.title, finding.body, finding.recommendation]
      .flatMap((t) => extractQuotedSnippets(t))
      .filter((q) => snippetWorthChecking(q));
    if (quotes.length === 0) continue;
    const quote = quotes[0];
    const hits = [];
    for (const file of candidateFiles) {
      if (typeof file !== "string" || !io.fileExists(file)) continue;
      const content = io.readFile(file);
      if (content == null) continue;
      const loc = locateSnippet(content, quote);
      if (loc.matches > 0) hits.push({ file, ...loc });
      if (hits.length > 1) break; // already ambiguous — stop scanning
    }
    if (hits.length !== 1 || hits[0].matches > 1) continue; // none or ambiguous: leave flagged
    const hit = hits[0];
    const from = `${finding.file}:${finding.line_start}-${finding.line_end}`;
    finding.file = hit.file;
    finding.line_start = hit.line_start;
    finding.line_end = hit.line_end;
    finding.body = `${finding.body ?? ""}\n[gap-fetch: re-anchored — originally cited ${from}, the quoted code lives here]`;
    reanchored.push({ index: flag.index, from, to: `${hit.file}:${hit.line_start}-${hit.line_end}` });
  }
  const patched = { ...review, findings };
  return { review: patched, reanchored, integrity: checkReviewIntegrity(patched, io) };
}

/** Filesystem-backed gap-fetch over `repoRoot` (same containment + both-sides rules as checkReviewIntegrityFs). */
export function reanchorFindingsFs(review, repoRoot, candidateFiles = [], options = {}) {
  return reanchorFindings(review, buildFsIo(repoRoot, options.ref ?? "HEAD"), candidateFiles);
}

/** One-line-per-finding lookup for the renderer: index -> "reason; reason". */
export function integrityNotesByIndex(integrity) {
  const map = new Map();
  for (const f of integrity?.flagged ?? []) {
    map.set(f.index, f.reasons.join("; "));
  }
  return map;
}
