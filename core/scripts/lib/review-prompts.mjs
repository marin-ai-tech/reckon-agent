// SPDX-License-Identifier: AGPL-3.0-or-later
// Prompt/response helpers for the review flows (review / adversarial-review / judge panel). Pure string builders and
// parsers, lifted out of the companion monolith — they take a context/text and return a string or a small object, so
// they belong together and are unit-testable in isolation.

import { loadPromptTemplate, interpolateTemplate } from "./prompts.mjs";
import { DIAGNOSIS_GUIDANCE } from "./diagnosis-guidance.mjs";

export function buildReviewSystemPrompt(target) {
  return [
    "You are a senior code reviewer.",
    DIAGNOSIS_GUIDANCE,
    "Read the repository context below and produce a clear, actionable review.",
    "Focus on correctness, security, edge cases, and material risk. Do not nitpick style.",
    "Cite file paths and line numbers when possible. Be brief but specific.",
    `Target: ${target.label}.`
  ].join(" ");
}

export function buildReviewUserPrompt(context, {focusText=""} = {}) {
  return [
    `Branch: ${context.branch}.`,
    context.summary,
    "",
    context.collectionGuidance,
    "",
    "Repository context:",
    context.content,
    ...(focusText ? ["", "HUMAN REVIEW GOAL (read-only review, no file changes):", focusText] : [])
  ].join("\n");
}

// `rootDir` is the repo root the prompt templates live under (the companion's ROOT_DIR) — passed in so this leaf
// module doesn't have to guess its own location relative to the templates.
export function buildAdversarialReviewPrompt(context, focusText, rootDir) {
  const template = loadPromptTemplate(rootDir, "adversarial-review");
  return DIAGNOSIS_GUIDANCE + "\n\n" + interpolateTemplate(template, {
    REVIEW_KIND: "Adversarial Review",
    TARGET_LABEL: context.target.label,
    USER_FOCUS: focusText || "No extra focus provided.",
    REVIEW_COLLECTION_GUIDANCE: context.collectionGuidance,
    REVIEW_INPUT: context.content
  });
}

export function parseStructuredOutput(rawOutput, fallback = {}) {
  if (!rawOutput) {
    return {
      parsed: null,
      parseError: fallback.failureMessage ?? "DeepSeek did not return a final structured message.",
      rawOutput: rawOutput ?? "",
      ...fallback
    };
  }

  const trimmed = rawOutput.trim();
  const stripped = trimmed.startsWith("```")
    ? trimmed.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "")
    : trimmed;

  try {
    return {
      parsed: JSON.parse(stripped),
      parseError: null,
      rawOutput,
      ...fallback
    };
  } catch (error) {
    return {
      parsed: null,
      parseError: error.message,
      rawOutput,
      ...fallback
    };
  }
}

/**
 * FEEDBACK 3.1 / 3.2: review modes take a static context snapshot. Warn loudly
 * about anything the model did NOT actually see, so "no findings" is never
 * silently confused with "file excluded".
 */
export function buildReviewCoverageNote(context) {
  const lines = [];
  if (Array.isArray(context.excludedFiles) && context.excludedFiles.length > 0) {
    lines.push("⚠ Files excluded from the review context (NOT seen by the model):");
    for (const file of context.excludedFiles) {
      lines.push(`  - ${file.path} — ${file.reason}`);
    }
  }
  if (context.diffOmitted) {
    lines.push("⚠ The change set was too large to inline; the model received a summary, not the full diff.");
  }
  if (lines.length === 0) {
    return "";
  }
  lines.push(
    "",
    "For full coverage: review committed work with `--base <ref>`, or inspect a specific file via " +
      '`/reckon:rescue --read-only "review <file> for ..."` (rescue has read_file tools; review modes do not).'
  );
  return lines.join("\n");
}

export function appendCoverageNote(rendered, note) {
  if (!note) {
    return rendered;
  }
  const base = rendered.endsWith("\n") ? rendered.slice(0, -1) : rendered;
  return `${base}\n\n## Review coverage\n${note}\n`;
}

// A judge panel verdict: parse the model's JSON `{ refuted, reason }`, with a conservative textual fallback — only an
// explicit "refuted: true"-style phrase condemns, so an ambiguous answer never silently kills a finding.
export function parseJudgeVerdict(text) {
  const s = String(text ?? "");
  const m = s.match(/\{[\s\S]*\}/);
  if (m) {
    try {
      const o = JSON.parse(m[0]);
      const refuted = o.refuted === true || /^(true|yes|1)$/i.test(String(o.refuted).trim());
      return { refuted, reason: String(o.reason ?? "").slice(0, 200) };
    } catch {
      /* fall through to the heuristic */
    }
  }
  const refuted = /\b(?:"?refuted"?\s*[:=]\s*(?:true|yes))\b/i.test(s);
  return { refuted, reason: "" };
}
