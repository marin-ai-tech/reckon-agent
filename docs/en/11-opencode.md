# 🔌 OpenCode

Let's hook Reckon up to OpenCode! 🔌 Use this page to connect Reckon to [OpenCode](https://opencode.ai), check the
setup, and use its commands and subagent.

> [!NOTE]
> The OpenCode port is new. Its installer and MCP server are covered by automated tests, but it has not yet been
> tried in a real OpenCode session. Please report what you find.

## 📑 On this page

- [How it works](#-how-it-works)
- [Requirements](#-requirements)
- [Install](#-install)
- [Check the setup](#-check-the-setup)
- [Commands and the subagent](#-commands-and-the-subagent)
- [Self-contained archive](#-self-contained-archive)
- [Troubleshooting](#-troubleshooting)
- [See also](#-see-also)

## 💡 How it works

OpenCode starts `ports/opencode/reckon/mcp-server.mjs` as a local MCP server, configured under `mcp.servers.reckon`
in `opencode.json`. The server is the same one Codex uses and exposes the same twelve `reckon_*` tools. OpenCode
shows them with the server prefix, for example `reckon_reckon_rescue`. Ten `/reckon-*` commands and a
`reckon-rescue` subagent call those tools for you, and a section in `AGENTS.md` tells the agent when to delegate.

## 🧰 Requirements

- `RECKON_API_KEY` set in the environment OpenCode runs in. See [Install](02-install.md#-set-the-api-key).
- Node.js 18.18 or newer.
- OpenCode with MCP support (the `mcp.servers` configuration).

## 🚀 Install

From a clone of this repository:

```bash
node ports/opencode/install.mjs --target /path/to/your/project
```

The installer:

1. adds the `reckon` server to `<project>/opencode.json`. An existing file is merged after a backup to
   `opencode.json.bak`. A configuration with comments (`opencode.jsonc`) is never rewritten; the block to add is
   printed instead;
2. copies the commands into `.opencode/commands/` and the subagent into `.opencode/agents/` (an existing different
   file is backed up first);
3. appends a Reckon section to `AGENTS.md` between `<!-- reckon:start -->` and `<!-- reckon:end -->`.

| Flag | Effect |
|---|---|
| `--target <dir>` | The project to configure. Also the server's default workspace (`RECKON_WORKSPACE`). Default: the current directory. |
| `--global` | Write `~/.config/opencode/` (or `$XDG_CONFIG_HOME/opencode/`) instead of the project. |
| `--write-key` | Write the current `$RECKON_API_KEY` into the configuration. By default the configuration holds the reference `{env:RECKON_API_KEY}`, which OpenCode fills from its own environment, so no secret is written. |
| `--no-commands` | Skip the commands and the subagent. |
| `--no-agents` | Skip the `AGENTS.md` section. |
| `--dry-run` | Print what would be done without doing it. |

For a manual setup, copy the block from
[`ports/opencode/opencode.example.json`](../../ports/opencode/opencode.example.json) and fix the paths.

## ✅ Check the setup

```bash
opencode mcp list        # shows reckon
```

Then run `/reckon-setup` in OpenCode to check the key, the API and the balance.

## 💬 Commands and the subagent

| Command | What it does |
|---|---|
| `/reckon-rescue <task>` | Delegate a coding task. |
| `/reckon-review` | Read-only review of the working tree or a branch. |
| `/reckon-adversarial-review` | Challenge review of the approach and design. |
| `/reckon-status`, `/reckon-result`, `/reckon-cancel` | Follow, read or stop a background job. |
| `/reckon-steer <message>` | Send a correction to a running job. |
| `/reckon-memory` | Inspect or correct project memory. |
| `/reckon-refine <task>` | Turn a rough task into a reviewed task card; it asks before running anything. |
| `/reckon-setup` | Check the key, the API and the balance. |

Tips for `/reckon-rescue`:

- Name real file paths. Reckon sees the file system, not the conversation.
- Add the check command, for example "until `npm test` passes". The run loops until it passes.
- Long tasks run in the background; follow them with `/reckon-status` and `/reckon-result`.

**The subagent.** `@reckon-rescue` hands a task to Reckon from any conversation. It is not allowed to edit files or
run shell commands itself. It reports the verdict, the gate that proved it and the changed files exactly as Reckon
returned them, and quotes the reasons when the result is NOT DONE.

Settings other than the key come from the environment OpenCode runs in; see [Configuration](07-configuration.md).

## 📦 Self-contained archive

```bash
node ports/opencode/scripts/build-archive.mjs   # writes ports/opencode/dist/reckon-opencode-v<version>.zip
```

The archive bundles the engine. Extract it and run `node install.mjs --target <project>`.

## 🩺 Troubleshooting

- **`reckon` is missing from `opencode mcp list`.** Check that the installer wrote `opencode.json` in the project (or
  in `~/.config/opencode/` with `--global`). With `opencode.jsonc`, add the printed block by hand.
- **`/reckon-setup` says the key is missing.** OpenCode does not see `RECKON_API_KEY`. Set it in the shell you start
  OpenCode from.
- **The server exits immediately (engine not found).** Set `RECKON_COMPANION_ROOT` to the repository root or its
  `core/` folder, or use the self-contained archive.

## 🔗 See also

- [Commands](03-commands.md) — the same operations in Claude Code and Codex.
- [Codex CLI](10-codex.md#-tool-reference) — the arguments of each `reckon_*` tool.
