# ✨ Reckon: a coding-agent engine with an honest finish line

<img src="docs/assets/pets/pet-cat-idle.png" alt="A pixel cat says hello" width="64" height="64" align="right">

Hi there! 👋 Reckon is a coding-agent engine that a stronger agent can hand work to. It reads and edits files, runs
commands and reviews changes on DeepSeek V4 by default, or on any OpenAI-compatible endpoint.

Here's the big idea: a run is **DONE only when its check passes on disk**. The check is a command you name, run
against the files as they are after the run, plus the real diff. The model's own "I'm done" does not count. 🙂

Reckon works inside Claude Code, Codex CLI and OpenCode.

## 🧭 On this page

- [Why Reckon](#-why-reckon)
- [Features](#-features)
- [Quick start](#-quick-start)
- [First test](#-first-test)
- [Build from source](#-build-from-source)
- [Supported hosts](#-supported-hosts)
- [Documentation](#-documentation)
- [Verification](#-verification)
- [License](#-license)

### 🔁 How a run works

Your agent hands Reckon a task and a check, for example `rescue "task" --until "npm test"`. Reckon edits, runs the
check, and fixes and re-runs until it's green or the loop budget runs out:

```mermaid
flowchart TD
    T["Your agent: task + exit gate"] --> E["Reckon edits the files"]
    E --> G["Exit gate runs on disk"]
    G --> Q{"Green?"}
    Q -->|"no"| L{"Loop budget left?"}
    L -->|"yes"| F["Fix with the gate output"]
    F --> G
    L -->|"no"| ND["❌ NOT DONE + reasons"]
    Q -->|"yes"| H["Finish holds and scanners"]
    H --> C{"All holds clear?"}
    C -->|"yes"| D["✅ DONE + diff"]
    C -->|"no"| ND
```

Good to know: the fix loop is bounded, so a run that can't reach green ends NOT DONE instead of spinning forever.

## 💡 Why Reckon

- 🚦 **Gated results.** A write run ends DONE only when its exit gate passes against the final files. Otherwise it
  ends NOT DONE or PARTIAL with the reasons and a non-zero exit. An empty run, or a run whose edits all missed,
  cannot pass as finished.
- 🤝 **A companion to a strong agent.** Your main agent keeps the judgement: it plans, chooses and reviews. Reckon
  does the token-heavy execution: multi-file edits, fix-and-recheck loops and deep reviews. Because the gate
  decides, your main agent can rely on the result.
- 🐝 **Made for a swarm.** The verdict is an exit code with JSON beside it, every loop is bounded, and a blocking
  question becomes an explicit request for input. Several agents can share one Reckon over A2A, MCP or the CLI, each
  with its own token. Tasks for one workspace queue, different workspaces run side by side, and `--worktree` keeps
  parallel runs in one repository apart. [Why Reckon is built this way](docs/en/01-overview.md#-why-reckon-is-built-this-way).
- 💸 **Cost control.** DeepSeek V4 with prefix-cache awareness, lean reads and a USD cost estimate on every run.
  `RECKON_MAX_USD` sets a hard ceiling per task chain.
- 🛡️ **Safety, with optional OS isolation.** Workspace containment, a destructive-command blocklist, protected test
  files and a filter for outbound actions such as `git push`. On Linux, `RECKON_ISOLATION=required` runs every
  project command under Landlock so it cannot read the provider key.
- 🧠 **Memory.** Each project keeps a small store of where past edits landed and what was learned. You can inspect it
  and correct it. Procedures learned from passing runs are used only after you promote them.
- 📦 **Zero npm dependencies.** The engine is plain Node.js (18.18 or newer). Nothing to install from npm.

## 🧰 Features

- 🚦 **Exit gates.** `--until "<command>"`, named chains with `--until-all`, presets with `--gate-preset`
  (`auto` reads the project). The agent loops until the check passes or a bounded loop budget runs out.
- 🧪 **Methodologies.** `--method tdd|ddd|bugfix|reproduce|measure|optimize|research|port|auto` changes how the agent
  works and what the finish checks require.
- 🎛️ **Auto-configuration.** One-word tiers (`--tier quick|deep|campaign|auto`), `--auto`, a short interview, and
  `--dry-run` to see the whole plan before any model call.
- 🔍 **Checks on the result.** Scanners flag a green reached the wrong way: a hardcoded answer table, a hollow test,
  a suppressed check, an edited oracle test. Optional probes: mutation testing, a lucky-pass probe, independent
  acceptance tests, a held-out check the model never sees.
- 🎯 **Orchestration.** Best-of-N in isolated worktrees, fresh-context sub-tasks, auto-revert of a regression, and
  judge panels that never override the gate.
- 📝 **Reviews.** A read-only review and an adversarial review with an optional critic panel. Every cited line is
  checked against the real tree.
- ⏳ **Background jobs.** Run long tasks in the background, watch them, steer them mid-run, read the result.
- 📚 **Agent Skills.** The open `SKILL.md` format, with progressive loading and three bundled skills.
- 🛰 **Reckon as a service.** `serve` takes work from other agents over A2A 1.0, with a dashboard and a pixel pet that answers the agent's questions, takes new tasks and dropped files and screenshots (also on the desktop), Telegram notices, a tray pet, start at
  logon and a one-click installer for Windows and macOS; the dashboard gives a ready prompt that connects Claude Code,
  Codex, Qwen Code, Cursor, OpenCode or any other agent to it. See [Reckon as a service](docs/en/17-a2a-and-serve.md).
- 📋 **Work from a GitHub board.** Give the service one issue, or a label rule you have watched and approved. It works in
  its own worktree, runs your checks and opens a pull request; a person merges. See
  [Work from a GitHub board](docs/en/18-github-board.md).
- 🧩 **Shared knowledge in an epic.** What one task learns is posted on the epic's issue and given to the next. You can add
  and correct notes, and only a person accepts a decision. See [Share knowledge across an epic](docs/en/19-github-epics.md).

Want the whole picture? The [full feature list](docs/en/12-features.md) covers every feature with how to use it,
the ports and its status. [References](docs/en/13-references.md) names the papers, specifications and projects the
design drew on.

## 🚀 Quick start

You'll be up and running in four steps.

1. 🔑 Get a DeepSeek API key at <https://platform.deepseek.com/api_keys> and put it in `RECKON_API_KEY`:

   ```bash
   export RECKON_API_KEY=<your-key>        # macOS / Linux; add it to ~/.bashrc or ~/.zshrc to keep it
   ```

   ```powershell
   setx RECKON_API_KEY "<your-key>"        # Windows; open a new terminal afterwards
   ```

2. 🔌 Install Reckon in your host.

   **Claude Code** (from inside Claude Code):

   ```text
   /plugin marketplace add marin-ai-tech/reckon-agent
   /plugin install reckon@reckon
   /reckon:setup
   ```

   **Codex CLI and OpenCode** (from a clone of this repository):

   ```bash
   git clone https://github.com/marin-ai-tech/reckon-agent.git
   cd reckon-agent
   node ports/codex/install.mjs --target <project>      # Codex CLI; check with: codex mcp list
   node ports/opencode/install.mjs --target <project>   # OpenCode; check with: opencode mcp list
   ```

3. ✅ Check the connection: `/reckon:setup` in Claude Code, `/reckon-setup` in OpenCode, or ask Codex to run the
   `reckon_setup` tool. Setup checks the key and pings the API without spending tokens.

4. 🎯 Delegate a task with a check:

   ```text
   /reckon:rescue --until "npm test" "add a retry with backoff to src/http/client.ts"
   ```

   In OpenCode use `/reckon-rescue`; in Codex ask the agent to call the `reckon_rescue` tool.

See [Install](docs/en/02-install.md) for every option, including the key setup on each operating system.

## 🧪 First test

<img src="docs/assets/pets/pet-dog-done.png" alt="A pixel dog with a green check: the test passed" width="64" height="64" align="right">

Let's watch the whole loop in action: the edit, the gate and the verdict. A two-file project with a failing test is
all you need. Create it in an empty folder:

```bash
mkdir reckon-hello && cd reckon-hello && git init -q
echo 'module.exports = (a, b) => a - b;' > add.js
echo 'require("node:assert").strictEqual(require("./add")(2, 3), 5); console.log("ok");' > test.js
git add . && git commit -qm "a failing test"
node test.js        # fails: AssertionError, -1 !== 5
```

Now hand Reckon the fix, with the test as the exit gate. From the host:

```text
/reckon:rescue --until "node test.js" "fix add() in add.js so that test.js passes"
```

Or from a clone of this repository, in any shell, inside `reckon-hello`:

```bash
node <path-to-reckon-agent>/core/scripts/reckon-companion.mjs task --write --until "node test.js" "fix add() in add.js so that test.js passes"
```

Here's what happens behind the scenes:

```mermaid
sequenceDiagram
    actor You
    participant Host as Host agent
    participant Reckon as Reckon engine
    participant Model as DeepSeek model
    You->>Host: /reckon:rescue --until node test.js
    Host->>Reckon: task --write --until node test.js
    Reckon->>Model: brief and tools
    Model->>Reckon: read add.js, then edit it
    Reckon->>Reckon: apply the edit on disk
    Reckon->>Reckon: run the gate: node test.js
    Note over Reckon: green, so the finish checks run
    Reckon->>Host: Verdict DONE, the diff, exit code 0
    Host->>You: the result
```

🎉 The run ends `DONE` with the gate passed and one edit in `add.js`; the exit code is 0. `git diff` shows the change
and `node test.js` prints `ok`. If the gate stays red, the run ends `NOT DONE`, names the reason and exits non-zero.

## 🔨 Build from source

<img src="docs/assets/pets/pet-blob-working.png" alt="A pixel blob at work" width="64" height="64" align="right">

Good news: Reckon is plain Node.js with no npm dependencies, so a clone is ready to run. There is no install or
compile step. You need Node.js 18.18 or newer and git.

```bash
git clone https://github.com/marin-ai-tech/reckon-agent.git
cd reckon-agent
npm run check-version     # every version stamp agrees
npm run build:ports       # builds the host packages
```

`build:ports` writes self-contained archives with the engine inside:

| Archive | Use |
|---|---|
| `ports/codex/dist/reckon-codex-v<version>.zip` | Codex CLI: the MCP server and its installer |
| `ports/codex/dist/reckon-codex-plugin-v<version>.zip` | Codex plugin package |
| `ports/opencode/dist/reckon-opencode-v<version>.zip` | OpenCode: the MCP server, commands and subagent |

Claude Code needs no build: the repository root is the plugin. To install your local clone, give its path to
`/plugin marketplace add` instead of `marin-ai-tech/reckon-agent`.

Checks that need no API key:

```bash
node core/scripts/reckon-companion.mjs capabilities --json --skip-api-check   # engine, Node, git, models
node ports/codex/scripts/smoke-mcp.mjs                                         # MCP handshake and a status call
npm test                                                                       # the full test suite
```

Good to know: `npm test` is the suite each release is verified with, on Linux. It runs a few thousand tests and
takes several minutes. See [Contributing](CONTRIBUTING.md) before sending a change. 🙌

## 🔌 Supported hosts

| Host | How Reckon connects | Commands | Guide |
|---|---|---|---|
| Claude Code | Plugin: slash commands, a subagent, skills and hooks | `/reckon:rescue`, `/reckon:review`, … | [Commands](docs/en/03-commands.md) |
| Codex CLI | MCP server registered with `codex mcp add`, plus an `AGENTS.md` section | `reckon_*` MCP tools | [Codex CLI](docs/en/10-codex.md) |
| OpenCode | MCP server in `opencode.json`, `/reckon-*` commands, a subagent | `/reckon-rescue`, … | [OpenCode](docs/en/11-opencode.md) |

All three hosts drive the same engine in `core/`:

```mermaid
flowchart LR
    subgraph CC["Claude Code plugin"]
        SC["/reckon:* slash commands"]
        SA["reckon-rescue subagent"]
    end
    CX["Codex CLI"] -->|"MCP over stdio"| MCP["Shared MCP server"]
    OC["OpenCode"] -->|"MCP over stdio"| MCP
    SC --> ENG["Engine CLI: reckon-companion.mjs"]
    SA --> ENG
    MCP -->|"one engine run per tool call"| ENG
    ENG -->|"HTTPS"| API["DeepSeek API"]
```

Tip: the engine can also talk to another OpenAI-compatible endpoint instead of DeepSeek. Other ports are maintained
separately and are not part of this repository.

Any other agent can reach Reckon too: through `serve` over A2A 1.0, or through the engine's `mcp` command for MCP clients
such as Cursor, Qwen Code and Gemini CLI. See [Reckon as a service](docs/en/17-a2a-and-serve.md).

## 📚 Documentation

The [documentation index](docs/en/README.md) lists every page.

**🌱 Start here:**

- [Overview](docs/en/01-overview.md) — what Reckon does, why it is built this way, using it in a swarm and how a run ends.
- [Install](docs/en/02-install.md) — the key, the three hosts and checking the setup.
- [Commands](docs/en/03-commands.md) — every command and its equivalent in each host.
- [Features](docs/en/12-features.md) — every feature, how to use it, the ports and its status.

**📘 User guide, Handbook and Cookbook:**

- [User guide](docs/en/14-user-guide.md) — a day with Reckon, step by step.
- [Handbook](docs/en/15-handbook.md) — core ideas, good habits, cost, safety, troubleshooting and FAQ.
- [Cookbook](docs/en/16-cookbook.md) — copy-paste recipes for everyday jobs.
- [Reckon as a service](docs/en/17-a2a-and-serve.md) — A2A for other agents, a dashboard, a tray pet and autostart.
- [Work from a GitHub board](docs/en/18-github-board.md) — from an issue to a pull request, by command or by a rule.
- [Share knowledge across an epic](docs/en/19-github-epics.md) — how tasks pass on what they learn, step by step.

**🗺️ Guides:**

- [Gates and methods](docs/en/04-gates-and-methods.md) — exit gates, methodologies, tiers and orchestration.
- [Models and editing](docs/en/05-models-and-editing.md) — models, thinking, the edit tools and cost.
- [Memory and skills](docs/en/06-memory-and-skills.md) — project memory, learned skills and Agent Skills.
- [Configuration](docs/en/07-configuration.md) — the `RECKON_*` environment variables.
- [Safety and isolation](docs/en/08-safety-and-isolation.md) — the guards, project trust and their limits.

**📖 Reference:**

- [Architecture](docs/en/09-architecture.md) — the repository layout and where state lives.
- [Codex CLI](docs/en/10-codex.md) and [OpenCode](docs/en/11-opencode.md) — host-specific setup.
- [References](docs/en/13-references.md) — the papers, specifications and projects the design drew on.
- [Changelog](CHANGELOG.md).

## ✅ Verification

Verified at v3.234.0 in one complete run of the suite on Linux.

- **Test suite:** 3334 pass, 0 fail and 5 explicit skips out of 3339.
- **Finish holds:** a run cannot end DONE while one of its holds is open. All 31 are exercised through a real run,
  not only through the predicate that decides them.
- Windows behaviour and real host sessions (Claude Code, Codex CLI, OpenCode) are checked by hand, not by this run.

## 📜 License

Reckon is dual-licensed. Use it under **either**:

- the **GNU Affero General Public License v3.0 or later** (AGPL-3.0-or-later), see [LICENSE](LICENSE). If you
  modify Reckon and distribute it, embed it, or offer it over a network, the AGPL requires you to publish the
  corresponding source; or
- a **commercial license**, for closed-source distribution, embedding or hosting without that obligation. See
  [COMMERCIAL-LICENSE.md](COMMERCIAL-LICENSE.md).

Copyright (c) 2026 marin-ai technologies. Parts of the plugin structure are a port of the OpenAI Codex plugin and
remain under the Apache License 2.0; [NOTICE.md](NOTICE.md) keeps that attribution. The bundled
`bug-fix-protocol` skill is MIT-licensed and ships with its own license file.

Contributions are welcome! 💙 They are accepted under the [Contributor License Agreement](CLA.md); see
[CONTRIBUTING.md](CONTRIBUTING.md). Report security issues privately as described in [SECURITY.md](SECURITY.md).
The privacy notice is in [PRIVACY.md](PRIVACY.md).

Repository: <https://github.com/marin-ai-tech/reckon-agent>
