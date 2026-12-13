// SPDX-License-Identifier: AGPL-3.0-or-later
// STANDING CONSTRAINTS A RUN HIT (the handoff's `## Decisions & constraints`, finally filled).
//
// `buildHandoffPlan` has taken a `decisions` parameter since it was written, and the only call site never passed
// one — so the section rendered `- (none recorded)` on every handoff ever produced. A header that says "none
// recorded" claims we looked.
//
// THE DISTINCTION THIS MODULE EXISTS TO HOLD, and it is the whole reason this is not just more of the failure
// ledger (v3.50.0):
//
//   failure ledger  — what the run TRIED that did not work.  "old_string not found in src/game.js"
//   constraints     — a RULE that will still be in force next time.  "src/oracle_test.py is off-limits"
//
// A fresh loop re-seeded from the handoff will walk into the same fence and pay for it again. The dead ends it
// already gets; the fences it did not.
//
// WHAT IS DELIBERATELY EXCLUDED, because carrying it would mislead the next run:
//   * phase refusals ("Planning phase: …") — gone by the time the run ends;
//   * mode refusals ("Workspace is read-only", patch-only) — properties of THAT invocation, and a resume may not
//     share them, so stating them as constraints would be false;
//   * attempt failures (a missed anchor, a missing file, a truncation guard) — those are the ledger's job.

// Each pattern maps a refusal to the standing rule behind it. `constraint` returns the line the handoff carries;
// returning null means "recognised, but not a standing rule" so a pattern can decline without a second list.
const POLICY_RULES = [
  {
    id: "off-limits",
    // v3.168.0: the refusal names what protected the path — "the brief: «…»" or RECKON_PROTECT_PATHS.
    re: /^Refusing to edit "([^"]+)": (?:the brief(?::\s*«[^»]*»)?|RECKON_PROTECT_PATHS) marks it OFF-LIMITS/i,
    constraint: (m) => `\`${m[1]}\` is OFF-LIMITS (a judging probe / oracle / gate file) — solve the task without editing it.`
  },
  {
    id: "blocked-command",
    // "Command blocked by safety policy: <why>." and "Command blocked (<level> target): <reason>"
    re: /^Command blocked(?: by safety policy| \(([^)]+)\))?: (.+)$/i,
    constraint: (m) => {
      const why = String(m[2] ?? "").replace(/\s+/g, " ").trim().replace(/\.$/, "");
      const kind = m[1] ? ` (${m[1]})` : "";
      return `A command was refused by policy${kind}: ${why}. It will be refused again — use a different approach.`;
    }
  },
  {
    id: "outside-workspace",
    re: /^Path escapes workspace: (.+)$/i,
    constraint: (m) => `\`${String(m[1]).trim()}\` is outside the workspace — nothing there can be read or written.`
  },
  {
    id: "charset",
    re: /^Write rejected: this content puts a raw (control character|bidirectional control character) (U\+[0-9A-F]{4})/i,
    constraint: (m) => `Raw ${m[1]}s (${m[2]}) are refused in source — write the escape sequence instead.`
  },
  // Recognised and deliberately NOT carried: these are true of that invocation, not of the project.
  { id: "phase", re: /^Planning phase:/i, constraint: () => null },
  { id: "mode", re: /^Workspace is read-only\.|may only CREATE new files in this mode/i, constraint: () => null }
];

const MAX_CONSTRAINTS = 40; // a bound on the store; the handoff renders far fewer

/**
 * The standing rule behind one refusal, or null when the error is an attempt failure, a phase/mode refusal, or
 * anything else this module does not recognise. Recognising nothing is the common case and is correct: inventing
 * a "constraint" out of an unclassified error would put guesses into a document meant to carry facts.
 */
export function classifyPolicyRefusal(errorText) {
  const text = String(errorText ?? "").trim();
  if (!text) return null;
  for (const rule of POLICY_RULES) {
    const m = rule.re.exec(text);
    if (!m) continue;
    const constraint = rule.constraint(m);
    return constraint ? { id: rule.id, constraint } : null;
  }
  return null;
}

/** Record a refusal into a run-scoped Map keyed by the constraint text, so a rule hit ten times is one line. */
export function recordPolicyRefusal(store, errorText) {
  if (!(store instanceof Map)) return false;
  const hit = classifyPolicyRefusal(errorText);
  if (!hit) return false;
  const existing = store.get(hit.constraint);
  if (existing) {
    existing.count += 1;
    return true;
  }
  if (store.size >= MAX_CONSTRAINTS) return false;
  store.set(hit.constraint, { id: hit.id, constraint: hit.constraint, count: 1 });
  return true;
}

/**
 * The lines the handoff carries: most-repeated first (a fence the run kept walking into is the one worth naming),
 * ties in first-seen order, bounded. A count rides along only when the run hit the same rule more than once.
 */
export function policyConstraintLines(store, { max = 6 } = {}) {
  const all = store instanceof Map ? [...store.values()] : [];
  return [...all]
    .sort((a, b) => b.count - a.count)
    .slice(0, max)
    .map((c) => (c.count > 1 ? `${c.constraint} (hit ${c.count}×)` : c.constraint));
}
