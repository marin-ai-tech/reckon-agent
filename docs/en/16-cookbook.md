# Cookbook

<img src="../assets/pets/pet-dog-working.png" alt="A pixel dog at work" width="64" height="64" align="right">

Welcome to the kitchen! This page is a set of short, copy-paste recipes for situations you'll actually run into:
a red test, a new feature, a branch you want a second opinion on, a CI job. Each recipe says when to reach for it,
gives you the command for Claude Code (`/reckon:rescue ...`) and for the engine CLI
(`node core/scripts/reckon-companion.mjs ...`), and tells you what you get back. Where Codex CLI or OpenCode can do
the same thing, you'll find that too. Pick a recipe, swap in your own paths and commands, and off you go.

A few things hold for every recipe:

- `RECKON_*` settings are environment variables. Set them in the shell that launches your host (Claude Code, Codex
  CLI, OpenCode or your CI job), and every host picks them up.
- In Codex CLI and OpenCode you call the same MCP tool, `reckon_rescue` (OpenCode lists it as
  `reckon_reckon_rescue`). In OpenCode, `/reckon-rescue <request>` calls it for you.
- Every write run ends with a verdict: **DONE**, **NOT DONE** or **PARTIAL**. See
  [How a run ends](01-overview.md#-how-a-run-ends).

## 📑 Recipes

- [Fix a failing test](#-fix-a-failing-test)
- [Add a feature test-first](#-add-a-feature-test-first)
- [Reproduce and fix a bug](#-reproduce-and-fix-a-bug)
- [Pass several checks at once](#-pass-several-checks-at-once)
- [Let Reckon pick the gate](#-let-reckon-pick-the-gate)
- [Quick run or deep run](#-quick-run-or-deep-run)
- [Plan first and cap the spend](#-plan-first-and-cap-the-spend)
- [Run in the background and steer it](#-run-in-the-background-and-steer-it)
- [Hand tasks to Reckon from another agent](#-hand-tasks-to-reckon-from-another-agent)
- [Turn a GitHub issue into a pull request](#-turn-a-github-issue-into-a-pull-request)
- [Watch your runs on a dashboard](#-watch-your-runs-on-a-dashboard)
- [Get a nudge from the tray](#-get-a-nudge-from-the-tray)
- [Start Reckon at logon](#-start-reckon-at-logon)
- [Check that everything is set up](#-check-that-everything-is-set-up)
- [Connect another agent with its own token](#-connect-another-agent-with-its-own-token)
- [Throw more compute at a hard task](#-throw-more-compute-at-a-hard-task)
- [Work in an isolated worktree](#-work-in-an-isolated-worktree)
- [Keep files off-limits](#-keep-files-off-limits)
- [Review a branch before a PR](#-review-a-branch-before-a-pr)
- [Make slow code faster](#-make-slow-code-faster)
- [Research with a cited brief](#-research-with-a-cited-brief)
- [Use it in CI](#-use-it-in-ci)
- [Use another OpenAI-compatible provider](#-use-another-openai-compatible-provider)

Not sure where to start? Follow the arrows:

```mermaid
flowchart TD
    Q["What do you want to do?"] --> FIX["Fix something"]
    Q --> BUILD["Build something"]
    Q --> CHECK["Check work"]
    Q --> RUN["Control the run"]
    Q --> SVC["Run Reckon as a service"]
    FIX --> R1["Fix a failing test"]
    FIX --> R3["Reproduce and fix a bug"]
    FIX --> R13["Make slow code faster"]
    BUILD --> R2["Add a feature test-first"]
    BUILD --> R9["Throw more compute at a hard task"]
    BUILD --> R14["Research with a cited brief"]
    CHECK --> R4["Pass several checks at once"]
    CHECK --> R5["Let Reckon pick the gate"]
    CHECK --> R12["Review a branch before a PR"]
    CHECK --> R15["Use it in CI"]
    RUN --> R6["Quick run or deep run"]
    RUN --> R7["Plan first and cap the spend"]
    RUN --> R8["Run in the background and steer it"]
    RUN --> R10["Work in an isolated worktree"]
    RUN --> R11["Keep files off-limits"]
    RUN --> R16["Use another provider"]
    SVC --> R17["Hand tasks from another agent"]
    SVC --> R18["Watch runs on a dashboard"]
    SVC --> R19["Get a nudge from the tray"]
    SVC --> R20["Start Reckon at logon"]
    SVC --> R21["Check that everything is set up"]
    SVC --> R22["Connect another agent with its own token"]
```

## 🧪 Fix a failing test

**When:** a test is red and you know the command that shows it.

```text
/reckon:rescue --until "pytest -q tests/test_tz.py" "fix the failing test in tests/test_tz.py"
```

```bash
node core/scripts/reckon-companion.mjs task --write --until "pytest -q tests/test_tz.py" "fix the failing test in tests/test_tz.py"
```

Codex / OpenCode: `reckon_rescue` with `task` and `until: "pytest -q tests/test_tz.py"`, or in OpenCode just
`/reckon-rescue fix tests/test_tz.py, check with pytest -q tests/test_tz.py`.

**What happens:** the agent edits, the gate runs, and if it's still red the agent gets the output and tries again,
until it passes or the loop budget runs out. You get **DONE** only when the command exits 0 against the final files.

💡 **Tip:** name real file paths in the task. The engine reads your disk, not your editor's open tabs.

## 🌱 Add a feature test-first

**When:** you're adding new behaviour and want a test that pins it.

```text
/reckon:rescue --method tdd --until "npm test" "add a token-bucket rate limiter to api/client.ts"
```

```bash
node core/scripts/reckon-companion.mjs task --write --method tdd --until "npm test" "add a token-bucket rate limiter to api/client.ts"
```

Codex / OpenCode: `reckon_rescue` with `method: "tdd"` and `until: "npm test"`.

**What happens:** the agent writes the covering test first, then the code. When the green gate rests on a test the
agent wrote, a small mutation probe checks that the test really pins the change.

## 🐛 Reproduce and fix a bug

**When:** you have a bug report. Use `reproduce` when there's no failing test yet, and `bugfix` when there is one.

```text
/reckon:rescue --method reproduce --until "npm test" "dates before 1970 render as NaN in src/format.ts"
/reckon:rescue --method bugfix --until "pytest -q tests/test_parse.py" "fix the failing test_parse_timezone"
```

```bash
node core/scripts/reckon-companion.mjs task --write --method reproduce --until "npm test" "dates before 1970 render as NaN in src/format.ts"
node core/scripts/reckon-companion.mjs task --write --method bugfix --until "pytest -q tests/test_parse.py" "fix the failing test_parse_timezone"
```

Codex / OpenCode: `reckon_rescue` with `method: "reproduce"` or `method: "bugfix"`.

**What happens:** with `reproduce` the agent writes its own reproduction and sees it fail before it fixes anything.
With `bugfix` it reproduces against your existing failing test, and that test stays read-only, so the fix can't
"pass" by editing it.

💡 **Tip:** add `RECKON_LUCKY_PASS_CHECK=1`. On a green result Reckon reverts the change and re-runs the gate; if it
still passes, you learn the gate never exercised the fix.

## 🔗 Pass several checks at once

**When:** "done" means lint, tests and build all pass, in that order.

```text
/reckon:rescue --until-all "lint=npm run lint" --until-all "test=npm test" --until-all "build=npm run build" "migrate the config loader to zod"
```

```bash
node core/scripts/reckon-companion.mjs task --write \
  --until-all "lint=npm run lint" --until-all "test=npm test" --until-all "build=npm run build" \
  "migrate the config loader to zod"
```

Codex / OpenCode: `reckon_rescue` with `until_all: ["lint=npm run lint", "test=npm test", "build=npm run build"]`.

**You get:** steps that run in order and stop at the first failure. The agent works against that step, and the
footer shows each step's result.

💡 **Tip:** a quick one-liner works too: `--until "npm run lint && npm test"`. The named chain just gives you a
clearer footer.

## 🤖 Let Reckon pick the gate

**When:** you don't want to spell out the test command, or you're in an unfamiliar repository.

```text
/reckon:rescue --gate-preset auto "add input validation to the signup handler"
```

```bash
node core/scripts/reckon-companion.mjs task --write --gate-preset auto "add input validation to the signup handler"
```

**What happens:** Reckon reads the project (npm, pytest, Cargo, Go, Maven, Gradle and more) and uses the test command
it finds. It also measures the gate once before the run, so you see what was already red. In a monorepo with several
candidates it refuses rather than guesses.

Codex / OpenCode: the MCP tool's `gate_preset` takes the named presets `test`, `tests`, `lint`, `build` and
`typecheck`, not `auto`. Pass `until` with your command instead.

## ⚡ Quick run or deep run

**When:** a mechanical one-liner deserves less, a tricky change deserves more.

```text
/reckon:rescue --tier quick "rename getUser to fetchUser in src/api.ts"
/reckon:rescue --tier deep --until "npm test" "rework the retry logic in src/http.ts"
```

```bash
node core/scripts/reckon-companion.mjs task --write --tier quick "rename getUser to fetchUser in src/api.ts"
node core/scripts/reckon-companion.mjs task --write --tier deep --until "npm test" "rework the retry logic in src/http.ts"
```

Codex / OpenCode: `reckon_rescue` with `tier: "quick"`, `"deep"`, `"campaign"` or `"auto"`.

**You get:** a whole configuration in one word. `quick` is flash with thinking off; `deep` is pro with maximum
thinking plus the plan and review panels; `campaign` adds best-of-3 with judges; `auto` decides from the task.

💡 **Tip:** not sure? `--auto` lets the engine infer the flags from your task text, and an explicit flag you pass
always wins.

## 💰 Plan first and cap the spend

**When:** you want to see what a run would do, or put a hard ceiling on what it may cost.

```bash
node core/scripts/reckon-companion.mjs advise "fix the flaky login test"
node core/scripts/reckon-companion.mjs task --write --dry-run --until "npm test" "fix the flaky login test"
RECKON_MAX_USD=2 node core/scripts/reckon-companion.mjs task --write --until "npm test" "fix the flaky login test"
```

Codex / OpenCode: `reckon_advise` with `task` returns the recommended flags. `RECKON_MAX_USD` works in every host
once it's in the environment the host runs in.

**What happens:**

- `advise` recommends flags for the task, with the reason for each.
- `--dry-run` resolves everything the run would use and prints it, with no model call and no writes: the tier, the
  gate chain and whether each program is on `PATH`, protected paths, the endpoint and the account balance. It exits
  1 if something is wrong, such as a missing gate program.
- `RECKON_MAX_USD` stops new model requests once the recorded spend reaches the cap. The run keeps its edits and
  ends **PARTIAL** with `cost-limit`.

## 🌙 Run in the background and steer it

**When:** the task will take a while and you'd like your session back.

```text
/reckon:rescue --background --until "npm test" "split src/server.ts into routes and handlers"
/reckon:status
/reckon:steer keep the public exports of src/server.ts unchanged
/reckon:result
```

```bash
node core/scripts/reckon-companion.mjs task --write --background --until "npm test" "split src/server.ts into routes and handlers"
node core/scripts/reckon-companion.mjs watch <job-id>
node core/scripts/reckon-companion.mjs steer <job-id> "keep the public exports of src/server.ts unchanged"
node core/scripts/reckon-companion.mjs result <job-id>
```

Codex / OpenCode: `reckon_rescue` with `background: true`, then `reckon_status`, `reckon_steer` (`message`) and
`reckon_result`. In OpenCode: `/reckon-status`, `/reckon-steer`, `/reckon-result`.

**What happens:** a steer is picked up at the next iteration boundary and ranks above the original brief where they
disagree. It's much cheaper than cancelling and starting over.

💡 **Tip:** two steer lines are special. `ALLOW-FAIL: <pattern>` lets a named failing test through the gate, and
`ALLOW-PATH: <path>` lifts a path the brief both targets and forbids.

## 🛰 Hand tasks to Reckon from another agent

**When:** an orchestrator, a chat bot or any A2A client should be able to give Reckon work, and get a real verdict
back.

```bash
node core/scripts/reckon-companion.mjs serve --workspace /path/to/repo
```

From the client, discover the card, then send a message with the token:

```bash
curl -s http://127.0.0.1:7710/.well-known/agent-card.json
TOKEN=$(cat "$CLAUDE_PLUGIN_DATA/state/serve/token")
curl -s http://127.0.0.1:7710/a2a/v1 \
  -H "Authorization: Bearer $TOKEN" -H "A2A-Version: 1.0" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"SendMessage","params":{"message":{
        "messageId":"m1","role":"ROLE_USER","parts":[{"text":"Fix the failing slugify tests"}],
        "metadata":{"reckon":{"until":"npm test"}}}}}'
```

On Windows PowerShell:

```powershell
$t = (Get-Content -Raw "$env:TEMP\reckon-companion\serve\token").Trim()
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:7710/a2a/v1 -Headers @{Authorization="Bearer $t"; "A2A-Version"="1.0"} -ContentType "application/json" -Body '{"jsonrpc":"2.0","id":1,"method":"SendMessage","params":{"message":{"messageId":"m1","role":"ROLE_USER","parts":[{"text":"Fix the failing slugify tests"}],"metadata":{"reckon":{"until":"npm test"}}}}}'
```

**What happens:** the call waits and returns a `task` in `TASK_STATE_COMPLETED` (DONE) or `TASK_STATE_FAILED`
(NOT DONE), with a `report` and a `verdict` artifact. If the run asks something, you get `TASK_STATE_INPUT_REQUIRED`;
answer with another `SendMessage` carrying the same `taskId`. For a review, send `"metadata":{"reckon":{"skill":"review"}}`;
for a long task, add `"configuration":{"returnImmediately":true}` and poll `GetTask`, or use `SendStreamingMessage`.

💡 **Tip:** with more than one allowed workspace, name it: `"metadata":{"reckon":{"cwd":"/path/to/repo"}}`.

## 📋 Turn a GitHub issue into a pull request

**When:** the issue is small and clear, and you have a check that proves it is solved.

```bash
node core/scripts/reckon-companion.mjs board configure --cwd /path/to/repo --repo owner/name --check tests="npm test"
node core/scripts/reckon-companion.mjs board take 12 --cwd /path/to/repo
```

**What happens:** the running service works on issue 12 in its own worktree. If the check passes, you get a pull request
to review; if it doesn't, the issue says why. Setup, the label rule and the limits:
[Work from a GitHub board](18-github-board.md).

## 🧩 Split a big job into an epic

**When:** the job needs several pull requests, and later tasks depend on what earlier ones find out.

1. On GitHub, create the epic and add the tasks as its sub-issues. Mark a task as blocked by the one it needs.
2. Take the first task, review its pull request and merge it:

```bash
node core/scripts/reckon-companion.mjs board take 2 --cwd /path/to/repo
```

3. Read the findings on the epic's issue. Correct one with a comment if you know better:

```text
/note fact #2 replaces 2841
Amounts are in cents only since 2024.
```

4. Take the next task. It gets the findings that still hold.

**What happens:** each task starts with what the earlier ones learned. The whole story with an example:
[Share knowledge across an epic](19-github-epics.md).

## 📊 Watch your runs on a dashboard

**When:** you'd like to see what the service is doing, read a live log, or answer a question without a terminal.

```bash
node core/scripts/reckon-companion.mjs serve open
```

**What happens:** your browser opens on the Overview with a one-time sign-in link. **Jobs** lists every run; a job's
page shows what it was asked, what came of it, the live log and the events, with buttons to answer, steer or
cancel. **Metrics** shows a week
or a month of runs and cost.

![A job page in the dashboard: the task, and the result DONE with the npm test gate green](../assets/serve/dashboard-job.png)

💡 **Tip:** `serve open --print` prints the link instead, handy over a remote desktop; it works once, for one minute.

## 🔔 Get a nudge from the tray

**When:** runs take a while and you don't want to keep checking.

```powershell
powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File tray\windows\reckon-tray.ps1
```

**What happens:** a pixel pet appears next to the clock: a fox while a run works, an owl when one waits for your
answer, a dog when it's done. You get one notification per finished run and per question, titled with the task and
saying what came of it; clicking it opens that job in the dashboard. Right-click for the menu: open the dashboard, cancel a running job, pause new tasks, stop
or start the service.

💡 **Tip:** on Linux, `python3 tray/linux/reckon-tray.py --check` tells you whether the tray can run there.

## ⏰ Start Reckon at logon

**When:** you use the service every day and want it (and the tray) there after a restart.

```bash
node core/scripts/reckon-companion.mjs serve autostart enable --workspace /path/to/repo
node core/scripts/reckon-companion.mjs serve autostart status
```

Or tick **Start with Windows** in the tray's menu.

**What happens:** a logon task (Windows), a systemd user unit (Linux) or a launch agent (macOS) starts the service
with your allow-list. The key is never written into it: keep `RECKON_API_KEY` in your user environment, and `status`
warns if it can't see it. `serve autostart disable` removes it all again.

💡 **Tip:** add `--print` to see exactly what would be installed before you install it.

## 🩺 Check that everything is set up

**When:** you've just started the service, or you want to see why something isn't working, without guessing.

```bash
node core/scripts/reckon-companion.mjs serve doctor
```

The quick check skips the provider call:

```bash
node core/scripts/reckon-companion.mjs serve doctor --quick
```

**What happens:** each line says `ok`, `warn`, `fail` or `skipped`, why, and how to fix it. The full check makes two
free requests to the provider; `--quick` does not. If the service is running, the same report is on the dashboard's
**Health** page (and **Self-check** in the tray). It exits 1 when something fails. The key and the token never appear.

💡 **Tip:** while a check fails, the Overview points you to **Setup**, which walks through the self-check, workspaces,
start at logon, and a read-only trial run.

## 🪪 Connect another agent with its own token

**When:** a second agent should send Reckon work, and you don't want to hand it the owner token.

```bash
node core/scripts/reckon-companion.mjs serve clients add ci-bot
node core/scripts/reckon-companion.mjs serve clients list
```

**What happens:** the token (`rkc_…`) is printed once and stored only as a hash. It opens A2A and nothing else (not
the dashboard or `/api/*`). The **Agents** page shows the card URL on every address and copy-ready calls; the jobs
list and `serve.log` name the client, never the token.

💡 **Tip:** if that token leaks, revoke it with `serve clients revoke <id>` or on the **Agents** page, instead of
rotating the owner token. The owner token keeps working.

## 🏆 Throw more compute at a hard task

**When:** a task keeps failing on a single attempt, or it's too big for one context.

```bash
# Best-of-N: five independent attempts, the gate picks the winner
RECKON_SAMPLES=5 node core/scripts/reckon-companion.mjs task --write --until "pytest -q tests/test_tz.py" "fix the DST off-by-one in the scheduler"

# Sub-tasks: split into up to six pieces, each in a fresh context
RECKON_SUBTASKS=3 node core/scripts/reckon-companion.mjs task --write --until "npm test" "add CSV, JSON and XML exporters to src/export/"
```

In Claude Code, set the variable before you start the session and use `/reckon:rescue` as usual. Codex and OpenCode
read it from their environment too.

**What happens:** with `RECKON_SAMPLES` (up to 8), each attempt runs in its own worktree and only the gate-passing
winner's diff lands on your tree. With `RECKON_SUBTASKS` (up to 6), only a short summary is carried from one sub-task
to the next.

💡 **Tip:** best-of-N needs a gate and a clean tracked tree. If the preconditions aren't met, Reckon runs once and
says so in the footer. Add `RECKON_JUDGES=on` to check several passing candidates for reward hacking.

## 🌳 Work in an isolated worktree

**When:** you want to keep your working copy untouched while Reckon works.

```bash
node core/scripts/reckon-companion.mjs task --write --worktree --until "npm test" "upgrade the router to v6"
node core/scripts/reckon-companion.mjs task --write --worktree --carry --setup "npm ci" --until "npm test" "upgrade the router to v6"
```

In Claude Code, Codex and OpenCode, set `RECKON_WORKTREE=1` in the environment instead.

**You get:** a worktree on the branch `reckon/<job-id>`, kept after the run. The footer names the path and the
branch; merge it or remove it when you're ready. `--carry` brings your uncommitted changes along, and `--setup`
prepares the tree before any model request.

💡 **Tip:** to continue a stopped run, point it at the worktree with `--cwd <worktree>`.

## 🔒 Keep files off-limits

**When:** some files must not change, whatever the agent thinks.

```bash
node core/scripts/reckon-companion.mjs task --write --forbidden "migrations/,package-lock.json" --until "npm test" "speed up the user query"
```

In any host: `RECKON_FORBIDDEN_PATHS="migrations/ package-lock.json"` in the environment.

**What happens:** the agent can never write those paths, and nothing in the task text lifts the ban. For files that
judge the work, such as a probe or an oracle, use `RECKON_PROTECT_PATHS`: a change to them by any route fails the
run.

## 👀 Review a branch before a PR

**When:** you want a second pair of eyes before you open a pull request.

```text
/reckon:review --base main
/reckon:adversarial-review --base main is the caching layer the right call here?
```

```bash
node core/scripts/reckon-companion.mjs review --base main
node core/scripts/reckon-companion.mjs adversarial-review --base main "is the caching layer the right call here?"
```

Codex / OpenCode: `reckon_review` with `base: "main"`, or `reckon_adversarial_review` with `base` and `focus`. In
OpenCode: `/reckon-review main` and `/reckon-adversarial-review`.

**You get:** a read-only review. `review` looks for problems in the change; `adversarial-review` challenges the
approach, the design choices and the assumptions. Every cited file and line is checked against the real tree.

💡 **Tip:** for a panel of parallel critics, set `RECKON_REVIEW_PANEL=on` (or `panel: "on"` on the Codex tool).

## 🚀 Make slow code faster

**When:** something is slow and you want a real, measured improvement.

```text
/reckon:rescue --method optimize --until "pytest tests/test_import_perf.py" "speed up the CSV import"
```

```bash
node core/scripts/reckon-companion.mjs task --write --method optimize --until "pytest tests/test_import_perf.py" "speed up the CSV import"
```

Codex / OpenCode: `reckon_rescue` with `method: "optimize"`.

**What happens:** the agent profiles, optimizes the real hotspot and measures again. A run that never ran a
profiler is **NOT DONE**, so you don't get a guess dressed up as a speed-up.

💡 **Tip:** for a noisy benchmark gate, `--method measure` is built for exactly that.

## 📚 Research with a cited brief

**When:** you need to understand an approach before you build it.

```bash
node core/scripts/reckon-companion.mjs research --out docs/rate-limiting.md "token bucket vs sliding window for an API gateway"
node core/scripts/reckon-companion.mjs research --implement --until "npm test" "token bucket vs sliding window for an API gateway"
```

This one is engine CLI only; run it from any host's shell.

**You get:** a Markdown brief with sources, built over several search and critique rounds (`--rounds`), with each
claim checked against its sources. `--implement` then builds from the brief under your gate.

💡 **Tip:** research needs web search: set `RECKON_TAVILY_KEY` or `RECKON_KEENABLE_KEY`, or forward a search MCP
server.

## 🏭 Use it in CI

**When:** you want Reckon to run headless and let the pipeline decide from the result.

```bash
node core/scripts/reckon-companion.mjs task --write --method tdd --until "npm test" "<task>"
```

**What happens:** the exit code is the verdict: 0 for **DONE**, non-zero for **NOT DONE** or **PARTIAL**. Your CI
step passes or fails on it, no parsing needed.

💡 **Tip:** pair it with `RECKON_MAX_USD` so a runaway job can't surprise you, and with `RECKON_EVAL_MODE=1` for
benchmarks, so the agent can't fetch a published fix instead of solving the task.

## 🔌 Use another OpenAI-compatible provider

**When:** you'd like to run Reckon against a different endpoint.

```bash
export RECKON_BASE_URL="https://your-provider.example/v1"
export RECKON_API_KEY="<your key for that provider>"
node core/scripts/reckon-companion.mjs task --write --model <model-id> --until "npm test" "<task>"
```

```text
/reckon:rescue --model <model-id> --until "npm test" "<task>"
```

Codex / OpenCode: `reckon_rescue` with `model: "<model-id>"`, with `RECKON_BASE_URL` in the host's environment.

**What happens:** every request goes to that endpoint with the model id you name.

💡 **Tip:** if you also set `RECKON_MAX_USD`, give the model a price with the `RECKON_PRICE_*` trio; without a
trusted price a capped run stops with `cost-unknown`.

## 🔗 See also

- [User guide](14-user-guide.md) — the everyday loop, step by step.
- [Handbook](15-handbook.md) — the ideas behind the recipes, troubleshooting and FAQ.
- [Commands](03-commands.md) — every command and its flags.
- [Gates and methods](04-gates-and-methods.md) — gates, methods, tiers and orchestration in depth.
- [Configuration](07-configuration.md) — every `RECKON_*` setting with its default.
- [Safety and isolation](08-safety-and-isolation.md) — protected paths, worktrees and trust.
- [Codex CLI](10-codex.md) and [OpenCode](11-opencode.md) — the MCP tools and their arguments.
- [Reckon as a service](17-a2a-and-serve.md) — A2A, the dashboard, the tray and autostart in full.
