# 📖 References

<img src="../assets/pets/pet-owl-refining.png" alt="A pixel owl reading" width="64" height="64" align="right">

Reckon stands on the shoulders of a lot of great work. 🙏 Its development drew on the papers, specifications,
projects and articles listed here. Each entry says what Reckon took from the source. Reckon reimplemented the ideas
in its own code. Third-party code that is actually bundled in this repository is listed with its licence in
[NOTICE.md](../../NOTICE.md) and summarised at the end of this page. For what the features do, see
[Features](12-features.md).

"Since" is the release in the development history where the source was first cited. Most of those releases came
before 3.219.0, the first public release, so their changelog entries are not in the public tree.

Notes on the links:

- A link is given exactly as it was recorded during development; where it was recorded without a scheme, only
  `https://` was added.
- A paper cited only by its identifier is written as `arXiv:<id>` with no link.
- "—" means the source was named without a link or identifier.

## 📄 Research papers

### Behind shipped mechanisms

| Source | Link | What Reckon took from it | Since |
|---|---|---|---|
| Agentless | [arxiv.org/abs/2407.01489](https://arxiv.org/abs/2407.01489) | Majority-vote patch selection in best-of-N sampling, selection of the regression tests relevant to a change, and ideas for localizing the code to edit. | 0.38.0 |
| SpecBench: Measuring Reward Hacking in Long-Horizon Coding Agents | [arxiv.org/abs/2605.21384](https://arxiv.org/abs/2605.21384) | A large precomputed table of literal answers is a reward-hack signal: the hardcoded-answer-table scanner (`core/scripts/lib/lookup-scan.mjs`). Its gap between visible and held-out tests later informed the hidden check (`core/scripts/lib/hidden-gate.mjs`). | 1.70.0 |
| Course-Correcting SWE Agents with PRMs | [arxiv.org/abs/2509.02360](https://arxiv.org/abs/2509.02360) | A cheap rule-based proxy for "the agent is stuck": the mid-run loop detector in `core/scripts/lib/agent.mjs`. | 1.70.0 |
| Terminal harness paper ("discard failed attempts, keep successful trajectories") | [arxiv.org/abs/2603.05344](https://arxiv.org/abs/2603.05344) | Failed tool calls become noise once they scroll out of view: failed tool results are pruned from the context. | 1.70.0 |
| Qwen3-Coder technical report, section 4.2.4 | — | In evaluation mode, block tool calls that combine a repository link with a network keyword (the network-exfiltration reward-hack guard in `core/scripts/lib/mcp.mjs`). | 1.84.0 |
| AlphaEvolve and GenProg | — | Partial-credit fitness instead of a pass/fail gate when choosing between candidates (`core/scripts/lib/fitness.mjs`, best-of-N selection). | 1.92.0 |
| CodePlan | [arxiv.org/abs/2309.12499](https://arxiv.org/abs/2309.12499) | A mechanical ledger of pending edits. Part of the research behind the symbol map shown when an edit fails, and later read for the completeness check. | 2.5.0 |
| STING | `arXiv:2604.01518` | 77% of SWE-bench Verified instances have a surviving mutant, so passing tests can be a weak oracle: the mutation probe (`core/scripts/lib/mutation.mjs`). | 2.13.0 |
| Formal reward-hack taxonomy (ICML 2026) | `arXiv:2605.02964` | Deterministic replay rules for the reward-hack scanners (`core/scripts/lib/reward-hack-log.mjs`). | 2.14.0 |
| Metamorphic Prompt Testing | `arXiv:2406.06864` | Correct code is consistent with itself and flawed code often is not: the metamorphic consistency check. | 2.15.0 |
| CodeMetaAgent | `arXiv:2511.18249` | Supporting principle for the metamorphic consistency check, cited with Metamorphic Prompt Testing. | 2.15.0 |
| RE-TRAC (recursive trajectory compression) | `arXiv:2602.02486` | A query ledger kept across rounds stops deep research from exploring the same dead ends again (`core/scripts/lib/deep-research.mjs`). | 2.70.0 |
| Adaptive-exploration lock-in paper | `arXiv:2511.06148` | Detect cycles of work that make no progress even when the steps are not identical repeats: the lock-in detector in `core/scripts/lib/agent.mjs`. | 2.71.0 |
| LLM-as-a-Verifier | `arXiv:2607.05391` | A judge's score is the expectation over the probability distribution of the score token (`core/scripts/lib/judge-score.mjs`, `RECKON_JUDGE_LOGPROBS`). Later also the fix for positional bias in the comparative judge. | 3.10.0 |
| To Retain or to Adapt? Generalizing Continual Learning | `arXiv:2607.05609` | Transfer efficiency and an adaptive warm start for project memory (`core/scripts/lib/project-memory.mjs`). | 3.21.0 |
| SlopCodeBench | — | A battery of code-degradation metrics modelled on it found the defects that the mirror-asymmetry and duplicate-declaration scanners now catch. | 3.22.0 |
| AgentFold | `arXiv:2510.24699` | Folds at plan boundaries, and folds of folds, for context compaction in `core/scripts/lib/agent.mjs`. | 3.24.0 |
| Tongyi DeepResearch | — | Studied together with AgentFold for the context-folding work. | 3.24.0 |
| Agentic uncertainty | `arXiv:2602.06948` | Use the gap between an agent's predicted and actual success: the run's own checklist can contradict its claim that it is finished (`core/scripts/lib/plan-completion.mjs`). | 3.65.0 |
| Agent-as-a-Judge | [arxiv.org/abs/2410.10934](https://arxiv.org/abs/2410.10934) | A judge with tool access to the artefacts does better than a model reading a summary (`core/scripts/lib/brief-judge.mjs`). | 3.154.0 |
| Building to the Test: Coding Agents Deliver What You Check, Not What You Requested | [arxiv.org/abs/2606.28430](https://arxiv.org/abs/2606.28430) | Agents build to whatever check they can see. This motivated a check the model cannot see (`core/scripts/lib/hidden-gate.mjs`). | 3.154.0 |
| Harness² (Google Research) | [arxiv.org/abs/2610.14224](https://arxiv.org/abs/2610.14224) | Propose, probe and compose harness variants, and keep what was learned with fixed weights. Informed the bounded learning comparison: two ordinary runs under one fixed contract and one budget (`core/scripts/lib/learning-compare.mjs`). | 3.190.0 |

### Behind the completeness check

These papers were read for the check that holds a finish when a part of the brief was not addressed by the run
(the `brief-part-unmet` hold). All were first cited in 3.154.0. Agentless, Agent-as-a-Judge, Building to the Test,
SpecBench and CodePlan, listed above, were read for it too.

| Source | Link | What Reckon took from it | Since |
|---|---|---|---|
| Are "Solved Issues" in SWE-bench Really Solved Correctly? | [arxiv.org/abs/2503.15223](https://arxiv.org/abs/2503.15223) | Passing tests are not the same as a correct fix (PatchDiff). | 3.154.0 |
| The Verification Horizon: No Silver Bullet for Coding Agent Rewards | [arxiv.org/abs/2606.26300](https://arxiv.org/abs/2606.26300) | Every verifier is only a proxy for what was asked. | 3.154.0 |
| InFoBench | [arxiv.org/abs/2401.03601](https://arxiv.org/abs/2401.03601) | Split a request into its requirements and score each one (the DRFR metric). | 3.154.0 |
| TICK | [arxiv.org/abs/2410.03608](https://arxiv.org/abs/2410.03608) | Yes/no checklists written for the specific instruction. | 3.154.0 |
| Auto-Eval Judge | [arxiv.org/abs/2508.05508](https://arxiv.org/abs/2508.05508) | Split the task into sub-tasks and judge each one. | 3.154.0 |
| RuVerBench | [arxiv.org/abs/2606.29920](https://arxiv.org/abs/2606.29920) | Evidence for a rubric is scattered across a trajectory, and judges are noisy. | 3.154.0 |
| SpecRover | [arxiv.org/abs/2408.02232](https://arxiv.org/abs/2408.02232) | Infer the specification, then have a reviewer agent check against it. | 3.154.0 |
| TheAgentCompany | [arxiv.org/abs/2412.14161](https://arxiv.org/abs/2412.14161) | Checkpoints with partial credit. | 3.154.0 |
| Large Language Models Cannot Self-Correct Reasoning Yet | [arxiv.org/abs/2310.01798](https://arxiv.org/abs/2310.01798) | A model's report on its own work is weak evidence. | 3.154.0 |
| Self-Correction Bench | [arxiv.org/abs/2507.02778](https://arxiv.org/abs/2507.02778) | A measured blind spot of 64.5% in self-correction. | 3.154.0 |
| MAST: Why Do Multi-Agent LLM Systems Fail? | [arxiv.org/abs/2503.13657](https://arxiv.org/abs/2503.13657) | Categories of task-verification failure. | 3.154.0 |
| Magentic-One | [arxiv.org/abs/2411.04468](https://arxiv.org/abs/2411.04468) | A progress ledger that asks whether the request is satisfied. | 3.154.0 |
| Reflexion | [arxiv.org/abs/2303.11366](https://arxiv.org/abs/2303.11366) | A feedback loop needs a signal from outside the model. | 3.154.0 |
| Self-Refine | [arxiv.org/abs/2303.17651](https://arxiv.org/abs/2303.17651) | The same point as Reflexion. | 3.154.0 |

### Design input

These papers informed design discussions. Nothing in the public release is attributed to them directly.

| Source | Link | What Reckon took from it | Since |
|---|---|---|---|
| MemGPT | [arxiv.org/pdf/2310.08560](https://arxiv.org/pdf/2310.08560) | Background on managing context and memory, read for reducing token use. | 0.38.0 |
| SWE-agent | [arxiv.org/abs/2405.15793](https://arxiv.org/abs/2405.15793) | Tool and interface design for agents, read for reducing token use. | 0.38.0 |
| RepoGraph | [arxiv.org/abs/2410.14684](https://arxiv.org/abs/2410.14684) | Repository-level code localization. | 0.38.0 |
| cAST | [arxiv.org/abs/2506.15655](https://arxiv.org/abs/2506.15655) | Splitting code into chunks along the syntax tree. | 0.38.0 |
| Multi-Agent Collaboration Mechanisms: A Survey of LLMs | `arXiv:2501.06322` | Dimensions of collaboration, for multi-agent and review-panel design. | 3.132.0 |
| A Taxonomy of Hierarchical Multi-Agent Systems | `arXiv:2508.12683` | Axes of hierarchy, for the same design work. | 3.132.0 |
| AgentsNet | `arXiv:2507.08616` | An elected leader does worse as the group grows, so assign the lead by role. | 3.132.0 |
| Can LLM Agents Really Debate? | `arXiv:2511.07784` | Evidence on what debate between agents adds. | 3.132.0 |
| The Cost of Consensus | `arXiv:2605.00914` | Evidence against debate between identical agents. | 3.132.0 |
| GEPA | [arxiv.org/abs/2507.19457](https://arxiv.org/abs/2507.19457) | Prompt optimisation over trajectories with a Pareto frontier, considered as an offline experiment. | 3.197.0 |

## 📐 Specifications and protocols

| Source | Link | What Reckon took from it | Since |
|---|---|---|---|
| JSON Schema draft 2020-12 | [json-schema.org/draft/2020-12/schema](https://json-schema.org/draft/2020-12/schema) | The dialect of `core/schemas/review-output.schema.json` and `core/schemas/agent-event.schema.json`. | 0.33.0 |
| EditorConfig | [editorconfig.org](https://editorconfig.org) | The repository's `.editorconfig`. | 0.80.1 |
| Agent Skills | [agentskills.io](https://agentskills.io) | The skill format with progressive disclosure (`core/scripts/lib/skills-std.mjs`). | 3.71.0 |
| Codex plugin format | [developers.openai.com/plugins/build/plugins](https://developers.openai.com/plugins/build/plugins) | The layout of the Codex plugin package (`ports/codex/scripts/build-plugin.mjs`). | 3.86.0 |
| Agent Client Protocol v1 | [agentclientprotocol.com](https://agentclientprotocol.com) · [tool calls](https://agentclientprotocol.com/protocol/v1/tool-calls) · [prompt turn](https://agentclientprotocol.com/protocol/v1/prompt-turn) · [elicitation](https://agentclientprotocol.com/protocol/v1/elicitation) | The typed agent events (`core/scripts/lib/agent-events.mjs`). | 3.106.0 |
| Model Context Protocol, revision 2025-06-18 | [lifecycle](https://modelcontextprotocol.io/specification/2025-06-18/basic/lifecycle) · [progress](https://modelcontextprotocol.io/specification/2025-06-18/basic/utilities/progress) · [cancellation](https://modelcontextprotocol.io/specification/2025-06-18/basic/utilities/cancellation) · [tools](https://modelcontextprotocol.io/specification/2025-06-18/server/tools) | Lifecycle negotiation, progress tokens, cancellation and typed tool results in the MCP client and server, support for protocol generations up to 2025-06-18, and bounded pagination (`core/port-kit/mcp-server.mjs`, `core/scripts/lib/mcp.mjs`). | 3.194.0 |
| MCP security best practices | [security best practices](https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices) | The rule that permission for a server is not permission for every action it offers. | 3.197.0 |
| MCP TypeScript SDK protocol versions | [protocol versions](https://ts.sdk.modelcontextprotocol.io/v2/protocol-versions) | One adapter compatible across protocol generations, and never announcing a protocol version that is not implemented. | 3.197.0 |

## 🤖 Agent projects studied

### Open-source agents and harnesses

| Source | Link | What Reckon took from it | Since |
|---|---|---|---|
| OpenAI Codex plugin for Claude Code (Apache-2.0) | — | Reckon began as a port of this plugin's structure. Those portions remain under Apache-2.0 (see [NOTICE.md](../../NOTICE.md)). | 0.33.0 |
| Cline | [github.com/cline/cline](https://github.com/cline/cline) | A layered diff matcher for fuzzy matching in `edit_file` (1.31.0), and automatic revert on regression, modelled on its checkpoints (`RECKON_AUTO_REVERT`, 1.36.0). | 0.38.0 |
| Roo Code and Kilo Code (Cline forks) | [Boomerang tasks](https://roocodeinc.github.io/Roo-Code/features/boomerang-tasks) · [docs.roocode.com/features/intelligent-context-condensing](https://docs.roocode.com/features/intelligent-context-condensing) | Subtasks that run in an isolated context and return a result (`core/scripts/lib/subtasks.mjs`, 1.44.0). Its orchestrator was also read for the completeness check. | 0.38.0 |
| Aider (repository map) | [aider.chat/docs/repomap.html](https://aider.chat/docs/repomap.html) | A map of symbols and structure for finding the code to edit, later the symbol map shown when an edit fails (2.5.0). | 0.38.0 |
| chutes-cursor-agent (MIT) | — | The dollar cost ledger and reasoning-token accounting, from its token tracker. Ideas only (see NOTICE.md). | 0.72.0 |
| loops! | [loops.elorm.xyz](https://loops.elorm.xyz) | The objective exit gate: repeat a write task until a command passes (`core/scripts/lib/gate.mjs`). | 0.78.0 |
| qwen-code | — | Together with the Qwen3-Coder report, the source of the network-exfiltration guard. | 1.84.0 |
| hyperresearch (MIT) | [github.com/jordan-gibbs/hyperresearch](https://github.com/jordan-gibbs/hyperresearch) | Review quote integrity, the critic panel, gap-fetch re-anchoring, patch-only mode, the canonical-task pin, queryable memory and tier presets. Ideas only (see NOTICE.md). | 3.2.0 |
| claudexor (MIT) | [github.com/razzant/claudexor](https://github.com/razzant/claudexor) | The hard cost cap `RECKON_MAX_USD`, under which an unknown cost never reads as `$0` (3.187.0). Design input, no code taken. | 3.3.0 |
| logika (MIT) | [github.com/EvilFreelancer/logika](https://github.com/EvilFreelancer/logika) | The formal-logic review lens and the checklists of classical fallacies from the Chelpanov catalogue. Ideas only (see NOTICE.md). | 3.3.0 |
| OpenAI Codex CLI | [github.com/openai/codex](https://github.com/openai/codex) · [gpt-5.2-codex prompt](https://github.com/openai/codex/blob/main/codex-rs/core/gpt-5.2-codex_prompt.md) | The host for the Codex port (`ports/codex`). From `codex-rs/execpolicy`: command-policy rules that carry their own test cases (3.42.0). From `apply-patch/src/seek_sequence.rs`: folding typographic characters when matching edit text (3.42.0). Its prompt was read for the completeness check. | 3.6.0 |
| sqz (ELv2) | [github.com/ojuschugh1/sqz](https://github.com/ojuschugh1/sqz) | Instant deduplication of repeated reads (`RECKON_READ_DEDUP`) and attribution of what compression saved. Design input, no code taken. | 3.9.0 |
| obsidian-mind (MIT) | [github.com/breferrari/obsidian-mind](https://github.com/breferrari/obsidian-mind) | A meter for injected context, and memory that repairs itself. Design input, no code taken. | 3.9.1 |
| jcode | [github.com/1jehuang/jcode](https://github.com/1jehuang/jcode) | Memory recall triggered by a stall, the memory lifecycle and the outbound-action guard (3.20.0). The destructive-command risk model, after its `jcode-command-risk` crate (`core/scripts/lib/command-risk.mjs`, 3.38.0). Search hits reported with their enclosing definition, and notices when a file changed (3.39.0). | 3.20.0 |
| TencentDB-Agent-Memory (MIT) | — | Consolidation of project memory, provenance, BM25 plus reciprocal-rank-fusion recall and a cold start from git history (3.28.0). An inspectable `/reckon:memory` and skill boundaries (3.40.0). Design input, no code taken. | 3.28.0 |
| deepseek-harness (MIT) | — | Spilling oversized tool output with locators to retrieve it (`core/scripts/lib/spill.mjs`) and the repeated-tool guard (3.34.0). The agent inbox behind `/reckon:steer` (3.35.0). The `ask_user_question` tool, pruning of recovery paths and the current date in the context (3.36.0). Design input, no code taken. | 3.34.0 |
| waku-agent | — | A hermetic test gate with feature flags pinned off (3.36.1), and scanner accuracy weighted by cost over a labelled corpus (3.37.0). | 3.36.1 |
| repowise | — | Distillation that cannot drop a failure, and bug-magnet history from its `risk` command, adopted partly because of a negative result. | 3.41.0 |
| micro-agent | — | Infer the project's existing test command and offer it as the gate (`--gate-preset auto`, `core/scripts/lib/gate-infer.mjs`). | 3.43.0 |
| rejudge | — | The critic's own doubt reaches the operator, citations that cannot be verified go back to their author, and a second model joins the review panel (3.45.0 to 3.46.0). | 3.45.0 |
| skales | — | Invisible and confusable characters are flagged rather than silently removed (`core/scripts/lib/charset-scan.mjs`), and retries for other providers (3.47.0 to 3.48.0). | 3.47.0 |
| humanlayer | — | Check each plan step's acceptance criterion against evidence (3.51.0). A handoff carries the dead ends, not only the result (`core/scripts/lib/handoff.mjs`, 3.52.0). | 3.51.0 |
| OmniScientist | — | Every number in a summary must have a source (`core/scripts/lib/number-provenance.mjs`). | 3.59.0 |
| OpenCode (MIT) | [todowrite.txt](https://github.com/anomalyco/opencode/blob/dev/packages/opencode/src/tool/todowrite.txt) · [compaction.ts](https://github.com/anomalyco/opencode/blob/e1b3b0596abf305b4c8af31a6940c7b03c5ef591/packages/core/src/session/compaction.ts) · [opencode.ai](https://opencode.ai) · [docs](https://opencode.ai/docs/) · [compaction docs](https://opencode.ai/v2/docs/compaction/) · [config schema](https://opencode.ai/config.json) | Formatters run after edits and the `AGENTS.md` rules file (3.104.0). LSP diagnostics after each edit and operator hooks (3.105.0). The ACP agent (3.106.0). Nested `AGENTS.md` files, and recorded HTTP cassettes for tests after its `http-recorder` (`core/scripts/lib/cassette.mjs`, 3.153.0). Compaction under context pressure made observe-only (3.205.0). The OpenCode port (`ports/opencode`, 3.219.0). | 3.104.0 |
| coddy-agent (MIT) | [github.com/coddy-project/coddy-agent](https://github.com/coddy-project/coddy-agent) | Child runs can only narrow the authority they inherit (`core/scripts/lib/child-authority.mjs`). The account balance in the run footer, from its usage panel (`RECKON_SHOW_BALANCE`, 3.164.0). A later review covered turn context, result eviction, configuration transactions and the message queue. | 3.123.0 |
| alphaXiv OpenResearch | [github.com/alphaXiv/OpenResearch](https://github.com/alphaXiv/OpenResearch) | A fix loop that gets worse or stalls stops and says so. The native `paper_search` tool, after its literature-review skill (`core/scripts/lib/openalex.mjs`). | 3.172.0 |
| Harness² | [github.com/google-research/harness2](https://github.com/google-research/harness2) · [README](https://github.com/google-research/harness2/blob/6868817518876de8fd170c6a8354daca273b6191/README.md) | Two levels of adaptation: compare harness variants on one task, and keep the adopted variants and lessons across tasks. A learning comparison that never changes defaults on its own. | 3.190.0 |
| Mistral Vibe | [github.com/mistralai/mistral-vibe](https://github.com/mistralai/mistral-vibe) | Design input: a settings inspector that shows where each value came from, queued steering messages with stable IDs, a run-export envelope, a validated fallback for compaction, and capability checks for a managed shell. | 3.198.0 |
| dsh-superagent-prototype (DeepSeek) | [repository at a pinned commit](https://github.com/deepseek-ai/dsh-superagent-prototype/tree/6337fc823ce20251c8de8085948165c81aaa701e) | Durable background actions: record the launch intent before dispatch, allow one exclusive worker claim, and recover what was interrupted (`core/scripts/lib/action-queue.mjs`). | 3.201.0 |
| Ouroboros | [agent core architecture](https://github.com/razzant/ouroboros/blob/main/docs/architecture/06-agent-core.md) | Design input: candidate worktrees, checkpoints that tie Git state and memory to spend, reviewed adoption of changes and review receipts. | 3.216.1 |

### Agent products and their documentation

| Source | Link | What Reckon took from it | Since |
|---|---|---|---|
| Claude Code | [hooks](https://code.claude.com/docs/en/hooks) · [code.claude.com/docs/en/tools-reference](https://code.claude.com/docs/en/tools-reference) | The stop hook used for the stop-time review gate. The tools reference, read for reducing token use. | 0.38.0 |
| Sourcegraph Cody | [sourcegraph.com/blog/how-cody-understands-your-codebase](https://sourcegraph.com/blog/how-cody-understands-your-codebase) | Ranked keyword search with reciprocal rank fusion instead of embeddings. | 0.38.0 |
| Cognition, "Don't build multi-agents" | [cognition.ai/blog/dont-build-multi-agents](https://cognition.ai/blog/dont-build-multi-agents) | Caution about splitting work across many agents. | 0.38.0 |
| Anthropic, multi-agent research system | [anthropic.com/engineering/multi-agent-research-system](https://anthropic.com/engineering/multi-agent-research-system) | Background on how context is shared in multi-agent systems. | 0.38.0 |
| Manus, "Context Engineering for AI Agents" | — | Lesson 5, "keep the wrong stuff in": a fold no longer erases failures (the failure ledger). | 3.50.0 |
| DSPy | — | An optimiser needs a metric on a corpus. This motivated counting how often each finish hold fires. | 3.66.0 |
| SWE-agent | [reviewer.py](https://github.com/SWE-agent/SWE-agent/blob/main/sweagent/agent/reviewer.py) | Reviewer and retry-loop design, read for the completeness check. | 3.154.0 |
| OpenHands | [PR 7002](https://github.com/All-Hands-AI/OpenHands/pull/7002) · [finish.py](https://github.com/OpenHands/software-agent-sdk/blob/main/openhands-sdk/openhands/sdk/tool/builtins/finish.py) · [critic guide](https://docs.openhands.dev/sdk/guides/critic) · [critic model post](https://www.openhands.dev/blog/sota-on-swe-bench-verified-with-inference-time-scaling-and-critic-model) · [learning to verify](https://www.openhands.dev/blog/20260305-learning-to-verify-ai-generated-code) | A measured weakness of the agent's self-reported "task completed" (about 60%), and a learned critic after finish. Evidence for the completeness check. | 3.154.0 |
| AutoGen Magentic-One | [_prompts.py](https://github.com/microsoft/autogen/blob/main/python/packages/autogen-agentchat/src/autogen_agentchat/teams/_group_chat/_magentic_one/_prompts.py) | The progress-ledger prompts, read for the completeness check. | 3.154.0 |
| Kiro | [kiro.dev/docs/specs](https://kiro.dev/docs/specs/) | Tracing requirements to design to tasks, read for the completeness check. | 3.154.0 |
| Qodo Merge | [requirement gaps](https://docs.qodo.ai/code-review/view-requirement-gaps-in-findings) | Requirement gaps tied to evidence in the diff, read for the completeness check. | 3.154.0 |

## 🔨 Engineering practice

| Source | Link | What Reckon took from it | Since |
|---|---|---|---|
| bug-fix-protocol (CodeAlive-AI) | [github.com/CodeAlive-AI/ai-driven-development](https://github.com/CodeAlive-AI/ai-driven-development) | Treat a production bug as two failures: the code and the tests that let it through. Bundled as a skill (see below). | 3.71.0 |
| GitHub Actions Ubuntu 26.04 runner image | [Ubuntu2604-Readme.md](https://github.com/actions/runner-images/blob/main/images/ubuntu/Ubuntu2604-Readme.md) | The preinstalled JDK and tools assumed by the CI environment. | 3.187.0 |
| Docker CLI and `docker run` documentation | [start.go](https://github.com/docker/cli/blob/master/cli/command/container/start.go) · [docker run](https://docs.docker.com/engine/containers/run/) | Attached start, automatic removal and exit-status behaviour for the optional review reproduction in a container (`core/scripts/lib/review-repro.mjs`). | 3.194.0 |
| Software Engineering at Google, chapter 11, "Testing Overview" | [ch11.html](https://abseil.io/resources/swe-book/html/ch11.html) | Classify tests by size (the resources they use) separately from their scope, and use the smallest test that is enough. Applied in an audit of the test suite. | 3.195.0 |
| Ham Vocke, "The Practical Test Pyramid" | [article](https://martinfowler.com/articles/practical-test-pyramid.html) · [avoid test duplication](https://martinfowler.com/articles/practical-test-pyramid.html#AvoidTestDuplication) | Do not repeat the same assertion at several layers, and order test stages by how fast they give feedback. | 3.195.0 |
| Bazel common test attributes | [common definitions](https://bazel.build/reference/be/common-definitions) · [test attributes](https://bazel.build/reference/be/common-definitions#common-attributes-tests) | Explicit size and timeout metadata for tests, and no automatic retries of flaky tests. | 3.195.0 |
| Anthropic, "Demystifying evals for AI agents" | [article](https://www.anthropic.com/research/demystifying-evals-for-ai-agents) | Grade both the final state and the trajectory, calibrate model graders, and keep capability evals separate from regression evals. | 3.197.0 |
| OpenAI agent evals guide | [agent evals](https://developers.openai.com/api/docs/guides/agent-evals) | Tie each trace to the requirement, the criterion and the evidence. | 3.197.0 |
| Anthropic, context engineering for Claude 5 models | [article](https://claude.dev/blog/the-new-rules-of-context-engineering-for-claude-5-generation-models/) | An experiment idea: shorter repeated directives and loading tools only when needed. | 3.197.0 |
| Microsoft Job Objects | [job objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects) | Owning and limiting a whole process tree on Windows (`core/scripts/lib/isolation-windows.ps1`). | 3.197.0 |
| Claudinio coding-model evaluation, OpenCode Go terms, a post on X | [evaluation](https://claudin.io/blog/how-we-evaluate-coding-models) · [OpenCode Go](https://opencode.ai/v2/docs/console/go/) · [post](https://x.com/thdxr/status/2117812824470679583) | Checked and rejected as evidence for a cost claim. As a result, observing the prompt cache stays separate from compaction. | 3.205.0 |
| Microsoft AppContainer isolation and CreateProcessInSandbox | [AppContainer isolation](https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation) · [CreateProcessInSandbox](https://learn.microsoft.com/en-us/windows/win32/secauthz/createprocessinsandbox) | Candidates for stronger isolation on Windows. Research only. | 3.216.1 |
| Gradle dependency caching, Android library desugaring | [dependency caching](https://docs.gradle.org/current/userguide/dependency_caching.html) · [library desugaring](https://developer.android.com/studio/write/java8-support#library-desugaring) | Build-environment facts checked during a rebuild experiment. | 3.216.1 |

## 📘 Provider and model documentation

| Source | Link | What Reckon took from it | Since |
|---|---|---|---|
| DeepSeek API keys console | [API keys](https://platform.deepseek.com/api_keys) · [platform](https://platform.deepseek.com) | Where the setup instructions send you for a key, and the top-up hint shown on HTTP 402. | 0.33.0 |
| DeepSeek context caching guide | [kv_cache](https://api-docs.deepseek.com/guides/kv_cache/) | The prefix-cache rules behind cache-safe compaction and cache observation. | 0.38.0 |
| DeepSeek vision guide | [vision](https://api-docs.deepseek.com/guides/vision/) | Image input. | 3.73.0 |
| deepseek-recipe (DeepSeek reference request recipe) | [github.com/deepseek-ai/deepseek-recipe](https://github.com/deepseek-ai/deepseek-recipe) | Passing reasoning back to the model, behind a flag that stays off by default, the `latest_reminder` role, and effort labels that say what they actually do. | 3.181.0 |
| DeepSeek pricing | [pricing](https://api-docs.deepseek.com/quick_start/pricing/) · [V4-Pro pricing](https://api-docs.deepseek.com/quick_start/pricing/?model_version=DeepSeek-V4-Pro-0813) | Cost caps for test runs on real tasks, and the cost scenarios in a study of context-size thresholds. | 3.208.0 |
| DeepSeek create-chat-completion reference | [create-chat-completion](https://api-docs.deepseek.com/api/create-chat-completion/) | Where the stream terminator and the final usage appear in server-sent events. Used to fix how a stream ends. | 3.215.0 |
| DeepSeek-V4-Pro tokenizer (Hugging Face) | [tokenizer.json](https://huggingface.co/deepseek-ai/DeepSeek-V4-Pro/blob/b5968e9190ef611bbf34a7229255be88a0e937c1/tokenizer.json) | Token estimates in the study of context-size thresholds. | 3.215.3 |

## 🧰 Tools and services

| Source | Link | What Reckon took from it | Since |
|---|---|---|---|
| codegraph | [npmjs.com/package/codegraph](https://www.npmjs.com/package/codegraph) | The optional code-graph integration (see [Models and editing](05-models-and-editing.md)). | 0.33.0 |
| AgentStore marketplace | [agentstore.tools](https://agentstore.tools/) · [submit](https://agentstore.tools/submit) · [API](https://api.agentstore.tools/api) | A guide for listing the plugin in that marketplace. | 0.80.0 |
| Tavily search API | [tavily.com](https://tavily.com) · [api.tavily.com/search](https://api.tavily.com/search) | The native `web_search` tool (`core/scripts/lib/tavily.mjs`). | 1.69.0 |
| Security-scanner rule sources: Bandit (B301, B307, B506, B102), eslint-plugin-security, zizmor, protectai/llm-guard, promptfoo's "lethal trifecta", gitleaks-style secret patterns | — | Rule families for `core/scripts/lib/risk-scan.mjs` and `core/scripts/lib/secret-scan.mjs`: secret leaks (1.85.0), unsafe deserialization and eval (1.95.0), disabled CI or silenced gates (1.96.0), prompt-injection markers (1.97.0). | 1.85.0 |
| Keenable search | [keenable.ai](https://keenable.ai) · [v1/search](https://api.keenable.ai/v1/search) · [v1/search/public](https://api.keenable.ai/v1/search/public) | A second `web_search` provider (`core/scripts/lib/keenable.mjs`). | 3.70.0 |
| OpenAlex | [api.openalex.org](https://api.openalex.org) · [works](https://api.openalex.org/works) | The native `paper_search` tool for research mode (`core/scripts/lib/openalex.mjs`). | 3.172.0 |
| Test-runner output documentation: pytest, Jest, Vitest, Mocha, RSpec, cargo test, go test | [pytest](https://docs.pytest.org/en/stable/how-to/output.html) · [Jest](https://jestjs.io/docs/cli) · [Vitest](https://vitest.dev/guide/reporters) · [Mocha](https://mochajs.org/#spec) · [RSpec](https://rspec.info/features/3-13/rspec-core/command-line/format-option/) · [cargo test](https://doc.rust-lang.org/cargo/commands/cargo-test.html) · [go test](https://pkg.go.dev/cmd/go#hdr-Test_packages) | The reference for each runner's summary format when reading the tail of test output. | 3.173.0 |

## 📦 Bundled third-party material

This is the only third-party material included in the repository. [NOTICE.md](../../NOTICE.md) is the authoritative
list. The engine has no npm runtime dependencies.

| Material | Source | Licence | Where |
|---|---|---|---|
| Structure ported from the OpenAI Codex plugin for Claude Code | — | Apache-2.0, Copyright 2026 OpenAI. Those portions stay under Apache-2.0 and modified files carry change notices. | [LICENSE-APACHE-2.0](../../LICENSE-APACHE-2.0) |
| `bug-fix-protocol` skill (CodeAlive-AI) | [github.com/CodeAlive-AI/ai-driven-development](https://github.com/CodeAlive-AI/ai-driven-development) | MIT, Copyright (c) 2026 CodeAlive-AI | [core/skills/bug-fix-protocol/LICENSE](../../core/skills/bug-fix-protocol/LICENSE) |

The features taken from chutes-cursor-agent, hyperresearch and logika were reimplemented from their ideas. No code
from those MIT-licensed projects is included, as NOTICE.md states. The same holds for every other project on this
page that is marked "design input" or "ideas only".
