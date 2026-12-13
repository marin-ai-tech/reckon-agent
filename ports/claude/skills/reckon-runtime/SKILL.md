---
name: reckon-runtime
description: How the Reckon plugin runtime works (V4 models, thinking parameter, HTTPS client, threads, background jobs, tool-calling). Use when invoking /reckon:review, /reckon:rescue, and related commands, or when debugging plugin behavior.
---

# DeepSeek runtime

The plugin talks to `https://api.deepseek.com` directly. There is no separate CLI or app server.

## Configuration

- `RECKON_API_KEY` — required. Get a key from <https://platform.deepseek.com/api_keys>.
- `RECKON_BASE_URL` — optional. Override only if you're using an OpenAI-compatible proxy.
- `RECKON_STRICT_TOOLS=1` — optional. Strict JSON-schema tool calling (beta endpoint).
- `RECKON_TIMEOUT_MS` — optional request budget, default 20 min.

## Models and thinking (V4)

- `deepseek-v4-flash` — default model for review and rescue. 1M context, 384K output.
- `deepseek-v4-pro` — default for adversarial review; heavy reasoning work.
- Thinking is a request parameter: `thinking: { type: "enabled"|"disabled", reasoning_effort: "high"|"max" }`. Default: enabled/high.
- `--effort none|minimal|low` → thinking disabled; `medium|high` → enabled high; `xhigh` → enabled max.
- Aliases for `--model`: `flash`, `pro`, `v4`, `v4-pro`, `v4-flash`; legacy `chat`/`v3`/`spark` → flash non-thinking, `reasoner`/`r1` → flash thinking. Legacy ids `deepseek-chat`/`deepseek-reasoner` are deprecated 2026-07-24 — the plugin translates them automatically.
- Thinking works alongside tool calls; `reasoning_content` is captured per iteration but never sent back to the API (per docs requirement).

## Threads

Threads live in `<state-root>/threads/<id>.json`. They store the full message history (system + user + assistant + tool messages, без reasoning_content) so `/reckon:rescue --resume` can continue the latest task in the current repository.

## Background jobs

`/reckon:rescue --background` and `/reckon:review --background` spawn a detached `task-worker` that writes progress to a per-job log file and the final result to the per-job JSON file. `/reckon:status`, `/reckon:result`, and `/reckon:cancel` read those files. Job payloads include model, thinking setting, and aggregated token usage.

## Tool-calling agent

`/reckon:rescue` runs a tool-calling loop. The model can call:

- `read_file(path, start_line?, end_line?)` — read a file (use a line range, not the whole file)
- `search_text(query, path?, glob?, regex?, ignore_case?, max_results?)` — built-in cross-platform content search (works on Windows; use it instead of shell grep/cat)
- `memory_search(query)` — search the workspace's project memory from earlier runs (past edit locations, task shapes, lessons); offered only when a `.reckon/memory.json` store exists
- `code_search(query, mode?)` — locate symbols/callers/callees via codegraph (only offered when the workspace has a `.codegraph/` index)
- `list_directory(path?)` — list entries
- `update_plan(steps)` — maintain a checklist (pending/in_progress/completed) across iterations; call first on multi-step tasks
- `edit_file(path, old_string, new_string, replace_all?)` — **preferred editor**: replace an exact unique snippet (requires `--write`); more reliable than diffs
- `write_file(path, content, allow_shrink?)` — write a NEW file or full rewrite (requires `--write`); rejects a >half shrink of a large existing file unless `allow_shrink`
- `delete_file(path)` — remove a file, e.g. a scratch helper (requires `--write`); leftover agent-created scratch files are also auto-cleaned at run end
- `apply_patch(patch)` — unified diff via `git apply` (requires `--write`); only for multi-file/multi-hunk changes
- `run_command(command, timeout_ms?)` — run tests/builds/verification; NOT for reading/searching (grep/cat/rg are absent on Windows)
- `finish(summary)` — stop the loop and return a final answer

Defaults: `task --write` / `/reckon:rescue` run on **deepseek-v4-pro** (flash edits unreliably); pass `--model flash` for the fast/cheap model. If a write run reads for several iterations without applying any edit, the agent is nudged once to act.

Safety: paths cannot escape the workspace root; destructive commands are blocked — `rm -rf`/recursive `rm`, `sudo`, `curl | sh`, and **destructive VCS/FS commands** (`git checkout/restore/reset/clean/stash`, `git rm`) so the agent can't erase uncommitted work. Transient HTTP errors are retried with backoff.

## Patch-only mode

`task --patch-only` (or `RECKON_PATCH_ONLY=1`) is patch-never-regenerate: existing files may only change via surgical edits (`edit_file`/`edit_range`/`apply_patch`); `write_file` may only CREATE new files. Recommended on `--resume` follow-ups. The verbatim original task is also pinned on the thread (canonical task) and re-surfaced on every resume, so continuations serve the actual ask.

## Tiers

`task --tier quick|deep|campaign|auto` bundles a configuration in one word: quick = flash/thinking-off; deep = pro/max thinking + plan & review panels; campaign = deep + best-of-3 with judges + a wider budget; auto classifies the task text. Non-destructive — explicit flags and env always win.

## Review integrity

Adversarial review (`/reckon:adversarial-review`) mechanically verifies every finding's anchors (cited file, line range, quoted code) against the real tree. A phantom citation is re-anchored by gap-fetch when the quoted code is found at exactly one other changed location, otherwise marked `⚠ Unverified anchor` in the report. `RECKON_REVIEW_PANEL=on` runs 3 parallel lens-scoped critics (correctness/security/regressions; 4 adds tests, 5 adds a formal-logic lens: De Morgan violations, contradictory/tautological conditions, quantifier confusion, unreachable branches) merged into one deduplicated report with consensus notes. Review and judge prompts also apply a classical-fallacy checklist to "done" claims (affirming the consequent, hasty generalization, circular verification, ignoratio elenchi).

## Honest-gate hardening (v3.6.x)

The tests-first holds survive budget-exhausting auto-continuations (chain-carried edit evidence + canonical-task intent). A freshly-written test whose name the suite's discovery glob will never collect (e.g. `test_x.mjs` among `*.test.mjs` siblings) is flagged in the footer with the exact rename — the orphaned-test scanner catches the cause; the auto-mutation check catches the symptom. On CodeGraph-indexed repos, big-file reads steer codegraph-first (`code_recall`/`code_search` before range reads).

## Token compression (v3.9.0)

Instant repeat-read dedup (default on, `RECKON_READ_DEDUP=0` disables): a byte-identical re-read of the same file span returns a ~60-token reference ("unchanged since iteration K — use your earlier read") instead of re-sending up to 12 KB. Cache-safe (only the new tool result changes; history is never mutated) and M2-safe (a compaction stub of a read invalidates that file's references — surgical since v3.10.1; a history splice invalidates all — when in doubt, full content is served). The footer attributes the whole token-lean layer per mechanism — `compression: saved ≈N tokens (outline · dedup · distill · compaction)` — also exposed as `payload.compression`. Its flip side (v3.9.1): `context injected: ≈N tokens (memory · skills · directives)` meters what the per-project prefix injection cost (zero on resumes), and the project memory self-heals — records anchored to files that no longer exist are pruned on load, with a progress note.

## Cross-backend parity oracle (v3.8.0, opt-in)

`RECKON_PARITY_CHECK=1` — "green ≠ parity": two independently-green per-language suites can silently disagree on a language primitive (Python banker's `round(66.5)=66` vs JS `Math.round(66.5)=67`, `%`-sign on negatives, `int()` vs `math.floor`, `//`, `str(float)` formatting). After a `--write` run that changed a mirrored JS↔Python file pair (same basename stem, e.g. `server/power_budget.mjs` + `server-py/power_budget.py`), the engine imports the REAL modules and runs their shared same-named (snake↔camel matched) functions in both runtimes on one fuzz corpus — `.5` halves (even- and odd-floor), negatives, integer-valued floats (a tagged `3.0` reaches Python as a real float), and mixed-sign combination pairs like `(-7, 2)` (v3.8.1, QA §K) — and loudly flags any disagreement, even when the gate passed. Executes project code in a minimal env with a timeout → opt-in; needs a `python` on PATH (venv respected). Advisory, never a hard failure.

## Memory second floor: scenarios, provenance, hybrid recall, git cold-start (v3.28.0)

TencentDB-Agent-Memory-inspired, on the existing store (still just `RECKON_MEMORY`, no new flags). Lines you may see: "Project memory cold-start: seeded N location hint(s) from git history (hot files + co-change partners)" (first run in a store-less repo — seeds are existence-checked, mega-commits >20 files carry no vote, `seed: true` records age out through normal transfer accounting); "SIMILAR PAST TASKS — 3 related tasks clustered in this area" (≥3 episodes on one file set consolidated into a scenario record — union of files, task labels, the newest shape as the template; members free the episode cap; absorption never double-counts a task). `memory_search` results now show provenance — "(recorded 2026-08-03)" on locations, "| evidence: .reckon/compaction/segment_004.md" on episodes (the drill-down path from a stored hint to its verbatim ground truth) — and are ranked by dependency-free BM25 fused (competition-ranked RRF, k=60) with proven benefit: a rare discriminating query term outranks a store-wide common one, and a hint a past run actually edited beats an equally-worded twin nobody used. Embeddings deliberately rejected (provider dependency, marginal gain at ≤200 records).

## Memory lifecycle + outbound guard (v3.20–v3.21)

Project memory is a continual learner with an honesty loop (jcode-inspired + "To Retain or to Adapt", arXiv:2607.05609). Lines you may see: "Passive memory recall: injecting related past-edit locations for the stalled area" (the stall signal — lock-in or the localization budget — triggers a one-shot store query with the task + the most-re-read file); "Memory transfer: N of M warm-start hint(s) were edited this run" (transfer efficiency — a hint the run actually edited bumps that record's `transfers`, and proof-of-benefit outranks proof-of-selection in eviction/selection); "Memory adaptation: location hints suspended (3 non-transferring runs) — lessons kept" (the adaptive warm start: the stale-prone location map pauses after 3 consecutive no-help injections; lessons — the corrections class — stay; the first run whose edits overlap a SHADOW hint prints "location hints RE-ENABLED"). Separately, `run_command` refuses OUTBOUND actions in-flight (push / publish / deploy / send / remote exec) unless `RECKON_ALLOW_OUTBOUND=1` — the run is sandboxed to the local workspace; local tests/builds/commits are unaffected.

## Markdown-emphasis-proof brief/summary matching (v3.27.0)

Born on the tester's agent benchmark: the brief's literal "Create a **new** test file" tokenized as `**new**`, which no matcher word-list contains, so the brief read as NEVER asking for tests — a false "Scope creep: … the task didn't mention tests" warning fired on a correctly-created test file, and (the dangerous half) the missing-tests hold was silently disarmed by the same miss. Every multi-token brief/summary matcher now runs on a normalised copy (`stripMarkdownEmphasis`): `**bold**`/`*italic*`/`` `code` `` stripped; underscores untouched (`snake_case`, `__init__.py`); spans never cross a newline (a bullet list's `* item` markers are structure); whitespace-adjacent markers left alone (`2 * 3`, glob `*.js`). Covered sites: the test-ask detection (missing-tests hold + scope-creep gate), single-backend scope ("only **python**"/«только **python**»), the methodology auto-selection family, the probe protection ("do **not** edit `_probe.py`" arms it; path extraction still keys on RAW backticks), task classification, and the claim checks over the model's own markdown summary (a bolded "No **edits** were applied" contradicts; a bolded "I **added** X" counts as affirmative). The original fix was dispatched through reckon itself by the tester (4/4 mutations) and its test file is pinned verbatim.

## Field hardening from the Cursor-port campaign (v3.25.2–v3.26.1)

The first real-customer campaign through a port closed a P0 trust bug and a cluster of silencers. The NO-OP banner abstains on undecidable evidence: a touched file that was already dirty BEFORE the run is invisible to the newly-dirty delta, so any pre-dirty touch suppresses the verdict instead of mislabeling a real fix "byte-identical". A file whose name appears in the gate-chain COMMANDS is never scratch-cleaned (the cleanup had deleted `tests/_smoke_probe.py` — a file the gate RUNS). Lines you may see: "CodeGraph: available — 0 calls (WARN: N reads/searches went through file paging)" (an index or codegraph MCP sat idle through a heavy localization); "Scope: brief names exclusive write targets (add.js) — also changed: <files>" (the explicit-scope guard — "only add.js"/"только add.js" is now a checkable contract); "Architecture: … — matched the existing structure" (editing a pre-existing file counts as engaged; the mid-run line announces the injected directive, not a verdict). The copy-under-test scanner knows the fifth export style — the IIFE-built bare-identifier `module.exports = RenderUtil` with the names as object keys (the very file that birthed the scanner) — and accounting merges across auto-continuations (`createdFiles`, declared oracle updates, blocked-edit counts, codegraph telemetry), so a retry can't silence a created-this-run scanner. The per-segment iterations line ends with "caps include the planning budget", so the denominator explains itself where it is read.

## Copy-under-test + honest coverage (v3.24.2–v3.25.0)

The field case: a coverage task closed by 17 green tests, 40 asserts and ZERO coverage — the new test file REDECLARED the functions under test and imported nothing from the project, so every assert exercised a copy (0 of 5 mutations caught; every coverage metric read it as an improvement). Lines you may see: "🛑 Copy-under-test: <file> DECLARES `roundClockView` (exported by client/render-util.cjs) and never imports that module — the tests exercise a REDECLARED COPY" (static tell, no execution; mutation runs stay on the reviewer's side); "Test imports: <file> → (nothing from the project)" (per created test file — the imports-nothing case is visible even without a name collision). The tests-first finish hold now demands importing the REAL module and tests that turn RED on behavior change; the `RECKON_PROTECT_TESTS` block text tells a coverage run to CREATE a new test file instead of giving up. Retune ranking: real retunes (a pre-existing number changed) lead the list, wrappers trail labeled "(wrapper — old numbers intact, new ones added)". The iterations footer keeps per-attempt segments across auto-continuations (`55 (18/30 + …)`).

## Battery-born scanners + plan-boundary folds (v3.22–v3.24)

Three checks born from the tester's degradation battery and sealed-checkpoint runs (QA BLOCKs 10 §12–11), plus AgentFold-style context folding. Lines you may see: "Mirror asymmetry: prototypes.py vs prototypes.mjs — `CREW_PROTOTYPE`: only on the Python side — 'Radio'" (a changed file paired with its UNTOUCHED cross-language mirror, compared by top-level component KEYS — the latent half-migration class a full-state runtime oracle cannot see; the runtime's winner — the LAST duplicate declaration — is what gets compared); "Duplicate declaration: this change gave <file> a SECOND top-level declaration of `X`" (the later silently wins, the earlier goes dead); "Re-tuned constants: existing-behavior numbers changed in passing — `+ 2;` → `Math.min(100, … + 1);` (rode along with a larger edit)" (the silent-drift class no test or parity layer sees — declare each re-tune or revert it). Context folding: "Fold: plan step 'X' completed — consolidated N earlier messages (verbatim detail archived)" — a completed plan step folds its serving turns at a low threshold; prior digests carry forward one line each with their `.reckon/compaction/` segment pointers, so archived detail stays one `read_file`/grep away. Also: the parity oracle skips inputs where one side dies with a TYPE-class error (unsuitable corpus, not divergence); the iterations footer renders per-attempt segments (`37 (36/36 + 1/30)`); `task --help` prints usage.

## Checks over exhortations (v3.16–v3.19, QA BLOCKs 9–10)

Advisories you may see in a run's output, each a CHECK that reads the diff/registry/disk rather than a directive in the prompt (the campaign's measured lesson: directives 0/4, checks 7/7). Finish holds: a vague brief must state its derived acceptance criteria; a brief-NAMED test file must actually be touched; a canvas-paint change must be exercised by a canvas test; every test file the run created — plus every `*.test.*` sibling in a directory the changed code touched — is RUN standalone (Python from the correct package ancestor; pytest exit 2 = "could not run", never "RED"). Diff-truth scanners: a removed `var`/`let`/`const` whose references remain (ReferenceError class); removed assertion lines netted per file (a rename is silent, a deletion names every missing test — the count is the arbiter); an **inverted assertion** (presence flipped to `undefined` with the count unchanged); a **phantom contract field** (guarded on a name that exists nowhere else in the repo); an **unwired export** (added, referenced by nothing — in-module composition counts as wired). Honesty surfaces: the authoritative note fires on CLAIMS ("no edits were applied", prior-run authorship) and file-composition contradictions, never vocabulary; a run whose recorded edits left the tree byte-identical to HEAD is labeled **NO-OP**, never "passed"; protected oracle tests are verified at the OUTCOME (a fixture edit through any channel is caught on disk; an inputs-only change is named fixture-fitting). A heartbeat-stale job record (silent > 30 min) never blocks `--resume` and becomes resumable itself; the refusal message carries the record's age and a ready `cancel <id>` command.
