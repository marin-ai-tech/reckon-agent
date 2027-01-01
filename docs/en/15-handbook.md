# Handbook

<img src="../assets/pets/pet-owl-needs-setup.png" alt="A pixel owl with a wrench" width="64" height="64" align="right">

Welcome to the handbook! 👋 This is the page to keep open while you and your team settle into Reckon. It puts the
core ideas in one place, shares the working habits that make runs go well, and explains cost, safety, CI use and
what to do when something goes sideways. Every section links to the guide that covers the topic in full.

## 📑 On this page

- [Core ideas in one place](#-core-ideas-in-one-place)
- [How a verdict is decided](#-how-a-verdict-is-decided)
- [Working agreements](#-working-agreements)
- [Cost and budgets](#-cost-and-budgets)
- [Safety in practice](#-safety-in-practice)
- [Running in CI and headless](#-running-in-ci-and-headless)
- [Reckon as a service](#-reckon-as-a-service)
- [Skills, rules, hooks and AGENTS.md](#-skills-rules-hooks-and-agentsmd)
- [Troubleshooting](#-troubleshooting)
- [FAQ](#-faq)
- [See also](#-see-also)

## 📖 Core ideas in one place

Reckon has one big promise: an **honest finish line**. A run is DONE only when its check passes against the files
on disk. The model saying "I'm done" does not count. Everything below supports that promise.

| Term | In one line | Read more |
|---|---|---|
| Honest finish line | Completion is decided by objective signals, not by the model's own claim. | [Overview](01-overview.md#-what-reckon-is) |
| Exit gate | A command you name that must exit 0 after the agent's edits, run in the workspace. Needs write mode. | [Gates and methods](04-gates-and-methods.md#-exit-gates) |
| Fix loop | A red gate sends its output back to the agent, which fixes the cause; the loop is bounded. | [Gates and methods](04-gates-and-methods.md#-the-fix-loop) |
| DONE | The agreed criteria hold against the final files. Exit code 0. | [Overview](01-overview.md#-how-a-run-ends) |
| NOT DONE | A named reason blocks completion, such as a red gate or an open hold. Non-zero exit. | [Overview](01-overview.md#-how-a-run-ends) |
| PARTIAL | The run stopped at a limit (clock, iterations, cost cap, balance) and left a report of what is done and what remains. Non-zero exit. | [Overview](01-overview.md#-how-a-run-ends) |
| Finish hold | A check that stops a premature DONE, such as "tests were asked for but none were added". Each names its reason. | [Overview](01-overview.md#-what-done-requires) |
| Lift variable | The one `RECKON_ALLOW_*` setting that lifts a specific hold when it does not fit the task. | [Configuration](07-configuration.md#-completion-holds) |
| Edit accounting | Edits are counted from the real working-tree diff, not from the edit calls the model made. Zero applied edits cannot pass; an unchanged tree is labelled NO-OP. | [Features](12-features.md#-completion-and-verdicts) |
| Scanners | Checks over the real diff that flag a green reached the wrong way, structural problems and security risks. Advisory. | [Configuration](07-configuration.md#-scanners) |
| Probes | Extra checks on a green result, such as mutation testing or the lucky-pass probe. Mostly advisory. | [Gates and methods](04-gates-and-methods.md#-extra-checks-on-a-green-result) |
| Held-out gate | A check the model never sees, run once at the end. Red is a NOT DONE reason. | [Gates and methods](04-gates-and-methods.md#-extra-checks-on-a-green-result) |
| Oracle tests | Existing tests the verdict depends on. They are read-only during the run. | [Safety and isolation](08-safety-and-isolation.md#-protected-and-forbidden-paths) |
| Method | `--method` changes how the agent works and what the finish checks require (`tdd`, `bugfix`, `optimize` and more). | [Gates and methods](04-gates-and-methods.md#-methodologies) |
| Tier | One word for a whole configuration: `quick`, `deep`, `campaign` or `auto`. | [Gates and methods](04-gates-and-methods.md#-auto-configuration) |
| Project memory | Hints about where past edits landed, kept in `.reckon/memory.json`. A hint, never proof. | [Memory and skills](06-memory-and-skills.md#-project-memory) |

Good to know: the README's verification section reports 30 finish holds, all exercised through a real run. You
don't need to learn them all. Each one tells you its reason and its lift variable when it fires. 🙂

## 🚦 How a verdict is decided

Here's the path from the end of a run to its verdict:

```mermaid
flowchart TD
    E["Run ends"] --> L{"Stopped at a limit?"}
    L -->|"yes: clock, iterations, cost cap, balance"| P["⏳ PARTIAL report, non-zero exit"]
    L -->|"no"| G{"Exit gate given?"}
    G -->|"yes"| GR{"Gate green on the final files?"}
    GR -->|"no"| NG["❌ NOT DONE: gate RED"]
    GR -->|"yes"| H{"Any named reason open?"}
    G -->|"no"| AV["One project check may run (RECKON_AUTO_VERIFY)"]
    AV --> H
    H -->|"yes: hold, held-out check, tampered probe, zero edits"| NH["❌ NOT DONE: reason and lift"]
    H -->|"no"| D["✅ DONE, exit 0"]
    D -.-> S["Scanner findings: advisory notes"]
```

A few things the diagram makes clear:

- 🚦 A red gate is always NOT DONE, and the verdict line names the failing step.
- ✋ Holds are checked even when the gate is green. A passing command proves only what it runs.
- 🔍 Scanner findings never change the verdict on their own. Read them anyway: they point at the diff lines worth a
  second look.
- 🤷 A run with no gate can still end DONE, but the verdict line then says nothing objective proves it and suggests
  adding `--until "<command>"`.

Each NOT DONE reason that has a lift prints it as `[lift with RECKON_ALLOW_...=1]`. Use a lift when the check really
does not fit the task, not to make a run green.

## 🤝 Working agreements

These habits keep runs short, cheap and easy to trust. They work just as well for one person as for a whole team.

### 🔁 Commit before delegating

Commit before you hand Reckon a write task. Then any edit can be
reverted with plain git. Best-of-N also needs a clean tracked tree, so a commit keeps that option open.

### 🎯 One checkable task per run

A good run has one goal and one way to check it. "Fix the DST off-by-one in `scheduler.py`, gate
`pytest -q tests/test_tz.py`" is a great run. "Tidy up the scheduler and maybe add some tests" is three runs in a
trench coat. Split it.

Keep a task yourself when it's a one-line edit you can finish faster than you can describe it.

### 📝 Write briefs with paths and a check

Reckon sees the file system, not your conversation. A strong brief has:

- the real file paths and, where you know them, the function or class names;
- what "done" means, in words;
- the check command, passed as the gate;
- anything off-limits, passed as `--forbidden` rather than prose.

```bash
node core/scripts/reckon-companion.mjs task --write --method bugfix \
  --until "pytest -q tests/test_tz.py" --forbidden "migrations/" \
  "fix the DST off-by-one in scheduler.py so test_tz passes"
```

💡 Tip: not sure your brief is clear enough? `refine "<task>"` writes it up as a task card and asks only what
blocks a good card. It makes one model request per round and writes nothing.

### 🚦 Choosing the gate

- Gate the artifact itself where you can: a build, a type-check, a page-load smoke test. A gate that covers one
  module says nothing about the rest.
- Use a named chain when you need several checks: `--until-all "lint=npm run lint" --until-all "test=npm test"`.
- Not sure what the project uses? `--gate-preset auto` reads it, and refuses rather than guesses in an ambiguous
  monorepo.
- Clean caches inside the gate when stale output could fake a pass, for example `python -B`.
- Add `--gate-baseline` when you suspect some steps were red before the run. It shows which ones.
- A known red test from someone else's change? Name it with `--gate-allow-fail <pattern>` instead of weakening the
  command.

Good to know: a step that exits 0 after running zero tests counts as a failure. Set `RECKON_GATE_ALLOW_ZERO_TESTS=1`
only for a chain that legitimately runs no tests, such as lint and build.

### 🧪 Picking the setup

- Let Reckon help. `--tier auto` classifies the task, `--auto` fills a conservative flag set, and `advise` explains
  each recommendation. `/reckon:rescue` runs a short interview for a fresh, untuned write task.
- `--dry-run` prints everything a run would use, with no model call and no writes. It's a great habit before a big
  run.
- Use a method when the task has a shape: `bugfix` for a failing test, `tdd` for new behaviour, `optimize` when you
  want a profiler in the loop.

### 🎲 When to reach for best-of-N or sub-tasks

| Reach for | When | Keep in mind |
|---|---|---|
| Best-of-N (`RECKON_SAMPLES=N`, up to 8) | A hard, well-gated task where independent attempts may land differently. | Needs a gate and a clean tracked tree; the gate must be worktree-relative. Each candidate is its own run, so spend grows with N. The gate picks the winner. |
| Judges (`RECKON_JUDGES`) | With best-of-N, when two or more candidates pass and you worry about reward hacking. | They never override the gate. |
| Sub-tasks (`RECKON_SUBTASKS=N`, up to 6) | A task with several parts that would crowd one context. | Each sub-task runs in a fresh context; only a short summary is carried forward. |
| `--worktree` | You want the run kept off your working copy. | The worktree and its `reckon/<job-id>` branch are kept for you to merge or remove. |

Good to know: `--auto` never turns on multi-run modes by itself. The interview offers them only behind an explicit
budget question. If best-of-N preconditions are not met, Reckon runs once and says so in the footer.

### 🙈 Keep `.reckon/` out of git

`.reckon/` holds project memory, run reports, plans and compaction segments. Reckon adds it to `.git/info/exclude`
on a write run, which covers your own clone. Add `.reckon/` to the project's `.gitignore` too, so every teammate's
clone ignores it.

### 👥 Agreements for teams

- 📏 Share conventions through project rules: a root `AGENTS.md` (or `CLAUDE.md`) and nested `AGENTS.md` files are
  injected as labelled project rules. See [Memory and skills](06-memory-and-skills.md#-project-rules).
- 🔑 Trust is per machine. An MCP server, hook or promoted skill that arrives with a checkout loads only after each
  person approves it with `trust add` on their own machine.
- 🧭 Correct a running job with `/reckon:steer` instead of cancelling it and paying for a new run.
- 📝 Review the diff before merging. Gates, scanners and judges lower the chance of a bad result; they do not
  replace a person reading the change.

## 💸 Cost and budgets

### How cost is estimated

Every run prints `cost: ≈$… (est.)`. It's an estimate from token counts and three prices, in USD per million tokens:

| Variable | Default | Prices |
|---|---|---|
| `RECKON_PRICE_INPUT_HIT` | 0.07 | Cache-hit input tokens |
| `RECKON_PRICE_INPUT_MISS` | 0.27 | Cache-miss input tokens |
| `RECKON_PRICE_OUTPUT` | 1.1 | Output tokens |

The defaults price DeepSeek's models. On another provider, set all three so the estimate (and any cap) is meaningful.
A per-workspace ledger adds up the spend. To see it per day:

```bash
node core/scripts/reckon-companion.mjs cost          # one line per day
node core/scripts/reckon-companion.mjs cost --json   # the machine form
```

`RECKON_SHOW_BALANCE=1` prints your account balance beside the estimate, at the cost of one free request.

### Setting a hard ceiling

`RECKON_MAX_USD` caps new model requests for one task chain: the run, its gate loops, resumes, best-of-N candidates
and judges. It's off by default (`0`).

- When the recorded spend reaches the cap, the run stops with a PARTIAL report and keeps its edits.
- A request already in flight is still billed.
- An invalid value refuses the run before any model request.
- With the cap set, a model that cannot be priced stops the run (`cost-unknown`). Set a complete `RECKON_PRICE_*`
  trio for that model, or unset the cap.

💡 Tip: set `RECKON_MAX_USD` in CI and for best-of-N runs. It turns "how much did that cost?" into a number you chose
in advance.

### Cache-aware behaviour

DeepSeek caches a repeated message prefix, and cache hits are priced lower. Reckon keeps the history byte-stable on
normal runs so the prefix stays cached, and compacts it only when it grows large. The footer shows
`tokens: … (N cached)`. Repeated reads are deduplicated and repeated whole-file reads turn into outlines, and the
footer reports the tokens saved.

### Choosing model and effort

| Situation | A good choice |
|---|---|
| Write tasks | The default `deepseek-v4-pro`. It edits reliably. |
| Reviews and read-only questions | The default `deepseek-v4-flash` at low effort for read-only tasks. |
| Speed matters more than edit reliability | `--model flash` on a write task, knowing it is weaker in the edit loop. |
| A hard problem | `--effort xhigh`. Accurate, but slow for long edit loops. |
| A mechanical one-liner | `--tier quick` (flash, thinking off). |

The full model and effort mapping is in [Models and editing](05-models-and-editing.md#-thinking-and-effort).

## 🔒 Safety in practice

Here's the honest summary: by default Reckon is **not a sandbox**. A command the agent runs has your file and
network access. The guards lower risk; they don't remove it.

| What the guards cover | What they do not cover |
|---|---|
| File tools stay inside the repository root. | With isolation off, a command the agent runs can read files outside the workspace. |
| Destructive commands (`rm -rf`, `sudo`, `git reset`, `git clean` and similar) are refused. | The outbound filter matches commands; it does not inspect what a program does once it runs. |
| Outbound actions (`git push`, publishing, deploys) are refused unless `RECKON_ALLOW_OUTBOUND=1`. | A program the agent runs can still open network connections. |
| Protected tests, probe files and `--forbidden` paths are refused on every write route. | Scanners and judges are advisory; they do not prove a bad result is absent. |
| Secret-shaped variables are stripped from gate and command environments. | Stripping a child's environment does not stop a same-user process reading the engine's memory. |

The full lists are in [Safety and isolation](08-safety-and-isolation.md#-what-is-not-covered).

### Project trust

A repository can ship things that run code or instruct the model: a server in `.mcp.json`, a hook in
`.reckon/hooks/`, a promoted skill in `.reckon/skills/`. With the default `RECKON_PROJECT_TRUST=ask`, each loads only
with a receipt, bound to the workspace path and a hash of the declaration. Change the declaration and the approval
no longer applies.

```bash
node core/scripts/reckon-companion.mjs trust list            # what is declared and what it would run
node core/scripts/reckon-companion.mjs trust add mcp <name>  # approve exactly what is there now
```

### OS isolation by platform

`RECKON_ISOLATION` runs every project command through an OS boundary. It's off by default.

| Platform | Status | What you get |
|---|---|---|
| 🐧 Linux | Verified | `required` runs commands under Landlock, away from the provider key, your home directory and other projects. A seccomp filter blocks sockets unless `RECKON_ISOLATION_NETWORK=allow` (the filter needs x86_64). |
| 🪟 Windows | Experimental, unverified | `experimental` protects the engine process's memory from same-user commands. It does not protect your files or the network. With `required`, commands are refused. |
| 🍎 macOS | No backend | With `required` or `experimental`, commands are refused. |

### Secrets handling

- 🔑 Keep `RECKON_API_KEY` out of version control. Reckon never writes it to the project, to logs or to the model's
  context.
- 🧹 Reckon removes `*_API_KEY`, `*_TOKEN`, `*_SECRET`, `*_PASSWORD`, `*_PASSPHRASE` and `*_CREDENTIAL` variables
  from every gate and command. If an integration test needs one, keep it by name with `RECKON_ENV_KEEP`. Reckon's own
  keys are always removed.
- 🚫 Planning to use isolation? Set the key in the launching shell, not in a persistent system scope (such as the
  Windows user environment that `setx` writes, or `/etc/environment`). Isolation refuses to start commands while a
  key sits there.

💡 Tip: for an unfamiliar repository, start with `--read-only` and review patches before relying on them.

## 🏭 Running in CI and headless

Everything runs from the engine CLI, and **the exit code is the verdict**: 0 for DONE, non-zero for NOT DONE or
PARTIAL.

```bash
node core/scripts/reckon-companion.mjs task --write --method tdd --until "npm test" "<task>"
```

A few habits that help in pipelines:

- ✅ Check readiness first. `capabilities --json` reports the setup state; with `--skip-api-check` it works offline
  but never reports ready.
- 🧪 `task --dry-run` exits 1 when a finding is an error, such as a gate program missing from `PATH` or an exhausted
  balance. It makes no model call.
- 💸 Set `RECKON_MAX_USD` so a job cannot overspend.
- 🤖 With `--json`, the suggested next steps are in `payload.nextSteps` for an orchestrating agent.
- 🧾 On a limit stop, `.reckon/partial-report.json` holds what was edited, the gate state and what remains.
- 👀 `watch <job-id>` exits 0 when the job ends and 2 at its timeout.
- 🏁 For benchmarks, `RECKON_EVAL_MODE=1` blocks fetches to version-control hosts, so a published fix cannot be read
  instead of solving the task.

Good to know: the CI runner needs the same things as your machine: Node.js 18.18 or newer, git and `RECKON_API_KEY`
in the job's environment.

## 🛰 Reckon as a service

`reckon serve` turns Reckon into a long-running helper: other agents send it tasks over A2A, you watch it on a small
dashboard, and a tray pet tells you when a run ends or asks something. The full story is on
[Reckon as a service](17-a2a-and-serve.md); here are the habits that keep it pleasant and safe.

```mermaid
flowchart LR
    A["Another agent"] -- "A2A + token" --> S["reckon serve<br/>127.0.0.1 only"]
    S -- "task --background" --> W1["workspace A<br/>one job at a time"]
    S -- "task --background" --> W2["workspace B<br/>one job at a time"]
    S -- "dashboard, cookie" --> Y["You"]
    S -- "status, attention" --> T["Tray pet"]
```

### 🗝 Treat the token like your shell

Whoever holds `<state>/serve/token` can start a task, and a task may run its check command. Keep the file private,
never paste it into a chat or a ticket, and hand it to other agents the way you'd hand them any secret (an environment
variable in the agent's own launcher, for example). If it leaks, stop the service, delete the file and start again:
the next start makes a new one.

### 🪪 Give every agent its own token

Don't share the owner token with other agents. Add a client (`serve clients add ci-bot`, or the **Agents** page)
and give that agent the token that is shown once. If that token leaks, revoke it; the owner token stays as it is.
A client token opens A2A only.

### 📂 Keep the allow-list short

Allow only the repositories you actually want agents to touch, one `--workspace` each (or
`RECKON_SERVE_WORKSPACES`). A path outside the list is refused before anything starts, and the dashboard shows other
workspaces' jobs read-only.

### 🧭 One job per workspace, in order

The service runs at most one of its jobs per workspace and queues the rest in arrival order; different workspaces run
side by side. Need to do something by hand in a busy workspace? **Pause new tasks** first, so the service doesn't
start the next one under you, then resume.

### 🙋 Answer questions where you are

A run started over A2A may ask a question. The calling agent can answer it on the same task, or you can answer from
the job page in the dashboard or with `/reckon:steer`, whichever is quicker. The tray's owl tells you something is
waiting.

### 💸 Cost stays honest

The Overview and Metrics show cost from the usage ledger. A day with a run the engine couldn't price shows as
`partial` or `unknown`, never as $0, so a quiet-looking total is a real one. Set `RECKON_MAX_USD` in the service's
environment if agents may send many tasks.

### ⏰ Autostart without the key in a file

`serve autostart enable` registers a logon task (Windows), a user unit (Linux) or a launch agent (macOS) with your
allow-list and **no key**. Keep `RECKON_API_KEY` in your user environment (or `~/.config/reckon/serve.env` on
Linux), and check with `serve autostart status`, which warns when the key isn't visible.

### 🔌 Firewall a `--bind` address

`--bind` puts the Agent Card and A2A on a private address of this host, for a client that cannot use loopback (a
container on the Docker bridge, for example). A private address is not automatically a private network, so firewall
the port to the host and its bridge — allow it from the loopback interface and the bridge, and drop it from anywhere
else.

## 🧩 Skills, rules, hooks and AGENTS.md

Your repository probably already tells agents how to work in it: an `AGENTS.md`, a rules folder for your editor,
maybe a few skills and hooks. Here is what the Reckon agent (the delegated model, not your host) reads of that, and
what it doesn't. The details are in [Memory and skills](06-memory-and-skills.md) and
[Safety and isolation](08-safety-and-isolation.md#-project-trust).

| What | Supported | Where Reckon looks | On by default |
|---|---|---|---|
| `AGENTS.md` and similar root files | ✅ Yes | `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md` (first found), plus nested `AGENTS.md` | Yes (`RECKON_PROJECT_RULES`) |
| Editor rules | ✅ Yes, as they are | `.cursor/rules/*.mdc`, `.claude/rules/*.md`, `.agents/rules/*.md`, `.github/instructions/*.instructions.md`, `.reckon/rules/*.md` | Yes (`RECKON_PROJECT_RULES`) |
| Agent Skills (`SKILL.md`) | ⚠️ Partly | bundled skills and `.reckon/skills/<name>/SKILL.md` only | Yes |
| Engine hooks | ✅ Yes, opt-in | `.reckon/hooks/*.mjs`, or a folder you name | No (`RECKON_HOOKS`) |
| Claude Code plugin hooks | ✅ Yes | installed with the plugin | Session hooks yes; review gate and Bash guard no |

### 📄 AGENTS.md

- The first root file found joins the prompt as a labelled **PROJECT RULES** section (up to 6,000 characters).
- A nested `AGENTS.md` comes in when the agent touches a file in its folder, once per run.
- `RECKON_PROJECT_RULES=0` turns all project rules off, `AGENTS.md` included.

### 📏 Rules

Reckon reads your editor's rule formats with their own scoping, so you don't keep a second copy:

| Format | Always | Only for matching files |
|---|---|---|
| `.cursor/rules/*.mdc` | `alwaysApply: true` | `globs:` |
| `.claude/rules/*.md`, `.agents/rules/*.md` | no `paths:` | `paths:` |
| `.github/instructions/*.instructions.md` | no `applyTo:` | `applyTo:` |
| `.reckon/rules/*.md` | always | — |

A Cursor rule with neither key (Cursor's "agent requested" or manual rule) is not injected. When `.reckon/rules/` is
missing, a write run creates a starter `anti-patterns.md` that you can edit or delete.

### 📚 Skills

- The format is the open [Agent Skills](https://agentskills.io) one: a folder with `SKILL.md` and optional
  `workflows/`, `references/`, `scripts/`, `assets/`.
- Loading is progressive: the agent sees names and descriptions, reads a body with `skill_read` only when a task
  matches, and opens a workflow or reference only when the body points to it.
- **Reckon reads only two places:** the skills it ships (`proving-a-change`, `porting-a-library`,
  `bug-fix-protocol`) and `.reckon/skills/<name>/SKILL.md`. A project skill wins over a bundled one of the same name.
- **Not read:** `.claude/skills/`, `.agents/skills/`, `~/.claude/skills/` and other hosts' skill folders. To give a
  skill to the Reckon agent, copy its folder into `.reckon/skills/`.
- A skill that fails validation is named in the log (`Skill "x" ignored — …`), never dropped silently.
- Learned skills (`.reckon/skills/<name>.md`) are a separate thing: Reckon writes them from runs that passed their
  gate, and they load only after you promote one.

### 🪝 Hooks

There are two kinds, and they guard different sessions.

**Engine hooks** wrap every tool call of the Reckon agent, in all three ports:

```js
// .reckon/hooks/no-lockfile.mjs
export async function toolExecuteBefore({ name, args }) {
  if (name === "write_file" && String(args.path).endsWith("package-lock.json")) return { block: "edit package.json instead" };
}
export async function toolExecuteAfter({ name, result }) { /* observe only */ }
```

- `toolExecuteBefore` can refuse a call (`{ block: "reason" }`, the model sees the reason) or replace its arguments
  (`{ args }`). `toolExecuteAfter` only observes.
- Off by default. `RECKON_HOOKS=1` loads `.reckon/hooks/*.mjs`; `RECKON_HOOKS=<absolute path>` loads your own folder.
- A hook is JavaScript running inside the engine, so a hook that came with a checkout loads only with a receipt for
  its current bytes: `reckon-companion trust add hook <file>`. Change the file and it is held again. A folder
  outside the workspace is yours and needs no receipt.
- A hook that throws is reported and skipped; it never stops the run.
- Other tools' hooks (`.claude/settings.json`, opencode plugins) are not run by the Reckon agent.

**Claude Code plugin hooks** guard your own Claude Code session:

| Hook | What it does | How to turn it on |
|---|---|---|
| `SessionStart`, `SessionEnd` | tie background jobs to the session, and clean up its jobs when it ends | always on |
| `Stop` | a review before Claude Code finishes | `/reckon:setup --enable-review-gate` |
| `PreToolUse` (Bash) | refuses catastrophic commands: the home folder, a drive root, credential stores | `RECKON_GUARD_BASH=1` |

### 🛡 One screen for everything that arrives with a checkout

`AGENTS.md`, rules and skill bodies are written by whoever published the repository, so each file is screened for
prompt-injection phrases first. A file that trips the screen is **skipped with a log line**, not injected. The run's
log names every rules source that shaped it. Hooks, promoted skills and `.mcp.json` servers also need a receipt under
`RECKON_PROJECT_TRUST=ask` (the default).

## 🩺 Troubleshooting

Something not quite right? Start here:

```mermaid
flowchart TD
    S["Something went wrong"] --> T{"Does the host list the Reckon tools?"}
    T -->|"no"| T1["Re-run the installer, then check mcp list"]
    T -->|"yes"| K{"Does setup report the key?"}
    K -->|"no"| K1["Set RECKON_API_KEY in the shell that starts the host"]
    K -->|"yes"| V{"What did the verdict say?"}
    V -->|"NOT DONE, gate RED"| R{"Same failure every loop?"}
    R -->|"yes"| R1["Fix the environment or gate command first"]
    R -->|"no"| R2["Resume with the gate output, or narrow the task"]
    V -->|"NOT DONE, a hold"| H1["Deliver what it names, or lift if it does not fit"]
    V -->|"PARTIAL"| P1["Read the PARTIAL report, then resume"]
```

| Symptom | Likely cause | What to do |
|---|---|---|
| Setup says the key is missing, or `reckon_setup` reports `ready: false` | The host does not see `RECKON_API_KEY`. | Set it in the shell you start the host from. On Windows, `setx` needs a new terminal. See [Install](02-install.md#-set-the-api-key). |
| `RECKON_API_KEY does not hold an API key` | Something else was pasted, for example a sentence from the clipboard. | Copy the key again, set it and start Reckon again. Nothing was sent to the model. |
| `reckon` is missing from `codex mcp list` or `opencode mcp list` | The installer did not register the server, or the OpenCode config is `.jsonc`. | Re-run the installer. For Codex, add the block from `mcp.example.toml`; for `opencode.jsonc`, add the printed block by hand. See [Codex CLI](10-codex.md#-troubleshooting) and [OpenCode](11-opencode.md#-troubleshooting). |
| The MCP server exits at once (engine not found) | The checkout moved. | Set `RECKON_COMPANION_ROOT` to the repository root or its `core/` folder, or use the self-contained archive. |
| The agent does not see an MCP server you configured | Servers are not forwarded unless named; a workspace server needs a trust receipt; workspace servers are not loaded while isolation is on. | Name it in `RECKON_MCP_SERVERS`, approve it with `trust add mcp <name>`, and check `trust list`. See [Safety and isolation](08-safety-and-isolation.md#-mcp-servers-and-web-access). |
| The gate stays red with the same failure every loop | Usually a setup problem, not the code. The loop stops after `RECKON_GATE_REPEAT_STOP` identical failures. | Run `--dry-run` to see whether each gate program is on `PATH`; trace steps with `RECKON_DEBUG_GATE=1`; use `--gate-baseline` to see which steps were red before the run. |
| A green-looking gate step is reported as a failure | The step ran 0 tests. | Point the gate at the real suite, or set `RECKON_GATE_ALLOW_ZERO_TESTS=1` for a chain that legitimately runs none. |
| The gate is red because of someone else's test | A known red test outside this task. | `--gate-allow-fail <pattern>`, or the steer line `ALLOW-FAIL: <pattern>` on a running job. See [Gates and methods](04-gates-and-methods.md#-allowing-a-known-red-test). |
| NOT DONE with a hold although the gate is green | A finish check fired, for example tests requested but none added. | Read the reason. Deliver what it names, or use the printed `RECKON_ALLOW_*` lift only when the check does not fit the task. See [Configuration](07-configuration.md#-completion-holds). |
| NOT DONE: the agent applied 0 edits, or NO-OP | Nothing changed on disk, or every edit was reverted. | Re-run with a narrower brief that names the exact file and target. |
| A gate step times out | The step limit is three times its last measured duration, at least 120 seconds. | Measure with `--gate-baseline`, or set `RECKON_GATE_STEP_TIMEOUT_MS`. See [Gates and methods](04-gates-and-methods.md#-gate-step-timeouts). |
| PARTIAL: stopped at the wall clock or iteration budget | The run hit `RECKON_RUN_TIMEOUT_MS` or its iteration budget. | Resume with `--resume-last` (engine CLI) or `--resume`; raise `--max-iterations` if the task really is that big. |
| PARTIAL: stopped at the cost cap | Recorded spend reached `RECKON_MAX_USD`. | Raise the cap and resume; the spend so far carries over. |
| The brief both targets and forbids a path | A self-contradicting brief stops with a question. | Answer with the steer line `ALLOW-PATH: <path>`. |
| A run warns about a `RECKON_*` variable | It is misspelled, mistyped, out of range or ineffective. | Run `help-config` to check your environment against the catalog. |
| `serve` stops with `serve-already-running` | Another service already runs for this state folder. | Use that one (its port is in the message and in `<state>/serve/serve.json`), or stop it first. |
| An A2A call gets HTTP 401, or JSON-RPC −32009 | No or wrong `Authorization: Bearer <token>`; or no `A2A-Version: 1.0` header. | Read the token from `<state>/serve/token` and send both headers. |
| An A2A task is refused with −32602 naming `RECKON_SERVE_WORKSPACES` | Its `cwd` is outside the allow-list. | Start the service with `--workspace` for that repository. |
| Service jobs fail at once | The service's environment has no `RECKON_API_KEY`. | Set the key in the shell (or user environment) the service starts from; `serve autostart status` warns about it. |
| The dashboard says "Signed out" | The session ended (12 idle hours) or the service restarted. | Run `serve open` again for a fresh one-time link. |

## ❓ FAQ

**Do I have to give a gate?**
No, but it's the heart of Reckon. Without one, a write run may run one inferred project check afterwards
(`RECKON_AUTO_VERIFY`), and a DONE line says nothing objective proves the run.

**Can a scanner fail my run?**
No. Scanner findings are advisory and never change the verdict on their own.

**My tests pass. Why is the run NOT DONE?**
A finish hold fired, or a check beyond the gate failed (a held-out gate, an edited oracle test). The verdict line
names the reason and any lift.

**Is Reckon a sandbox?**
Not by default. On Linux, `RECKON_ISOLATION=required` adds a verified OS boundary. Windows isolation is
experimental, and macOS has no backend.

**What leaves my machine?**
The task text, the files and command output the agent reads, and its conversation with the model, sent to the
provider you configure. Reckon has no telemetry. See [Privacy](../../PRIVACY.md).

**Can I use another provider?**
Yes. Set `RECKON_BASE_URL` to an OpenAI-compatible endpoint, pass its model id with `--model`, and set the three
`RECKON_PRICE_*` variables so cost estimates fit. On Alibaba Cloud Model Studio (Qwen) also set `RECKON_AUX_MODEL`,
for example `qwen3.8-flash`.

**Where does Reckon keep its files?**
Project memory and run reports live in `.reckon/` in the workspace. Jobs, threads and trust receipts live outside it,
in the host's plugin data directory or the OS temp directory. See
[Architecture](09-architecture.md#-where-state-lives).

**Can I correct a run without starting over?**
Yes. `/reckon:steer` sends a correction that the job picks up at its next iteration boundary.

**How do I see every setting?**
`node core/scripts/reckon-companion.mjs help-config` lists the catalog and checks your current environment.

**Can another agent use Reckon without Claude Code, Codex or OpenCode?**
Yes. `reckon serve` speaks A2A 1.0, so any A2A client can discover it at `/.well-known/agent-card.json` and send it
tasks with the token. See [Reckon as a service](17-a2a-and-serve.md).

**Can I reach the dashboard from another computer?**
No, on purpose. The service listens on `127.0.0.1` only and refuses requests for any other host name.

## 🔗 See also

- [User guide](14-user-guide.md) — a walk through everyday use, step by step.
- [Cookbook](16-cookbook.md) — ready-made recipes for common tasks.
- [Configuration](07-configuration.md) — every `RECKON_*` setting with its default.
- [Safety and isolation](08-safety-and-isolation.md) — the guards, project trust and their limits.
- [Gates and methods](04-gates-and-methods.md) — gates, methods, tiers and orchestration in depth.
- [Features](12-features.md) — every feature on one page.
- [Reckon as a service](17-a2a-and-serve.md) — A2A, the dashboard, the tray and autostart.
