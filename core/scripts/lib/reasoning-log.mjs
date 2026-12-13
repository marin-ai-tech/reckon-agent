// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (operator, reading run logs): "it would be useful to see the agent's intermediate reasoning, the way
// Claude and Cursor do."
//
// Two things were wrong, not one.
//
// The log showed a bare `Reasoning...` marker every eighth stream chunk and nothing else, while the run's own
// accounting reported 21,605 reasoning tokens. The content arrives — that marker only fires because
// `reasoning_content` grew — and it was thrown away at the point of display.
//
// And it was thrown away twice: `appendReasoningSection` is called from four places in render.mjs, ALL of them
// review renderers. `renderTaskResult` never called it. So a task run collected every turn's reasoning, carried
// it out as `agentResult.reasoningSummary`, handed it to the renderer — and printed none of it. Reviews showed
// their reasoning; tasks had never shown any.
//
// This module decides what a turn's reasoning looks like in the log. Interleaved, per turn, next to the tool
// call it produced — which is the point: reasoning that arrives in one block at the end cannot be read against
// the decision it explains.

/** How much reasoning reaches the log. `brief` is the default: readable without burying the tool calls. */
export const REASONING_MODES = ["off", "brief", "full"];

const BRIEF_CHARS = 400;

/** RECKON_LOG_REASONING=off|brief|full — anything unrecognised falls back to the default rather than failing. */
export function reasoningLogMode(env = process.env) {
  const raw = String(env?.RECKON_LOG_REASONING ?? "").trim().toLowerCase();
  if (REASONING_MODES.includes(raw)) return raw;
  // Historic boolean spellings, so an operator who guessed gets what they meant.
  if (raw === "1" || raw === "true" || raw === "on" || raw === "yes") return "full";
  if (raw === "0" || raw === "false" || raw === "no") return "off";
  return "brief";
}

/**
 * One turn's reasoning as a log block, or "" when there is nothing to show.
 *
 * `brief` keeps the opening of the thought — where a model states what it is about to do and why — and says how
 * much was elided, so the number is visible rather than the truncation being silent. `full` prints all of it;
 * on a long run that is tens of kilobytes, which is the operator's call to make and not a default.
 */
export function reasoningNote(text, mode = "brief", { iteration = null } = {}) {
  if (mode === "off") return "";
  const raw = String(text ?? "").trim();
  if (!raw) return "";

  const head = iteration == null ? "Reasoning" : `Reasoning (iteration ${iteration})`;
  if (mode === "full") return `${head}:\n${raw}`;

  // Collapse the paragraph breaks a reasoning stream is full of, so a brief note stays one readable block.
  const flat = raw.replace(/\s*\n\s*/g, " ").replace(/ {2,}/g, " ").trim();
  if (flat.length <= BRIEF_CHARS) return `${head}: ${flat}`;

  // Cut on a word boundary rather than mid-token — a truncated identifier reads as a different identifier.
  let cut = flat.slice(0, BRIEF_CHARS);
  const lastSpace = cut.lastIndexOf(" ");
  if (lastSpace > BRIEF_CHARS * 0.6) cut = cut.slice(0, lastSpace);
  const elided = flat.length - cut.length;
  return `${head}: ${cut}… [+${elided} chars — RECKON_LOG_REASONING=full for all of it]`;
}
