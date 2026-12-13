// SPDX-License-Identifier: AGPL-3.0-or-later
// The directive prose the engine injects into the model's cacheable prefix, stored as TEXT rather than as JS
// string arrays.
//
// Why this is worth a module. The directive is the single largest lever this engine has on model behaviour —
// roughly 4.7k tokens of it across twelve blocks — and until now every word lived inside `["line", "line",
// …].join("\n")` in methodology.mjs and metamorphic.mjs. That form makes the product's most-edited prose
// editable only by someone comfortable reading JS string arrays, turns a one-sentence wording change into a
// diff of quoted fragments, and hides the actual line breaks the model sees behind the source's own wrapping.
// The engine already had the right mechanism for this — `core/prompts/*.md` read through prompts.mjs, and the
// port archives already copy that directory — so this is adopting an existing pattern, not inventing one.
//
// Failure is LOUD, on purpose. A missing asset throws, naming the file and what selected it. The alternative —
// returning "" — is precisely the silent-degradation this engine exists to refuse: the operator asks for
// `--method tdd`, the report says `method: tdd`, and the model never sees a word of TDD. A crash with a path in
// it is recoverable; a run that quietly dropped its methodology is not even detectable.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = path.resolve(fileURLToPath(new URL("../../prompts/directives/", import.meta.url)));

/**
 * Every directive asset this engine ships, and what selects it. The list is exhaustive and is checked in both
 * directions by a test: a name here with no file fails, and a file with no name here fails too — so an asset
 * cannot be added and left unwired, or renamed in code and left unshipped.
 */
export const DIRECTIVE_ASSETS = Object.freeze({
  "methodology-tdd": "--method tdd",
  "methodology-ddd": "--method ddd",
  "methodology-bugfix": "--method bugfix",
  "methodology-reproduce": "--method reproduce",
  "methodology-measure": "--method measure",
  "methodology-optimize": "--method optimize",
  "methodology-research": "--method research",
  "methodology-port": "--method port",
  "live-acceptance": "a brief that demands live acceptance",
  "patch-only": "a patch-only run",
  "integration-test": "a brief that spans an integration boundary",
  "self-formalization": "a brief with no runnable acceptance criterion",
  "metamorphic-spec": "a metamorphic-property task",
  "forwarded-mcp": "a run with forwarded MCP tools",
  "anchored-edit": "a brief that carries exact edit anchors",
  "read-once": "a read-only review/verification run",
  "no-anchor-write": "a write task with no anchors given",
  "existing-check": "a no-anchor write task with a code index and no start list (the existing-equivalent check, v3.175.0)",
  "retry-loop": "the same tool failing identically N times ({{NAME}}/{{LIMIT}} templated)",
  "review-debate-critic": "a review debate (--debate): the finding's author argues in numbered points",
  "review-debate-defender": "a review debate (--debate): the defender answers the critic's points by id",
  "review-debate-judge": "a review debate (--debate): a different model judges the argumentation and only adds lines",
  "task-refine": "the `refine` command: write a rough task up as a card (v3.179.0; {{ROUND}}/{{MAX_QUESTIONS}}/{{FACTS}}/{{TASK}}/{{ANSWERS}} templated)"
});

const cache = new Map();

/** The directory the assets are read from — exported so a test can enumerate what actually shipped. */
export const directivesDir = () => DIR;

/**
 * The text of one directive asset. Memoised. Throws — never returns "" — when the asset is missing or blank,
 * because a run that silently lost its directive still reports the methodology it did not follow.
 */
export function loadDirective(name) {
  if (cache.has(name)) return cache.get(name);
  const file = path.join(DIR, `${name}.md`);
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    throw new Error(
      `Directive asset missing: ${file}\n` +
        `  selected by: ${DIRECTIVE_ASSETS[name] ?? "(not a known directive)"}\n` +
        "  This is a packaging error — core/prompts/directives/ must ship with the engine. Reinstall the plugin, " +
        "or rebuild the port archive (npm run build:ports).\n" +
        `  underlying: ${err?.message ?? err}`
    );
  }
  const text = raw.replace(/\s+$/, "");
  if (!text) throw new Error(`Directive asset is empty: ${file} — an empty directive is worse than none, because the run still reports it as applied.`);
  cache.set(name, text);
  return text;
}
