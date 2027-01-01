# 🚀 Install

<img src="../assets/pets/pet-fox-needs-setup.png" alt="A pixel fox with a wrench" width="64" height="64" align="right">

Let's get you set up! 🙌 This page covers the requirements, the API key on each operating system, and installing
Reckon in Claude Code, Codex CLI and OpenCode. It only takes a few minutes.

> [!TIP]
> Only want Reckon as a background service for other agents, with a dashboard and a tray? The one-click installer
> for Windows and macOS needs no Node.js and no administrator rights: see
> [Install it in one click](17-a2a-and-serve.md#-install-it-in-one-click).

## 📑 On this page

- [Requirements](#-requirements)
- [Set the API key](#-set-the-api-key)
- [Claude Code](#-claude-code)
- [Codex CLI](#-codex-cli)
- [OpenCode](#-opencode)
- [Check the setup](#-check-the-setup)
- [Use another provider](#-use-another-provider)
- [After installing](#-after-installing)

### 👣 The install path at a glance

```mermaid
flowchart TD
    P["Pick your host"] --> K["Set RECKON_API_KEY"]
    K --> H{"Which host?"}
    H -->|"Claude Code"| CC["/plugin install reckon@reckon"]
    H -->|"Codex CLI"| CX["node ports/codex/install.mjs"]
    H -->|"OpenCode"| OC["node ports/opencode/install.mjs"]
    CC --> S1["/reckon:setup"]
    CX --> S2["reckon_setup tool"]
    OC --> S3["/reckon-setup"]
    S1 --> F["🧪 First test"]
    S2 --> F
    S3 --> F
```

## 🧰 Requirements

- ✅ **Node.js 18.18 or newer.** Reckon has no npm dependencies.
- ✅ **git.** Reviews read the git state; best-of-N and worktree runs use git worktrees.
- ✅ **A DeepSeek API key.** Get one at <https://platform.deepseek.com/api_keys>.
- ✅ One of the hosts: Claude Code, Codex CLI or OpenCode.

## 🔑 Set the API key

Reckon reads the key from `RECKON_API_KEY` in the environment of the process that starts it. Set it in the shell
you launch your host from.

**Windows**

```powershell
# Persistent for your user; open a new terminal afterwards
setx RECKON_API_KEY "<your-key>"

# Or for the current PowerShell session only
$env:RECKON_API_KEY = "<your-key>"
```

**macOS and Linux**

```bash
# Current shell
export RECKON_API_KEY=<your-key>

# Keep it: add the same line to ~/.zshrc (macOS default) or ~/.bashrc
echo 'export RECKON_API_KEY=<your-key>' >> ~/.zshrc
```

If Reckon says that `RECKON_API_KEY` does not hold an API key, the value has spaces or letters that no key has. Copy the
key again; nothing was sent to the model.

> [!NOTE]
> If you plan to use OS isolation (`RECKON_ISOLATION`), do not store the key in a persistent system scope such as
> the Windows user or machine environment (which `setx` writes) or `/etc/environment`. Every process can read it
> there, so isolation refuses to start commands while it is present. Set the key in the launching shell instead.
> See [Safety and isolation](08-safety-and-isolation.md).

Never commit the key. Reckon strips it, and other secret-shaped variables, from every command it runs. 🔒

## 🤖 Claude Code

Add the marketplace and install the plugin from inside Claude Code:

```text
/plugin marketplace add marin-ai-tech/reckon-agent
/plugin install reckon@reckon
```

Restart Claude Code or run `/reload-plugins`, then check the key:

```text
/reckon:setup
```

The marketplace id is `reckon` and the plugin id is `reckon`. You can also add the marketplace from a local clone
by giving its path instead of `marin-ai-tech/reckon-agent`.

The plugin adds the `/reckon:*` commands, the `reckon-rescue` subagent, two skills for Claude
(`reckon-runtime`, `reckon-prompting`) and hooks. The hooks are an optional stop-time review gate (off until you
enable it) and a guard for Claude Code's own Bash calls (inert until `RECKON_GUARD_BASH=1`).

## 🔌 Codex CLI

Codex talks to Reckon through an MCP server. From a clone of this repository:

```bash
git clone https://github.com/marin-ai-tech/reckon-agent.git
cd reckon-agent
node ports/codex/install.mjs --target /path/to/your/project
codex mcp list                      # shows reckon, enabled
```

The installer registers the server with `codex mcp add reckon` and adds a marked Reckon section to the project's
`AGENTS.md`. Details, flags and a self-contained archive: [Codex CLI](10-codex.md).

## 🔌 OpenCode

From a clone of this repository:

```bash
node ports/opencode/install.mjs --target /path/to/your/project
opencode mcp list                   # shows reckon
```

The installer adds `mcp.servers.reckon` to `opencode.json`, copies the `/reckon-*` commands and the
`reckon-rescue` subagent into `.opencode/`, and adds a marked section to `AGENTS.md`. Details:
[OpenCode](11-opencode.md).

## ✅ Check the setup

| Host | Command |
|---|---|
| Claude Code | `/reckon:setup` |
| Codex CLI | ask Codex to run the `reckon_setup` tool |
| OpenCode | `/reckon-setup` |
| Any shell, from a clone | `node core/scripts/reckon-companion.mjs setup` |

Setup checks the key, pings the API and reports readiness. For a machine-readable report of the engine, its
version, the workspace, Node, the key, the API, the balance, git and the supported models, methods and gate presets:

```bash
node core/scripts/reckon-companion.mjs capabilities --json
node core/scripts/reckon-companion.mjs capabilities --json --skip-api-check   # offline; never reports ready
```

Good to know: both probes use only free GET requests (`/models` and the balance), never a completion. 💸

## 🌐 Use another provider

`RECKON_BASE_URL` points the engine at any OpenAI-compatible endpoint. Pass the model id with `--model`. The cost
estimate prices DeepSeek's models by default; set `RECKON_PRICE_INPUT_HIT`, `RECKON_PRICE_INPUT_MISS` and
`RECKON_PRICE_OUTPUT` to price another model. See [Models and editing](05-models-and-editing.md).

## 🎉 After installing

You're ready! A few friendly next steps:

- 🧪 Run the [first test](../../README.md#-first-test): a two-file project with a failing test, fixed by Reckon
  behind a gate.
- 🔨 To work from source or build the host archives yourself, see
  [Build from source](../../README.md#-build-from-source).
- 🙈 Add `.reckon/` to your project's `.gitignore`. It holds the project memory and run reports.
- 🔁 Commit before delegating, so a bad edit can always be reverted.
- 🧭 Run `node core/scripts/reckon-companion.mjs help-config` to list every setting and validate your environment.
