# Reckon for OpenCode

Delegate coding tasks and reviews from [OpenCode](https://opencode.ai) to the Reckon engine over MCP. The engine
([`core/scripts/reckon-companion.mjs`](../../core/scripts/reckon-companion.mjs)) is reused unchanged; this folder adds
the OpenCode glue:

- [`reckon/mcp-server.mjs`](reckon/mcp-server.mjs): a generated copy of the shared MCP server
  ([`core/port-kit/mcp-server.mjs`](../../core/port-kit/mcp-server.mjs)) with the `reckon_*` tools. OpenCode lists
  them with the server prefix, for example `reckon_reckon_rescue`.
- [`reckon/resolve-engine.mjs`](reckon/resolve-engine.mjs): a generated copy of the shared engine locator.
  Regenerate both with `node core/port-kit/sync.mjs`.
- [`install.mjs`](install.mjs): adds `mcp.servers.reckon` to `opencode.json`, copies the commands and the subagent
  into `.opencode/`, and appends a marker-guarded section to the project's `AGENTS.md`.
- [`commands/`](commands/): `/reckon-rescue`, `/reckon-review`, `/reckon-adversarial-review`, `/reckon-status`,
  `/reckon-result`, `/reckon-cancel`, `/reckon-steer`, `/reckon-setup`, `/reckon-memory`, `/reckon-refine`.
- [`agents/reckon-rescue.md`](agents/reckon-rescue.md): a subagent that delegates and never edits itself.
- [`opencode.example.json`](opencode.example.json): the configuration block, for a manual setup.

## Requirements

- A DeepSeek API key in `RECKON_API_KEY`, set in the environment OpenCode runs in
  (<https://platform.deepseek.com/api_keys>).
- Node.js 18.18 or newer.
- [OpenCode](https://opencode.ai/docs/) with MCP support (the `mcp.servers` configuration).

## Install

From the repository root:

```bash
node ports/opencode/install.mjs --target /path/to/your/project
```

Flags: `--global` (write `~/.config/opencode` instead of the project), `--write-key` (embed `$RECKON_API_KEY`
instead of the default `{env:RECKON_API_KEY}` reference), `--no-commands`, `--no-agents`, `--dry-run`.

The installer merges into an existing `opencode.json` after saving `opencode.json.bak`. It never rewrites a
configuration with comments (`opencode.jsonc`): it prints the block to add instead.

Check the result:

```bash
opencode mcp list        # shows reckon
```

In OpenCode, run `/reckon-setup` to check the key, the API and the balance.

## Use

- `/reckon-rescue <task>` delegates a coding task. Name real file paths; add the check command (for example "until
  `npm test` passes") and the run loops until it passes. Long tasks run in the background: follow with
  `/reckon-status` and `/reckon-result`.
- `/reckon-review` and `/reckon-adversarial-review` review the working tree or a branch without editing it.
- `@reckon-rescue` hands a task to the subagent from any conversation.

## Self-contained archive

```bash
node ports/opencode/scripts/build-archive.mjs
```

builds `ports/opencode/dist/reckon-opencode-v<version>.zip` with the engine bundled; extract it and run
`node install.mjs --target <project>`.
