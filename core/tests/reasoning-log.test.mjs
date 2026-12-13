// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (operator, reading run logs): "it would be useful to see the agent's intermediate reasoning, the way
// Claude and Cursor do."
//
// The field log carried this, once per stream poll, and nothing else:
//
//   [2026-08-30T06:41:18.514Z] Reasoning...
//   [2026-08-30T06:41:22.876Z] Generating response...
//
// while the same run's accounting line ended `· 21605 reasoning`. The content was arriving — that marker only
// fires because `reasoning_content` grew — and nothing displayed it.
//
// It was dropped twice. `appendReasoningSection` is called from four places in render.mjs and every one of them
// is a REVIEW renderer; `renderTaskResult` never called it. So a task run collected each turn's reasoning,
// carried it out as `reasoningSummary`, handed it to the renderer, and printed none of it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { reasoningNote, reasoningLogMode, REASONING_MODES } from "../scripts/lib/reasoning-log.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

test("the mode is read from the environment, and an unrecognised value does not break the run", () => {
  assert.equal(reasoningLogMode({}), "brief", "the default shows something, because showing nothing was the bug");
  for (const m of REASONING_MODES) assert.equal(reasoningLogMode({ RECKON_LOG_REASONING: m }), m);
  assert.equal(reasoningLogMode({ RECKON_LOG_REASONING: "FULL" }), "full", "case is not the operator's problem");
  // Boolean spellings an operator would reasonably guess.
  assert.equal(reasoningLogMode({ RECKON_LOG_REASONING: "1" }), "full");
  assert.equal(reasoningLogMode({ RECKON_LOG_REASONING: "0" }), "off");
  assert.equal(reasoningLogMode({ RECKON_LOG_REASONING: "sideways" }), "brief", "a typo must not silence it");
});

test("brief keeps the opening of the thought and SAYS how much it elided", () => {
  const long = "Read EcmClient.java first: the facade defines the HTTP contract. ".repeat(20);
  const note = reasoningNote(long, "brief", { iteration: 7 });
  assert.match(note, /^Reasoning \(iteration 7\): /, "the turn it belongs to, or it cannot be read against a tool call");
  assert.match(note, /Read EcmClient\.java first/, "the opening is where a model states what it is about to do");
  assert.match(note, /\[\+\d+ chars — RECKON_LOG_REASONING=full for all of it\]/, "silent truncation is its own defect");
  assert.ok(note.length < long.length, "and it is actually shorter");
  // Cut on a word boundary: a truncated identifier reads as a different identifier. Checked against the SOURCE
  // — the shown text must be a prefix of it, ending where a space follows — rather than by looking at the last
  // character, which says nothing (a clean cut usually ends on a letter).
  const shown = note.slice(note.indexOf(": ") + 2, note.indexOf("…"));
  const flat = long.replace(/\s+/g, " ").trim();
  assert.ok(flat.startsWith(shown), "what is shown must be the real opening, unaltered");
  assert.equal(flat[shown.length], " ", `cut mid-word: ${JSON.stringify(shown.slice(-24))}`);
});

test("short reasoning is shown whole, with no truncation marker", () => {
  const note = reasoningNote("The gate is red because the import path is wrong.", "brief");
  assert.equal(note, "Reasoning: The gate is red because the import path is wrong.");
  assert.ok(!note.includes("[+"));
});

test("full prints all of it; off prints nothing; empty is nothing in every mode", () => {
  const text = "line one\n\nline two\n\nline three";
  assert.equal(reasoningNote(text, "full"), `Reasoning:\n${text}`, "full is verbatim, paragraph breaks and all");
  assert.equal(reasoningNote(text, "off"), "");
  for (const mode of REASONING_MODES) {
    assert.equal(reasoningNote("", mode), "");
    assert.equal(reasoningNote("   \n  ", mode), "");
    assert.equal(reasoningNote(null, mode), "");
  }
});

test("brief flattens the paragraph breaks a reasoning stream is full of", () => {
  const note = reasoningNote("first thought\n\n\nsecond thought\n   third", "brief");
  assert.equal(note, "Reasoning: first thought second thought third");
});

test("THE WIRING: the agent emits a turn's reasoning where it collects it", () => {
  // A unit test proves the formatter and says nothing about whether anything calls it — which is exactly how
  // `appendReasoningSection` came to exist, be correct, and never run on a task.
  const agent = fs.readFileSync(path.join(ROOT, "core", "scripts", "lib", "agent.mjs"), "utf8");
  const at = agent.indexOf("reasoningSections.push(result.message.reasoning_content)");
  assert.ok(at > 0, "the collection point moved — re-anchor this check");
  const nearby = agent.slice(at, at + 900);
  assert.match(nearby, /reasoningNote\(/, "collecting it without emitting it is the defect this closes");
  // v3.194.0: one source-typed thought also carries the readable log; a second notice would duplicate it.
  assert.match(nearby, /emitMessageEvent\(onProgress, "thought", note, note\)/, "the same callback reaches the typed stream and readable log");
  assert.match(nearby, /iteration: iterations \+ 1/, "tagged with its turn");
  // The mode has to come from a binding that EXISTS here. The first version read a bare `env`, which is not in
  // scope in this function — a ReferenceError on the first reasoning turn, invisible to a unit test of the
  // formatter because a unit test of the formatter never runs the call site.
  assert.match(nearby, /reasoningLogMode\(ctx\.env\)/, "ctx.env is the binding that exists in this scope");
});

test("the task renderer's silence is a stated decision, not an omission", () => {
  // Reviews print their reasoning because that IS their product. A task's product is the diff and the verdict,
  // and a long run's reasoning is tens of kilobytes. The requirement is that the choice is written down, since
  // the previous state was indistinguishable from a bug — and was one.
  const render = fs.readFileSync(path.join(ROOT, "core", "scripts", "lib", "render.mjs"), "utf8");
  const decl = render.indexOf("export function renderTaskResult");
  const preamble = render.slice(Math.max(0, decl - 700), decl);
  assert.match(preamble, /Deliberately NO reasoning section here/);
  assert.match(preamble, /reasoning-log\.mjs/, "and it must point at where the reasoning DOES go");
});

test("the knob is catalogued — an env var the code reads and the catalogue does not know is undocumented", () => {
  const catalog = fs.readFileSync(path.join(ROOT, "core", "scripts", "lib", "config-catalog.mjs"), "utf8");
  assert.match(catalog, /"RECKON_LOG_REASONING"/);
  for (const m of REASONING_MODES) assert.ok(catalog.includes(`"${m}"`), `${m} must be an advertised value`);
});
