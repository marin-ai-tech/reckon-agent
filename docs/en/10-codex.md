# 🔌 Codex CLI

Ready to pair Reckon with Codex? 🔌 Use this page to connect Reckon to [Codex CLI](https://github.com/openai/codex),
check the setup, and look up the MCP tools Codex calls.

## 📑 On this page

- [How it works](#-how-it-works)
- [Requirements](#-requirements)
- [Install](#-install)
- [Check the setup](#-check-the-setup)
- [Use it](#-use-it)
- [Tool reference](#-tool-reference)
- [Self-contained archive](#-self-contained-archive)
- [Troubleshooting](#-troubleshooting)
- [See also](#-see-also)

## 💡 How it works

Codex starts `ports/codex/reckon/mcp-server.mjs` as a stdio MCP server, registered in `~/.codex/config.toml`. The
server runs the engine once per tool call. A Reckon section in your project's `AGENTS.md` tells the Codex agent when
and how to delegate. The completion rules are the same as in every host: a delegated task either passes its check
or comes back marked NOT DONE.

## 🧰 Requirements

- `RECKON_API_KEY` set in the environment Codex runs in. See [Install](02-install.md#-set-the-api-key).
- Node.js 18.18 or newer.
- Codex CLI (`npm i -g @openai/codex`). The port was tested with codex-cli 0.144.x.

## 🚀 Install

From a clone of this repository:

```bash
node ports/codex/install.mjs --target /path/to/your/project
```

The installer:

1. registers the server with `codex mcp add reckon` (Codex writes `~/.codex/config.toml` itself);
2. appends a Reckon section to `<project>/AGENTS.md` between `<!-- reckon:start -->` and `<!-- reckon:end -->`,
   after taking a backup. Running it again replaces the section.

| Flag | Effect |
|---|---|
| `--target <dir>` | The project whose `AGENTS.md` gets the section. It is also the server's default workspace (`RECKON_WORKSPACE`). Default: the current directory. |
| `--write-key` | Write the current `$RECKON_API_KEY` into the server's environment. By default the server inherits the key from the environment Codex runs in, which is safer. |
| `--no-agents` | Skip the `AGENTS.md` section. |
| `--dry-run` | Print what would be done without doing it. |

If the `codex` command is not on `PATH`, the installer prints the configuration block instead. You can also copy it
from [`ports/codex/mcp.example.toml`](../../ports/codex/mcp.example.toml) and fix the absolute paths:

```toml
[mcp_servers.reckon]
command = "node"
args = ["/path/to/reckon-agent/ports/codex/reckon/mcp-server.mjs"]

[mcp_servers.reckon.env]
RECKON_WORKSPACE = "/path/to/your/project"
```

## ✅ Check the setup

```bash
codex mcp list                               # shows reckon, enabled
node ports/codex/scripts/smoke-mcp.mjs       # MCP handshake and a status call; no API request
```

Then, in a Codex session, ask it to run the `reckon_setup` tool. `ready: true` means the key and the API are fine.

## 🎯 Use it

Ask Codex to delegate. The `AGENTS.md` section teaches it these rules:

- Call `reckon_rescue` for a substantial coding task, with `workspace` set to the absolute project path and real
  file paths in the task. Reckon sees the file system, not the Codex conversation.
- Pass `until: "npm test"` (or `gate_preset`, or `until_all`) so the run loops until the check passes.
- For a long task pass `background: true`, then poll `reckon_status` and read `reckon_result`.
- On a follow-up pass `resume: true` with `patch_only: true`.
- For a fresh, non-trivial write task with no explicit tuning, call `reckon_advise` with no arguments to get the
  short interview, ask the user, and pass the answers as `config_answers`. Use `auto: true` when asking is not
  practical.
- Do not delegate trivial edits.

Example prompt to Codex:

```text
Use reckon_rescue on this repository: fix the timezone bug in src/scheduler/dst.py,
until "pytest -q tests/test_dst.py" passes. Run it in the background and report the result.
```

## 📖 Tool reference

Every tool accepts `workspace`, the absolute path of the project. Pass it explicitly.

| Tool | What it does | Main arguments |
|---|---|---|
| `reckon_rescue` | Delegate a task (write mode by default). | `task`, `read_only`, `background`, `resume`, `patch_only`, `until`, `gate_preset`, `until_all`, `tier`, `method`, `auto`, `config_answers`, `contract`, `model`, `effort`, `max_iterations`, `parity` |
| `reckon_review` | Read-only review of the working tree or a branch. | `base`, `scope`, `model`, `effort`, `verbose`, `background` |
| `reckon_adversarial_review` | Challenge review on the pro model with maximum reasoning. | `base`, `scope`, `focus`, `panel` (`on` or `2`–`5`), `model`, `effort`, `verbose` |
| `reckon_status`, `reckon_result`, `reckon_cancel` | Background job lifecycle. | `job_id`; `all` for status |
| `reckon_steer` | Send a correction to a running job. | `message`, `job_id` |
| `reckon_memory` | Inspect or correct project memory. | `action` (`list`, `search`, `why`, `forget`, `prune`), `query` |
| `reckon_refine` | Turn a rough task into questions or a reviewed task card, without running it. | `task`, `answers` |
| `reckon_advise` | The configuration interview (no arguments) or a flag recommendation (`task`). | `task`, `answers` |
| `reckon_skills` | Learned skills: `list`, `promote`, `demote`, `rm`, `prune`. | `action`, `name` |
| `reckon_setup` | Check the key and the API. | `review_gate` (`on` or `off`) |

`panel` sets `RECKON_REVIEW_PANEL` for that call only, and `parity: true` sets `RECKON_PARITY_CHECK` for that run
only. Other settings come from the environment Codex runs in; see [Configuration](07-configuration.md).

## 📦 Self-contained archive

To install without a full clone, build a zip with the engine bundled:

```bash
node ports/codex/scripts/build-archive.mjs   # writes ports/codex/dist/reckon-codex-v<version>.zip
```

Extract it on the target machine and run its `install.mjs` with `--target <project>`.

## 🩺 Troubleshooting

- **`reckon` is missing from `codex mcp list`.** Re-run the installer, or add the block from `mcp.example.toml`.
- **The server exits immediately (engine not found).** The server looks for the engine from its own location. If
  you moved the checkout, set `RECKON_COMPANION_ROOT` to the repository root or to its `core/` folder, or use the
  self-contained archive.
- **`reckon_setup` reports `ready: false`.** Codex does not see `RECKON_API_KEY`. Set it in the shell you start
  `codex` from (on Windows, `setx RECKON_API_KEY ...` and a new terminal).
- **The run edits the wrong project.** Pass `workspace` explicitly; otherwise the server uses `RECKON_WORKSPACE`
  or its current directory.

## 🔗 See also

- [Commands](03-commands.md) — the same operations in Claude Code and OpenCode.
- [Gates and methods](04-gates-and-methods.md) — what `until`, `tier` and `method` do.
