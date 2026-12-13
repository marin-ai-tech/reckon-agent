# Reckon for Codex CLI

Delegate coding tasks and reviews from [Codex CLI](https://github.com/openai/codex) to the Reckon
engine (honest-gate DeepSeek delegation) over MCP. The engine
([`core/scripts/reckon-companion.mjs`](../../core/scripts/reckon-companion.mjs)) is IDE-agnostic and
reused unchanged; this folder only adds the Codex-side glue:

- [`reckon/mcp-server.mjs`](reckon/mcp-server.mjs) — GENERATED copy of the shared MCP server
  ([`core/port-kit/mcp-server.mjs`](../../core/port-kit/mcp-server.mjs)); 12 tools: `reckon_rescue`,
  `reckon_review`, `reckon_adversarial_review`, `reckon_status`, `reckon_result`, `reckon_cancel`,
  `reckon_steer`, `reckon_memory`, `reckon_refine`, `reckon_advise`, `reckon_skills`, `reckon_setup`.
- [`reckon/resolve-engine.mjs`](reckon/resolve-engine.mjs) — GENERATED copy of the shared engine
  locator. Regenerate both with `node core/port-kit/sync.mjs`.
- [`install.mjs`](install.mjs) — registers the server via `codex mcp add reckon` (Codex writes
  `~/.codex/config.toml` itself — merge-safe by construction) and appends a marker-guarded Reckon
  section to your project's `AGENTS.md` so the Codex agent knows when to delegate.
- [`AGENTS-reckon.md`](AGENTS-reckon.md) — that guidance section.
- [`mcp.example.toml`](mcp.example.toml) — the manual `config.toml` block, for installs without the
  codex CLI on PATH.

## Requirements

- **DeepSeek API key** in `RECKON_API_KEY`, set in the environment Codex runs in
  (<https://platform.deepseek.com/api_keys>).
- **Node.js 18.18+**.
- **Codex CLI** (`npm i -g @openai/codex`) — verified against codex-cli 0.144.x.

> Engine v3.2+ capabilities — tiers, patch-only resumes, the review critic panel + anchor integrity,
> the `memory_search` tool, the v3.8 **cross-backend parity oracle** (`RECKON_PARITY_CHECK`), the
> v3.9-3.10 token-compression + continuous-judge-scoring layer, **migration/port mode with block
> decomposition** (a language-to-language brief engages it on its own), the enforced methodology holds
> (reproduce must be seen RED and survive; research must cite its source), **operator hooks**
> (`RECKON_HOOKS`), and live per-edit syntax diagnostics — are all exposed through the MCP tool
> arguments / environment; see [DOCS.md](DOCS.md).

## Install

From the repo root:

```bash
# register the MCP server + add AGENTS.md guidance to the current project
node ports/codex/install.mjs

# or target another project
node ports/codex/install.mjs --target /path/to/your/project
```

Flags: `--write-key` (embed `$RECKON_API_KEY` into the server env instead of inheriting),
`--no-agents` (skip AGENTS.md), `--dry-run`.

Prefer a self-contained folder with a bundled engine (no repo checkout)?
`node ports/codex/scripts/build-archive.mjs` → distribute `dist/reckon-codex-v<version>.zip`.

## Verify

```bash
codex mcp list                       # shows `reckon`, enabled
node ports/codex/scripts/smoke-mcp.mjs   # drives the MCP handshake + a status call, no API
```

Then in a Codex session: ask it to run the `reckon_setup` tool (`ready: true` = key + API OK).

## Use

Ask Codex to delegate: it calls `reckon_rescue` (write mode by default; `until:` for an exit gate;
`tier:` for one-word tuning; `background: true` + `reckon_status`/`reckon_result` for long tasks) and
the review tools (`panel: "on"` on `reckon_adversarial_review` for the critic panel). The AGENTS.md
section installed above teaches it those rules; the honest gate applies unchanged — a delegated task
either passes its objective check or comes back clearly marked NOT DONE.
