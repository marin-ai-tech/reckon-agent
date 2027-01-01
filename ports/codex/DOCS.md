# Reckon for Codex CLI — user guide

- (v3.234.0) Issues of one epic share findings through the epic's issue, and a run may propose decisions as files that a person accepts. Text that is not an API key is refused before a request. Codex's MCP tools are unchanged.
- (v3.233.0) The service can take GitHub issues, by command or by an approved rule, and open pull requests (the `board` command). A background run interrupted by a restart is recognised and never repeated by itself. Codex's MCP tools are unchanged.
- (v3.232.4) A long run's compacted history is archived whole (a compaction larger than one segment is split, no longer cut) and every archive stays named in the summary the model sees. Codex's MCP tools are unchanged.
- (v3.232.3) A brief that carries compact JSON no longer crashes a run before its first step (`Invalid string length`), and a run whose turn made several tool calls no longer sends DeepSeek a history it refuses as a tool_call error. Codex's MCP tools are unchanged.
- (v3.232.2) The service's in-page help matches the dashboard: when a task card cannot be prepared you write it yourself (there is no start without a card), and the command-line topic names the A2A and serve guide.
- (v3.232.1) A task started from the service's pet that asks for an analysis, a summary, a report or a similar written result saves it as a new Markdown file in the project; a short answer or an explicit "no file" stays in the chat. Codex's MCP tools are unchanged.
- (v3.232.0) Qwen models on Alibaba Cloud Model Studio (set `RECKON_AUX_MODEL` for the engine's helper calls), fewer false refusals of correct results, no stray `nul` file or unrequested test file left behind, an `edit_file` miss that returns the file's current text, and an experimental `RECKON_PROFILE=lean`. Codex's MCP tools are unchanged.
- (v3.231.3) A task card that reads a file and writes something new from it is no longer refused as forbidding and targeting the same file; a run's report shows formatted instead of as raw Markdown; the service's pet says the result in one line. Codex's MCP tools are unchanged.
- (v3.231.2) Typing to the service's pet keeps the focus (an install now replaces the running Windows tray, and the browser chat no longer redraws itself on every poll), and a long task card scrolls in its own frame with parts that fold. Codex's MCP tools are unchanged.
- (v3.231.1) The Windows desktop pet's chat no longer fails with an error when a message is sent, and its status notes no longer take the focus from the text you type. Codex's MCP tools are unchanged.
- (v3.231.0) The service pet's Quick Chat is redesigned: one panel that moves with the pet, steps and Cancel instead of a frozen window, questions one at a time, a task card that lists the files it may add, change or leave alone, and no start without a card. Codex's MCP tools are unchanged.
- (v3.230.0) A task started from the service's pet first gets the engine's clarifying questions and a task card, a dropped file always gets suggested actions, the desktop pet's chat is a compact panel, and the Windows desktop shortcut no longer looks like a malicious one to antivirus heuristics. Codex's MCP tools are unchanged.
- (v3.229.0) Files, folders and screenshots dropped on the service's pet (in the browser or on the desktop) are read and turned into suggested tasks; pick one, edit it or write your own, and the task gets the files. Codex's MCP tools are unchanged.
- (v3.228.0) The service's pet is in the browser or on the desktop, its Quick Chat can always write (answer, steer or start a new task), and the desktop pet has the same menu and Quick Chat as the browser one. Codex's MCP tools are unchanged.
- (v3.227.0) The service's pet can sit on the desktop above every window (drawn by the tray), worries when today's recorded spend reaches a daily budget, and the service can send Telegram notices about runs and the budget. Codex's MCP tools are unchanged.
- (v3.226.0) The service's dashboard gets the IntelliJ plugin's pixel pet: it sums the service up, counts results not yet opened, answers a waiting question from Quick Chat and takes custom pets from ~/.reckon/pets; the tray shows the same pet. Codex's MCP tools are unchanged.
- (v3.225.0) The service's Agents page and help give a ready prompt that connects any agent (Claude Code, Codex, Qwen Code, Cursor, OpenCode and others) to the service over A2A, and a help topic on connecting agents directly as a plugin, a port or an MCP server; the tray gets Connect an agent. Codex's MCP tools are unchanged.
- (v3.224.2) No change in behaviour: internal test infrastructure leaves the public tree. Codex's MCP tools are unchanged.
- (v3.224.1) The service's Windows desktop icon is no longer blank: the icon file carries frames from 16 to 256 pixels. Codex's MCP tools are unchanged.
- (v3.224.0) The service gets a one-click installer per system (a zip with its own Node.js; no administrator rights; the key typed hidden and kept in the user environment or the Keychain), start at logon on Windows without elevation, a help centre with search, English and Russian, and a read-only help assistant in the dashboard; the self-check reports whether the tray is really running. Codex's MCP tools are unchanged.
- (v3.223.0) The service gets a self-check (`serve doctor`, the dashboard's Health), Help inside the dashboard, a Setup page (workspaces added and removed while it runs, start at logon, a read-only trial run) and agent clients with A2A-only tokens of their own (`serve clients`); `serve autostart enable --no-tray`, and no tray entry on a Linux without a desktop. Codex's MCP tools are unchanged.
- (v3.222.0) `serve --bind <private-ip>` opens A2A and the Agent Card (nothing else) on one more private address, such as a Docker bridge, with its own Host check and the bearer token only; the dashboard and the local API stay on 127.0.0.1. Codex's MCP tools are unchanged.
- (v3.221.0) The service's dashboard and tray say what each job was asked (the A2A message or the task prompt, with its checks) and, once it ends, what came of it (the verdict, the first NOT DONE reason, the gate, the changed files, the cost and the start of the report). The A2A `verdict` artifact now carries the changed files and the edit count. Codex's MCP tools are unchanged.
- (v3.220.1) Documentation only; the engine is unchanged for Codex. The Handbook has a new section on what the Reckon agent reads from a repository: `AGENTS.md`, editor rules, Agent Skills (bundled and `.reckon/skills/` only) and hooks.
- (v3.220.0) The engine can run as a local service: `serve` is an A2A 1.0 agent on 127.0.0.1 with a dashboard, a tray and autostart. Codex keeps using the MCP server as before; an A2A client can now hand the same engine tasks too.
- (v3.219.0) The engine is unchanged for Codex. The repository trunk now carries the Claude Code, Codex and OpenCode ports; the OpenCode port registers the same MCP server in `opencode.json`.

- (v3.218.0) `RECKON_ISOLATION=required` keeps the provider key out of reach of every command: on Linux each project command and each git call of the engine runs under Landlock with a socket filter, and a command that cannot be isolated is refused. Windows has an unverified `experimental` mode that protects the engine process only. A key stored in a persistent environment variable makes both modes refuse.

- (v3.217.0) A stalled task that must create a file named `(create)` in its card is steered to create it. Field authoring enforces the agreed writable paths for every write route and rejects a candidate changed between checks. The outbound filter no longer claims to be a sandbox.

- (v3.216.1) Diagnostic clarification respects no-edit instructions. Transcript results retain their execution status.

- (v3.216.0) Clarification focuses on choices that change the task. Human constraints carry through compaction, resume and child tasks. Project memory distinguishes confirmed decisions, source-checked facts and hypotheses.

- (v3.215.3) For prose artifact acceptance, Reckon checks each claim against excerpts from the named file. It keeps separately named amounts separate and leaves the task incomplete when the evidence is missing or supports only a heading.

- (v3.215.2) Named reference documents reach refinement as bounded, redacted untrusted data. Typed acceptance preserves existing checks without demanding new tests. Published edits remain real changes; content comparisons survive operator commits. An explicitly requested source-publication prerequisite is checked against actual origin SHA before builds/checks and is visible to the consistency judge. A genuine permitted content correction receives one fresh run of the agreed command criteria within the original deadline; stale, unsafe or unavailable evidence cannot become DONE. Technical build tokens do not change narrative language, and reports must actually contain the agreed sections. The assisted Arcade foundation passed three criteria and a separately verified packaged Linux/OpenGL startup; the complete game and native Windows IDE remain unverified.

- (v3.215.1) A boolean credential-reference setting no longer blocks the IntelliJ settings snapshot. Refinement cannot offer unresolved blocking criteria as ready or remove a prohibition to make it valid. Agreed future workspace wrappers are created before execution; out-of-scope mounts are reported as unsupported scope, not nonexistent files. One bounded schema recovery retains the original task and answers. Stream notices report phase changes, while cancellation uses sealed identity, actual OS birth, clean absence after native-host termination and bounded exit confirmation. Unknown provider spend still stops new calls. Windows/native UI and original-game fidelity remain manual.

- (v3.215.0) Reasoning-only output exhaustion stops as model-output-limit with actual usage, incomplete status and no automatic retry or effort change. SSE responses finish at the protocol terminal instead of waiting for socket closure. Caller/run/idle deadlines still apply; missing usage remains unknown and blocks automatic capped retries. Budget-stop notices and fallback summaries use the agreed language before config/locale; they do not recommend bypassing the cap.

- (v3.214.0) Memory/profile evaluation separates human acceptance, actual memory delivery and engine verdict. Experiments do not approve profiles or disable checks; following-call costs associated with holds are not causal marginal guard costs.

- (v3.213.0) IntelliJ Changes previews a native settings diff without network calls; Undo last apply previews the inverse. Apply or reset an unsaved draft before undo. Credentials remain hidden and are never rolled back; credential changes invalidate undo. An explicit human final-line response format is checked independently of semantic content.

- (v3.212.0) Settings transactions select an exactly approved profile: inspect the JSON diff and future-run scope, apply its digest, inspect status after uncertain outcomes, and preview the inverse latest-only rollback. Existing profile approval, secrets and acceptance remain separate.

- (v3.211.0) memory defaults to an untrusted reference tail after history; images stay with the human message. RECKON_MEMORY_POSITION=prefix restores prior placement. RECKON_RESULT_PROJECTION=1 keeps a full journal while compacting a provider view; read_file/search_text keep:true retains useful text without certifying freshness. Changed reads are invalidated; commands/MCP and current anchors are retained. Value0 selects legacy result policy without losing the journal. Criteria/authority are unchanged; real-provider benefit remains unmeasured.

- (v3.210.0) Memory and optional-profile evaluation uses pinned new projects and reversed arm orders. Optional finish-hold observations fingerprint the actual candidate and command evidence. Observation does not change permissions, criteria, budgets or guard decisions. A later DONE never authorizes automatic guard removal or profile activation. Release evidence separates engine acceptance, independent results and measurement limits.

- (v3.209.0) Model stages come from producer-owned scopes, never source/prompt marker words. Preparation, schema recovery, consistency, execution, correction and acceptance are distinct; HTTP retries retain call identity and header latency is separate from complete response time. Historical memory transfer records a validated fact before changing source, then checks identical current-source runs without/with memory. This measures a bounded case, not general improvement; requirements, limits and acceptance remain unchanged.

- (v3.208.0) Adaptive profiles use existing comparison memory and machine-local approval: `skills profile-scope <contract.json>`, `profile-propose <profile.json>`, explicit comparison, `profile-approve <comparison-id> <heldout.json>`, `profile-regression <comparison-id> <paired.json>`. `RECKON_HARNESS_PROFILE` selects an approved exact scoped profile. Optional read/dedup/memory parameters only; human source, language, permissions and acceptance remain protected. Unknown evidence retains baseline. Model revision may be unreported; no provider-quality gain is presumed. Both comparison arms receive one frozen memory snapshot.

- (v3.208.0) Adaptive profiles use existing comparison memory and machine-local approval: `skills profile-scope <contract.json>`, `profile-propose <profile.json>`, explicit comparison, `profile-approve <comparison-id> <heldout.json>`, `profile-regression <comparison-id> <paired.json>`. `RECKON_HARNESS_PROFILE` selects an approved exact scoped profile. Optional read/dedup/memory parameters only; human source, language, permissions and acceptance remain protected. Unknown evidence retains baseline. Model revision may be unreported; no provider-quality gain is presumed. Both comparison arms receive one frozen memory snapshot.

- (v3.208.0) Adaptive profiles use existing comparison memory and machine-local approval: `skills profile-scope <contract.json>`, `profile-propose <profile.json>`, explicit comparison, `profile-approve <comparison-id> <heldout.json>`, `profile-regression <comparison-id> <paired.json>`. `RECKON_HARNESS_PROFILE` selects an approved exact scoped profile. Optional read/dedup/memory parameters only; human source, language, permissions and acceptance remain protected. Unknown evidence retains baseline. Model revision may be unreported; no provider-quality gain is presumed. Both comparison arms receive one frozen memory snapshot.

- (v3.207.1) Header state indicators use native pet sprites; viewing the result clears the actual image. The attention preview renders safe Markdown, with individual activity rows. Shared spacing, headings and browser font fallbacks improve reading. Reduced motion and narrow panels are supported. Measured server results are recorded in the release report; the operator performs installed IDE visual acceptance.

- (v3.207.0) IntelliJ uses explicit mode choices, the selected pet portrait and shared owl help. Bounded status exposes full text, activity adds detail and infrequent settings remain in Advanced.
- (v3.206.0) Language checks separate technical literals from prose. Read-only corrections verify source-file effects in plain folders.
- (v3.205.0) Cache hit rates are diagnostic. History compaction follows existing size limits and completed plan steps.
- (v3.204.0) IntelliJ: recognizable owl help, last-run diagnostics below the transcript and a primary worktree icon. Messages and actions can be hidden and restored; hiding never changes execution or acceptance. A hidden result is not read; attention navigation reveals its actual content.

- (v3.203.0) Local off/observe/auto supervision rules with measured feedback, explicit per-rule approval, daily attention caps and replay protection. Auto only queues a local inbox receipt; no tasks, commands, model calls or external messages. The IntelliJ attention view puts questions, blockers and output above scrollback; history has no live actions.

- (v3.202.0) Foreground cancellation requires a live sole-owner receipt and verified OS identity; a stored PID alone never authorizes termination. Unverified cancellation remains an error without a false cancelled result. Workspace discovery is scoped to one execution, so later runs see new Git topology, with far fewer Git processes.

- (v3.201.0) Background launches are journaled before dispatch, bound to the exact local request and workspace, and claimed by one worker. `recover --json` lists pending, settled and recovery-required actions; `recover --dispatch` retries at most one never-claimed launch. Interrupted execution needs workspace and result reconciliation and explicit continuation; it is never blindly repeated. Steering from external bots is refused. The IntelliJ header and pet show the same revisioned state and wait for real process and acceptance evidence before success. No new environment variables.

- (v3.200.0) A bounded typed start/finish receipt for setup, startup, provider, runtime, limit, cancellation and acceptance outcomes; diagnostics show the cause without treating exit 0 alone as DONE. TLS certificate failures explain the trust-chain problem without blaming the API key or disabling verification. Task-owned command sessions with literal argv, bounded output cursors, scope checks and retained terminal receipts; legacy shell commands remain supported. IntelliJ: a next-task queue with saved text, model, effort, language and file/image snapshots, and Help with themed bilingual articles and field tooltips.

- (v3.199.0) Maven uses a task-owned launcher across baseline, tools and final acceptance. Explicit no-change permission accepts an already-satisfied task only with independent baseline and final checks, unchanged source and every agreed criterion. IntelliJ settings have searchable EN/RU help, a redacted effective-value inspector, an offline owl tour for new profiles, tool-free help questions on a bounded budget, and praise/error gestures stored locally outside project source.

- (v3.198.0) Setup and Re-check recover transient GET connection failures in up to four attempts within one 15-second deadline; HTTP, auth, TLS and content failures stay terminal. Review and Adversarial review confirm the editable human goal and mode when refinement is on; reviews stay read-only. Only an explicit successful verdict is green, and an incomplete run cannot reuse an old success.

- (v3.197.0) Hardening: full-command and MCP task authority, bounded read caching, human-derived test policy, language abstention, bounded criterion assessment, process deadlines, isolated failure comparison, transactional untrusted memory, declared learning objectives, supported MCP negotiation and retained original images. `RECKON_MCP_TOOL_POLICY` describes exact effects and local pathFields; `RECKON_LEARNING_OBJECTIVE` selects reliability/cost/latency; `RECKON_EXECUTOR_VISION` enables native executor images. IntelliJ: compact options, a separate model/effort picker, localized tooltips, a shared Send/Stop that keeps the draft, and unread results acknowledged only when actually visible.

- (v3.196.0) IntelliJ settings use five tabs (General, Pet, Voice, Notifications, Advanced) with titled sections and help; existing values, validation and PasswordSafe bindings are preserved. File inspection, image staging and suggestions show scoped pet-thinking feedback.

Delegate coding work from Codex CLI to the Reckon engine (DeepSeek V4 with an honest completion
gate) over MCP. "Done" is proven by a passing command and the real diff — never by the model's word.

## How it works

Codex launches [`reckon/mcp-server.mjs`](reckon/mcp-server.mjs) (stdio JSON-RPC, registered in
`~/.codex/config.toml`); the server spawns the shared engine per tool call. Your `AGENTS.md` carries
a Reckon section (installed by [`install.mjs`](install.mjs)) that teaches the Codex agent when and
how to delegate.

## Installation

```bash
node ports/codex/install.mjs --target /path/to/your/project
```

Registers the server via `codex mcp add reckon` and appends the AGENTS.md guidance (marker-guarded,
backup taken, idempotent). `--write-key` embeds `$RECKON_API_KEY`; the default inherits it from the
environment Codex runs in. No codex CLI on PATH? The installer prints the manual block (see
[`mcp.example.toml`](mcp.example.toml)). Verify: `codex mcp list`, then ask Codex to run
`reckon_setup`.

## Tool reference

| Tool | What it does |
| --- | --- |
| `reckon_rescue` | Delegate a task (write mode by default). Key args: `task`, `workspace` (absolute repo path — always pass it), `until`/`gate_preset`/`until_all` (exit gates), `tier` (`quick`/`deep`/`campaign`/`auto`), `patch_only` (surgical edits only — pair with `resume`), `parity` (cross-backend parity oracle for this run), `background`, `auto`/`config_answers`, `method`, `model`, `effort`, `read_only`. |
| `reckon_review` | Read-only review of the git state (`base` for a branch review). |
| `reckon_adversarial_review` | Challenge review (pro, max reasoning). `panel: "on"|"2".."5"` = parallel lens-scoped critics (correctness/security/regressions/tests/formal logic) merged with consensus notes. Finding anchors are integrity-checked automatically. |
| `reckon_status` / `reckon_result` / `reckon_cancel` | Background-job lifecycle. |
| `reckon_advise` | The config interview (no args) or a flag recommendation (`task`). |
| `reckon_skills` | Learned-skills lifecycle (`list`/`promote`/`demote`/`rm`/`prune`). |
| `reckon_setup` | Key + API readiness probe. |

## Engine v3.2+ additions

Everything ships in the shared engine; the MCP surface exposes it directly:

- **Tiers** — `tier: "quick|deep|campaign|auto"` on `reckon_rescue`: one word instead of a flag
  combination; `auto` classifies the task text (EN and RU). Explicit model/effort win.
- **Patch-only** — `patch_only: true`: existing files change only via surgical edits; `write_file`
  may only create NEW files. Recommended on `resume: true` follow-ups.
- **Review integrity** — cited file / line range / quoted code verified against the tree; phantom
  citations re-anchored (gap-fetch) or marked `⚠ Unverified anchor`.
- **Critic panel** — `panel` on `reckon_adversarial_review` (see above).
- **Queryable project memory** — the in-run `memory_search` tool over past locations/episodes/lessons.
- **Honest-gate hardening (v3.6.x, QA B-series)** — the tests-first holds survive budget-exhausting auto-continuations (chain-carried edit evidence + canonical-task intent); a freshly-written test that the suite's discovery glob will never collect is flagged with the exact rename (**orphaned-test scanner**); on indexed repos big-file reads steer **codegraph-first** (validated live: 9 nav calls vs 0 before).
- **Cross-backend parity oracle (v3.8.0, `RECKON_PARITY_CHECK`, opt-in)** — "green ≠ parity": after a write run that changed a mirrored JS↔Python file pair, the engine runs the shared functions in BOTH runtimes on one fuzz corpus (`.5` halves + negatives) and loudly flags any disagreement — even when the gate passed. Catches the whole primitive-divergence family (banker's `round`, `%`-sign, `int()` vs `floor`, `//`, `str(float)`) form-agnostically; the corpus also carries integer-valued floats and mixed-sign pairs (v3.8.1, QA §K). Executes project code → opt-in; needs python.
- **Token compression (v3.9.0, sqz-inspired)** — instant repeat-read dedup: a byte-identical re-read returns a ~60-token reference instead of the content (cache-safe — history is never mutated; invalidation is per-file on compaction stubs (v3.10.1); `RECKON_READ_DEDUP=0` disables), plus a footer attribution line `compression: saved ≈N tokens (outline · dedup N (M hits) · distill · compaction)` and `payload.compression` — the dedup hit-count makes the mechanism's fire-rate observable (validated in-situ: 7/7 re-reads scored through interleaved searches). The flip side (v3.9.1): a `context injected: ≈N tokens (memory · skills · directives)` meter for what the per-project prefix injection cost, and memory **self-healing** — `.reckon/memory.json` records anchored to files that no longer exist are pruned on load.
- **Continuous judge scoring (v3.10.0, `RECKON_JUDGE_LOGPROBS`, default on)** — the no-gate best-of-N selector and the plan panel score via the judge's final score token's **logit-distribution expectation** instead of coarse comparative integers (LLM-as-a-Verifier, arXiv:2607.05391) — no ties, finer margins, zero extra calls; automatic fallback to JSON votes when logprobs are unavailable.
- **The honesty gradient closed (v3.11.0, QA BLOCK 9)** — auto-mutation now fires on any CREATED or EDITED test file (not only brand-new ones); a run that changed source while touching NO test file gets a gentle "the green gate pins none of this change" note; and claimed test counts in the final report are cross-checked against the gate's actual figures (a "129 tests" claim beside a `929 passed` gate is flagged).
- **Vague-brief self-formalization + render steering (v3.12.0)** — a subjective brief ("make it prettier", «сделай красивее» — the detector is bilingual now) forces the agent to derive 3-5 checkable acceptance criteria, state them in the plan, and report against each; render/canvas tasks count as integration-prone and the directive demands a view-model seam + a render-fingerprint test (draw-ops / distinct colors / distinct alpha vs the flat baseline).
- **Semantic brief classification (v3.13.0, `RECKON_SEMANTIC_CLASSIFY`, default on)** — the brief's MEANING (method, scope, wants-tests, open-ended, live-acceptance, integration, report) is judged by one cheap LLM call in any language; the form-bound regex classifiers remain only as the fallback (API failure) and the enforcement floor (a regex-fired hold can never be dropped by model opinion).
- **Bilingual task understanding** — tier routing, methodology detection, and memory matching handle
  Russian briefs as well as English.
- **Checks over exhortations (v3.16–v3.17.1, QA BLOCK 9)** — the campaign's measured lesson (directives 0/4, checks 7/7) applied to the finish line: one-shot finish HOLDS verify outcomes (a vague brief must state its derived acceptance criteria; a brief-NAMED test file must actually be touched; a canvas-paint change must be exercised by a real canvas test); anti-papering flags a brief-forbidden symptom-guard the diff ADDED; every test file the run created is RUN standalone; the footer, file list and counters read one disk-reconciled truth; and a removed `var`/`let`/`const` whose references remain — the ReferenceError-on-every-frame class — is a loud scanner hit.
- **Diff-truth scanners (v3.18.0, QA BLOCK 10)** — the tester's three proposals as checks: a **removed-assertion channel** (assertion/test lines deleted from a pre-existing test file, netted per file so a rename is silent and a deletion is loud); **affected-sibling execution** (every `*.test.*` beside the changed code is run — the red sibling no gate collects is no longer invisible); **phantom-field provenance** (a guard/fallback field introduced by the diff that occurs NOWHERE else in the repo — the always-false dead-branch signature).
- **Counts and claims, not names and words (v3.19.0, QA BLOCK 10 closed 10/10)** — removed-tests arbitrates by COUNT (a rename never reads as a deletion); the authoritative note fires on CLAIMS ("no edits were applied in this session", prior-run authorship) and file-composition contradictions, never on vocabulary; sibling Python tests run the way the project runs them (pytest exit 2 = "could not run", never RED); a heartbeat-stale job record stops blocking `--resume` and becomes resumable; `search_text` zeros are interpretable (a file path searches that file; size-skips are reported); protected-test edits are verified at the OUTCOME (a fixture edit that slipped the per-call guard is caught on disk; an inputs-only change is named "fixture-fitting"); an added export referenced NOWHERE is flagged as shipping dead; an assertion that flipped SIGN (presence → `undefined`) is flagged; and a run whose recorded edits left the tree byte-identical to HEAD is labeled **NO-OP**, never "passed".
- **Passive recall, memory lifecycle, outbound guard (v3.20.0, jcode-inspired)** — three concepts adopted from the jcode harness (mechanisms rejected: local embeddings, swarm, ambient mode): the STALL signal (lock-in / localization budget with zero edits) now triggers a one-shot **passive memory recall** — the engine queries the store with the task + the most-re-read file and injects past-edit locations as hints; memory records gained a **lifecycle** (warm-start selection bumps `uses`, cap eviction drops never-used records first, lessons supersede by category instead of piling up variants); and an **outbound-action guard** (`RECKON_ALLOW_OUTBOUND`, default off) refuses push / publish / deploy / send / remote-exec IN-FLIGHT — the run is sandboxed to the local workspace, and anything that leaves it needs the operator.
- **Transfer efficiency + adaptive warm start (v3.21.0, arXiv:2607.05609)** — "to retain or to adapt": warm-start hints are compared against the run's ACTUAL edits — an edited hinted file bumps the record's `transfers`, and eviction/selection rank proof-of-BENEFIT above proof-of-selection ("Memory transfer: N of M hints were edited this run"). After 3 consecutive non-transferring warm starts the location map is SUSPENDED (lessons — the corrections class — stay), with SHADOW selection as the recovery path: the first run whose edits overlap a would-have-been hint re-enables injection.
- **Battery-born scanners (v3.22–v3.23.1, QA BLOCKs 10 §12–11)** — three checks born from the tester's degradation-metrics battery, hardened by their own field verification: **mirror asymmetry** (a changed file pairs with its UNTOUCHED on-disk cross-language mirror; top-level KEYS of same-named UPPER_SNAKE literals are diffed — component names are dict keys in Python and unquoted property keys in JS, so the latent `Radio`-class half-migration is caught while values and lambda bodies never enter; last declaration wins, like the runtime); **duplicate top-level declarations** (Python def/class/CONST re-assignment, JS var/function — the later silently wins, the earlier goes dead; gated on the diff's added lines for that file); **re-tuned constants** (the silent-drift class: a removed/added line pair identical after masking numbers, PLUS a looser co-travel tier — the removed line's identifiers survive into a bigger added line while the numeric multiset differs, "`+ 2;` → `Math.min(100, … + 1);`" — because the dangerous re-tune hides inside a legitimate edit).
- **The v3.23 operational fixes (QA BLOCK 11)** — the ledger is scoped to the workspace (a `--cwd` run can no longer absorb a parallel editor's file from elsewhere in the repo); the parity oracle skips inputs where ONE side dies with a TYPE-class error (an unsuitable corpus is not a divergence, and junk inputs are never advised into tests); the early-stop note tells the truth about left-behind files (created tests for an unwritten implementation are called out as likely RED); the iterations line renders per-attempt segments (`37 (36/36 + 1/30)`); the non-unique `old_string` error names `edit_in_symbol`; `task --help` prints usage instead of starting a billable run.
- **Plan-boundary folds (v3.24.0, AgentFold-inspired, arXiv:2510.24699)** — deep consolidation on an OBJECTIVE signal: a plan step flipping to `completed` folds the turns that served it at a low threshold, labeled with the step; prior digests carry forward as one line each INCLUDING their recovery-segment pointers (a second compaction used to drop them silently). Per-turn folding deliberately not adopted — mutating the mid-prefix every turn would lose the prefix-cache discount the cost model rides on; folds fire only at boundaries, and every fold's verbatim detail stays grep-able in `.reckon/compaction/`.
- **Copy-under-test scanner + honest test coverage (v3.24.2–v3.25.0, QA v3.24)** — the field case: a coverage task closed by 17 green tests, 40 asserts and ZERO coverage — the new test file REDECLARED the functions under test and imported nothing from the project, so every assert exercised a copy (0 of 5 mutations caught; every coverage metric read it as an improvement). Now: a NEW test file declaring a function whose name a project module EXPORTS (ESM, CJS incl. `module.exports` lists, Python) while never importing that module → loud advisory naming the copied symbols and the real exporter; a **test-imports line** per created test ("Test imports: … → (nothing from the project)"); the tests-first hold's directive twin ("import the REAL module — tests must turn RED if the implementation changes"); the `RECKON_PROTECT_TESTS` block text now says creating a NEW test file is always allowed (a coverage run had quit after two blocks). Also: retune-vs-wrapper ranking (a pair where a PRE-EXISTING number changed leads; wrappers — old numbers intact, new clamp joined — trail labeled, so the cap trims wrappers, never findings), and the per-attempt iteration segments now survive the auto-continuation chain (`55 (18/30 + …)`, never a contradictory `55/30`).
- **Field hardening from the Cursor-port campaign (v3.25.2–v3.26.1)** — the first real-customer campaign through a port closed a P0-grade trust bug and a cluster of silencers: the **NO-OP banner never fires on undecidable evidence** (a touched file that was ALREADY dirty pre-run is invisible to the newly-dirty delta — the banner had declared "byte-identical" over a file the run genuinely fixed); **gate-named files are never scratch-cleaned** (the cleanup had deleted `_smoke_probe.py` — a file the gate chain RUNS — and the gate failed twice on its own missing step); a **CodeGraph-unused WARN** fires when the index/MCP sits idle while the run pages through real localization work; an **explicit write-scope guard** ("только add.js" / "only add.js") flags every changed file outside the brief's named list; the copy-under-test scanner learned the **fifth export style** (the IIFE-built `module.exports = RenderUtil` bare-identifier form — the very file that birthed the scanner) and **survives auto-continuations** (`createdFiles`, declared oracle updates, blocked-edit counts and codegraph telemetry now merge across attempts instead of being clobbered by the last one); the architecture classifier no longer contradicts itself (editing a pre-existing file counts as following the existing structure; the mid-run line announces the directive, not a verdict); and the per-segment iterations line notes that caps include the planning budget.
- **Markdown emphasis can no longer disarm a brief matcher (v3.27.0, benchmark-born)** — the tester's agent benchmark surfaced a false "scope creep" on a task whose whole point was writing tests: the brief's literal "Create a **new** test file" tokenized as `**new**`, which no matcher word-list contains, so the brief read as *never asked for tests* — the false warning was the smaller half; the missing-tests hold was silently disarmed the same way. Now every multi-token brief/summary matcher (test-ask, single-backend scope, methodology auto-selection, the "do **not** edit `_probe.py`" probe protection, task classification, and the summary claim checks — a bolded "No **edits** were applied" must still contradict) runs on a normalised copy: `**bold**` / `*italic*` / `` `code` `` stripped, underscores untouched (`snake_case`), spans never crossing a newline (bullet lists are structure), whitespace-adjacent markers left alone (`2 * 3`, glob `*.js`). The fix itself was dispatched through reckon by the tester and pinned verbatim; the engine hoisted it into a shared helper and closed the whole class. On that benchmark reckon scored 10/11 caught mutations on the coverage task (6/7 unnamed by the brief) and 19/19 held requirements across a five-link sequential chain — with all four defects found being the harness's own, not the agent's.
- **Memory grows a second floor: scenarios, provenance, hybrid recall, git cold-start (v3.28.0, TencentDB-Agent-Memory-inspired)** — four adoptions on the existing store, no new dependencies or flags: ≥3 past tasks clustering on the same files **consolidate into one scenario record** (union of files, task labels, the newest shape as the template — surfaced as "SIMILAR PAST TASKS — N related tasks clustered in this area", freeing the episode cap for diversity); every record carries **provenance** — a timestamp, a per-run stamp, and the run's compaction-segment paths as evidence, shown by `memory_search` ("recorded 2026-08-03", "evidence: .reckon/compaction/segment_004.md") so a stored hint can be traced to its verbatim ground truth; recall is ranked by dependency-free **BM25 fused (RRF) with proven benefit** — a rare discriminating term outranks a store-wide common one, and a hint a past run actually edited beats an equally-worded twin nobody used (embeddings deliberately rejected: a provider dependency for marginal gain); and the **first run in a repo with no memory seeds itself from git history** — hot files + their strongest co-change partners, existence-checked, mega-commits excluded, marked as seeds that age out through the normal transfer accounting if they never help.

- **Directive prose is editable text, and the engine reads its own source (v3.79.0)** — the ~4.7k tokens of
  methodology/workflow directive the model receives now live as Markdown under the bundled engine's
  `prompts/directives/`, one file per directive, instead of inside JS string arrays: tuning the wording for your
  stack is editing a file. A missing asset fails loudly with the path rather than running a methodology it
  silently did not apply. Also new: a **duplicate-abstraction advisory** — a function the run wrote whose shape
  (names, strings and whitespace folded out) matches one in a file it had in front of it, which is how the agent
  copying a helper instead of importing it gets two copies that must agree with nothing making them agree. Born
  from applying the same check to this engine's own source, where it found fourteen copies — one of which had
  already drifted apart.


- **The engine held to its own standard, finished (v3.80.0)** — 3.79.0 unified a regex-iteration loop that
  had been hand-copied across the engine and shipped a check against it recurring; that check knew two of the
  three tells and said so. The third — seventeen sites that iterated a *shared* pattern object by resetting it —
  is now closed too, so those scanners are re-entrant and no longer silently require every pattern in their
  table to carry the global flag (a missing one was a hang, in code that runs over every changed file). Measured
  across both releases: 28 copies of one loop in 15 modules, now one implementation, with the check covering all
  three tells. Nothing you drive changes; the scanners behind your footer are simply harder to break.


- **The guard tests the property now, not a list of spellings (v3.81.0)** — the check that keeps the engine's
  regex-iteration loop unified matched source *text*, so one writing of the misuse was caught and others were
  not — and it had already been blind once to a variant of the same idea, which is why v3.80.0 needed a third
  pattern to look for. The shared pattern objects are now **frozen** instead: since the engine's modules run in
  strict mode, every spelling of a write to one throws, and there is no fourth spelling to remember. The QA
  harness that found this also recorded the result worth having from the whole refactor — it moved 17 call sites
  across 8 modules and the harness, written from outside against earlier versions, needed no edit.


- **Port bundles are checked against each other (v3.82.0)** — every port that carries a copy of the engine is
  now compared with the others for what it copies out of `core/`, so a directory added to some builds and not
  the rest fails the test suite instead of leaving one port quietly short. This port was unaffected; the check
  exists because the IntelliJ one shipped for ten releases with the bundled-skills directory missing.


- **The port archives were malformed, and the IntelliJ plugin is what proved it (v3.83.0)** — every zip this
  project produced on Windows carried BACKSLASH entry names, which the ZIP format forbids: `Compress-Archive`
  writes them, and all five ports used it. A Java zip reader — the IntelliJ plugin installer among them — sees
  such an entry as one long filename rather than a path, so the plugin archive had no layout to install. It went
  unnoticed because Windows Explorer and PowerShell's own `Expand-Archive` read backslash entries happily: every
  tool that made the archives also tolerated them. Entry names are now built by one writer shared across the
  ports, each archive's root layout unchanged, and the test suite reads a freshly built archive's bytes back to
  confirm. If you extracted an earlier archive with a non-Windows tool and got one oddly-named file, this is why.


- **Four fixes from a real migration (v3.84.0)** — an operator ported a Java REST client to Go through this
  port and it took seven runs instead of one. The engine defects behind that are closed: a run that hit its step
  budget used to print a green DONE even with its own blockers still listed (it now says it was cut off);
  a brief written with absolute Windows paths lost the drive letter, so files sitting on disk were announced as
  ABSENT and the agent was told not to reconstruct them; Java and Go files came back as outline-only with an
  EMPTY outline, because the definition pattern knew JavaScript and Python only; and the planning phase was a
  flat six steps whatever the brief named, so edits began before the sources had been read. Planning now scales
  with the files a brief actually names.


- **Migration mode — the source tree is the oracle (v3.88.0)** — for a language-to-language port ("migrate the
  Java client to Go"), `--method port` (or auto-detection from the language pair) redefines done: the engine
  derives the source's public surface, reconciles it against the target tree at finish, and refuses DONE while
  any public symbol is neither ported nor accounted for. Renames take one line — `PORT-MAP: old -> new`,
  verified to exist — and deliberate omissions `PORT-SKIP: name — reason`. The coverage map persists in
  `.reckon/migration-map.json` across resumes, the footer prints `Port coverage: N/M ported`, and source-file
  reads are exempt from the outline guards (the source is the spec). Lift: `RECKON_ALLOW_PARTIAL_PORT=1`.


- **Readiness judgment beside the verdict (v3.89.0, `RECKON_READINESS=1`)** — after a DONE write run, one
  extra model call judges whether the work is actually ready, by logic and by named industry standards
  (web-grounded through the configured search provider; never in eval mode). Every concern must quote the run's
  own material verbatim — the quote is checked mechanically, and what cannot anchor is printed as discounted.
  The objective verdict stays authoritative: the footer labels the judgment "not proof", and the exit status is
  decided before the judgment runs.

- **The heavy tiers buy judgment too, and anchored concerns become the next step (v3.90.0)** — `--tier deep`
  and `--tier campaign` now enable the readiness review on their own (non-destructively: an explicit
  `RECKON_READINESS=0` still wins), and an anchored concern no longer just sits in the footer: it enters the
  ranked next-steps queue with `/reckon:rescue --resume` as the follow-up command. Discounted (unanchored)
  concerns never do — a worry that could not cite the run is not laundered into your work queue.


- **Migration mode survived its own field shape (v3.91.0)** — three live runs of the full port chain against a
  real Java library, before handing the feature to operators, caught five defects; each is fixed and pinned on
  the artifact that found it. The JS/TS surface extractor now sees methods of exported classes (a correct,
  idiomatic port had been held as 16 MISSING); a qualified `PORT-MAP: a -> Class.b` resolves via its last
  segment while a qualified phantom still fails; Kotlin, C#, Ruby and PHP gained extractors — with an
  invariant test that the languages the intent detector can name and the languages with an extractor are the
  same set, and a runtime guard that turns the coverage hold OFF out loud if they ever diverge (undecidable is
  not evidence); the readiness review's first live run surfaced a wrong-scope binding (fixed, pinned by name);
  and a contract literal with placeholders (`/items/%s`) is judged by its static segments, so a target
  carrying `` `/items/${id}` `` is no longer a false alarm. The final run passed clean: DONE, gate green,
  19/19 ported, the judgment live.


- **The verdict's signal inventory is asserted from the source (v3.92.0)** — the QA harness's report on ten
  releases found nothing to fix and one lesson worth keeping: a signal a function accepts but never reads is
  invisible exactly where test coverage is deepest. The engine's suite now parses `buildRunVerdict`'s own
  parameter list and requires every signal to either flip a baseline DONE with its exact reason and lift flag,
  or be explicitly classified as read-but-never-accusing — so a future signal wired in without an assertion
  fails `npm test` instead of a field report. Nothing you drive changes.


- **The port is faithful; the scanner was the finding (v3.93.0)** — the first external migration benchmark:
  `tomli` (936 lines of Python, a complete TOML 1.0 decoder) ported to JavaScript and scored against a
  held-out 711-case corpus the agent never saw, with the source's own measured score as the baseline.
  Result: 700/711 — the source's exact score, with **identical failure sets, case for case**. The run's one
  finding was in the engine: the RCE-sink advisory flagged `re.exec(src)` — `RegExp.prototype.exec`, which
  cannot execute code — because the eval/exec pattern's `\b` matches after a `.`. Fixed with a lookbehind
  for the whole bare-call class, pinned verbatim; and the suite now runs that scanner over the engine's own
  142 modules and pins the flagged set to the three genuine matches — the advisory can no longer tell an
  operator to remove or justify a fifth of the engine's own source.


- **A port brief needs no flag (v3.94.0)** — by operator direction, a task that reads as a
  language-to-language port ("port the Java client to Go") now engages the port methodology and the coverage
  machinery **with no `--method` at all**, through the same precise AND-gate `--method auto` uses; the footer
  shows `auto→port` so the inference is visible. The semantic classifier's enum also gained `port`, so a port
  brief in a language the EN/RU regex floor cannot read reaches the directive through meaning — and while the
  deterministic gate fires, the fuzzy classifier can no longer reroute the run to ddd/tdd (the floor
  decides). An explicit method, `RECKON_METHOD`, or `off` always wins — nothing is hijacked.


- **Benchmark A2 hardening: five fixes from a 3 295-line live migration (v3.95.0)** — an external held-out
  benchmark (commonmark.js → Python, scored 97.7% against the official spec corpus, 11 cases behind the
  maintainers' own hand-written port) surfaced and closed five defects: the scratch cleanup no longer treats
  Python's `__init__.py` / `_private.py` conventions as litter, **moves** files into `.reckon/scratch/`
  instead of deleting, and honours the model's own `SCRATCH: <path> — <reason>` declaration; the JS surface
  extractor reads **all nine real export forms** (ESM and CommonJS — default idents, named lists, barrels,
  `exports.x`, `module.exports` objects and whole-module) instead of three, so the coverage hold is neither
  a rubber stamp on CommonJS targets nor blind to a CommonJS source; a write run that ends silently — no
  message, no finish, no edits — is now `❌ NOT DONE (silent-end)` instead of a green pass; Python class
  methods are surface, so a class-based API finally gates; and the port-mode iteration budget scales with
  the measured source volume (your explicit budget always wins) instead of dying at a flat cap on anything
  above ~1 600 lines.


- **The budget raise now actually applies, and your explicit budget is honoured (v3.96.0)** — benchmark A3
  (parse5 → Python, 9 600 lines) caught v3.95.0's raise being announced and then clamped straight back:
  "raised to 360" and "Iteration 1/100" three log lines apart, because the cap was enforced independently at
  four downstream sites. One run-level ceiling now exists and every clamp consults it — the banner and the
  loop can no longer disagree, and the suite counts the clamp sites so a new independent one fails the
  build. An explicit `--max-iterations` / `RECKON_MAX_ITERATIONS` is honoured up to 400 (it used to be
  silently cut to 100); defaults are unchanged. Also measured by the same cycle, for your planning rather
  than as a defect: migration fidelity falls off a cliff between ~3 300 lines (97.7%) and ~9 600 lines
  (58.8%) — on builds that size, chain `--resume` runs and write the strongest gate you can afford.


- **Block decomposition — the size-cliff answer (v3.97.0)** — a large port is now planned as
  dependency-ordered blocks of ≤3 000 source lines (files atomic, imports before dependents), and the
  sequence is driven by a synthesized gate chain: one step per block, your product gate last, so the run
  migrates block by block and DONE still means every gate green. The plan is deterministic — a resume
  recomputes it — and a block whose gate stayed red through a full run splits automatically on the next
  resume. The same discipline covers a from-docs build: a brief referencing a spec with enumerable routes is
  decomposed by its own documented units, block 1 an explicit PROTOTYPE evaluated before anything grows, and
  every unit's test derived from that unit's documented sentence ("responds to If-None-Match" means the test
  sends If-None-Match). Your own `--until-all` chain always wins; `RECKON_PORT_BLOCKS=0` /
  `RECKON_SPEC_BLOCKS=0` opt out.


- **Redaction no longer eats source code, and the block plan covers the whole tree (v3.98.0)** — the QA
  benchmark's own retraction cycle: `token` is the central noun of parsers and auth libraries, and the
  credential-assignment pattern matched it — `_err(token: Token, …)` came back with `***REDACTED***` where
  the type annotation was, 193 times across parse5, silently. The value must now LOOK like a secret (≥16
  chars, mixed alphabet), real keys still redact, and every `read_file` that redacts says so in its result.
  Because of this, the previous "quality falls off a cliff with size" observation is RETRACTED — that run
  measured corrupted source, not scale. Also: the block plan's file list now comes from the brief / the
  tracked source tree (not from symbol extraction, which silently dropped 40% of parse5 including the
  tokenizer), and the dependency graph keys by path, so four `index.ts` files no longer collapse onto an
  arbitrary survivor — verified on the real tree: 9 615 of 9 615 lines planned, dependencies ordered first.


- **Oversized files gain parts; gateless targets keep the plan (v3.99.0)** — a source file larger than the
  block cap stays ONE block (a file is atomic) but its public symbols now slice into parts, each with its
  own gate step and test file (`port-block-3.2` → `test_block_3_2.py`), and a red part doubles the slicing
  on the next resume — the automatic re-decomposition finally reaches the case it used to skip. And when no
  scaffolding-free test runner exists for the target (Go, Rust, …), or your brief explicitly declines
  tests, the decomposition no longer vanishes: the same ordered plan ships as a directive-only brief, with
  your product gate as the only objective check and a log line saying exactly why.


- **A block gate cannot quietly verify itself, and inputs get a one-command audit (v3.100.0)** — the
  circular-oracle shape (`assert.equal(parse(x), parse(x))` — the same call on both sides, proving only
  determinism) is now flagged by the hollow-assertion scanner in JS, jest, unittest and bare-python forms;
  the deeper variants are already caught by the auto mutation probe, which replays the ENTIRE gate chain —
  every synthesized block step — per mutant, and that wiring is now pinned by name. New command:
  `reckon-companion redact-audit <path>` checks a candidate source tree against the runtime's own redaction
  rules before you spend anything on a run — CLEAN or a per-file list with exit 1.


- **Typed TypeScript methods are surface now, and self-authored gates say so (v3.101.0)** — a return-type
  annotation (`): void {`) used to make a method invisible to the extractor AND the definition outline, so a
  typed class read as one symbol: parse5's Parser went from 1 extracted symbol to 15 (14 methods), the
  coverage hold finally holds on the API rather than the class name, and the v3.99.0 symbol parts engage on
  the very file that motivated them (2 parts, 7+7 symbols). `Bearer` prose is safe too — "bearer
  authentication" keeps its words while JWTs and opaque tokens still redact (mixed-alphabet shape check).
  And the footer now marks synthesized block gates as AUTHORED BY THIS RUN: their green sequences the work —
  judge external fidelity by the product gate and your own oracle.


- **The benchmark ledger, and its three defects closed (v3.102.0)** — the consolidated programme report
  formalizes the retraction: migration fidelity is FLAT across a 10× size range (A3 on intact source:
  98.8%, the second-smallest gap to its own baseline) and cost per line falls with scale. Closed from its
  open list: the gate-loop budget now scales with a synthesized chain (steps + 1, capped — a five-block
  98.8% port is no longer NOT DONE on arithmetic; your explicit RECKON_MAX_GATE_LOOPS still means what you
  typed); the spec decomposition chooses its unit family by dominance — routes for an HTTP reference,
  uppercase COMMANDS for an FTP/CLI one, nothing when nothing dominates (never gates on noise); and a
  provider outage (HTTP 503) is a named leading verdict reason that suppresses the no-edits accusation —
  zero edits under a dead provider is a consequence, not the agent's doing.


- **Four honesty fixes from the six-category ledger (v3.103.0)** — a red baseline no longer excuses a
  DIFFERENT failure: the gateless post-run check compares executed-test counts, so a suite that went from
  running 779 tests to a collection error running zero is this run's regression, not "already red";
  `retunedConstants` learned the file-level literal multiset, so an extraction refactor that MOVES
  `respond("530 …")` lines is silent while a number the file genuinely lost is still caught; the command
  evidence store keeps the TAIL of output too, so a long suite run's "600 passed" summary grounds the
  agent's truthful report instead of flagging it; and the provider-outage suppression now reaches the footer
  note and the next-steps queue — a dead provider gets "wait, then resume", never "re-dispatch".


- **Mined from opencode, part 1: formatters and your rules file (v3.104.0)** — opt-in `RECKON_FORMAT=1`
  runs the project's own formatter (local prettier only from `node_modules/.bin`, ruff/black, gofmt,
  rustfmt) the moment each edit lands, so diffs stay formatter-clean and a gate-run formatter has nothing
  left to rewrite; failures are a footer note, never a failed edit. And the repository's own `AGENTS.md`
  (or `CLAUDE.md`) now joins the prompt as labelled PROJECT RULES (default on, `RECKON_PROJECT_RULES=0`
  to disable) — screened by the injection-marker scanner and skipped OUT LOUD when it trips, because a
  cloned repo's rules file is authored by whoever published it.


- **Mined from opencode, part 2: live diagnostics and operator hooks (v3.105.0)** — each landed edit gets
  one instant syntax check of that file (node --check / python ast.parse — the granularity of their LSP
  loop with zero daemons; their own docs warn LSP "can slow down agent workflows"), and a file that does
  not parse is reported to the model one turn later instead of one gate-loop later
  (`RECKON_LIVE_DIAGNOSTICS=0` to disable). `RECKON_HOOKS` adds an explicitly opt-in operator seam:
  toolExecuteBefore can block or rewrite a tool call, toolExecuteAfter observes — hooks run in-process, so
  nothing loads unless you set the flag yourself, and results are not replaceable by design.


- **Mined from opencode, part 3: the engine speaks ACP (v3.106.0)** — a new `reckon-acp` distribution
  makes Reckon an Agent Client Protocol agent (agentclientprotocol.com): Zed's `agent_servers` and any
  other ACP client spawn it over stdio, and each `session/prompt` becomes ONE honest engine run whose
  own log streams back verbatim — the adapter invents no prose, a red gate arrives red, and
  `session/cancel` kills the run. Same engine, same gate, one more host protocol.


- **Recorded results and bounded tools (v3.195.0)** — owned MCP progress/cancellation and optional authenticated loopback NDJSON (`RECKON_MCP_SOCKET_PORT`/`TOKEN`; not Streamable HTTP); recorded review/debate, diff/counters, eligible conversation forks, workspace history, one-run model/effort and selected-file chips. `RECKON_CODE_MODE` enables bounded JSON programs through guarded dispatch. Optional `RECKON_REVIEW_REPRO` with a pinned `RECKON_REPRO_IMAGE` and explicit `RECKON_REPRO_COMMAND` reports not-run without Docker. `RECKON_LEARNING_COMPARE` plus `RECKON_LEARNING_CANDIDATE` keep human criteria, language, authority and shared budgets; no automatic skill promotion. `RECKON_LANGUAGE=auto` follows the locale, config overrides the default, an explicit human language wins. Differential execution requires a project recipe and `--run`.
- **Engine safety, refinement and language (v3.194.0)** — a narrow contained cleanup command can ask for one exact-call approval; hard protected/private/oracle/link guards remain. Removal-oracle conflicts, Qt lifecycle guidance, global Python test stubs, serializer keys and production export references are bounded advisories, not extra acceptance tests. Interactive `task --refine` confirms Run; MCP `reckon_refine` returns the same card without execution. Optional JSON-array `RECKON_API_KEYS` rotates only on a typed quota error within the existing retry, budget and deadline. `RECKON_LANGUAGE=auto` follows the locale; a BCP47 config overrides the default and an explicit human language wins.
- **Diagnostic reporting and run observability (v3.193.0)** — an explicitly agreed report-only diagnostic records a real attempt with its exit and timeout data; a separate report criterion judges the answer. Refinement sees the same Maven wrapper/home/PATH launcher as execution. Continuity discloses history loss and bounded recovery; API errors name the actual safe host. `result <job> --export result.json` exports recorded evidence only (2 MiB bound, redaction, a new contained file). Five exit-zero output recognizers keep counters, warnings and file names. No new environment variables.
- **Host-correct agreed acceptance (v3.192.0)** — every distinct agreed command criterion runs in final acceptance; later independent checks keep their measured results after an earlier red. Maven uses the project wrapper, then `MAVEN_HOME`/`M2_HOME` or PATH. On Windows the narrow read-only `find` directory/-name/pattern form enumerates matching files natively; arbitrary shell syntax is not approximated. Manual and visual review stays unverified, and response-only tasks get no unrelated suite. No new environment variables.
- **Compact cards, Markdown and selected images (v3.191.0)** — the IntelliJ chat opens a short task card with type, language, criterion counts and write/command/manual authority; Details, Full task, Copy and Edit before Run. Answers render headings, lists, quotes, emphasis and tables; code stays literal, HTML escaped and model links plain text. Drop PNG/JPEG/GIF/WebP files onto the pet to attach them (at most 8 images, 8 MiB each, 24 MiB in all, 20 million pixels each); refinement is text-only, Run sends the selected images. No new environment variables.
- **Integrated compatibility release (v3.190.0)** — legacy raw-lens `stats.consensus` stays compatible; independent resolved models and human labels use `crossModelConsensus`. Includes shared setup, IDE repair, portable CodeGraph, worktree setup/carry/resume, separate judges, typed ACP and retained human result criteria. No new environment variables.
- **Refinement field correction (v3.189.0)** — optional model-card metadata can be null or absent; text responses need no invented artifact or unrelated test. Real files, code commands, agreed response checks and manual/visual criteria stay strict; all human answers and the language survive. The host journal records fixed error labels, round and exit, never raw cards, answers or credential URLs. No new environment variables.
- **Setup and portability candidate (v3.188.0)** — `capabilities --json` and `setup --json` share setup evidence and supported feature inventories; `--skip-api-check` is offline and never ready. Installers inspect the engine offline before registration. IDE Settings Apply checks changed nonempty credentials against the draft endpoint/runtime before saving; rejected or cancelled checks save nothing. Console/chat offer Settings/Re-check and explicit checksum-verified Download Node, preserving typed tasks on failure. For checkout CodeGraph startup, merge `codegraph.mcp.json` into local `.mcp.json` and launch from the repo root with Node on PATH. No new environment flags. Current focused checks:208/208,0 failures/0 skips; complete release proof and live IDE/MCP/service acceptance remain pending. This release also includes the worktree/judge/ACP/refine batch described below.
- **Backlog implementation batch (release pending)** — judge model/API URL/key can be configured separately; a different origin requires its own credential. The optional stop review uses a read-only judge role, and consensus counts distinct resolved models. CLI `task --write --worktree --setup "<command>" --carry` prepares an isolated tree; setup and model calls share the run deadline. ACP now exposes typed tool/plan events and bounded actual edit diffs; supported forms deliver a validated answer once, otherwise use manual steer. Refine preserves content-task requirements without unrelated command questions and reports safe transport cause codes. Shared release suites/packaging and live IDE/ACP acceptance remain pending; the 3.187.0 evidence below covers the earlier candidate.
- **Integrated release candidate (v3.187.0)** — typed result contracts keep human requirements and language; responses and artifacts use their agreed content criteria, code uses agreed commands, and visual requirements stay explicitly unverified until inspected. Pets, `RECKON_MAX_USD`, chat polish, `RECKON_TEST_TIME_SCALE` and fresh command caches are integrated.
- **Every question proposes an answer — dimmed, taken with Tab (v3.186.0)** — from the operator's request: a refinement question and the agent's own question now carry a proposed answer (`suggested`: the answer the asker would assume; for a choice, one of its options); an empty answer field shows it dimmed with a «Tab» hint, Tab fills it (still editable), Enter sends what the field holds, and a suggestion is never sent by itself; the suggested option of a choice is marked. Works in the chat view and in the pet's Quick Chat. The view counts suggestions shown and taken.
- **Talk to the pet (v3.185.0)** — from the operator, after trying the pet and comparing it with the Codex app's: click the pet (or press *Alt+Shift+Space*) for Quick Chat — type a task (it goes through the chat view: refinement, the history, a steer during a run), or answer the agent's open question with one click; a microphone records up to 60 s and transcribes it through an OpenAI-compatible `/audio/transcriptions` endpoint you set (URL, model, key in the IDE's password safe; Win+H dictation is the fallback hint). Right-click: Quick Chat, Cancel run, Open agent log, Collect diagnostics, Mute, Tuck away. The pet falls over when the engine stops without finishing (click it for the log), sleeps after idle minutes, shows the number of unseen finished runs, hops and raises a system notification when the agent waits and the IDE is not in front, and can play three short synthesised sounds (off by default).
- **The IDE chat view can be observed — by you, by a log you can send, and by end-to-end tests (v3.184.0)** — from the operator's run on another machine (the sent task was not in the history; after it «the agent outputs nothing»; no log to look at): what you send is drawn at once (a refined task as a collapsible «Task card», refinement answers and answers to the agent's questions as rows); an engine that stops is reported with its exit code and last error lines and an *Open log* button, and a Cancel reads as cancelled, not as a crash. *Tools → Reckon → Show Agent Log* opens a live log of every intent, engine start (no prompt text, no environment values), exit and error, redacted, also kept in `~/.reckon/logs/ide-host.log`; *Collect Diagnostics…* writes one redacted zip to send. The host's logic now runs without an IDE, and end-to-end tests drive it with the real engine and the real page — they found six defects, now fixed, among them every engine progress line shown as an error (which made the run look dead).
- **Pets in the IDE, like the Codex app's — and your own (v3.183.0)** — from the operator's request: a pixel-art pet floats over the IntelliJ window (not only the Reckon tool window) and shows the agent's state in a thought bubble: dots while it works, a red clock while it waits for your answer, a green check when done, a red cross on failure, a wrench when the setup needs fixing. Six built-in pets (cat, dog, fox, owl, robot, slime), drawn as 32×32 mobile-game sprites; drag it anywhere, click it to open Reckon, *Tools → Reckon → Tuck Away Pet / Wake Pet*. Your own pet: a folder in `~/.reckon/pets/<name>/` with `idle.png` (a strip of square frames) and optionally one PNG per state and a `pet.json`; it appears in Settings → Tools → Reckon beside the built-in ones, and the plugin draws the state bubble over it. The settings also gain *Model API URL* (default `https://api.deepseek.com`; any OpenAI-compatible endpoint, passed to the engine as `RECKON_BASE_URL`).
- **DeepSeek's reference recipe, read and measured (v3.182.0)** — from the operator's pointer to github.com/deepseek-ai/deepseek-recipe: its V4 template renders an assistant turn's earlier `reasoning_content` in thinking-mode tool loops, and the engine drops it. `RECKON_REASONING_PASSBACK=on` now sends it back (only in requests whose thinking is enabled); it stays **off**, because a probe on the hosted API shows the field is accepted and not used (prompt tokens identical with and without it, on flash and on pro) and an A/B of 12 real runs showed no change in gate or verdict (6/6 both arms). The `latest_reminder` role is accepted but showed no gain over a plain user message. The IDE settings now say what each effort sends (`xhigh` is thinking max). Reports in `docs/measurements/`.
- **The IDE chat view checks the setup, never loses a task, and always shows what the agent is doing (v3.181.0)** — from the operator's first run of the view in an IDE (a task typed with no API key set vanished and the field was cleared; no health check, no setup helper, no sign of life; they pointed at the Codex app's «Pets»): the view runs the engine's `setup --json` on load and on demand and shows a checklist (Node, API key, API reachable, balance) with *Open settings* and *Re-check*; *Send* is disabled only while a checked setup fails; the typed text is kept until the host accepts it and put back on an early error, which is drawn as a row with the fix; every wait («Refining your task… 4 s», «Starting the engine…») is a row with a clock; and a small drawn companion in the header shows one state — needs setup, ready, refining, thinking, working, waiting for your answer, done, failed, cancelled — with a label, the step's elapsed time and the engine's counters (it can be hidden; the label carries the meaning, not the animation). The host no longer opens the settings dialog by itself. No measurement behind it.
- **The IDE plugin's agent view is a chat of events (v3.180.0)** — from the operator's request for an event-oriented interface that looks like the Devin desktop app (their two screenshots are the model; no measurement that an event view helps a reader; the view counts what it could not place — `unknown`, `gaps` — as the start of one): in IntelliJ IDEA the Reckon tool window is now one page in a JCEF browser, drawn from the typed event stream of v3.178.0 — a card per tool call (title, the command, the clipped output tail, the exit code), a lighter «Rejected …» row for a refusal, collapsed «Thoughts», the answer as markdown with file chips that open the file, the plan, the gate, a verdict footer, a question card that answers through `steer`, and a composer whose Rescue mode runs `refine` first (questions, then the card in an editable field) and starts the task with the card and its flags. The page sends intents, never a command line; the host builds every argv in a class with no IDE dependency, and the console panel stays when JCEF is unavailable or the setting *Use the chat view* is off. The engine itself gained one fix: the agent loop now really emits the `message` events (thought / answer) that v3.178.0 specified and nothing produced. **The Java that touches the IntelliJ Platform and JCEF was written against the published API and was not compiled or run** (no Gradle or IDE on the build machine); the first build must check the calls marked `FIRST-BUILD CHECK`.
- **`refine`: a rough task is written up as a card, checked by the engine, and the human is asked only what blocks it (v3.179.0)** — from the
  operator's request (no measurement that a refined card beats the rough task; `stats` is the start of one): `refine "<task>"` is a stateless command of
  at most two rounds that makes ONE model request per round after the engine gathers the facts itself (the inferred gate, every `package.json` script,
  the top of the tree, which mentioned paths exist, what the prose forbids and targets), renders the card in the repository's format and checks it with
  coded findings (a criterion without a command, a command that cannot run here, a missing starting file, a path both allowed and forbidden, and a
  disagreement between the card and the engine's own brief parser). Round 2 always returns a card — an open doubt is an assumption. `--json` prints one
  object with `flags` (`until`, `forbidden`, `method`) to start the task with; nothing is written.
- **A typed event stream: one card per tool call, a refusal as its own outcome, a vocabulary mapped onto ACP (v3.178.0)** — from the
  operator's request for an event-oriented agent interface (no measurement behind it; the coverage figure is the new measure): every run
  writes `<job>.events.ndjson` beside the unchanged text log — sixteen schema-validated event types; `tool.call` → `tool.update` →
  `tool.result` share the model's `call_id` and the engine computes what a card draws (`kind`, `title`, `locations`, `status`, the
  output's `tail`, `exit_code`); the 19 policy refusals end `rejected` with a reason recorded beside the result, so the model's tool
  message is unchanged; `gate.step`, `notice` and `run.finished` (the run's own verdict, the report, the share of events that fell back
  to the untyped `log`) complete it. Served by `task --events`, `watch --events <job>` and `events <job> --from <seq>`.
- **Adversarial verification and a debate with a judge that only adds lines (v3.177.0)** — from the operator's proposal (no field
  run behind it): `RECKON_ADVERSARIAL_VECTORS=N` makes each review critic account for at least N failure hypotheses — a finding or
  an anchored `examined` entry — and the engine counts what it can verify (a quote by quote-integrity, an entry by its file and
  line range); none found is a valid answer, and a shortfall is a report line, never a verdict. `adversarial-review --debate`
  (or `RECKON_DEBATE=1`, MCP `debate`, with `RECKON_DEBATE_JUDGE_MODEL`) stages a Critic / Defender / Judge debate over the
  `critical` and `high` findings: the defender must answer the critic's numbered points by id, a reply that names no point or
  repeats itself is a recorded non-answer, a defender's quote is checked against the tree, and a judge on a different model
  writes the outcome as lines only — severity, confidence, verdict and the exit status are untouched. The ceiling
  (`F × (2R + 1)` calls) is printed first.
- **A contradicting brief is a question, a contradicting test is not a reason to bend the product, a task can have a tree of its
  own, and a limit stop leaves an account (v3.176.0)** — from the project A phase 3 feedback (2026-09-29): a card that said
  «Доработать publish.ts» and then «НЕ менять publish.ts, paths.ts» got the run refused its own deliverable, so a path the
  brief forbids AND targets is now *contested* — still refused, but as a `QUESTION:` naming the contradiction, with
  `pathConflicts` / `questions` on the result and a steer line `ALLOW-PATH: <path>` to lift that one path; `--forbidden <paths>`
  / `RECKON_FORBIDDEN_PATHS` is the machine list, never lifted by prose. Shared code (`auth/guard.ts` bent 401→403 to pass a
  wrong test) edited in a run that had a red and that the brief does not name is a footer line and a question
  (`RECKON_SHARED_CODE_PATHS` extends the list), and the gate fix-loop prompt names the honest answer, `CONTRADICTS: <test> —
  <reason>`. `task --write --worktree` / `RECKON_WORKTREE=1` runs in a worktree on the branch `reckon/<job-id>`, never removed by
  the run. A run stopped by the clock, the iteration budget or an exhausted balance prints `PARTIAL — stopped by <reason>` (files,
  gate, unverified, remaining, the resume command), stored on the job and read by `--resume-last`; an HTTP 402 is `usage_limit`
  after ONE request.
- **The operator surface: a clock sized like the budget, a gate step timed from its baseline, counters in status
  and a watch stream, one budget in the footer, engine state out of the index, the methodology and what it arms
  (v3.175.0)** — the remainder of the project A field campaign (2026-09-23): the 60-minute default clock cut a
  run the engine had sized at 266 steps, so the run clock is sized once, at start, from the granted steps at the
  workspace's measured pace (×1.5, capped by `RECKON_RUN_TIMEOUT_MAX_MS`, default 4 h), said in the first lines
  (`Budget: …` / `Run clock: …`) and never extended; a 120-second step timeout killed 10-minute steps, so each
  gate step's timeout is 3× its last measured duration from the gate ledger (floor 120 s) and `--gate-baseline` /
  `gate_baseline` / `RECKON_GATE_BASELINE=1` / `--gate-preset auto` measure the chain before the model's first
  turn (`Gate baseline: build 3s ✅ · unit 1s ✅ → step timeouts 2m · 2m (×3, floor 2m)`, a step red before the run
  named there and in the footer); the job record carries `counters` (iteration, budget, edits, files, gate `{
  step, status, loop }`, cost_usd, elapsed_ms, done) and `method`, `status --json` returns them, `reckon-companion
  watch <job-id>` tails the log (`--json`, `--from-start`; exit 0 at the end, 2 at the timeout), and the text
  status has no `Cancel:` line and names the methodology; the footer prints one `iterations: <spent> of <budget>`
  pair with `planning:` / `gate loops:` / `continuations:` as their own lines; engine state under `.reckon/` goes
  into `.git/info/exclude` as a managed block on a write run's first use (never `skills/`, `rules/`, `hooks/`);
  the methodology line names its chooser and what it arms (`chosen by the words «unit-тесты» … Arms: a covering
  test is required (NOT DONE without one); …`), and a brief with a start list gets no existing-equivalent check.

- **The loop's judgement: an allowed red is printed, a contradiction is a named NOT DONE, a hold is one-shot per
  run, and a migration that drops data is held (v3.174.0)** — from the project A field campaign (2026-09-23), the
  second half: the operator's steer said the e2e red was another change's and the gate could not hear it (two more
  cycles, ≈46 minutes, NOT DONE); now `--gate-allow-fail <pattern>` / `RECKON_GATE_ALLOW_FAIL` / MCP
  `gate_allow_fail` / a steer line `ALLOW-FAIL: <pattern>` name a failing test — a red step passes only when EVERY
  test it failed matches one, the failing tests are read from the runner's own output (ten runners, pinned by the
  corpus), and the chain trail cell and the verdict say `1 red allowed by the operator: <file>` — never subtracted
  silently. The product bent to a defective oracle because the honest answer had no shape: a finish line
  `CONTRADICTS: <test> — <reason>` (the path must exist) is a `blocked` criterion row and the
  `oracle-contradiction` reason, and the oracle refusal names it at the moment of temptation. A created or edited
  migration that drops a table or a column, truncates, or rebuilds a table over an existing name (SQL and ORM
  forms, net-added) is a footer line, finish hold #30 `destructive-migration` and a verdict reason unless the
  brief names the migration (`RECKON_ALLOW_DESTRUCTIVE_MIGRATION=1` lifts it); edits outside the places a start
  list names are a footer line, never a refusal. Every one-shot hold is one-shot per RUN now (the fired ids cross
  every resume), the gate chain's own steps are the run's evidence — `ungrounded-numbers` finds the gate's `ℹ pass
  8`, `broad-regression` is satisfied by a broad runner the gate ran — and run 2's four repeats become one.

- **The same failure in every runner's dialect, the brief's prohibitions in its own language, and no hold that
  demands a forbidden write (v3.173.0)** — from the project A field campaign (2026-09-23): the v3.172.0 repeat
  stop never fired because Playwright's `103 passed (5.0m)` moved the failure hash between cycles (≈46 minutes of
  loops after the operator had said the red spec was another change's); every wall-clock form the common runners
  print is normalised by unit now — never a digit without a unit — and pinned per runner by a corpus of real
  runner output (`core/tests/fixtures/runner-tails.jsonl`). A brief's `ЗАПРЕЩЕНО tests/, docs/backlog.md, …` line
  and «не менять publish.ts, paths.ts …» protected nothing — the parser read backticked English only; the
  FORBIDDEN block, unbackticked paths, directories and `{a, b}` lists are read in English and Russian, and a
  refusal quotes the brief's line. The `named-test-file` and `brief-part-unmet` holds never demand a write the run
  may not make (the lead's read-only acceptance tests, four times), and the missing-anchor note names only what is
  really absent — eleven of eleven flags had been false.

- **The daily canary names a killed run instead of printing `NaN` (v3.172.1)** — the engine suite grew past the
  routine's 10-minute budget with v3.172.0's end-to-end cases, `spawnSync` killed `npm test`, and the report
  said `suite: pass=NaN fail=NaN` under a tail that ended on a passing test — a killed run rendered like a red
  one. The suite step now reads its capture through a predicate the suite tests (`suiteVerdict`): a summary is
  read as it is; no summary says why — "TIMED OUT after 600 s with no summary — 2 test(s) had reported; last:
  …" or "no summary (exit 1) — …"; `NaN` cannot appear, and the harness step says the same when its run is
  killed. The suite's budget is its own setting, `RECKON_CANARY_SUITE_MS`, default 30 minutes. Four mutations
  red, green restored; the same day's canary, re-run under the fix, reads green.

- **Mined from alphaXiv/OpenResearch: a fix loop that gets worse or does not move stops and says so; papers are
  searched where papers are (v3.172.0)** — three of the autoresearch harness's rules had no counterpart here.
  *"Stop after consecutive failed or regressed runs"*: the exit-gate fix loop stopped only on a no-disk-change
  loop and on an infrastructural red; it now parses each gate run's failing count (the evolutionary layer's
  `parseTestCounts`) into a trail beside the exit trail and stops after two consecutive strict increases
  (`RECKON_GATE_REGRESSION_STOP`, default 2, `0` disables) — the footer prints `failing 12 → 19 → 23 — stopped
  after two consecutive regressions`, the `gate-red` reason says the loops made it worse. *"The same failure on a
  second node is one setup problem — ask"*: a failure signature (the failing step plus its normalised last
  fifteen lines) per run; two identical consecutive runs despite code changes stop the loop
  (`RECKON_GATE_REPEAT_STOP`, default 2) — "a red that does not move when the code does is a setup problem
  rather than the code"; a best-of-N run whose every sample failed identically says so instead of "no sample
  passed", and a port block that fails exactly as an earlier block did is named, not split. *"Academic retrieval
  before web searches"*: `--method research` gets a native `paper_search` over OpenAlex (no key;
  `RECKON_PAPER_SEARCH`, `RECKON_OPENALEX_MAILTO`) — DOI URL, authors, venue, an abstract rebuilt from the
  inverted index — with the same untrusted-data wrapper and lookup count as `web_search`, never in eval mode.
  Pinned end to end through the companion's own process (three cases per stop, the sampling and block helpers,
  a mocked OpenAlex run, the directive audit); the shared end-to-end helpers moved into `helpers.mjs` and the
  temp-workspace cleanup retries. Built with Grok Bot as the executor — three tasks and one follow-up, thirteen
  source mutations red, one wiring pin tightened from a name's presence to the call itself.

- **The Cursor plugin installs in one click: no placeholder, slash commands, MCP as the working path, a git HEAD
  in the folder (v3.171.0)** — a tester's UI install of the v3.167.1 plugin build, reworked by hand until it
  worked, established four facts, and the build honours them instead of documenting a workaround: Cursor does
  NOT substitute `${PLUGIN_ROOT}` and spawns a plugin's MCP server with the workspace as cwd (a relative path is
  as dead as the placeholder) — `mcp.json` now runs `node --input-type=module -e "<locator>"`, which honours
  `RECKON_MCP_SERVER`, then `PLUGIN_ROOT` / `CURSOR_PLUGIN_ROOT`, then walks `~/.cursor/plugins` for a tree
  carrying `reckon/mcp-server.mjs` and a manifest named `reckon` (the same text ships as `reckon/mcp-locate.mjs`);
  `/` commands come from `commands/`, not `skills/` — nine `commands/reckon-*.md` wrappers and the manifest's
  explicit component paths; the agent needs no path to the plugin — plugin-flavoured skills, rule and
  `reckon-rescue` call the `reckon_*` tools, and the server gained `reckon_steer`, `reckon_memory`,
  `background` on reviews and `review_gate` on setup; *Add plugins from folder* skips a folder whose git HEAD does
  not resolve — the build commits the plugin folder, so the folder and the zip carry a HEAD. Install: add the
  folder (or copy to `~/.cursor/plugins/local/reckon`, or the marketplace), Reload Window once, trust the hooks.
  `install.mjs` and the `sessionStart` self-heal remain for old copied trees. Pinned by three handshakes through
  the locator from a foreign cwd. The first task built with Grok Bot as the executor — two rounds, eleven
  source mutations red against its tests.

- **What the model declared away is not done: `blocked`, strict completeness, and the review against the
  manifest (v3.170.0)** — Stages 3 and 4 of the port pipeline (`docs/port-pipeline-proposal.md` §4.3, §4.4).
  The field's accepted port said DONE with `types 1/35`: thirty-three sibling-artifact DTOs, each declared away
  with one honest `PORT-SKIP`; the ledger had recorded exactly that and the verdict never read it. A domain
  type declared nowhere in the tree, with no counterpart and no `sources` in `reckon-port-manifest.json`, is
  `blocked` now — the `PORT-SKIP` stays on the row, the status says the work is the operator's (the DTO source
  or schema; a `sources.dtoSource` / `sources.schema` path that exists in the workspace lifts it, a thin
  counterpart stays `open` as the model's to fix); the vector prints `types 1/35 (33 blocked)`. Under
  `RECKON_COMPLETENESS=strict` every obligation in a gated kind — brief parts, port operations, types, fields,
  contract, wire, test cases — that is declared, claimed, open or blocked is ONE named NOT DONE reason listing
  them, blocked first ("completeness is strict and 34 obligation(s) are short of evidence — types 33 blocked,
  1 declared · tests 6 open: FolderDTO (blocked: …) … [lift with RECKON_COMPLETENESS=default]"); unjudged rows
  and the plan's ticks never are; the footer says `completeness: strict`. `auto` — what `--tier campaign`
  fills — is strict for a `--method port` run and default otherwise; unset stays the record beside the verdict.
  `reckon-companion review --manifest reckon-port-manifest.json` is the independent review with the manifest as
  its oracle: every ported operation's counterpart compared with what the source sends (verb, path, query keys,
  headers, the fields the source uses), each mismatch a finding with the operation id and the line, the open,
  declared and blocked rows reported as unfinished work, the target's tests never counted as evidence of parity.
  Pinned through the companion's own process against a local model server: the strict verdict on a port at
  campaign tier, its lift, and the manifest review's prompt and note.

- **The manifest is derived, not written, and a ported operation must send the source's wire (v3.169.0)** —
  the first two pieces of the port pipeline (`docs/port-pipeline-proposal.md` §4.1, §4.2). The reviewer of the
  field's accepted Go port found five defects by reading, every one on the wire — `GET /files/zip` for
  `POST /files/list`, `POST` → `PUT`, `HEAD` → `GET`, a dropped `archive` key — and every one passed the
  contract hold, because L3 judged literals per file. `reckon-companion port-manifest --source java --target go`
  now derives `reckon-port-manifest.json` from the tree with no model, in under a second: each operation's
  wire shape (verb, paths, headers, query keys — resolved through its constants and the helpers it calls by
  declared type) and how the counterpart compares, signature types with the fields the source uses, tests with
  the operations they exercise, contract, dependencies, fixtures, declarations — deterministic, operator-owned,
  with a `sources` block for what the tree cannot supply. Hold #29 `port-wire` refuses the finish while a
  ported operation's counterpart contradicts its verb, never uses one of its paths (a path built from pieces is
  matched by its static segments) or never sends one of its keys or headers, each named by operation; a rename
  is a dotted `PORT-MAP: getListZip."/files/list" -> "/files/zip"`, an omission a dotted `PORT-SKIP` with a
  reason, a verb `PORT-SKIP: getListZip.verb — …`; lift `RECKON_ALLOW_PARTIAL_PORT=1`. On the field's final
  tree: 79 operations, 360 literals, 0 open; the run-1 defects are exactly the five open rows in the fixture.

- **The second field campaign: five engine defects, measured, and a port pipeline proposed (v3.168.0)** —
  sixteen runs of the ECM port under v3.167.x (28.4 M tokens, $3.79), driven by the operator's orchestrating
  agent, whose analysis the operator forwarded; every claim checked against the logs
  (`docs/port-pipeline-proposal.md`, Russian `.ru.md`). The defects: a deliverable named on the same line as a
  prohibition — "Create exactly one artifact: `X.json`. Do not modify any other file." — was refused as an
  oracle in seven runs (38 refusals; the agent renamed the file four times into the same rule) — the brief is
  read by directive now, a read of a protected file in a one-liner is not a write, `=>` is not a redirect, and
  the refusal quotes the brief line; six 39 KB `write_file` calls cut at the output-token limit were reported
  as "Could not parse JSON arguments" and retried six times — a cut call says so with the split steer,
  `write_file` gains `append: true`, `RECKON_MAX_OUTPUT_TOKENS` raises the ceiling; `gofmt -w *.go` through
  cmd.exe looped three fix loops and the run timeout on a red no edit could fix — an infrastructure red
  (program not found, unexpanded glob, "not recognized") is reported once and never looped, and globs expand
  on Windows; the model renamed its Go tests to the Java names to satisfy the name-based test hold — a
  counterpart is judged by the operations it CALLS (a rename is open, a table-driven test that calls them
  stands); one-field structs satisfied `port-types` — a domain type's counterpart is judged against the fields
  the source USES on it (getters, builders, field reads), thin under half. Seventeen mutations red. The
  pipeline — the manifest derived by the engine, per-operation wire parity, strict completeness — is proposed,
  not built.

- **What a command left behind, and the claim scoped to what the run can see (v3.167.1)** — the harness re-ran
  the EE2.2 zombie pin against the OS: adopted work, an adopted parent with a grandchild and the hard cap were
  all dead after the reap; a daemonizer — a command that spawns a detached grandchild and exits 0 — was alive,
  because its task was `exited` and the reap skipped it by construction, while the note the model reads said the
  opposite. "Nothing outlives the run" is scoped to what the run can see, everywhere it is stated, and the
  adoption note ends with the exception and the way that does not leave one (start a server with `background:
  true`). And what the pool can see got wider: it keeps a ledger of every shell it spawned, reads the process
  table once at the end of the run, and finds every process whose parent was one of those shells and that was
  created while the shell lived — on Windows each is killed with its tree (`start /b node server.js`, measured:
  shell dead, task adopted because the server holds its pipe, server dead after the reap); on POSIX such a
  process is reported and not killed (its group's leader is gone; a reused id could be another's — stated from
  the code, this rig is Windows). The double fork stays outside what the pool can see and is pinned as the
  residual. Eight mutations red; one fixture re-aimed.

- **A type a signature names is owed, wherever it is declared (v3.167.0)** — the field's ECM port (Java → Go)
  said DONE with `types 3/4` in its footer, and the operator's reviewing agent read the trees and found the DTOs
  "almost absent — FileInfoDTO three fields, the rest RawDTO / any", `SocketTimeout` applied by nothing, and
  `tests 0/6` beside twenty-two Go tests of the model's own choice. Measured: 53 types are named by the source's
  public signatures, 51 are not declared in the tree — 33 the domain's own DTOs from a sibling artifact, 18
  framework — and L1 (v3.159.0) had dropped every one as "nothing to judge". Now a referenced type is read for its
  origin from the import lines (source / domain / framework / unknown); a domain type owes the target a TYPED
  counterpart by name (a function carrying the name is not one), or `PORT-MAP: <Type> -> <TargetType>` /
  `PORT-SKIP: <Type> — <reason>`; hold #28 `port-types` refuses the finish until each has one, all listed by
  origin, framework types never held (lift: `RECKON_ALLOW_PARTIAL_PORT=1`; 30 on the field tree).
  `port-tests-missing` holds on any open source test case whatever the target carries (several may PORT-MAP to
  one table-driven test). A brief part naming a source file is judged by the migration map, not by touch — the
  field's twelve `SKIP: <java file> — read-only source oracle` lines stood in for a fact the engine already held.
  A ported field the source's code reads and the target's never does is a ledger row and `fields 1/2 (1 unread)`,
  not a hold (reflection is a false accusation this cannot rule out; a DTO field the source only declares is the
  codec's). `lombok.NonNull` is one dependency named `lombok`; TypeScript interfaces, type aliases and enums are
  types in the target surface. Twenty mutations red, one fixture re-aimed. Holds 27 → 28.

- **Each thing in a tool result is said once (v3.166.0)** — a forwarded post described a build whose live e2e
  found every MCP tool's answer duplicated, structured plus plain text. Measured on this engine's own MCP
  surface before answering: `reckon_task` sent the final message's FIRST LINE as the text block and again inside the JSON —
  **47 %** of the result repeated (measured with a long summary standing in) — and the rendered report a task
  ends with never reached the host at all; `reckon_review` sent the review's first line as prose, the review itself
  as an escaped string inside the JSON, and the reviewer's chain-of-thought in full — **73 %** of the result
  nobody asked for. It entered at the MVP's "text block + JSON block" design and passed the server test, three
  port smoke tests and the harness: every check looked at the shape, none at the cost. Now: `initialize`
  negotiates the protocol; a 2025-06-18 client gets one prose block plus `structuredContent`, an older one a
  JSON text block without the prose inside; the task's prose is a status line (`DONE · gate passed: … · 3
  edits in 2 files · ≈$0.09 est.`) plus the summary; the review's prose is the whole rendered review, its
  chain-of-thought only on `verbose: true`; the dry run's data carries counts, not the findings again. The
  instrument: `mcp-said-once.test.mjs` drives the real server and asserts no 120-char span is said twice and
  nothing unasked travels — it fired on its own fixtures twice and on the dry run's design once. CONTRIBUTING
  gains the rule: a late defect ships with where it entered, what it passed, and the instrument that would
  have seen it. Thirteen mutations red.

- **A long command is adopted, not killed (v3.165.0)** — the fifth and last coddy-agent 1.1 item, their
  background tasks. Measured: `run_command` had a 300 s ceiling and the gate had none, so a six-minute suite
  could prove the run at the gate and never be run by the model — its own verification was narrower than the
  gate's. A command still running at `timeout_ms` now keeps running as a background task; the model gets the
  output so far, the `task_id`, and their sentence — *"It was NOT cancelled … Do NOT run this command again
  with a larger timeout"*. `background_wait` (≤ 300 s per call), `background_output`, `background_stop`,
  `background_list`; `run_command` takes `background: true` to start detached at once. A finished task's exit
  code and output become acceptance evidence the moment the model reads them, once per task. Nothing outlives
  the run: reaped at the end, at `RECKON_BACKGROUND_MAX_MS` (1 h), and on process exit; the gate's own steps
  are unchanged. Fifteen mutations red; adoption and reap driven through the real `runAgent` on real child
  processes, the machine audited for orphans afterwards — none.

- **The money on the account is a line, not a stack trace (v3.164.0)** — the third coddy-agent 1.1 item,
  their usage panel. DeepSeek's free `GET /user/balance` reaches three places: `setup` prints
  `balance: 12.40 USD (topped up …, granted …)` beside reachability, only after the endpoint answered, and an
  exhausted account is marked EXHAUSTED and makes the report not `ready`; `task --dry-run` shows it under
  `[api]` and makes an exhausted balance an **error** — the first call would be refused; `RECKON_SHOW_BALANCE=1`
  puts `balance: … after this run (this run ≈ $… est.)` in the footer, opt-in because a footer travels into bug
  reports. A provider without the route gets *not offered by this endpoint* — a fact, not a failure. The
  wait-for-quota-reset half is not taken: DeepSeek sends no reset time. Ten mutations red.

- **The host's rules reach the delegated model (v3.163.0)** — the fourth coddy-agent 1.1 item, their
  *"compatibility instead of a private format"*. Reckon runs inside Cursor, Claude Code, Codex and Copilot's
  editors, and a repository carrying the host's rules had them in front of the host and not in front of the
  delegated model. Four directory formats, one reader, the `AGENTS.md` injection screen on every file:
  `.cursor/rules/*.mdc` (`alwaysApply: true` → the prefix; `globs` → delivered on the tool result when a
  touched file matches; neither → Cursor's agent-requested / manual rule, not injected), `.claude/rules/*.md`
  and `.agents/rules/*.md` (`paths:` scopes, otherwise the prefix), `.github/instructions/*.instructions.md`
  (`applyTo` scopes). `GEMINI.md` and `.github/copilot-instructions.md` join the root-file candidates.
  Always-rules sit beneath the root file under `### from <source>` headings, capped with the cut stated; scoped
  rules are parsed once per run and delivered beside the nested-`AGENTS.md` walk, once per rule file, worded
  *for files matching …*. The glob matcher: `**` spans directories, `*` does not, `{a,b}` alternates, a bare
  pattern matches the basename at any depth. The log names every source that shaped the run and every one
  screened out; `task --dry-run` lists the scoped rules by pattern. Seventeen mutations red; the delivery
  driven through the real `runAgent`.

- **The whole run, before paying for it (v3.162.0)** — the second coddy-agent 1.1 item, their `--dry-run`.
  `task --dry-run` (every other task flag allowed; `--json` for data; over MCP `reckon_task` with
  `dry_run: true`) resolves everything the run would — the tier and the **structural floor with its reason**,
  the flags auto-configuration filled, the gate chain and whether each step's program resolves on `PATH` (an
  error: every loop would go red), a named test file that is not on disk, the method, the brief's requirements
  exactly as the completeness hold will count them, the rules found and the ones screened out, every workspace
  declaration and its trust state with the command that approves it, what would be forwarded, the held-out
  gate's *presence* only, the endpoint and its model list, the model and effort resolved the way the run resolves
  them — and prints it area by area, closing with `dry run: N error(s), N warning(s), N ok`; exit 1 on an
  error. Two negatives pinned as facts: **nothing written** (the rules starter is not created) and **no model
  called** (one free `GET /models`; the meaning classifier is skipped and the report says which decisions a
  real run revisits by meaning). A custom model id the endpoint does not list is named; the engine's own ids are
  not — measured on the official endpoint, `/models` lists `deepseek-flash` while every run sends and the
  endpoint accepts `deepseek-v4-flash`. Seventeen mutations red; the MCP entry driven with the classifier on and
  the network stubbed: no fetch at all.

- **A checkout cannot choose what runs (v3.161.0)** — the first of the coddy-agent 1.1 items, their rule
  from the comparison page: a project-local declaration that can run code is *held* until the operator approves
  it, the approval is a receipt outside the workspace bound to the workspace and a SHA-256 of the declaration,
  and rewriting the declaration withdraws it. Read against this engine's four readers of files that arrive
  with a checkout: a `.mcp.json` entry named `codegraph` was picked up by **every run** and spawned at the
  first code search with no operator action; an allowlisted forwarding name (`RECKON_MCP_SERVERS`) took
  whatever command the checkout's `.mcp.json` gave it, because the workspace file won precedence; a hook under
  `RECKON_HOOKS=1` was gated per operator, not per file; a promoted skill carried its digest inside the file it
  vouched for. **One receipt, three readers:** `$CLAUDE_PLUGIN_DATA/trust.json`; the digest covers the
  transport, command, args, env (values too — `NODE_OPTIONS` is a value that changes what runs) and any
  workspace file the command names, a hook's bytes, a skill's body. `RECKON_PROJECT_TRUST=ask` (default) loads
  a workspace declaration only with a receipt and **names** a held one at run start — kind, name, digest, what
  it would run, the command that approves it — while the run goes on, using the operator's own
  `~/.claude.json` definition of that name when there is one; `allow` is yesterday's behaviour; `deny` never
  reads them. `reckon-companion trust list | add <mcp|hook|skill> <name> | drop`; `skills promote` records the
  receipt as part of promotion; a linked git worktree reads the main worktree's receipts. **The fourth reader
  is text:** `.reckon/rules/*.md` and a workspace `SKILL.md` get the `AGENTS.md` injection screen and are
  skipped out loud. Nineteen mutations red; the live hole driven end to end with a sentinel-writing "server"
  that never runs without a receipt.

- **The tier router never asked what the engine already knew about the brief (v3.160.0)** — measured
  before anything changed: the keyword router over the 55 labelled briefs sent two multi-part briefs to
  `quick` — *"Add retry, add tests, update the docs, and bump the version"* (four requirements, routed by the
  word **bump**) and *"Rename the config loader. Update every caller to the new name"* (two, by **rename**).
  `quick` is flash, thinking off, no readiness review, no brief judge: exactly the run a multi-part brief must
  not get. **The structural floor:** the engine already counts the requirements, detects a port and
  classifies an open-ended ask; the router asks now, and the answer is a floor — four or more requirements →
  at least `campaign`; two or more, a port, or an open-ended brief → at least `deep`. A floor raises and
  never lowers, and applies after BOTH routers — the meaning classifier keeps meaning-over-form above the
  floor, but a four-requirement brief is not `quick` whatever it is judged to mean. The tier line says when
  the floor applied and why. Over the corpus after: `quick` 0, three rows raised, none lowered, the quick
  pins untouched. **`RECKON_TIER_DEFAULT`:** unset means what it always meant — no preset; `auto` (or a
  tier name) is the preset for a run that named none, an explicit tier always wins, the line carries
  `[RECKON_TIER_DEFAULT]` when the setting chose, and a wrong value is refused by name. **A catalog check
  green on a wrong claim:** the auto-mode audit decided "a tier sets it" by substring of the source, which
  passed `RECKON_PLAN` (set by no tier — the substring lives inside `RECKON_PLAN_PANEL`) and would have
  failed a flag the router merely reads; it reads the tier data now. Eighteen mutations calibrated red, the
  MCP entry driven end to end.

- **A quote is verbatim in ONE artefact, and a file name is evidence whole or not at all (v3.159.2)** — the
  harness's reply to v3.159.1 (818/0 after flipping `C2`; the case hole verified on the real `process.env`).
  Two findings on the anchor. **The seam:** both judgments — the readiness review and the brief judge that
  copied it — checked a quote against the artefacts joined with a newline, which `squash()` turns into a
  space, so the brief's last words followed by the first touched file was verbatim in the haystack and never
  appeared together anywhere: the one way a quote could be verbatim and fabricated at once. A quote has to sit
  inside ONE artefact now, in both reviewers, and each touched file is its own artefact; a quote across a
  newline inside the diff still anchors. **The price:** the 12-character floor forced `README.md` — exact,
  true evidence in the changed list — to `undecidable`; short evidence now anchors when it IS a touched file
  name, whole path or whole basename, never a fragment. Five guarantees calibrated; one row re-aimed after
  coming back green, because the seam rows built the artefact list themselves and could not tell whether the
  real entry point hands the files over one by one.

- **The held-out gate leaked under the OS's own case rules, the `-ed` trade repriced, and the rule written
  down (v3.159.1)** — the harness's reply to v3.159.0 (809/0 after flipping `CI3`–`CI5`) and P5 of the
  proposal. **A security finding** in the feature whose whole value is that the model cannot see it:
  `process.mjs` stripped `RECKON_HIDDEN_GATE` by a case-sensitive lookup of the canonical spelling, and on
  Windows environment names are case-insensitive — the gate ARMED for `reckon_hidden_gate` while the strip
  looked for one spelling, and a real child printed the command; the same slip let a keep-list naming
  `reckon_api_key` reopen the plugin's own credential. Both lookups are canonical now, in both directions,
  and the gate is secret-shaped (a second line beside the unconditional strip); every spelling the OS accepts
  is pinned row by row. **The `-ed` trade:** six demands using a `-ed` form with no modal in their clause,
  2 of 6 armed; two structural rules recover four — a `-ed` form under a causative (`get / have / want …` +
  object + participle) is a demand, and a modal seen earlier in the sentence governs a later coordinated
  passive that OPENS with a determiner ("the client ported to Go"; never "badly documented"). `while` /
  `without` before a participle now split like a comma — which exposed that `the build` read as a verb:
  a stem after a determiner is a noun. The harness's twenty rows join the corpus: 55 rows, 100/100/100.
  **P5:** `CONTRIBUTING.md` now states the rule a new completeness oracle ships with — the next-level-down
  check, calibration both ways, a footer line and a ledger kind, a declaration channel. Eight guarantees
  calibrated.

- **Three port layers as footer lines, and the ledger closes its list (v3.159.0)** — L1, L5 and the zero-runtime
  form of L6 from `docs/completeness-proposal.md`, the last items in the operator's order; all three REPORTED,
  never held. **L1:** a type named in the SIGNATURE of a ported operation is the shape of the call, not a
  wholesale rename — one with no counterpart is named in the coverage line (`1 type(s) in ported signatures with
  no counterpart: ZipEntry`) and `open` in the ledger where it was `unjudged`; a type the engine already
  judged by its content keeps that judgement. **L5:** nothing mechanical maps `com.fasterxml.jackson` to
  `encoding/json`, so the source's dependency roots are listed against the model's quoted declarations
  (`PORT-MAP: "com.fasterxml" -> "encoding/json"`) and the rest reported undeclared: `deps 1/4`. **L6:** the
  golden fixtures under the source's test resources are sample payloads — contract material — and each is an
  obligation a target test consumes or the target tree carries: `fixtures 3/5`; the cassette form (the source
  client's recorded traffic replayed against the target) needs the source's runtime and stays with the operator.
  Eleven ledger kinds now — ten the engine establishes itself, and the judge's. Nine guarantees calibrated; the
  ninth found a guard that was dead code, and it came out.

- **A port's contract is a set of obligations, not an advisory (v3.158.0)** — L3 of
  `docs/completeness-proposal.md`. The team-lead's defects on the field port were contract defects — a path, a
  header, a query key in Java and absent in Go — and the engine reported its contract literals as an ADVISORY
  ("precision is bounded, so it informs and never blocks"). As obligations with a declaration channel a false
  positive costs one line, the bargain PORT-SKIP already made for symbols. Hold #27 `port-contract`: every
  path, URL and header name in the source, and — the class the extractor never read — every WIRE FIELD NAME
  from a serialization annotation (`@JsonProperty`, `json:"…"`, `#[serde(rename)]`, `[JsonPropertyName]`)
  must occur in the target tree, or be declared with a QUOTED `PORT-SKIP: "/v1/legacy" — reason` /
  `PORT-MAP: "/v1/x" -> "/v2/x"` (the mapped literal must itself exist). Every open literal is named by
  source file; the declarations are recorded in the migration map and read back on the next attempt; the
  footer's advisory count became `contract 9/11 (1 declared) · 2 unmatched`, and the ledger a kind. The wire
  names are the one contract a wholesale type rename does not excuse: a Go struct carrying the field untagged
  writes `FileName` where Java wrote `file_name`, on a green build. Ten guarantees calibrated. Holds 26 → 27.

- **A judge for what the structural check cannot see, and the instrument that measures it (v3.157.0)** —
  P2 of `docs/completeness-proposal.md` plus P4's instrument. Hold #24 abstains on the half of real
  requirements that name nothing ("make it idiomatic"); the literature's answer is a judge with ARTEFACTS
  (~90 % alignment with humans when the judge inspects the workspace, 60–70 % reading a summary). Two calls
  under the readiness review's rules: BEFORE the run a checklist of ≤ 12 yes/no items derived from the brief
  alone — so the work cannot shape it — kept under `.reckon/` and never shown to the model; AFTER the verdict
  the judge reads the diff, the changed files and the gate output (there is no summary slot in its material)
  and answers each item `satisfied` / `unsatisfied` / `undecidable` with a verbatim quote, checked
  mechanically — a quote that does not resolve downgrades the answer, an id the checklist never issued is
  dropped. Advisory: no verdict reason, no hold, until the corpus has measured it; its rows join the ledger as
  `judged`, `via: judge`, printed last in the vector. `RECKON_BRIEF_JUDGE=1`; `--tier deep|campaign` set
  it. The instrument: `npm run corpus:briefs` over `core/tests/fixtures/brief-corpus.jsonl` — 35 labelled
  seed rows on which the structural checklist scores 100 % arm precision, recall and target recall; the
  operator's briefs and labelled runs are what it is for. Eleven guarantees calibrated.

- **A check the model cannot build to (v3.156.0)** — P3 of `docs/completeness-proposal.md`. The survey's
  third finding is the one this engine has paid for most often: an oracle the model can see gets built to, one
  level below where the oracle looks — names over empty structs when the check was names, three of twelve
  fields when it was empty, near-perfect scores over dead components with the oracle in the loop. Every hold
  looks one level deeper than the last, and every one is visible. `RECKON_HIDDEN_GATE="<command>"` is a
  held-out check the model never sees: resolved from the environment and nothing the run was given, not in
  the gate chain, never fed back by a fix loop, stripped from every subprocess env beside the API key (a
  `run_command` asking for it gets nothing — pinned through a real run). It runs once, after the run and the
  visible gate, against the tree as it will be judged; red is the NOT DONE reason `held-out-red` with no lift,
  the output goes to the log and footer for the operator, the command is printed nowhere, and a green result
  is the most objective proof a run can have. `RECKON_HIDDEN_GATE_REVEAL=1` shows a red result to the model
  for ONE fix loop, and the record then says it was revealed. Ten guarantees calibrated. Not a finish hold —
  a verdict reason, because the model must never be the one it is addressed to.

- **A relative clause is not where a requirement starts, and a participle describes rather than demands
  (v3.155.1)** — the harness ran the brief splitter on sixteen briefs of its own and returned three shapes it
  missed, all the engine's. The loud one is the SILENT direction of the completeness hold: "Port the Java
  client, which is large and poorly documented, to Go" armed on a one-requirement brief, because the
  coordinator pass split at the `and` INSIDE the `, which …,` clause and the severed half passed the
  requirement filter on `document` + `ed`. Two structural rules now, each pinned by a row the other cannot
  satisfy: a non-restrictive relative clause (`, which` / «, который») runs to the next comma or sentence end
  and no coordinator inside it separates requirements — restrictive `that` deliberately unprotected, "make
  sure that retries work and write a test" being two demands; and `ed`/`en`/`ied` left the inflections,
  because a past participle is how someone describes the code they hand over, and a passively phrased demand
  carries a modal the modal arm reads (the Russian arm refuses the tails: задокументирован, реализованный,
  покрыта). Two one-token misses beside it: «перенес» — the verb of a real brief the port window was tuned on —
  joins the requirement stems, and `as well as` is a coordinator. Six guarantees calibrated; three rows
  re-aimed after coming back green, because a predicate is pinned by the row that only it can satisfy.

- **An obligation ledger, and two port layers the field defects asked for (v3.155.0)** — the first release
  of `docs/completeness-proposal.md`, in the operator's order: P1 with L2 and L4 as its first writers.
  **P1:** completeness is a vector, not a bit. Every write run now leaves `.reckon/obligations.json` — the
  brief's parts, the plan's steps, the acceptance criteria, and for a port every operation, type, field and
  source test case — under one status vocabulary that says WHO closed each obligation: `met` (evidence the
  engine produced), `declared` (a verified PORT-SKIP / PORT-MAP / `SKIP: <path-or-symbol> — <reason>`),
  `claimed` (the model's tick, never reported as met), `open`, `unjudged`. The footer prints it —
  `Completeness — brief 2/3 (1 declared) · plan 5/5 (claimed) · ops 20/20 · fields 41/52 · tests 0/14` — and a
  run that never finished is recorded too, so the ledger says `brief 0/2` on exactly the runs that went wrong.
  "Say why in the summary" became a structural slot (`SKIP:`), verified and recorded so a resume does not
  restate it. The ledger decides nothing; the holds decide, and it records what they saw. **L2:** one depth
  under the hollow check — a counterpart keeping *three of twelve* fields. Fields are matched by name with the
  token match that pairs operations (`uuid`/`UUID` are one field); a matched type keeping under half is
  THIN, and hold #25 `port-thin-type` names the missing ones. Dotted declarations: `PORT-SKIP:
  FileInfoDTO.legacyFlag — reason`, `PORT-MAP: Type.field -> Target.field` (the target field must exist).
  **L4:** the source's tests are part of its surface. Test cases are read from ten languages (conventional forms
  only) and matched by name with `test`/`should`/`it` and a trailing `s` dropped from both sides; each is
  an obligation. Hold #26 `port-tests-missing` fires on the loud case only — the source has tests, the target
  has none — because test names cross languages far less stably than operation names; the rest is the fraction
  in the ledger. Lift: `RECKON_ALLOW_MISSING_TESTS=1`. Holds 24 → 26.

- **The engine checked its results and never checked its solution (v3.154.0)** — the operator's hypothesis,
  measured on the shipped engine and correct. Classified by their oracle, **22 of the 23 finish holds take
  their evidence from an artefact the run produced** — a gate exit code, a diff, a summary, a symbol table.
  Exactly one decomposes the *brief* into requirements, `multi-part-brief`, and it is a self-**report**: it
  asks the model to list its own parts and say delivered or not, and then nothing looks. It was also blind on
  the shape briefs arrive in — `briefParts()` read only ENUMERATION, so prose carrying two or three demands
  returned **0 parts**, the field's own Java→Go brief among them (armed on **3 of 10** briefs before, **7 of
  10** after; a single-demand brief stays blind in both, since one requirement is not an incomplete brief).
  Prose is decomposed now — staged splitting, sentence then a comma before a participle then a coordinator,
  because one `split` consumes the first separator and the rest never meets the second rule. New hold
  **`brief-part-unmet`** (#24) checks the parts that NAME something addressable — a path, a bare `README`,
  an identifier — against what the run actually touched, and names **every** unmet one, offering two honest
  outs: deliver it, or say in the summary why it is deliberately absent. **The abstention is load-bearing:**
  "make it faster" names nothing checkable and is never a finding — undecidable evidence must abstain, never
  accuse. Lift: `RECKON_ALLOW_PARTIAL_BRIEF=1`. On a continuation the parts come from the canonical task, not
  from the review that continues it. And the v3.153.2 lesson landed one layer below where it was applied: the
  verbs were made structural while the comma-split rule one line beneath stayed seven spelled gerunds, so six
  of seven never split at all — its own test caught it. Twelve guarantees calibrated, two of them re-aimed
  after coming back green.

- **A verb list with no continuous aspect, and two arms exempt from the rule they belong to (v3.153.2)** —
  both items the harness pointed at, plus a third their H6 led into; all three the same shape, a predicate
  documented as a *structure* whose insides were still a closed list. `READS_RE` spelled each verb base /
  third-person / past, so a gerund matched **only where the stem happened to be a prefix of it** — measured,
  the split was exactly that: *reading counting seeing needing discarding* held, *requiring ignoring parsing
  taking refusing* passed. Stems carry their inflections now. **H6:** "it could be absent" says what "it may
  not be present" says, so `not` is optional for the uncertainty modals — and NOT for `will`/`would`,
  since "the index will be there" asserts presence. **And taking H6 meant reading those arms, which took no
  subject at all** — the one property v3.148.3 built the structures to require: "the symbol may not be
  present", "the caller may not be available" and two more hedged, 4 of 4 on non-substrate subjects, in the
  silent direction. One corpus row moved with it: "which is not always present" attaches `which` to the
  symbol, not the tool, and was green only because the arm was blind. Five guarantees calibrated.

- **The routines found a stale number, and reading them found a check that had stopped checking (v3.153.1)** —
  three findings from the background routines and a fourth from reading the routine that reported the first.
  doc-parity was right: `README.md` said "All **21** are exercised" while the engine has **23**, stale across
  two releases. abstraction-police was right too: `resolveProgressEvery` and `resolveSelfStatusEvery` were
  byte-identical apart from the env key, so both call a shared `resolveEveryInterval` now — in `env.mjs`,
  because a new module for seven lines is the wrong trade. **The one the routines could not catch was inside
  one:** doc-parity's suite-count cross-check had been skipping for months and reporting the skip as a **✅** —
  it matched `Suite **N/0**`, the bold form 42 older entries use, and entries are now written
  `Suite 2174 / 0 (…)`. The v3.152.0 lesson one directory over: a check that cannot run must not look like one
  that passed. Both spellings read now, a missing count reports ⚠, and the routines' predicates moved to a lib
  the suite pins over the real files — they were the only checks here that nothing checked. And the canary's
  daily red for the IntelliJ zip now distinguishes "never built on this machine" (⚠ known-absent) from "the
  build fell behind" (a finding), because a signal that is always red carries nothing. **Two more turned up on
  the way in:** the suite-count parser read the format QUOTED in this very entry as the release's own number
  (inline code is stripped now — measured over 195 entries, it keeps all 130 real counts), and the
  config-catalog gate was blind to the files a release ADDS, scanning only tracked ones — which is how v3.153.0
  shipped `RECKON_CASSETTE_DIR` uncatalogued past a green suite. Seven guarantees calibrated.

- **Two things worth taking from opencode, and a fiction the suite had been asserting against (v3.153.0)** —
  an assessment of their source turned into two adoptions, extending a channel this engine had used once before
  (`project-rules.mjs` opens with *"ADOPTED FROM opencode"*). **(1)** Their repository carries **fifteen nested
  `AGENTS.md` files**, one per package and subsystem, holding boundary rules — *"never import session services
  into `native-request.ts`"*. This engine read the root file and nothing else, so a run editing a subdirectory
  of a monorepo never saw the rule governing the code it changed. Nested rules are delivered on the tool result
  at the moment the model touches that directory, once per file per run, each screened for injection — a nested
  file being the *more* attractive channel, since a reader inspecting a clone looks at the top. **(2)** Measured:
  **324 uses of `installFetchMock` across 29 test files**, every one handing the parser an SSE body the test
  wrote — one event per chunk, LF endings, no comments, no split JSON, no multi-byte character across a
  boundary. An engine that refuses a model's unproven claim was asserting against a fiction of what the API
  returns. `cassette.mjs` records real exchanges with the chunk boundaries as they arrived, redacts secrets, and
  replays byte for byte; the offline proof drives the real client against a real local server that frames its
  SSE awkwardly on purpose. Removing `{ stream: true }` from the decoder was then applied to the real file and
  the whole suite run: **of 2 163 pre-existing tests, none saw it.** Their sandboxed code mode is in the
  backlog. Seven guarantees calibrated; one new test caught passing vacuously and fixed.

- **Four classes the harness named, and a guard that was green on its own defect (v3.152.0)** — four
  *patterns* rather than defects, each built and measured before it was proposed. **(1)** The truncation
  convention is a check now: no message states a total and then lists a capped subset in silence.
  `port-hollow-type` sat one `if` block from the hold v3.151.0 fixed and still did the old thing. The
  guard's first spelling was **green on the exact defects it was written for** — its disclosure predicate
  matched unrelated text anywhere in a ±14-line window — and calibration is what said so; it is anchored now,
  clipped at the enclosing function. **(2)** When a structural rule replaces a phrasing list, retire the list:
  v3.148.3 kept `HEDGE_RE` and tried it first, so bare `available` went on hedging any sentence (12 of 12
  non-substrate subjects). Retiring it turned the engine's own `read-once` directive red — its subject is the
  slash-joined pair `code_search / code_recall`, which the replica corpus lacked and the shipped directives
  had — so the structures take a **coordinated subject**. **(3)** `meta-summary` was documented "high
  precision by construction" and optimised the cheap direction: a miss costs a run ($1.63, measured), a false
  hold costs an iteration. Measured at 3/10 recall and 6/12 false holds, it is structural now — the machinery
  as actor, and the text reports nothing — at **10/10 and 0/12**, and it fires twice. **(4)** A standing
  fixture of self-hosted run summaries, because three false holds were runs whose work IS the engine. Nine
  guarantees calibrated; two mutations re-aimed after coming back green.

- **A declaration channel nobody could see, and a hold that named ten of twenty (v3.151.0)** — field, the ECM
  Java → Go port on a new machine: three runs, 336 iterations, 26 refusals by the coverage hold, a green gate
  after each run, and an operator whose goal was one run. Five causes, all the engine's. Declarations were parsed
  from the finish summary **and the model's chat message**; run 1 put its eleven skips in the chat and passed a
  note to itself as the summary — *"I must declare all 20 remaining symbols in one finish"* — which became the
  Final output, and the operator's agent ordered run 2 from it. The summary is the only channel now, and the
  report enumerates what the engine accepted from its own record. Declarations were read from the current
  attempt only, so every attempt restated all of them and a shorter one sent the count back **up**; what an
  earlier attempt recorded in the map is read first. The hold named ten of N — *"says 19, but lists 10"* — so
  the model chased a window; it names all of them by file, states the grammar, and says where it is read. The
  map said `missing: 0` above 26 entries marked `missing`; types read `not-gated` and the run announces
  operations, not symbols. An alias file made the map record `revoke -> Revoke` while the README said
  `-> RevokeFolderPermission`; a one-line delegation is recorded as an alias of its target. And a 23rd hold,
  `meta-summary`: a summary that is a note about the engine and names nothing of the work is refused once.
  Eight guarantees calibrated.

- **A plugin that learns where it is by itself (v3.150.0)** — a distribution review: a UI install on any machine
  is possible only if the archive carries no user paths, and `install.mjs` bakes one. Measured first: the
  distribution carries none (the build emits placeholders, the installer materializes a copy), `marketplace.json`
  already says `"./"`, no build ships an `engine-path.json`, hook commands are already plugin-relative — and
  that is pinned now against the build machine's own home and checkout. The half that was true: a UI install
  never runs the installer, and the README called it "not optional". Hook commands are the one thing the host
  runs **from the plugin's own directory**, so `sessionStart` now re-addresses the plugin with the installer's
  own `materializePaths`: a fresh tree resolved, a moved tree re-addressed, a settled tree one file read and no
  writes. It cannot restart the MCP server Cursor already spawned, says so on two channels, and asks for one
  reload. Not done, with reasons: skills through MCP (the review's own table names MCP as the channel with the
  wrong cwd), inline `${PLUGIN_ROOT}` in `plugin.json` (unmeasured, and the two-servers shape of v3.146.0),
  an npx package (the operator's publishing decision). Eight guarantees calibrated.

- **An address written once, and a tree that moved (v3.149.0)** — field report from a second machine: the
  Cursor rules named the launcher at `D:/projects/…/reckon/run.mjs`, no such path existed, and the agent found the
  working entry itself at `X:\.cursor\reckon\run.mjs`. Nothing is hardcoded in the source; `install.mjs` resolves
  `${PLUGIN_ROOT}` to the plugin's real absolute path because Cursor does not substitute it — and **an absolute
  path written at install time is a fact with a lifetime** that nothing checked. The installer knew two worlds,
  fresh and installed, and an installed tree copied to another machine fell into the second: "already installed",
  the record rewritten to the new location, every file left addressed to the old one — reproduced on the shipped
  installer, the README's copy route included. Now it reads where the tree is addressed to (the record, or the
  path in `mcp.json` for a tree that lost it) and where it is, and re-addresses every file when they differ;
  `run.mjs`, the one file that always runs from the tree's real location, names a stale record on stderr with
  the exact command to run; and the workspace drop's `engine-path.json` — the same fact with the same lifetime
  — is named in the not-found message instead of skipped in silence. Eight guarantees calibrated.

- **A vocabulary of structures, where there had been a vocabulary of phrasings (v3.148.3)** — the harness
  measured the directive audit's hedge vocabulary at **3 of 14** on ordinary English: "assuming it is mounted",
  "provided the index exists", "it may not be mounted" and eight more all read as uncovered obligations, so a
  fine directive would have failed the build. The cost they named is not the red build, which is loud: it is
  what a red build **tempts**. An author can reword to match the vocabulary, or can add a claim row — and that
  converts a hedge, which keeps its own promise, into a covered obligation the correction machinery then has to
  reconcile. A hedge is now a conditional or restrictive statement whose **subject** is the tool or the
  substrate it needs and whose **predicate** is availability, rather than a phrase from a list. The two error
  directions are not symmetric and the shape reflects it — a missed hedge fails loudly, a false hedge passes an
  uncovered obligation in silence — so the subject is required rather than merely nearby: "find where the symbol
  is present" is not a hedge, because a symbol is not a substrate. Measured 14 of 14 recognised and 8 of 8
  counter-arms still uncovered. **Also measured: two of the three items still on the harness's page were already
  closed** — the obligation-verb list reads 11 of 11 and the advisor names all three worlds, both since
  v3.145.0. Six guarantees calibrated, including the silent direction twice.

- **Two totals can always trade (v3.148.2)** — the harness calibrated v3.148.1's derivation check against
  mutations of the real source and returned two rows its argument had not predicted: a call moved onto an
  object failed the check with **nothing broken** (21 sites, 22 ids), and that same move *plus* a split call
  elsewhere **passed it with a hold missing** (21 and 21). v3.148.1 had diagnosed a cancellation space in a
  hard-coded count and then replaced it with an equality between two totals, which has one of its own. The
  check is **per-site** now — for each call site, the extractor's own pattern must match at that offset, so it
  fails if and only if some site fails. The site pattern also stopped excluding a leading `.`, which is what
  made the first row a false alarm. Per-site alone is not enough and that is measured, not assumed: rename the
  helper and the pattern matches nothing, no site can fail, and the assertion passes on a source with no holds
  at all — so the floor beneath it is the vacuity guard, and the hard-coded count still catches a prose comment
  that writes an existing id unescaped. Eight guarantees calibrated on the real file, including the one that
  must stay GREEN.

- **A ratio measured at the wrong end, and a derivation guarded by a sum (v3.148.1)** — two corrections to
  v3.148.0, both found by re-running a claim instead of restating it. The window's slack was justified with
  "13–15 characters between the verb and «на»" and a derived **"~2.7× slack"**; that is an accurate measurement
  of a distance the window does not bound. The slice has to contain the WHOLE port verb, so the binding
  distance runs from where the verb starts: the three real briefs sit at 21–23 of the 40 and tolerate +17 to
  +19 further characters — **~1.7×–1.9×**, not 2.7×. The number 40 does not move, but it is tighter than the
  release claimed, and the ratio is measured by a test now rather than asserted by a comment. **And the
  hold-id derivation was guarded by a sum.** v3.148.0 said a split `heldFinish(` call made the hold read as
  unpinned; it read as *absent* — both checks build their work list from the same regex, so both failures were
  the hard-coded count, and the check named "every hold has a runAgent-level pin" stayed green, because a hold
  the derivation drops is never asked for a pin. Sums cancel: a release that splits one call and adds one hold
  gives 23 call sites and 22 ids, and the count passes. Every call site must now yield an extractable id,
  asserted in both files. Five guarantees calibrated.

- **A window that bought exposure, and a document that was only a file (v3.148.0)** — the harness measured
  v3.147.0's two soft spots, and on the first their measurement inverted my reasoning. The locative window
  (`in`, «в», «на» count as a port direction only with a port verb within N characters) was set to 90 because I
  read the risk as being too SMALL — "a long preamble loses the target". Measured: only a locative consults the
  window at all, so every English brief bypasses it and this is a Russian-prose mechanism; real briefs put
  13–15 characters between the verb and «на»; and a locative AFTER a correct declaration never flips anything,
  tested to a 400-character gap. The exposed case is the field's own order — locative first, verb behind it —
  where the window is exactly the span in which "В Java uuid может быть null" is believed, a hard step at 74/75
  characters. So the extra characters bought EXPOSURE, not recall: 40 keeps every real brief at ~2.7× slack and
  more than halves the misreading span. **And `port-docs` guaranteed a file, not a guide** — `# app` satisfied
  it. The floor is mechanical and not a style argument: the document must name at least one of the port's own
  `PORT-SKIP` symbols, the places the target deliberately differs and the one thing a caller cannot read out of
  the code. A port that skipped nothing is not held by it. Also: splitting the `heldFinish(` call across lines
  made it invisible to the regex that extracts hold ids — the count dropped to 21 and the hold read as unpinned
  in the same commit that was strengthening it. Both checks caught it. Seven guarantees calibrated.

- **A port that ran backwards, an acceptance nobody asked for, and a library with no guide (v3.147.0)** — the
  second field run of a Java→Go port, and one measured cause for each of the operator's three observations.
  **The direction flipped**: run 2 opened with *"Port mode: 103 public go symbol(s)"* on a Java→Go task and
  spent 33 iterations being refused for Go functions with no *Java* counterpart. Measured on the field texts —
  the follow-up alone read `go -> java`, the canonical task plus the follow-up read `java -> go`. Two causes:
  the agent's port setup read the LAST user message (the v3.135.0 class at the one site that sweep never
  reached — it reads `anchorBrief` now, the same text the companion classifies from), and a LOCATIVE mention
  declared the target — «В Java uuid может быть null», a reviewer stating a fact about the source language.
  `to`/`into`/`->` mean direction; `in`/«в»/«на» mean either, and now count only with a port verb within 90
  characters before them. **The acceptance nobody asked for**: the log said `rigor=max` and NOT ONE
  rigor-driven check ran — no mutation probe, no independent test author, no diagnostics, no readiness review —
  because all of them were reachable only through flags nobody typed. The readiness review now runs when the
  BRIEF itself classifies as max-rigor, and the operator's rule became the engine's: *analysis saying not-ready
  over a green gate is a signal to continue*, so a not-ready judgment names a NOT DONE reason — but only from an
  ANCHORED high-severity concern, and `RECKON_ALLOW_UNREADY=1` accepts it. **A library with no guide**: the port
  wrote the machine-facing migration map and no README, where the previous run of the same port had one.
  `port-docs` (hold #22) holds a port that created target source and touched no human-facing document, and says
  what it must cover; the migration map does not satisfy it, and a run that only patches an existing port is
  never held. Sixteen guarantees calibrated, two re-aimed.

- **A distribution that mutated itself, and a README that described a dead server (v3.146.0)** — a review of
  the `reckon-cursor-plugin` directory as a person is handed it. The README inside the build said "copy, reload,
  `mcp.json` needs no path from you" — an install under which Cursor spawns
  `C:\Users\<user>\${PLUGIN_ROOT}\reckon\mcp-server.mjs` and the skills hand the agent a literal
  placeholder — while the installer that makes it work sat in the same tree unmentioned. Rewritten: three
  steps, `reckon/install.mjs` stated as not optional, then **Developer: Reload Window**; the port guides ship
  under `docs/` with a preface, so the README links to nothing that is not there. **The installer, four ways:**
  it rewrote the tree it ran from — now it installs into a COPY by default (`~/.cursor/plugins/local/reckon` or
  `--target`), `--in-place` for the folder-add flow, `--dry-run`, `--restore`, and a target that is not a Reckon
  plugin is refused; on an unparseable `~/.cursor/mcp.json` it started from `{}` and would have dropped every
  other server — it refuses now and backs the file up first; it registered a SECOND server beside the plugin's
  own `mcp.json` — the plugin manifest is the channel, `--register-global` the opt-in fallback; it walked
  .md/.mdc/.json only — every text type now, with the README and guides (prose ABOUT the placeholder) left
  alone. The agent's "do not hard-code any absolute path" no longer contradicts the file the installer writes
  one into; a customer's path in an engine comment is neutral. Twelve guarantees calibrated, three through a
  rebuild of the plugin.

- **The audit's vocabulary, round two, and a caller nobody had named (v3.145.0)** — the harness measured
  v3.144.0: **eleven of seventeen** realistic obligations after a prohibition read as prohibitions because the
  verb was not in the list (*lean on, reach for, rely on, trace, inspect, examine, jump to, resolve through, map,
  pull up, list* — in it now, with *let*: "let code_search do it" is an instruction about the tool); and **a
  hyphen was a word boundary**, so `check` inside *cross-check*, `run` inside *re-run* and `search` inside
  *hand-search* each defeated a prohibition by accident — a silent false negative that reading the list cannot
  reveal; the verb boundary is the `robust_parser` one with the hyphen in the class it must not cross. **Two
  branches for three worlds**: the advisor's rationale said "the meaning classifier declined" for a classifier
  that was switched off; `signals.profile` (*answered* / *absent*) now tells the rationale which world it is in.
  **The caller nobody had named**: the harness checked the whole repository — no port calls `runAgent`, and the
  one shipped caller outside `executeTaskRun` is `runResearch`, inert (read-only, no plan) but uncovered; it
  carries the operator's question as its `anchorBrief` now. Kept as measured: the tier retry never fires on real
  briefs (11 of 11 answered) and rescues 1 of 10 declines on inputs that should decline anyway — zero cost, small
  benefit. Five guarantees calibrated by breaking each in the real files.

- **Three open items, all mine (v3.144.0)** — what the harness found by measuring v3.143.0. **The audit's
  vocabulary**: 13 prose shapes probed, 5 read wrongly — a prohibition followed by an obligation about the tool
  ("Do NOT read the whole file, confirm with code_search instead", and the colon form `read-once.md` itself once
  used) read as a prohibition; an always-mounted tool's mere presence counted as an alternative ("…, then
  search_text for its callers" is a sequence); `available` hedged inside its own negation; "where the index
  permits" was not in the vocabulary. A third detector — a prohibition loses when an obligation verb (or
  "without") follows the prohibited action before the tool — instead of a wider splitter, since the position
  test does real work; alternatives count only inside an alternation; all thirteen shapes are the fixture.
  **The MCP entry's silence decided a tier**: a declined classification fell into the keyword router, which
  defaults to `deep`, and `applyTier` wrote model, effort and budget with no line — the one decision never
  revisited. The tier classification now gets a second call when the first declines, and both entries log which
  router chose it. **The golden-name skip cost one token**: on 13 187 real files, 12 false skips, all `reference`
  — including this engine's own `reference-scan.mjs`; `reference` is gone and the prefix arm requires the `_` of
  `expected_output`, so `reference.rst`, `expected.js` and `baseline.css` are units again. Eleven guarantees
  calibrated by breaking each in the real files.

- **What the harness measured, and what each measurement meant (v3.143.0)** — six QA measurements against the
  committed tree, each answered by the change it called for. **The directive audit**: `read-once.md` obliged
  `code_search` on every read-only run while the tool is mounted only with an index — the uncovered instance
  v3.140.0's note had asked for; the directive is hedged and the membership rule (a claim row, a hedge, or a
  prohibition) is now enforced over every shipped directive by `auditDirectiveClaims`. **The shape of a task is
  what the operator wrote**: Go's raw multi-line failure output inside a gate prompt read as a pasted anchor, so
  whether a continuation PLANNED was decided by a test failure's formatting; the companion now hands the
  operator's own text over as `anchorBrief`, unchanged through every continuation. **`fetch`**: the official MCP
  fetch server's only tool is named exactly `fetch` — matched exactly now (`fetch_*` stays out), and `webhook` is
  no longer `web`. **The surface says what it left out**: 1 tracked of 27 armed the coverage hold against 4% of a
  port's symbols and 300 of 350 against 86%, silently; a bounded walk now runs beside git as a comparison and the
  log names the disproportion or the cap. **The rigor axis**: the semantic path reads "asks for" correctly (0 of 7
  flip on "It shows up in production."), the keyword fallback flipped 20 of 20 — so the fallback keeps only
  DEMANDS (thorough, careful, no regressions, тщательно, аккуратно) and drops circumstances (production,
  critical, важно, в проде); the abstention gets a log line; every signal names the classifier that decided it.
  Smaller: `dict.get(key, key)` is an idiom, not a copy-paste; golden files are skipped by NAME too
  (`expected_*`, `*.golden.*`, `*.approved.*`, `*.snap`); the Markdown footer is plain text (MD036); the Go block
  gate's "stated, not measured" caveat is replaced by the harness's measurement; the keyword classifier is
  `classifyByKeywords`. Thirteen guarantees calibrated by breaking each in the real files.

- **A unit that says where it came from (v3.142.0)** — operator request: a generated unit should say in its
  header that the agent generated it, which version, and a link to the site; documentation carries the record at
  the end. Every file the agent CREATES now carries one line — `Generated by Reckon Agent v<version> (<author>)
  <<homepage>>` — as a header comment in code and a footer line in
  documentation; version, author and site come from the engine manifest, no licence rides along (the file is the
  operator's), and the line is pure ASCII. Both creation routes stamp (`write_file` before the charset screen,
  `apply_patch` after `git apply`), and the tool result tells the model so it never adds its own attribution and
  re-reads before a line-addressed edit. Lines that must stay first stay first (shebang, coding cookie,
  `<?xml`, `<!DOCTYPE`, `<?php`, Dockerfile directives); a blank line keeps a Go package doc comment attached to
  its package; CRLF and BOM survive. Deliberately not stamped: an EDIT of an existing file, generator output
  (`content_command`), file types with no comment syntax, fixtures / testdata / snapshots / vendor, minified
  bundles, files already carrying the line, and files a shell command creates. `RECKON_PROVENANCE=0` turns it off;
  the reliability line counts what was stamped.

- **An auto mode that spoke one language, and a tier that passed for the operator (v3.141.0)** — `--auto`
  classifies a brief into kind / rigor / size and recommends flags from those; measured on the same briefs in
  two languages, every Russian one got NOTHING (8 → 0, 6 → 0, 1 → 0). Its regexes were English keywords behind
  ASCII `\b`, and the semantic profile supplied only the METHOD, so for a Russian-writing operator the
  rigor-driven checks (mutation, lucky-pass, the independent test author, diagnostics, deep-reason) had never
  once been recommended — the dead-Cyrillic class the tier router fixed in v3.3.2, one module over, with a
  quieter symptom: a recommendation of nothing looks like a task that needs nothing. The profile now carries
  `rigor` and `size` and is the authority in any language; the regex fallback is Unicode-bounded with Russian
  stems (every pair now 8 → 8). A port is a kind the advisor knows — no boomerang sub-tasks on top of the port's
  own blocks, no test author writing from "port X to Go". **Second defect:** a tier fills unset `RECKON_*` flags
  by writing them into the env, exactly as an operator would, and the port-mode budget check read the campaign
  tier's `RECKON_MAX_ITERATIONS=40` as the operator's cap — 40 steps for a 4 000-line port instead of 250, on
  the tier whose purpose is a WIDER budget. `RECKON_AUTO_APPLIED` now records what auto-configuration filled
  (never a pre-set value), the port treats a tier's number as a floor it may raise, and the record travels
  into the background worker. The `advise` preview classifies the way the run does, so the two cannot
  disagree. Ten guarantees calibrated by breaking each in the real files.

- **A promise that outlived its tool (v3.140.0)** — at iteration 30 of a field run the model reasoned,
  verbatim: *"I don't see report_existing_check tool in function list. So can't call it. Ignore."* Its
  instructions said it MUST call that tool before finishing. Both statements were true. The two sides are
  built at different times from different inputs: on a RESUME the system prefix is replayed byte for byte
  (re-injecting it would destroy the prefix cache), while the tool list is rebuilt from the new run's own
  conditions — so a continuation only has to change one condition for the promise to come loose, and a
  continuation is exactly where they change (the operator's new turn carries a reviewer verdict with pasted
  code). The gate loop and the auto-retry chain resume the same way, so every continuation of a no-anchor
  feature build was exposed, and the finish hold that demands the verdict went off with the tool — silently,
  on the runs that had already failed a gate once. **The engine builds both sides, so the disagreement is
  decidable at run start rather than at iteration 30.** A tool that can always be mounted now follows the
  PROMPT: on a resume the flag is read back off the replayed directive instead of re-derived from conditions
  the model cannot see, which also stops the hold demanding a verdict the run was never asked for. A tool that
  cannot be conjured — `code_recall` without a codegraph MCP would fail on every call — is NAMED instead, to
  the operator and to the model, in one line placed after the prefix so the replayed bytes are untouched. That
  arm fires on fresh runs too: it is the v3.129.0 case where the model reasoned *"I need code_recall or
  code_search"*, did not find them, and substituted `search_text`. And the correction is itself a fact with a
  lifetime — replayed into a run that DOES carry the tool it would become the defect it prevents, so at most
  one, this run's, survives.

- **A port that could not find its source (v3.139.0)** — two field runs of a Java→Go migration both carried
  this line on a workspace holding 27 Java files: *"Port mode: could not derive a java surface — the coverage
  hold is OFF."* Everything the port discipline is made of rests on that one file list — the coverage hold, the
  block decomposition, and the scaled iteration budget — so all three were off, which is also why those logs
  show no block plan and a 50-step budget for a ~4 000-line port that then ended exactly at its cap. The run
  finished DONE on a green `go build` / `go test`, and the reviewer found in the artifact precisely what the
  hold exists to refuse. **The cause, measured on real directories rather than argued:** the list came from
  `git ls-files`, which enumerates TRACKED files — an untracked tree, or one that is not a repository, reads as
  "there is no source here". Nor did the brief save it: `extractReferencedPaths` requires a file EXTENSION by
  design (*"a bare directory is intentionally NOT matched"*), so `Source: src/main/java/com/example/app`
  contributed zero paths — correct for the anchor check that owns it, and the reason the port path must not
  lean on it. Git stays **first** (deterministic, honours `.gitignore`); a bounded tree walk is the floor under
  it and runs only when git found nothing. The walk skips `target/`, which Maven and Cargo fill with GENERATED
  sources whose symbols would inflate the hold — it was missing from the shared ignore set. And when the
  surface is still empty the log now names WHICH emptiness it is: *"no java files found in the workspace (is
  the source tree where the brief says?)"* rather than a symptom nobody can act on.

- **A table we were handed, and a counter nobody could read (v3.138.0)** — two defects the QA harness found in
  this engine's own work, one measured and one implied by its experiment design. **(1)** v3.133.0's note
  disclosed the forwarded-web-tool matcher as "a false-positive surface I put there and did not tested"; the
  harness measured it against tool names from MCP servers an operator plausibly has connected, and **six of ten
  picked a non-web tool** — `search_files` (filesystem), `search_issues` (github, sentry), `search_messages`
  (slack), `search_nodes` (memory), `fetch_config`. With first-match-wins over the registry, a stuck model could
  be told to *"call `search_files` and look it up"*: pointed at a local file search as if it were the internet,
  after being told the cheap moves had failed. The bare token `search` is not a web signal but the most common
  verb in tool naming; it and `fetch` are gone, and what remains names the web on its own — a protocol, an act
  only performable against it, or a named service. Their table is the fixture, including the rows that must
  still match. It fixed a **second consumer neither side had named**: the same predicate feeds `ctx.webLookups`,
  so an agent that only grepped the disk could earn the research footer's *"N web lookup(s) — the approach was
  researched, not guessed"*. **(2)** The harness's A/B protocol instruments itself on `selfStatusInjections` and
  voids any treatment run with zero — and that counter, incremented since v3.131.0, was **never surfaced**; the
  clock-bound count it needs to tell the two regimes apart did not exist. Both are in `result.reliability` and
  the fire-rate line now, and the clash count does not re-derive itself from the rendered text: `clockBindsNow`
  is exported, the block calls it for the clause and the loop for the counter, so the two cannot disagree.

- **A name is not a port, and one file is not two (v3.137.0)** — the reviewer who rejected the ECM migration
  found four contract defects; two of them needed a content oracle the engine did not have. **(1) The hollow
  type.** *"FileInfoDTO, ZipFileInfoDTO, ZipEntryInfoDTO — empty structs. After upload you cannot read the
  uuid."* Coverage called them ported twice over: `matchTargetSymbol` matches by NAME, so `type FileInfoDTO
  struct{}` is as good a counterpart as a populated one, and types are excluded from the hold entirely because a
  port renames them wholesale. Neither exclusion covers a counterpart that EXISTS and is EMPTY. A type's shape is
  read now — java and go, where the answer is unambiguous — and `port-hollow-type` (hold #21) refuses a finish
  when the source declares fields and the target's body is provably empty. Either side unreadable → no finding:
  not being able to read a shape is not knowing it is wrong. **(2) The repeated argument.**
  `LoadX509KeyPair(certPath, certPath)` — one file as both cert and key, mTLS broken under a green `go build`
  and a green `go test`. This one needs no oracle at all, so it REPORTS and never holds: `Point(n, n)` is
  legitimate and refusing it would be arguing about geometry. Flat argument lists, identifier-shaped arguments,
  three characters minimum — every bound bought with a real defect it will miss, and each one a test. It runs in
  the loop that tolerates a file with no committed version, because in a port every target file is new, which is
  exactly where the field defect lived. **Not attempted, and stated as such:** the conditional constant (the ZIP
  catalogue content type set on one branch and not another) is control-flow equivalence across two languages. No
  regex over either tree can tell a conditional application from a correct one, and a heuristic there would
  accuse correct ports.

- **A block gate for the language we actually port to (v3.136.0)** — every Go migration ran DIRECTIVE-ONLY
  (*"no scaffolding-free test runner for go"*), so the v3.97.0 direction — acceptance of a large task cannot rest
  on one gate — was unavailable for the target the field campaign actually uses. Go was the gap because it is the
  one language whose test command depends on WHERE `go.mod` is: a path outside the main module is not a package,
  so a fixed `reckon_port_tests/` is wrong the moment the module sits in a subdirectory, which is exactly the
  field layout (`go/go.mod`). Blocks now gate as `go -C go test ./reckon_port_tests/block_1/` (or without `-C`
  when the module is at the root) — `go -C` rather than `cd go && …`, because `&&` is a parse error in Windows
  PowerShell, the same campaign that produced v3.125.0. **Each block owns a DIRECTORY, not a file in a shared
  one**: `go test <dir>` runs every test file in it, so one directory would let block 2's gate pass on block 1's
  tests — a step that cannot tell "this block works" from "an earlier one did". The preconditions are
  ESTABLISHED, never assumed: the module is located (root, one level down, and `null` on ambiguity — two modules
  is a guess), `go` is probed on PATH, and 1.20 is required only in the nested case where `-C` is needed. When
  any of that fails there is still no chain, but the log now names WHICH — "no `go` toolchain on PATH" is a
  sentence an operator can act on. **Stated, not measured**: that `go test ./missing/` exits non-zero when the
  directory was never written is Go's documented behaviour and could not be verified here (no Go toolchain on the
  build machine). If it is wrong the step is vacuous rather than falsely red, and the product gate still runs
  last, so DONE keeps meaning "every gate green".

- **A run that forgot the task, and rewrote the evidence about itself (v3.135.0)** — two findings from one
  field run (a Java→ECM-client port to Go, rejected by its reviewer). **(1)** Every brief classifier in the
  companion read `request.prompt`, which on a RESUME is `DEFAULT_CONTINUE_PROMPT` — "Continue from the current
  thread state…". The first run armed port mode over 140 Java symbols and raised the budget to 251 steps; the
  resume that produced the judged artifact had no methodology line at all, no coverage hold, and `Iteration
  1/30`. It returned DONE on a green `go test ./...`, and one of the reviewer's four defects (`getFileInfos(UUID)`
  with no Go counterpart) is exactly what the coverage hold refuses DONE for. The canonical ask was resolved
  fifteen lines earlier and went to the MODEL alone: the model was told what the task is, and the engine forgot.
  Classification now reads the canonical ask PLUS the turn's instruction — never one or the other, since a
  resume can still add intent — across all sixteen sites, including two that were coherence bugs in their own
  right: the protected-path set is armed and post-run-checked from the same text now (they read different briefs
  before, so the tamper scan could report on patterns the run was never held to), and the handoff plan carries
  the canonical ask rather than handing the next run the same amnesia. **(2)** That same resume spent five
  iterations rewriting `.reckon/migration-map.json` — the engine's own coverage evidence — and marked it a
  completed plan step; only patch-only mode objected, and only to `write_file`. `.reckon/` is now refused to
  every write tool and to `run_command`'s shell routes. Reads stay open, deliberately: recoverable compaction
  exists to be grepped. No escape hatch — `rules/`, `skills/` and `hooks/` there are prompt INPUT to later runs,
  so writing one steers the next run and a hook is code this process loads.

- **A plan the log never showed (v3.134.0)** — `update_plan` wrote the checklist, handed it back to the MODEL,
  and emitted nothing. What an operator's log carried was `Tool call: update_plan` — the same line every time —
  and, in the log FILE only, that call's raw JSON arguments: `old_string` anchors and acceptance blobs included,
  the checklist in the least readable form it has. Everything else was the fraction in the v3.128.0 heartbeat
  (`plan 3/7`) every ten steps, and a report whose only plan fact was `planSize`, a number, printed only above
  eight. **Milestones did not exist at all**: no event fired when a step reached `completed`. The structural
  reason it stayed invisible is that a `logBody` never reaches stderr by design — anything living in a block is
  file-only. Two events now, answering two different questions: **the list**, when the set of steps changes, as a
  titled block (a seven-line checklist on stderr at every re-plan is the noise that gets progress output muted),
  and **a milestone**, one line so it reaches stderr where somebody is watching — `✓ Plan 1/3 — "wire the parser"
  done. Next: "add the flag".` — naming what comes next so a run can be followed without the list in front of
  you. An update that changes neither the set nor a status says nothing. And the checklist reaches the **report**
  now, with the unfinished steps named, because those are the ones a reader has to act on; on a long plan the
  completed rows are dropped rather than the open ones. Labelled as the model's own claim wherever it prints,
  for the reason this product exists.

- **A cache that outlived its fact, and a reason that expired (v3.133.0)** — two findings from the QA harness
  against v3.130.0, both reproduced here before either was touched. **(1)** `gitWorktreesOf` memoised `git
  worktree list` in a module-level map with nothing to invalidate it — and a worktree list is not a static fact:
  THIS ENGINE changes it during the run. best-of-N is add → run → remove, once per sample, so the list captured
  while sample 0 held its worktree judged every later sample, and samples 1..N−1 each reported *"Delegation
  relocated … not a registered worktree"* about a worktree the engine had created seconds earlier — a false claim
  about the operator's own run, produced by the feature written to prevent exactly that. Reproduced verbatim
  (sample 0 `worktree-of-parent`, samples 1 and 2 `foreign`). The cache is gone: `git worktree list` costs ~100 ms
  and runs only when a child's root is genuinely outside the parent's, and the alternative — an invalidation hook
  on add/remove — is a second thing to remember. **(2)** v3.130.0 left `realpathOfNearestExisting` on plain
  `realpathSync` and gave a reason: *"no defect has been demonstrated"*. The harness demonstrated one, and a
  reason like that is exactly what a held-out rig can retire. A junction whose target is stored long, inside a
  root spelled short (`C:\Users\ADMINI~1\…` — what `%TEMP%` actually is), resolves long on one side and short on
  the other, and a file **genuinely inside the workspace is refused**. It fails closed, so it cost availability
  and never safety, which is why only a rig would find it. Both sides now resolve through `realpathSync.native`:
  fixing only the function the report named would have left the two spellings disagreeing exactly as before, and
  that is a calibration mutation now. The test helper had been normalising the root through the same resolver as
  the guard, which is why this suite could never have seen it.

- **A wrong decode looks exactly like a right one (v3.132.0)** — v3.125.0 made a mis-decoded shell error
  readable. What it could not do is say that a fallback had HAPPENED: `latin1` never throws, so output decoded
  into the wrong characters looks exactly like output decoded right. And the probe that read the console's code
  page threw the number away and kept only a decoder — so the engine knew the answer to the first question
  anyone asks when output looks wrong, and no surface could state it. The run header carries it now — `console
  cp866 (ibm866)`, `console cp65001 (UTF-8)`, or `console cp437 (no decoder — output falls back to latin1)`; on
  POSIX the locale's charset, which costs no subprocess — and every command reports what its output actually
  decoded as. Silent on UTF-8; on a fallback it tells the MODEL, which is the party that retries the command:
  readable-but-not-UTF-8 for a matched code page, and for the latin1 floor that the ASCII is correct and
  anything else is probably WRONG, so it does not retry a command that already ran. The remedy is
  platform-correct and names the trap in the obvious version of itself: `chcp 65001 && ` in front of the SAME
  command line, because each `run_command` gets a fresh shell and a standalone `chcp` changes a process that has
  already exited. Two things were measured rather than assumed. `ibm437` / `cp437` / `ibm850` / `cp850` have NO
  decoder in the Encoding Standard Node implements, so on a default English Windows install the latin1 floor is
  not a corner case but the normal path — there is nothing to add to the table, and saying which case you are in
  is the whole honest fix. And `chcp.com` through our own runners reports a different code page than the
  operator's terminal does, because our children are spawned with `windowsHide` and do not inherit it — so the
  probe agrees with the commands rather than with the terminal (pinned by a test), which is why the remedy is a
  per-command prefix and not "set your terminal before starting".

- **Three things the engine knew and never said (v3.131.0)** — one defect in three costumes: a fact the
  engine held, and the party who needed it never got. **(1) The run's own accounting now reaches the model.**
  The v3.128.0 heartbeat and v3.129.0's budget-vs-clock warning both go to the OPERATOR, who can widen a
  timeout; the model — the only party who can narrow a *plan* — was told neither, and learned it had run out of
  budget when the run stopped. Every `RECKON_SELF_STATUS_EVERY` steps (default 10, 0 mutes) it now receives
  steps used against the budget, edits recorded, elapsed, the wall clock that remains, and — when this run's own
  measured pace says the clock will stop it first — how many steps are actually reachable, with the instruction
  to NARROW: land the smallest change that still satisfies the task, completely. Never "hurry": the gate is
  objective, so a rushed finish over incomplete work is NOT DONE either way. Money is deliberately absent — an
  operator acts on dollars, a model cannot. **(2) A stalled run is pointed at the web it already had.**
  `web_search` has shipped for releases, and the only prompt that named it was the research *methodology* —
  chosen from the brief before the run starts, and off entirely unless `--method`/`RECKON_METHOD` is set. But
  "I am out of my depth" is not a property of a brief; it is a state discovered at iteration 40, and a trigger
  that only fires at t=0 cannot catch it. The reflection rungs that doubt the APPROACH, and the lock-in nudge,
  now offer the lookup — gated on the tool being in THIS run's list and naming that tool, because advice for a
  tool the model does not have is the v3.129.0 defect verbatim. The light rung and the mid-run checkpoint stay
  light. **(3) The log says whose engine wrote it, and under what licence** — second line at the top, last line
  at the bottom: `Reckon by … · AGPL-3.0-or-later · source: …`, read from the manifest rather than hardcoded,
  with the author's e-mail dropped because these logs get pasted into issues.

- **A claim of ours, retracted (v3.130.0)** — v3.123.0 left *where* a delegated child may act unconstrained
  and said why: best-of-N hands each candidate a worktree outside the parent's root, so a containment rule
  "would fire on the honest case". The QA harness disproved that by building the rig we had not — real
  repositories and real `git worktree add --detach` — and the honest case turns out to be exactly separable. A
  child's root is now classified (inherited / same-root / narrowed / a registered worktree of the parent /
  foreign / undecidable when the parent is outside git) and a foreign one is REPORTED, never refused: the
  honest set is enumerated from one version's source, and a rule that refuses would break a future legitimate
  shape at the worst moment. The row that carries it is the refusal, not the admits — best-of-N's worktrees
  live in `os.tmpdir()`, so a discriminator keyed on "is it under tmpdir" would admit the honest case and be
  worthless; a sibling in the same tmpdir differing ONLY in not being a worktree is what separates the rule
  from that accident. And the report states its own limit, because overstating one is the defect the harness
  reported against v3.123.0: `workspaceRoot` bounds the FILE TOOLS, not the run — a process started by
  `run_command` writes wherever the OS permits.

- **A budget the clock forbids, and a tool the model never had (v3.129.0)** — two findings from one Cursor
  field run. The engine announced a 271-step budget and a 60-minute wall clock in the same breath, then stopped
  the run at step 105: two ceilings governed it, one scaled to the task and one fixed at its default. Wall time
  per step is measured into the workspace ledger now, and a budget that cannot fit the REMAINING clock is named
  where the operator can still act — with the step count that actually is reachable. Second: the footer told
  that run it had ignored CodeGraph, on a run where `code_recall` was never offered (no MCP server) and
  `code_search` could not have executed (no CLI on PATH, no MCP). The run's own reasoning reads "I need to use
  code_recall or code_search instead", and its next call is `search_text` — it reached for what it was told to
  use, did not find it, and substituted. Three facts had been collapsed into one: an index EXISTS on disk, a
  tool is OFFERED to the model, a tool can RUN. They are separate now: the paging hint names only tools the run
  actually holds, and the footer says which of the three it is — an unusable index reports a wiring gap, not a
  model choice, because no prompt change fixes that one.

- **A heartbeat instead of silence (v3.128.0)** — a long run said nothing about its own cost until the footer,
  by which point the decision those numbers inform (keep going, steer, cancel) had already been made. Every 10
  steps (`RECKON_PROGRESS_EVERY`, 0 mutes it) the log now carries one line: `step 20/45 · 3 edits recorded in
  2 files · 392k tokens · ≈$0.048 · 4m 20s elapsed, ≈5m 25s more at the full budget · plan 2/3 by the model's
  own checklist`. The ordering is deliberate: measured facts first, then the pace projected over the REMAINING
  budget — never called an ETA, because a budget is a cap and the arithmetic cannot forecast a run — and last
  the model's plan fraction, labelled as the model's own account every time it prints. That fraction is the one
  number on the line the engine did not measure; merging it into a single "progress: 67%" would read better and
  would be exactly the false-completion claim this plugin exists to refuse. Edits are "recorded", not "applied
  to disk": the registry is what the agent believes it did, and the disk reconciliation that can contradict it
  runs at the end. With one step behind it there is no pace, so none is projected; with no usage there are no
  tokens and no price, not zeroes.

- **What a step budget costs (v3.127.0)** — a line announcing "budget: 20 planning + 251 edit = 271 steps"
  told an operator half of what he needed; the other half is what those steps cost. The budget announcement now
  carries a price, and the rate is not a constant we picked: it is this workspace's own spend divided by the
  steps that produced it, at whatever `RECKON_PRICE_*` contract rates are set. The ledger counted runs and
  dollars but never steps, so the question had no answer until now. Two things keep the number honest. A review
  is one model call, not a stepped loop, so its price stays out of the per-step rate — it would bias every
  estimate the same way with nothing on screen to explain it. And with no history the note is silent rather than
  inventing a figure that would read exactly like a measurement beside a real budget. The wording is
  "if it uses the whole budget", because a budget is a cap, not a forecast — most runs finish well inside it. A
  budget EXTENSION prices the extra steps inline, since that is what the decision is about.

- **A placeholder nobody expands (v3.126.0)** — Cursor does NOT substitute `${PLUGIN_ROOT}`. A field install
  spawned `C:\Users\<user>\${PLUGIN_ROOT}\reckon\mcp-server.mjs` — the placeholder taken literally and
  resolved against the home directory — so the MCP server never came up and a dead entry sat in Cursor's
  catalogue. The server itself was fine: an absolute path answered `initialize` and listed every tool. Our own
  README had admitted the substitution was undocumented and unverified, and put the working alternative in an
  "if the tools do not appear" section — an unverified mechanism shipped as the primary path, the proven one as
  a footnote. The placeholder reached 21 places across 11 files, so every skill also told the agent to run
  `node "${PLUGIN_ROOT}/reckon/run.mjs"`, which a shell expands to nothing. It is a build-time TEMPLATE now:
  `reckon/install.mjs` resolves it to the plugin's own absolute location — the one place the answer exists —
  everywhere it appears, and registers the MCP server at that path while preserving any other servers and your
  API key. Running it is a required install step, and a check fails the suite if a placeholder ever reaches a
  file type the installer does not walk.

- **An error nobody can read is worse than no error (v3.125.0)** — a Windows console emits the OEM code page,
  the engine decoded every byte as UTF-8, and PowerShell's "'&&' is not a valid statement separator" arrived as
  mojibake. The agent retried the same broken command six times across four runs; one casualty was a run's FINAL
  verification pass, which then still printed a green verdict. Command output is now decoded strict-UTF-8 → the
  console's own code page → latin1 (which never throws and keeps the ASCII half readable), and chunks are
  concatenated before decoding so a multi-byte character can no longer be split across a pipe boundary. Two more
  from the same session: the NO-OP verdict is computed ONCE and feeds both the footer banner and the verdict
  line, so a run can never again print "the task's actual goal was not advanced on disk" four lines above
  `Verdict: ✅ DONE`; and every run log now opens with the engine's version, path, node, platform and the shell
  commands actually run in — the one line that identifies which binary is speaking.

- **A guard nobody calls is not a guard (v3.124.0)** — the QA harness read the v3.123.0 delegation work and
  found the escalation alarm exported, unit-tested, and called by nothing: correct behaviour the engine could
  never reach, which is the vacuous-pass class this plugin scans the operator's tests for, found on our own
  side of the fence. The alarm now lives inside `childRunOptions`, so taking the narrowing means taking the
  alarm — wiring it at the eight delegation sites would have left the ninth free to forget it. Two more from
  the same report: the structural scan was defeated by moving the spread one line up (`const opts = { ...runOptions,
  write: true }`, then `runAgent(opts)`), so it follows a local now, and the guarantee is restated as what it
  checks — the SHAPE of a spawn site, not the authority of a run; and an authority key neither side named is
  no longer emitted as an explicit `false`, so a future change to a `runAgent` default cannot make the
  narrowing helper loosen the flag it exists to tighten.

- **A delegated run cannot exceed the run that delegated it (v3.123.0)** — Reckon spawns child runs in four
  shapes (Boomerang's decomposition pass and its per-slice runs, best-of-N's per-candidate worktrees, the
  evolution loop's seeds), and every one was spelled `runAgent({ ...runOptions, … })`. A spread plus an override
  is exactly how authority widens with nothing saying so. Child authority is computed now, not inherited by
  accident: a capability (`write`) is held only if BOTH parent and child have it, a restriction (`patchOnly`,
  `protectTests`) sticks once either side sets it, and a structural check scans every spawn site so a delegation
  added later cannot opt out. Separately, a promoted learned skill now records a digest of the body it was
  approved with — a run holds write tools over `.reckon/skills`, and a promoted skill's body is injected into
  every future matching prompt, so a body that changed since approval is held back and named rather than
  injected (`skills promote <name>` re-approves it). An absent digest abstains: a skill promoted before this
  existed is unverified, not accused. Both adopted from coddy-agent (MIT).

- **A mark that means what the product means (v3.122.0)** — the plugin shipped with a plain blue tick.
  A tick asserts completion on the authority of whoever drew it, which is the one claim this engine exists
  to refuse. The mark is now a check resting on a rule: it is entered only once it has cleared the line, and
  the colour sits on the line, because the evidence is the part that earns it. One geometry generates all
  seven shipped files (`brand/icons.mjs`) and a hand-edited icon fails the suite; the JetBrains 40px sizing
  rule is measured, not eyeballed; every IntelliJ icon must have a `_dark` sibling. Store-ready rasters and
  the palette are in `brand/`.

- **An absent measurement is not a measurement of zero (v3.121.0)** — a Java→Go migration finished with a
  green build+test gate and 16 edits, then printed "NO-OP run: every edit was reverted or lost" over work
  that was demonstrably on disk. `diskChangedFiles` is `[]` both when the pre-run snapshot found nothing and
  when it could not be taken at all (no usable git repo), and that second world also yields
  `touchedPreDirty: 0` — the exact pair the NO-OP verdict reads as an accusation. It abstains now when the
  evidence is absent, as it has since v3.26.0 when a touched file was already dirty. Third member of one
  family: a check must distinguish "I looked and found nothing" from "I could not look."

- **The port's own runtime stops drowning the operator's change (v3.120.0)** — a Cursor run reported "the
  first pass couldn't see add.js because the working tree is full of untracked engine files": the workspace
  drop puts `.cursor/reckon/` (launcher + bundled engine) into the project, git calls it untracked work, and
  the review listed AND inlined all of it. It is excluded now, exactly as `.reckon/` has been since v3.112.0,
  while `.cursor/rules` and `.cursor/agents` — the operator's own configuration — stay reviewable.

- **Updating the Cline port stops destroying the working config (v3.119.0)** — an install with `--write-key`
  embeds the operator's key in the MCP config, and the natural update gesture (extract the new bundle, re-run
  the installer) replaced the whole server entry: without the flag it wrote `sk-your-key-here` OVER a working
  key and reverted any narrowed `autoApprove`, printing "Installed Reckon for Cline." either way. Existing
  settings are carried forward now, a real key is kept and the run says it kept it, and both counter-arms are
  pinned — a first install still writes the placeholder, and `--write-key` without a key still refuses loudly.

- **Two false claims about the operator's code, removed (v3.118.0)** — a repo-wide field review produced two
  findings that were ours, not the project's. "Dual Node+Python backend" was announced for a Python app whose
  only JS was a two-file `qa-sandbox/` (the same run counted 420 Python tests against one JS test): the rule
  tested presence, not proportion, and the claim was injected as a directive. The smaller side must now be at
  least a fifth of the larger, and the counts ride in the claim. And the review reported OUR masking as a
  possible CRITICAL syntax error: the shape-matching layer — the one that catches somebody else's hardcoded
  key — masked silently, so the model could not tell redaction from corruption. It now announces itself and
  says what the placeholder stood for: a credential was there, and in source that is itself the finding.

- **A smoke test that says WHY it failed (v3.117.0)** — an operator's Cline install reported four bare `FAIL`
  lines, all of them verbs that spawn the engine, whose error text the MCP reply already carried and the smoke
  test discarded. Failures now print the engine's own words underneath, the run announces which engine bundle
  it drove, and a label that said `serverInfo.name === deepseek` while asserting `reckon` was corrected.

- **The review path, covered in-house and calibrated by re-breaking it (v3.116.0)** — the tester's benchmark
  had 744 assertions and not one touched the review path, so the file-count veto that degraded
  `/reckon-review` was invisible to it by construction; our own suite had the same hole. Ten checks now run on
  real throwaway repositories: 1/3/6/12-file reviews must carry the real diff, a bound the CALLER passes must
  still gate (or the fix would read as "no limit at all"), the byte budget must gate at both ends, and the
  defaults must not silently re-tighten. Three more cover what neither suite reached — branch reviews,
  staged-only changes, and the last mile, that the diff reaches the PROMPT the model is sent. Calibrated by
  putting the old default back: 8 of the 10 go red, and the two that stay green are exactly the two that do
  not depend on a file count.

- **A regression of ours, removed at the root (v3.115.0)** — a field review job exited 1 right after v3.112.0
  put the git pathspec `:(exclude).reckon` into every review. On Windows the engine hands git a command LINE,
  and its quoting helper quoted only values containing whitespace — an assumption its own comment stated and
  nothing enforced. Quoting is now decided by the value, not by a promise about callers. The pathspec itself
  is gone: measurement showed an untracked file never appears in `git diff`, so it excluded nothing the JS
  filtering had not already handled; a committed `.reckon/` is filtered from the diff text instead, where no
  shell can misread it.

- **A read-only run cut off mid-report is continued, not delivered as a draft (v3.114.0)** — a field review
  dispatched read-only stopped at a draft and produced no report; the operator recovered it with
  `--resume-last`, which finished it in one iteration. The one-shot "you ended with no tool call" nudge was
  write-only, so a read-only run fell straight to finished — and on a read-only run the final message IS the
  deliverable, so a cut-off at the output-token limit lost the whole product with 29 of 30 iterations unspent.
  The engine already recorded `finish_reason: "length"` (it rejects truncated EDITS with it); it now also
  continues the run once, asking for the rest from exactly where it stopped. Still truncated after that? The
  run says so and names `--resume-last`, and the result carries `truncatedTurn` for orchestrators.

- **The rule answers what the host agent kept inventing (v3.113.0)** — three Cursor sessions in a row opened
  with archaeology for artifacts that do not exist ("I'll check STATUS.md for authentication requirements",
  "there is no mcps/reckon folder"), burning turns before any work. Neither is in Cursor's documented plugin
  format nor anywhere in this repository; the vacuum was ours. The Cursor rule now states, up front: the
  skills and subagent are the working path and need nothing registered, the MCP server is OPTIONAL and
  identical in capability, the only credential is `RECKON_API_KEY` in the editor's environment (no login, no
  registration, no status file, no auth folder — do not go looking), and `/reckon-setup` is the readiness
  answer. Pinned in the repo and inside the shipped builds.

- **A review that states its price, and stops reviewing our own state (v3.112.0)** — from the field log where
  `/reckon-review` worked: it read the real diff and found four defects. Two of ours came out of the same log.
  The cost line and the usage ledger were computed in the TASK path only, so a review priced nothing (the
  adversarial pass on v4-pro at max reasoning is the most expensive call here) and the cumulative ledger
  undercounted every review ever run — while the skill told the agent to present a footer that never existed.
  One helper now prices every run class. And the review had been reviewing `.reckon/` — the engine's own
  memory, ledger and spill — whose untracked contents were inlined into the prompt and answered with
  housekeeping advice about our own tool; it is excluded from every review path, with an ordinary untracked
  file pinned as still reviewed.

- **A marketplace source string that matches a documented form (v3.111.0)** — the install screenshot showed
  every component loaded (1 MCP, 9 skills, a subagent, a rule) under a red *"Error loading plugin — Failed to
  resolve git ref HEAD for git@:d:/projects.git"*. The payload was fine; the host could not read the plugin's
  `source` and fell through to treating it as a git remote. `"."` matches no documented form: a string source
  must start with `./`, a bare name is the `pluginRoot` form, everything else is an object. Both manifests —
  the built one and this repository's own — now carry the documented `"./"`, each pinned. The install notes
  also name the other half of that banner: Cursor resolves a git ref for the plugin's LOCATION, so extract a
  build outside a git checkout where you can.

- **The review that never saw the diff (v3.110.0)** — from the first real-IDE field run of the Cursor
  plugin. `/reckon-review` on six uncommitted files returned a file-list summary instead of the diff, so the
  operator's agent routed around the review command entirely. The cause was a proxy threshold: the inline
  file gate was **2**, so any review touching three or more files dropped the diff while the exact byte
  budget (256 KB) it should have consulted was nowhere near tripping. The byte budget now decides alone. The
  degraded mode also told a tool-less review to "inspect the diff yourself with read-only git commands" — an
  instruction review modes cannot follow, which left the model summarizing paths; it now states its limit and
  names the files it could not see. Same run: the plugin's MCP server never connected, because `mcp.json`
  needed BOTH a substituted `${PLUGIN_ROOT}` cwd and a path relative to it — the path moved into `args`, the
  `cwd` is gone, and the shipped server is pinned by spawning it from an unrelated directory.

- **The Cursor plugin build is a marketplace of one (v3.109.0)** — a field install hit Cursor's *Add
  plugins from folder* refusing the build: that UI treats the selected folder as a MARKETPLACE and wants
  `.cursor-plugin/marketplace.json`, while the local-plugins-directory flow needs only `plugin.json`. The
  `reckon-cursor-plugin/` build now carries a one-plugin marketplace manifest pointing at itself
  (source `"."`), so both install gestures work on the same extracted directory; the generated
  PLUGIN-INSTALL.md documents both routes. The Agent Plugins `$schema` id was corrected along the way
  (`plugin.schema.json`, as documented — the old test had pinned the wrong id verbatim).

- **The assumptions clause earns its scope; the circular gate is caught at the import (v3.108.0)** — the
  tester's two remaining open defects, both closed red-then-green against tests pinned before the fix.
  The research-cite hold no longer accepts the bare word "assumption" from a run that could search: the
  ASSUMPTIONS fallback now applies exactly where the directive puts it — no web tool available (their M2
  searched twice, fetched the canonical source, cited nothing, opened its summary "Assumption:" and was
  never held; that ends). And the hollow-test scanner now catches the circular-gate shape that motivated
  the rule: a CONSTANT imported from the code under test and fed back as input (`from httpbin.app import
  BEARER_TOKEN` — seven such gates were green while the held-out oracle scored the service at 50%). The
  entry-point import, fixture/conftest imports, stdlib flags and class imports are all pinned silent.

- **The reproduce contract, and research that must cite (v3.107.0)** — from the tester's nine-category
  benchmark report. A reproduction now VERIFIES only if it was seen RED (a repro that passes from the
  start proves nothing — the engine records each repro run's exit status and demands the red), and the
  file must SURVIVE the run: the directive says do not delete it, the hold un-verifies a deleted repro,
  and the engine's own scratch janitor spares `repro_*` on reproduce runs. The footer carries the record
  (`repro: RED then GREEN (kept: repro_issue.py)`). And `research` gained the 20th finish hold: a
  research run must CITE its canonical source (URL in the summary or a code comment) or flag its
  memory-derived parts as ASSUMPTIONS — their M1 measured two runs with zero citations; that ends.


## Configuration

The engine reads `RECKON_*` env vars from the environment Codex runs in (`reckon-companion
help-config` for the catalog). Frequent: `RECKON_API_KEY` (required), `RECKON_GATE`,
`RECKON_REVIEW_PANEL`, `RECKON_SAMPLES`, `RECKON_LEARN_SKILLS`, `RECKON_PATCH_ONLY`.

## Troubleshooting

- **`reckon` missing from `codex mcp list`** — re-run the installer; or add the
  `mcp.example.toml` block manually.
- **Engine not found** (server exits immediately) — the locator walks up from the server file; for a
  moved checkout set `RECKON_COMPANION_ROOT` to the repo root, or use the self-contained archive
  (`scripts/build-archive.mjs` — engine bundled, no checkout needed).
- **`ready: false` from `reckon_setup`** — `RECKON_API_KEY` is not visible to Codex; set it in the
  shell you launch `codex` from (Windows: `setx RECKON_API_KEY ...` + new terminal).
