# 🔒 Safety and isolation

<img src="../assets/pets/pet-dog-idle.png" alt="A pixel dog on guard" width="64" height="64" align="right">

Your safety matters. 🛡️ Reckon runs a model that reads and changes files and runs commands on your machine. This
page lists the guards it applies, the trust model for files that arrive with a checkout, the optional OS isolation,
and what none of these cover.

## 📑 On this page

- [The short version](#-the-short-version)
- [Guards on every run](#-guards-on-every-run)
- [Protected and forbidden paths](#-protected-and-forbidden-paths)
- [Outbound actions](#-outbound-actions)
- [Secrets in subprocesses](#-secrets-in-subprocesses)
- [Project trust](#-project-trust)
- [MCP servers and web access](#-mcp-servers-and-web-access)
- [OS isolation](#-os-isolation)
- [Guarding your own Claude Code session](#-guarding-your-own-claude-code-session)
- [What is not covered](#-what-is-not-covered)

## 💡 The short version

- By default Reckon is **not a sandbox**. A command the agent runs has your file and network access.
- Commit before delegating, so every edit can be reverted.
- Use `--read-only` for unfamiliar tasks, and review patches before relying on them.
- On Linux, `RECKON_ISOLATION=required` keeps project commands away from the provider key and your other files.

## 🚧 Guards on every run

- **Workspace containment.** File tools cannot reach paths outside the repository root.
- **Command blocklist.** `rm -rf`, `sudo`, piping a download into a shell and similar commands are refused. So are
  destructive version-control and file-system commands that could erase your uncommitted work:
  `git checkout`, `git restore`, `git reset`, `git clean`, `git stash`, `git rm` and recursive `rm`.
- **Truncation guard.** `write_file` refuses to shrink a substantial existing file by more than half unless the
  agent passes `allow_shrink: true`.
- **Read-only mode.** With `--read-only`, only inspection commands run: `git status`, `git log`, `git diff`, `grep`,
  `ls`, `find`, `cat` and version probes.
- **Checkpoints.** Edited files are checkpointed, so `restore_file` and auto-revert can undo them.
- **Security scanners.** A change is checked for a hardcoded secret, a network-exfiltration command, an unsafe
  deserializer or dynamic `eval`, a disabled CI step or silenced check, a prompt-injection marker in fetched
  content, and a debug flag or disabled TLS left on. Each is flagged only when this run added it.

## 🚫 Protected and forbidden paths

- **Oracle tests.** When the verdict depends on existing tests (bugfix, reproduce, tdd, or any gated run), those
  tests are read-only. Changing one without `RECKON_ALLOW_ORACLE_UPDATE=1` fails the run.
- **Probes.** A file the brief marks read-only or off-limits, or one listed in `RECKON_PROTECT_PATHS`, is protected
  on every route: the write tools refuse it, `run_command` refuses a shell write to it (a redirect, `sed -i`, a
  `cp` or `mv` target, an interpreter one-liner), and a run-end check fails the run if it changed anyway. Reading it
  is allowed.
- **Forbidden paths.** `--forbidden <paths>` and `RECKON_FORBIDDEN_PATHS` are always enforced, whatever the brief
  says.

## 📤 Outbound actions

By default `run_command` refuses actions that leave the workspace: `git push`, package publishing (`npm`, `twine`,
`cargo`), `docker push`, `gh` pull-request, issue and release actions, deploy tools, `curl` or `wget` that send
data, `ssh`, `scp` or `rsync` to a remote, and mail. Local work such as tests, builds, commits and branches is not
affected. Set `RECKON_ALLOW_OUTBOUND=1` when the task really is to push or publish.

This is a command filter, not a process sandbox. A program the agent runs can still open network connections.

## 🔑 Secrets in subprocesses

Reckon removes secret-shaped variables (`*_API_KEY`, `*_TOKEN`, `*_SECRET`, `*_PASSWORD`, `*_PASSPHRASE`,
`*_CREDENTIAL`) from the environment of every gate and command it starts. `RECKON_ENV_KEEP` keeps named ones when a
gate needs them, for example a cloud token for an integration test. Reckon's own keys (`RECKON_API_KEY`, the judge
and reviewer keys, the web-search keys) are always removed and cannot be kept.

Removing a variable from a child's environment does not stop a same-user process from reading the engine's own
memory or environment. That is what OS isolation is for.

## 🤝 Project trust

A repository can ship files that run code or instruct the model: a stdio server in its `.mcp.json`, a hook module in
`.reckon/hooks/`, a promoted skill in `.reckon/skills/`. With `RECKON_PROJECT_TRUST=ask` (the default), each one
loads only with a **receipt**: an approval stored outside the workspace and bound to the workspace path and a hash of
the declaration. Change the declaration and the approval no longer applies. A held item is named at the start of
the run.

```bash
node core/scripts/reckon-companion.mjs trust list                 # every declaration, its state and what it would run
node core/scripts/reckon-companion.mjs trust add mcp <name>       # approve exactly what is there now
node core/scripts/reckon-companion.mjs trust drop hook <file>
```

`allow` loads everything without receipts; `deny` never reads these files. Definitions in your home directory
(such as `~/.claude.json`) need no receipt.

## 🌐 MCP servers and web access

- MCP servers are not forwarded to the agent unless you name them in `RECKON_MCP_SERVERS`. A forwarded tool that
  changes anything needs an effect declared in `RECKON_MCP_TOOL_POLICY`.
- `RECKON_WEB_ALLOWLIST` limits forwarded web fetches to listed hosts.
- Web search is off until you configure a search key. Configuring one means task text can leave your machine as
  search queries.
- Fetched web content is treated as untrusted and scanned for prompt-injection markers.

## 📦 OS isolation

`RECKON_ISOLATION` runs every project command through an OS-level boundary: `run_command` in all its forms,
generated content commands, gates and baselines, worktree setup, formatters, diagnostics, generated scripts, and
every git call the engine makes. It is off by default.

| Mode | What it does |
|---|---|
| `off` (default) | No isolation. Commands inherit your file and network access. |
| `required` | Only a verified backend is accepted. A command that cannot be isolated is refused, never run unprotected. |
| `experimental` | Also accepts the unverified Windows backend. |

**Linux (verified).** Commands run under Landlock: they can reach the workspace, a private temp directory, the
runtime directories and paths you list. `/proc` and your home directory are outside, so the engine's environment
and memory, your home directory and other projects are out of reach. Unless `RECKON_ISOLATION_NETWORK=allow`, a
seccomp filter also blocks sockets. Needs a kernel with Landlock and a system Python. The socket filter needs
x86_64; on other architectures set `RECKON_ISOLATION_NETWORK=allow` or commands are refused.

**Windows (experimental, unverified).** `experimental` gives the engine process a protected access-control list so
a command running as the same user cannot read its memory. It does **not** protect your files, the host
application's memory, or the network. No release pipeline runs it on Windows. With `required`, Windows commands are
refused.

**macOS.** There is no backend. With `required` or `experimental`, commands are refused.

Rules that apply to both modes:

- If a provider key is stored in a persistent system scope (the Windows user or machine environment, which `setx`
  writes, or `/etc/environment`), isolation refuses to start commands: every process can read the key there. Set
  the key in the launching shell instead.
- Workspace hooks and workspace MCP servers are not loaded while isolation is on.
- `RECKON_ISOLATION_PATHS` and `RECKON_ISOLATION_WRITE_PATHS` add directories, such as an SDK or a build cache. Each
  must be an existing absolute directory. Exposing your whole home directory would undo the protection.
- `node core/scripts/reckon-companion.mjs setup --json` reports the isolation state.

Known limits on Linux: a detached process that outlives a successfully exiting command is not stopped, and MCP
servers from your own configuration are not isolated.

## 🤖 Guarding your own Claude Code session

The Claude Code plugin includes a `PreToolUse` hook for Claude Code's **own** Bash calls. It is inert until you set
`RECKON_GUARD_BASH=1`. When armed, it denies only catastrophic targets: your home directory, a drive root, a system
path, a device node, or anything inside `.ssh`, `.gnupg`, `.aws`, `.kube` or `.docker`. Everything else is left
alone.

## 🙅 What is not covered

- With isolation off, a command the agent runs can read files outside the workspace and, on Linux, the environment
  of its parent process, including the API key.
- The outbound filter matches commands; it does not inspect what a program does once it runs.
- Scanners and judges are advisory. They lower the chance of a bad result passing; they do not prove its absence.
- Linux results do not show how isolation behaves on Windows, and automated checks do not replace your own review
  of a change.

Report a gap in any of these guards privately, as described in [SECURITY.md](../../SECURITY.md).
