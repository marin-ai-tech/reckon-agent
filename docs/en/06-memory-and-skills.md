# 📚 Memory and skills

<img src="../assets/pets/pet-owl-thinking.png" alt="A pixel owl, remembering" width="64" height="64" align="right">

Good news: Reckon doesn't start from scratch every time. 🧠 It carries knowledge between runs in four separate ways:
project memory, learned skills, Agent Skills and project rules. This page explains each one and how to inspect and
correct it.

## 📑 On this page

- [Four mechanisms](#-four-mechanisms)
- [Project memory](#-project-memory)
- [Learned skills](#-learned-skills)
- [Agent Skills](#-agent-skills)
- [Bundled skills](#-bundled-skills)
- [Project rules](#-project-rules)
- [See also](#-see-also)

## 🧩 Four mechanisms

| Mechanism | Who writes it | Where | Used when |
|---|---|---|---|
| Project memory | The engine, after write runs | `.reckon/memory.json` | Always on; relevant entries are offered as hints. |
| Learned skills | The engine, from runs that passed their gate | `.reckon/skills/<name>.md` | Only after you promote one, and only when its trigger matches. |
| Agent Skills | People (or bundled with the engine) | `.reckon/skills/<name>/SKILL.md` | Names are always visible; the body loads when a task matches. |
| Project rules | Your repository | `AGENTS.md`, `CLAUDE.md` and similar | Always, as labelled project rules. |

They are labelled differently where the model reads them and are never merged.

## 🧠 Project memory

After a write run that applied edits, Reckon records where they landed: file, line range, a current snippet and the
task. The next task gets the entries most relevant to it, so the agent can edit known targets without searching
again. Each run is also kept as an episode (the task and the shape of its edits); a similar later task gets the
closest one as a plan template. Lessons about pitfalls are kept too.

Memory is a hint, never evidence:

- A recorded anchor that is still present on disk can be edited directly; a stale one only makes the agent re-read.
- Hints that never lead to an edit are evicted, and after several warm starts in a row that transferred nothing,
  location hints are suspended until they help again.
- Hints whose file vanished are pruned.
- In a repository with no store yet, the first run seeds hot files from `git log`; seeds that never help age out.
- Memory grants no authority and never counts as proof that a task is done.

Inspect and correct it:

```text
/reckon:memory list                # what the store holds and which hints actually paid off
/reckon:memory why src/parser.ts   # every record about a file, with its evidence
/reckon:memory forget src/parser.ts
/reckon:memory search "token refresh"
/reckon:memory prune               # drop hints whose anchors are gone
```

Use `forget` for a hint that is live but wrong: the file still exists, but the code moved inside it. The store
cannot detect that case by itself.

When the history is compacted during a run, the dropped turns are saved to `.reckon/compaction/` so the agent can
still read the exact text (`RECKON_COMPACTION_RECOVER`, default on).

Set `RECKON_MEMORY=0` to turn memory off. Add `.reckon/` to your `.gitignore`.

## 🎓 Learned skills

With `RECKON_LEARN_SKILLS=1`, Reckon distils a reusable procedure from each run that **passed its objective gate**.
No proof, no skill.

- Each new skill is a **candidate** in `.reckon/skills/<name>.md`. You can read it, edit it and commit it.
- A candidate is never used. Only a **promoted** skill is injected, and only when its trigger matches the task.
- Promotion is recorded twice: a digest line in the file, and a receipt outside the workspace that says a person on
  this machine approved this text. A later edit to the file is held back and named until it is promoted again.
- A skill file that arrives with a checkout marked `status: active` is a claim, not an approval. It is held back
  until someone runs `skills promote` on this machine.
- `RECKON_LEARN_SKILLS_ENRICH=1` asks a separate model call to write the procedure from the run's real diff.
- `RECKON_SKILL_TTL_DAYS` (default 30; `0` disables) removes stale unused candidates and demotes long-unused active
  skills. A promoted skill is never deleted.

```bash
node core/scripts/reckon-companion.mjs skills list            # ● active / ○ candidate
node core/scripts/reckon-companion.mjs skills promote <name>
node core/scripts/reckon-companion.mjs skills demote <name>
node core/scripts/reckon-companion.mjs skills rm <name>
node core/scripts/reckon-companion.mjs skills prune
```

In Codex the same actions are the `reckon_skills` tool.

## 📚 Agent Skills

The engine implements the open [Agent Skills](https://agentskills.io) format. A skill is a directory whose
`SKILL.md` has YAML frontmatter (`name`, `description`, and optionally `license`, `compatibility`, `metadata`,
`allowed-tools`), plus optional `workflows/`, `references/`, `scripts/` and `assets/`.

Loading is progressive:

1. Every skill's name and description is in the cached prompt prefix (about 100 tokens each).
2. The agent loads a full `SKILL.md` with the `skill_read` tool only when a task matches.
3. A bundled workflow or reference loads only when the skill body points to it.

| Source | Path | Notes |
|---|---|---|
| Your project | `.reckon/skills/<name>/SKILL.md` | Overrides a bundled skill with the same name. |
| Bundled | `core/skills/` | Ships with the engine in every port. |

A skill that fails validation is reported (`Skill "x" ignored — …`), not silently skipped.

Do not confuse these with the two skills the Claude Code plugin gives Claude itself (`reckon-runtime` and
`reckon-prompting`). Those explain the plugin to Claude; the engine does not load them.

## 🎁 Bundled skills

- **`proving-a-change`** — what counts as evidence, which finish checks refuse a premature finish and why, with
  workflows for fixing a defect, adding behaviour and refactoring safely.
- **`porting-a-library`** — migrating a library to another language with the source tree as the oracle.
- **`bug-fix-protocol`** — an eight-step protocol that treats every bug as two failures: the defect and the testing
  that let it through. Vendored under the MIT license from
  [CodeAlive-AI/ai-driven-development](https://github.com/CodeAlive-AI/ai-driven-development); its license ships in
  the skill directory.

## 📏 Project rules

The repository's own instructions join the prompt as labelled PROJECT RULES (`RECKON_PROJECT_RULES`, default on):

- the root file: `AGENTS.md`, `CLAUDE.md`, `GEMINI.md` or `.github/copilot-instructions.md`, the first one found;
- nested `AGENTS.md` files, when the agent touches their directory;
- host rule formats as they are: `.cursor/rules/*.mdc`, `.claude/rules/*.md`, `.agents/rules/*.md` and
  `.github/instructions/*.instructions.md`, each with its own scoping;
- your own conventions in `.reckon/rules/*.md`. When the folder is missing, a write run creates a starter
  `anti-patterns.md` that you can edit.

Every rules file is screened for prompt-injection markers and skipped, with a log line, when it trips. The log names
each source that shaped the run.

## 🔗 See also

- [Safety and isolation](08-safety-and-isolation.md#-project-trust) — receipts for skills, hooks and MCP servers
  that arrive with a checkout.
- [Commands](03-commands.md#-reckonmemory) — `/reckon:memory`.
- [Handbook](15-handbook.md#-skills-rules-hooks-and-agentsmd) — skills, rules, hooks and `AGENTS.md` on one page: what is
  read, what is not, and how to turn each on.
