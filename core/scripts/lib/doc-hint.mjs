// SPDX-License-Identifier: AGPL-3.0-or-later
import { resolveBoolFlag } from "./env.mjs";
// FEEDBACK (tester GB): the in-loop doc-accuracy finish-hold (FO/FP) fires only when the agent calls finish, so
// a run that ends by BUDGET-EXHAUST (hits the iteration cap) bypasses it entirely and a hallucinated doc ships
// unflagged ("budget-exhaust / self-report" family). Documentation is not covered by the test-gate, so there is
// no objective check — the durable fix is a STRUCTURAL footer the companion emits whenever a run is docs-mostly,
// regardless of HOW it ended. Advisory (docs accuracy can't be gated to a hard pass/fail).

const DOC_FILE_RE = /\.(?:md|mdx|markdown|rst|txt|adoc|asciidoc)$/i;

// Does a path look like a prose/documentation file (vs source or test)?
export function looksLikeDocFile(relPath) {
  return DOC_FILE_RE.test(String(relPath ?? ""));
}

// Returns { docs, changed } when the run's changed NON-TEST files are mostly documentation (at least half, and
// at least one doc), else null. `changed` counts the non-test files considered. Mirrors the agent's in-loop
// `editsAreMostlyDocs` so the structural footer and the finish-hold agree on what "docs-mostly" means.
// Test files are excluded from the denominator so a docs+its-own-test run still reads as docs-mostly.
export function docsMostlyChanged(changedFiles, isTestFile = () => false) {
  const files = (changedFiles ?? []).filter(Boolean).filter((p) => !isTestFile(p));
  if (files.length === 0) return null;
  const docs = files.filter(looksLikeDocFile);
  if (docs.length === 0 || docs.length < Math.ceil(files.length / 2)) return null;
  return { docs: docs.length, changed: files.length };
}

// FEEDBACK GG (budget-exhaust gap): on a docs-mostly run that ended at its iteration budget WITHOUT the in-loop
// doc-accuracy verification ever running, the agent's "complete and verified" self-report is untrustworthy — the
// check was skipped. Such a run is reported NOT DONE (the verification didn't happen), discrediting the claim.
// Operator opt-out for the rare case where unverified docs are acceptable: RECKON_ALLOW_UNVERIFIED_DOCS=1.
export function resolveAllowUnverifiedDocs(env = process.env) {
  return resolveBoolFlag(env, "RECKON_ALLOW_UNVERIFIED_DOCS");
}
