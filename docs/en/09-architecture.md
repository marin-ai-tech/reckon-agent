# 🧩 Architecture

<img src="../assets/pets/pet-robot-working.png" alt="A pixel robot at work" width="64" height="64" align="right">

Curious how it all fits together? 🧩 This page walks you through the repository layout, how the three hosts reach
the one engine, and where Reckon stores state.

## 📑 On this page

- [One engine, three hosts](#-one-engine-three-hosts)
- [Repository layout](#-repository-layout)
- [The engine](#-the-engine)
- [The shared port kit](#-the-shared-port-kit)
- [The Claude Code port](#-the-claude-code-port)
- [The Codex and OpenCode ports](#-the-codex-and-opencode-ports)
- [Where state lives](#-where-state-lives)
- [Building and testing](#-building-and-testing)
- [See also](#-see-also)

## 🔌 One engine, three hosts

```
Claude Code ── /reckon:* commands, subagent, hooks ──────────────────────┐
Codex CLI  ─── MCP (stdio) ──► ports/codex/reckon/mcp-server.mjs ────────┤
OpenCode  ──── MCP (stdio) ──► ports/opencode/reckon/mcp-server.mjs ─────┤
                                                                          ▼
                                       node core/scripts/reckon-companion.mjs <command>
                                                                          │
                                             DeepSeek API (or another OpenAI-compatible endpoint)
```

Every host ends up calling the same command-line engine. The Claude Code commands call it directly. Codex and
OpenCode start an MCP server, which runs the engine once per tool call. The engine has no npm dependencies and
needs Node.js 18.18 or newer.

## 📁 Repository layout

| Path | What it is |
|---|---|
| `core/` | The engine, shared by every host. |
| `core/scripts/reckon-companion.mjs` | The engine's command-line entry point. |
| `core/scripts/lib/` | The agent loop, tools, gates, scanners, memory, state and the API client. |
| `core/prompts/` | The prompts, including `prompts/directives/`: the directive text the model receives, as editable files. |
| `core/schemas/` | JSON schemas, for example the typed event stream. |
| `core/skills/` | The bundled Agent Skills. |
| `core/port-kit/` | The canonical MCP server and engine locator that the MCP ports ship copies of. |
| `core/tests/` | The test suite. |
| `.claude-plugin/` | `plugin.json` and `marketplace.json` for the Claude Code plugin. |
| `ports/claude/` | The Claude Code surface: `commands/`, `agents/`, `skills/`, `hooks/`. |
| `ports/codex/` | The Codex CLI port: installer, MCP server copy, `AGENTS.md` section, archive builder. |
| `ports/opencode/` | The OpenCode port: installer, MCP server copy, commands, subagent, `AGENTS.md` section, archive builder. |
| `core/scripts/lib/serve*.mjs` | The service: the A2A server, the dashboard and its local API, autostart, the self-check and the help assistant. |
| `installer/` | The one-click service installer and uninstaller for Windows and macOS, and the package builder. |
| `tray/` | The tray pet for Windows and Linux. |
| `brand/` | The logo, its icon sizes and the generator. |

Here's the same layout as a picture:

```mermaid
flowchart TB
    subgraph CORE["core/: the engine"]
        CLI["scripts/reckon-companion.mjs"]
        LIB["scripts/lib/"]
        PR["prompts/, schemas/, skills/"]
        KIT["port-kit/: canonical MCP server"]
        CLI --> LIB
        LIB --> PR
    end
    subgraph PORTS["ports/"]
        PC["claude/: commands, agents, skills, hooks"]
        PX["codex/: installer, reckon/ MCP copy"]
        PO["opencode/: installer, reckon/ MCP copy"]
    end
    PLUG[".claude-plugin/"] --> PC
    PC --> CLI
    KIT -->|"sync.mjs copies"| PX
    KIT -->|"sync.mjs copies"| PO
    PX -->|"runs the engine"| CLI
    PO -->|"runs the engine"| CLI
    LIB --> WS[".reckon/ in your workspace"]
    LIB --> SD["State directory: jobs, threads"]
    LIB --> API["DeepSeek API"]
```

Ports for other hosts are maintained separately and are not part of this repository.

## 🚂 The engine

`reckon-companion.mjs` parses a subcommand (`task`, `review`, `status`, …) and runs it. A `task` goes through these
stages:

1. **Classify and configure.** The brief is classified by meaning; tiers and auto-configuration fill unset flags.
2. **Prepare.** The gate chain is resolved, memory hints, project rules and skill names are assembled into a stable,
   cacheable prompt prefix, and protected paths are fixed.
3. **Agent loop.** The model calls tools. Every write goes through the same guarded dispatcher: workspace
   containment, protected paths, the command filters and, if enabled, isolation.
4. **Gate and fix loop.** The gate runs against the files on disk; a red result resumes the same thread.
5. **Verdict.** Edits are reconciled with the disk, scanners and probes run, finish checks are applied, and the
   footer is written with the verdict and the next steps.

Background jobs run the same path in a detached worker. Each job writes a text log and, by default, a typed event
stream (`<job>.events.ndjson`, schema in `core/schemas/`).

## 🧰 The shared port kit

`core/port-kit/` holds the canonical files that the MCP ports need: the MCP server (`mcp-server.mjs` and its session,
transport and child-process modules) and the engine locator (`resolve-engine.mjs`). A port cannot import from
`core/` at run time when it is shipped as a standalone archive, so each port carries **generated copies** in its
`reckon/` folder.

Do not edit the copies. Edit the file in `core/port-kit/` and regenerate:

```bash
node core/port-kit/sync.mjs           # rewrite every copy in the ports present
node core/port-kit/sync.mjs --check   # exit 1 if a copy drifted (the test suite runs this)
```

The shared MCP server exposes twelve tools to both MCP hosts: `reckon_rescue`, `reckon_review`,
`reckon_adversarial_review`, `reckon_status`, `reckon_result`, `reckon_cancel`, `reckon_steer`, `reckon_memory`,
`reckon_refine`, `reckon_advise`, `reckon_skills` and `reckon_setup`. The engine locator looks for `core/` from
the server's own location; `RECKON_COMPANION_ROOT` overrides it.

## 🤖 The Claude Code port

`.claude-plugin/plugin.json` points Claude Code at `ports/claude/`:

- `commands/` — the `/reckon:*` slash commands. Most call the engine directly.
- `agents/reckon-rescue.md` — a thin subagent that forwards a task to `reckon-companion.mjs task` in one call and
  returns the output unchanged.
- `skills/` — `reckon-runtime` and `reckon-prompting`, which explain the runtime and DeepSeek prompting to Claude.
- `hooks/hooks.json` — session start and end bookkeeping, the optional stop-time review gate, and the inert Bash
  guard.

## 🔌 The Codex and OpenCode ports

Each has an `install.mjs` that registers the MCP server and adds a marked Reckon section to the project's
`AGENTS.md` (between `<!-- reckon:start -->` and `<!-- reckon:end -->`; re-running replaces it, and a backup is
taken first). Each also has `scripts/build-archive.mjs`, which builds a self-contained zip with the engine bundled.
See [Codex CLI](10-codex.md) and [OpenCode](11-opencode.md).

## 💾 Where state lives

| What | Where |
|---|---|
| Per-repository state directory | `$CLAUDE_PLUGIN_DATA/state/<repo-slug>-<hash>/` under Claude Code; otherwise `<OS temp>/reckon-companion/<repo-slug>-<hash>/` (also for Codex and OpenCode). `state.json` holds the job registry and settings such as the stop-time review gate; `threads/` holds conversation threads. |
| Job logs and events | `jobs/` in the state directory: `<job>.log` and `<job>.events.ndjson`. |
| Gate timing ledger | `gate-ledger.json` in the state directory. |
| Trust receipts | `$CLAUDE_PLUGIN_DATA/trust.json`, otherwise `<OS temp>/reckon-companion/trust.json`. Outside the workspace on purpose. |
| Project memory and run reports | `.reckon/` in the workspace: `memory.json`, `metrics.json`, `partial-report.json`, `plan.md`, `compaction/`, `skills/`, `rules/`, `hooks/`. Add `.reckon/` to `.gitignore`. |
| Worktrees | `reckon-worktrees/` in the OS temp directory, on branches `reckon/<job-id>`. |

Stored threads never contain the model's reasoning text.

## 🔨 Building and testing

From the repository root:

```bash
npm test                   # the full test suite
npm run build:ports        # build the port archives
npm run check-version      # check that every version stamp agrees
```

## 🔗 See also

- [Codex CLI](10-codex.md) and [OpenCode](11-opencode.md) — the MCP ports in detail.
- [References](13-references.md) — the papers, specifications and projects behind the design.
- [CONTRIBUTING.md](../../CONTRIBUTING.md) — how to contribute.
