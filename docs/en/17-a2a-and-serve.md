# 🛰 Reckon as a service: A2A, dashboard and tray

<img src="../assets/pets/pet-cat-waiting.png" alt="A pixel cat waiting for work" width="64" height="64" align="right">

Sometimes you'd like Reckon to just *be there*, quietly waiting for work: another agent hands it a task, you glance
at a page to see how things are going, and a little pet next to the clock tells you when a run is done or needs an
answer. That's what `serve` is for. 🐾

`reckon serve` keeps Reckon running in the background on your own machine. Other agents talk to it over the
[A2A protocol](https://a2a-protocol.org/latest/specification/) (version 1.0), and a small dashboard shows status,
jobs, logs, events and cost. Nothing new runs the work: every task the service starts is an ordinary
`task --background` job (or a review job), so `status`, `watch`, `events` and `cancel` see it as usual.

## 📑 On this page

- [How it fits together](#-how-it-fits-together)
- [Install it in one click](#-install-it-in-one-click)
- [Start the service](#-start-the-service)
- [Send it work over A2A](#-send-it-work-over-a2a)
- [The dashboard](#-the-dashboard)
- [The pet](#-the-pet)
- [The tray](#-the-tray)
- [Telegram notifications](#-telegram-notifications)
- [The daily budget](#-the-daily-budget)
- [Start at logon](#-start-at-logon)
- [Setup, self-check and agents](#-setup-self-check-and-agents)
- [Help centre and assistant](#-help-centre-and-assistant)
- [The local API](#-the-local-api)
- [Safety](#-safety)
- [Limits](#-limits)

## 🧩 How it fits together

```mermaid
sequenceDiagram
    participant C as Another agent (A2A client)
    participant S as reckon serve (127.0.0.1)
    participant J as Background job
    participant Y as You (dashboard, tray)
    C->>S: GET /.well-known/agent-card.json
    C->>S: SendMessage (Bearer token)
    S->>J: start it in an allowed workspace
    J-->>S: job record, question, events
    S-->>C: SUBMITTED → WORKING → COMPLETED / FAILED
    S-->>Y: live log, events, a notification when it ends
    Note over C,S: INPUT_REQUIRED: the client answers with a message on the same task
```

## 📦 Install it in one click

Not a developer, or just want it running? Each release has a package per system: `reckon-serve-<version>-windows-x64.zip`,
`-macos-arm64.zip` and `-macos-x64.zip`. Each one brings its own checked copy of Node.js, so there's nothing else to
install, and none of them needs administrator rights.

1. Unzip it and open the `Reckon` folder.
2. **Windows:** double-click `Install.cmd` (if SmartScreen appears: *More info* → *Run anyway*).
   **macOS:** right-click `Install.command` → *Open* (the package is unsigned, so Gatekeeper asks first).
3. The installer asks for a workspace (a git repository you work in) and your API key. Both are optional. The key is
   typed hidden and kept as your user variable `RECKON_API_KEY` on Windows or in the login Keychain on macOS, never in
   a file. On Windows that user variable stops OS isolation (`RECKON_ISOLATION`) from starting commands; see
   [Install](02-install.md#-set-the-api-key).
4. It turns on start at logon, starts the service (and the tray on Windows), runs the self-check and opens the
   dashboard on **Setup**. On Windows you also get a **Reckon** icon on the desktop that opens the dashboard.

It lives in `%LOCALAPPDATA%\Programs\Reckon` or `~/Library/Application Support/Reckon`. Run the new package's
installer to upgrade: your jobs, tokens and key stay, and one previous version is kept. `Uninstall.cmd` /
`Uninstall.command` in that folder removes it, and asks before it removes the key or your data.

## 🚀 Start the service

```bash
node core/scripts/reckon-companion.mjs serve --workspace /path/to/your/repo
```

- The service listens on `127.0.0.1:7710` and nowhere else. Pick another port with `--port <n>` or
  `RECKON_SERVE_PORT` (`--port 0` picks a free one).
- `--bind <ip>` (repeatable, or `RECKON_SERVE_BIND`) adds a listener on a private address on the same port, for a
  client on the same host that cannot reach loopback, such as a container on the Docker bridge
  (`--bind 172.17.0.1`). It serves the Agent Card and A2A only; see [the extra address](#-the-extra-address---bind).
- `--workspace` can be repeated. Without it, the list comes from `RECKON_SERVE_WORKSPACES` (separated by `:` on
  Linux and macOS, `;` on Windows). A task for any other folder is refused before anything starts.
- The first start creates a random token in `<state>/serve/token`, readable only by you. `<state>` is
  `$CLAUDE_PLUGIN_DATA/state`, or `reckon-companion` in your temp folder. The token is never printed and never logged.
- `<state>/serve/serve.json` says where the service is (`pid`, `port`, `startedAt`, `version`). A second `serve`
  while one runs stops with `serve-already-running` and the running port.
- Stop it with Ctrl+C (or **Stop service** in the tray). Running jobs keep going, and the next start picks their
  tasks up again, queue included.

Good to know: the service starts jobs with its own environment, so `RECKON_API_KEY` must be set in the shell you
start it from.

## 🤝 Send it work over A2A

The Agent Card at `/.well-known/agent-card.json` is public, so a client can discover the service. Everything else
needs `Authorization: Bearer <token>` and the header `A2A-Version: 1.0`.

```bash
TOKEN=$(cat "$CLAUDE_PLUGIN_DATA/state/serve/token")
curl -s http://127.0.0.1:7710/a2a/v1 \
  -H "Authorization: Bearer $TOKEN" -H "A2A-Version: 1.0" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"SendMessage","params":{"message":{
        "messageId":"m1","role":"ROLE_USER","parts":[{"text":"Fix the failing slugify tests"}],
        "metadata":{"reckon":{"until":"npm test"}}}}}'
```

The answer is a `task`. By default the call waits until the task finishes or asks a question; with
`"configuration":{"returnImmediately":true}` it returns at once and you follow up with `GetTask`.

### Skills and arguments

The card lists three skills: `rescue` (the default), `review` and `adversarial-review`. Arguments ride in
`message.metadata.reckon` (or in one `data` part `{"reckon": {...}}`). An unknown argument is refused by name, so a
typo never silently changes a run.

| Field | Meaning | Default |
|---|---|---|
| `skill` | `rescue`, `review` or `adversarial-review` | `rescue` |
| `cwd` | Absolute path of an allowed workspace | the only allowed workspace, if there is exactly one |
| `until` | A command; the rescue keeps working until it passes | none |
| `untilAll` | `{name: command}`, up to 8 steps | none |
| `method`, `tier`, `model`, `effort` | As the CLI flags | engine defaults |
| `readOnly` | A rescue that writes nothing (not with `until`) | `false` |
| `base` | Review: the base ref | working tree |
| `focus` | Review: extra focus text (the message text counts too) | none |

### How states map

| Job | A2A `TaskState` |
|---|---|
| waiting for its workspace, or queued | `TASK_STATE_SUBMITTED` |
| running | `TASK_STATE_WORKING` |
| running and waiting for your answer | `TASK_STATE_INPUT_REQUIRED` |
| completed (DONE) | `TASK_STATE_COMPLETED` |
| failed, including NOT DONE | `TASK_STATE_FAILED` |
| cancelled | `TASK_STATE_CANCELED` |

A finished task carries two artifacts: `report` (the run's text) and `verdict` (data: `done`, the named `reasons`,
`gate`, `changedFiles`, `edits`, `iterations`, `costUsdEst`). A2A has no "honest partial" state, so NOT DONE is `FAILED`, and
the verdict says why.

### Questions, steering and cancel

- When the run asks something, the task becomes `TASK_STATE_INPUT_REQUIRED` and its status message holds the
  question, the options and the suggested answer. Reply with `SendMessage` on the same `taskId` and `contextId`; the
  text is the answer, and the run carries on.
- A message to a running task that isn't waiting for an answer is steering: the run reads it at its next step.
- `CancelTask` stops a task that hasn't started at once, and a running one through the usual verified `cancel`.

### Streams

`SendStreamingMessage` and `SubscribeToTask` answer with `text/event-stream`: the `task` first, then status updates,
then the `report` and `verdict` artifacts, then the final status. The stream closes when the task finishes or asks a
question. Model messages are not streamed, and every text is redacted.

Also there: `GetTask` (with `historyLength`) and `ListTasks` (filters `contextId`, `status`,
`statusTimestampAfter`; pages of 1–100). Push notifications are not offered (−32003), and there is no extended card
(−32004).

## 📊 The dashboard

The dashboard is a small page the service serves itself, with nothing loaded from anywhere else. Open it with:

```bash
node core/scripts/reckon-companion.mjs serve open
```

Your browser opens with a one-time sign-in link. It works once, for one minute, and becomes a session cookie that
scripts on the page can't read; the token itself never reaches the browser. `--print` prints the link instead of
opening it.

**Overview** — the service, the queue, today's verdicts and cost, and what needs you. **Pause new tasks** stops the
service from starting anything new; running jobs finish normally, and new tasks wait until you resume.

![The dashboard overview: the service is running, three runs done today, cost known](../assets/serve/dashboard-overview.png)

**Jobs** — every job, filtered by workspace, state and origin (A2A or started locally). Each row says what the job
was asked and, once it ended, what came of it in one line: the verdict, then the gate, the changed files and the
cost, then the first NOT DONE reason or what the run said it did.

![The jobs list: three A2A jobs, each with its task and its result line](../assets/serve/dashboard-jobs.png)

**A job** — its state, workspace, time and verdict; the **Task** (the A2A message or the prompt, the checks it must
pass and whether it may write) and, once it ends, the **Result** (the verdict and its reasons, the gate, the changed
files, the edit and iteration counts, the estimated cost and the start of the report, drawn formatted from its
Markdown with *Show the text as written* one click away); then the live log and the event timeline. While a run is going you can answer its question, steer it or cancel it right here.

![A job page: the task with its npm test check, and the result: DONE, gate green, one file changed, the start of the report](../assets/serve/dashboard-job.png)

**Sessions** — A2A tasks grouped by context, and resume chains grouped by thread.

![Sessions: one A2A context with three tasks, and two threads](../assets/serve/dashboard-sessions.png)

**Metrics** — 7 or 30 days of runs, the verdict mix, tokens, cache hits, median run time and cost. Cost is `known`
only when every run was priced; a day with an unpriced run is `partial` (with the known amount) or `unknown`, never
a made-up $0.

![Metrics for the last seven days: three runs, all done, with tokens, cache hits and cost](../assets/serve/dashboard-metrics.png)

**Setup**, **Health**, **Agents** and **Help** — a guided start, the self-check, a token for each agent, and in-page
help. Every view has a `?` that opens its part of Help. See
[Setup, self-check and agents](#-setup-self-check-and-agents).

The page follows your system's light or dark theme and fits a phone screen too:

<p>
<img src="../assets/serve/dashboard-overview-dark.png" alt="The overview in the dark theme" width="560">
<img src="../assets/serve/dashboard-jobs-phone.png" alt="The jobs list on a phone-width screen" width="190">
</p>

## 🐱 The pet

Every dashboard page shows the service's pixel pet in a corner (the same pets as the IntelliJ plugin: a cat, a dog,
a fox, an owl, a robot or a blob). Drag it anywhere; it keeps its place. Its thought bubble sums the whole service up,
in this order:

| It shows | Means |
|---|---|
| a red clock, its paw raised | a run is waiting for your answer |
| dots | runs are going, or a task is about to start |
| a green check, a jump | a result you have not opened yet |
| a red cross, ears down | a run that is not done |
| a grey dash | a cancelled run |
| a wrench | a self-check fails (see Setup) |
| no bubble | nothing to do (or new tasks are paused) |

When a run ends the pet says its result in one plain line ("Done: <task> — <result>"), in the browser, on the desktop
and in the tray's notification. A red number counts the results that ended while you were away and that you have not
opened; opening the job's page marks it seen. After ten quiet minutes the pet falls asleep, and it falls over while the service does not answer.

**Quick Chat:** click the pet (or press Alt+Shift+Space; on Windows, Ctrl+Alt+Space anywhere) and write to it. It is a
compact panel anchored to the pet. Drag the handle in its header (or use the arrow keys) to move the pet and the panel
together; Esc goes back a step, then closes. *Answer* the question a run is waiting on (pick an option or type your
own, then press Enter: picking alone sends nothing), *Steer a run* with a note, or start a *New task* in one of your
projects. While Reckon works the panel shows the steps, the seconds and *Cancel*; close it and the pet tells you when
the answer is there. A new task is prepared the way the IntelliJ chat does it: Enter asks the clarifying questions,
**one at a time** (*Question 1 of 3*; keys 1–9 pick an option, *Something else* lets you type, *Use the suggestion*,
*Skip the rest*, Back keeps your answers). Then the task card in plain words: the files it adds, may change and leaves
alone, what Reckon assumes, and the check that must pass, with the full card one click away. A long card scrolls
in its own frame, so *Edit* and *Start task* stay in view, and its parts fold. Nothing starts until you
press *Start task* (or Ctrl+Enter). When the card cannot be prepared — no API key, for instance — or you want to,
write the card yourself; a task never starts without a card. A task works directly in your project folder. An
analysis, a summary, a report, notes, a plan or a comparison is saved as a new Markdown file in the project (the card
lists it under *Adds*, and the final message gives a short summary and the path); a short answer, a quick conclusion,
or a result you ask to keep in the chat ("no file") stays in the chat. A right
click opens its menu: Quick
Chat, open the job, cancel the run, mark results as seen, sounds, Pet settings, move it to the desktop and tuck it away.
Results you open in any browser count as seen everywhere, the desktop pet included.

**Drop files on the pet:** drop files, folders (two levels deep) or screenshots on the pet, in the browser or on the
desktop. It reads the text files (up to 12, 200 KB each) and, with the vision model, the PNG, JPEG, GIF and WebP
images (up to 8, 8 MB each), suggests 3 to 5 tasks about them (or plain actions that fit the files when the model
gives none) and asks what to do. A picked action or your own text goes through the same questions and task card. The
task gets the text files as context and the images as attachments. Dependency, build and git folders and key files (`.env`, private
keys) are never read; PDF and Office files are left out; what was left out is listed with the reason. Without an API
key the files are still kept for the task you write. The service keeps a copy of a drop for a week.

**Pet settings** (Setup → Pet settings): the pet, 72 or 96 px, whether it is shown, whether it lives on the desktop,
and the daily budget belong to the service, so every browser and the tray show the same one. Sounds (off by default), notifications while the page is hidden, the sleep
time and reduced motion belong to your browser.

**Your own pet:** a folder in `~/.reckon/pets` (or the folder `RECKON_PETS_DIR` names) with `idle.png` and, if you like,
one PNG per mood (`needs-setup`, `refining`, `thinking`, `working`, `waiting`, `done`, `failed`, `cancelled`) and a
`pet.json` with `name` and `frameSize`. Each PNG is a horizontal strip of square frames, 16 to 256 px, at most 16
frames and 2 MB; a missing mood uses `idle.png`. A folder that breaks a rule is listed with the reason.

## 🐾 The tray

On Windows, the service's pet next to the clock shows how the service is doing:

| The pet | Means |
|---|---|
| sitting, no bubble | idle (or paused) |
| dots | a run is going |
| a red clock, its paw raised | a run is waiting for your answer |
| a green check | a run just finished (for 10 minutes) |
| a red cross | a run failed (for 10 minutes) |
| fallen over, under stars | the service isn't running |

A custom pet shows as the cat in the tray.

Its menu opens the dashboard, connects an agent (**Connect an agent…** opens the Agents page at the token form and
the prompt), lists running jobs (open or cancel each), pauses and resumes new tasks, starts and
stops the service, and turns **Start with Windows** on and off. You get one notification per finished run and per
new question: its title names the task, its text is the result line. Clicking it opens that job.

**The pet on the desktop.** Choose *Move the pet to the desktop* (or turn it on in Pet settings or the tray's menu) and
the pet leaves the browser: the tray draws it in a small window above every window (Windows and Linux). It does what
the browser pet does — a click opens its Quick Chat, the same panel, on the side of the pet with room (what needs your
input first, then what runs and what is ready, a dropped file's actions, the questions and the card; on Windows you
can also paste a screenshot with Ctrl+V). The pet keeps moving while Reckon reads a drop or writes a card. After
*Start task* a note by the pet says what started, with *Stop* and *View*, without taking the focus from your window;
a short bubble over it says when its state changes; a right click opens the same menu (with *Move the pet to the
browser*); it shows the unread count, sleeps, worries about the budget, plays its sounds when you turn them on, and lies down when
the service stops. Drag it anywhere; it keeps its place. On Windows a tray that starts (after an install, for
instance) replaces the one already running, so the new version is the one in use.

```powershell
powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File tray\windows\reckon-tray.ps1
```

On Linux, `python3 tray/linux/reckon-tray.py` runs where the system has the AppIndicator GObject bindings
(`--check` tells you); without them, `serve open` is the way in. macOS gets the dashboard and autostart, no
menu-bar item.

## 📨 Telegram notifications

Setup → **Telegram notifications** sends you a message when a run is received, done, failed or waiting for your
answer, and when the daily budget is reached. Each event can be turned off. Nothing is sent until you turn it on.

1. In Telegram, talk to @BotFather, send `/newbot` and copy the token.
2. Send any message to your bot, open `https://api.telegram.org/bot<token>/getUpdates` and copy the chat id (a number;
   a channel can also be `@name`).
3. Paste both on Setup, choose the events, **Save**, and **Send a test message**.

A message carries only a headline, the task's title, its status and a short result line. Titles and results that look
like code, or contain links, keys or tokens, are cleaned or replaced by a generic text; reports, prompts, questions
and files are never sent. The token is kept in the service's folder, readable by you only, and is never shown again.

## 💸 The daily budget

Pet settings take a **daily budget** in US dollars. When today's (UTC) recorded spend reaches it, the pet looks
worried (raised brows, a sweat drop), its tooltip says how much, and Telegram can tell you once that day. The spend is
an estimate from the run records, not a provider bill; a day with unpriced runs worries the pet only when its priced
part alone reaches the budget.

## ⏰ Start at logon

```bash
node core/scripts/reckon-companion.mjs serve autostart enable --workspace /path/to/repo
node core/scripts/reckon-companion.mjs serve autostart status
node core/scripts/reckon-companion.mjs serve autostart disable
```

| OS | What `enable` installs |
|---|---|
| Windows | Task Scheduler logon tasks `Reckon\Serve` and `Reckon\Tray`, for your account only: no administrator rights, no console window, no time limit |
| Linux | `~/.config/systemd/user/reckon-serve.service` and, with the tray, `~/.config/autostart/reckon-tray.desktop` |
| macOS | `~/Library/LaunchAgents/tech.marin-ai.reckon.serve.plist` |

The tray entry is left out with `--no-tray`, and on a Linux without a graphical session (no `DISPLAY` or
`WAYLAND_DISPLAY`, such as a server reached over SSH) unless `--tray` asks for it; `disable` removes only the files
`enable` generated. `--print` shows what would be installed without installing it. The API key is **never** written into any of these:
the service reads `RECKON_API_KEY` from your environment when it starts. Make it a persistent user variable on
Windows; on Linux put `RECKON_API_KEY=…` in `~/.config/reckon/serve.env` (mode 600). On macOS the logon item reads the
key from the login Keychain (item `reckon`, account `RECKON_API_KEY`), where the one-click installer puts it; without
that item, run `launchctl setenv RECKON_API_KEY …`. `status` warns when it can't see the key.

## 🧰 Setup, self-check and agents

**The self-check.** `serve doctor` (or **Health** in the dashboard, or **Self-check** in the tray) checks Node and git,
the API key and the provider, the balance, every allowed workspace, the disk, isolation, the token file, the card on
every address, start at logon and the tray. Each line says `ok`, `warn`, `fail` or `skipped`, why, and how to fix it.

```bash
node core/scripts/reckon-companion.mjs serve doctor            # full: two free requests to the provider
node core/scripts/reckon-companion.mjs serve doctor --quick    # no provider call
```

It asks the running service when there is one (`GET /api/doctor`, `?quick=1` for the quick one) and checks locally
otherwise, with the listener checks skipped. It exits 1 when something fails. The key and the token never appear.

**Setup** (in the dashboard; the Overview points to it while something fails) walks a new user through four optional
steps:

1. The self-check, with the command that sets the API key on this system. The page never asks for the key.
2. **Workspaces**: add a git repository by its path, or remove one you added. They are kept in
   `<state>/serve/workspaces.json` and joined with `--workspace` and `RECKON_SERVE_WORKSPACES` (those show as fixed).
   A folder that is not in a git work tree is refused. Removing one refuses new tasks there; a running job finishes.
3. **Start at logon**: on or off, as `serve autostart enable|disable`.
4. **A trial run**: one read-only task that lists the repository's top-level folders. It calls the model, so it costs a
   little; the page says so first.

![Setup: the self-check passes, one workspace, start at logon off, and the trial run](../assets/serve/dashboard-setup.png)

![Health: every check with its result, and the fix where one is needed](../assets/serve/dashboard-health.png)

**Agents** gives each agent a token of its own:

```bash
node core/scripts/reckon-companion.mjs serve clients add ci-bot   # prints the token once
node core/scripts/reckon-companion.mjs serve clients list
node core/scripts/reckon-companion.mjs serve clients revoke cl-0123456789ab
```

- The token (`rkc_…`) is shown once and stored only as its SHA-256 in `<state>/serve/clients.json`.
- It opens `POST /a2a/v1` and nothing else: `/api/*`, the dashboard and the sign-in code answer 401 to it.
- The jobs list and `serve.log` name the client of each task; `serve.log` never holds the token.
- A revoked token is refused on its next call. The owner token in `<state>/serve/token` keeps working as before.
- The Agents page shows the card URL on every address and copy-ready calls (curl, PowerShell, Python).
- **Prompt for an agent** on the Agents page is a ready text for Claude Code, Codex, Qwen Code, Cursor, OpenCode or any
  agent that can make HTTP calls: the card URL, the endpoint, the workspaces, how to send a task, follow it, answer
  questions and read the verdict. Once you create a token on the page, the prompt carries it. The help topic of the
  same name shows it with placeholders.
- The help topic **Connecting agents the standard way** covers the direct route without the service: the Claude Code
  plugin, the Codex and OpenCode ports, and the `reckon mcp` server block for Cursor, Qwen Code, Gemini CLI, Cline and
  other MCP clients.

![Agents: the card URL, a client with its state, the prompt for an agent and copy-ready calls](../assets/serve/dashboard-agents.png)

| Endpoint | What it does |
|---|---|
| `GET /api/doctor[?quick=1]` | the self-check |
| `GET /api/workspaces`, `POST /api/workspaces {"path"}`, `POST /api/workspaces/remove {"path"}` | list, add, remove |
| `POST /api/autostart {"action": "enable" \| "disable"}` | start at logon |
| `POST /api/trial {"workspace"}` | the read-only trial run |
| `GET /api/clients`, `POST /api/clients {"name"}`, `POST /api/clients/<id>/revoke` | agent clients |

All of them take the owner token or a dashboard session (with the CSRF header for a change), on loopback only.

**Is the tray really running?** The tray says who it is each time it asks the service for news, so the self-check's
`tray` line is *running* only when it has heard from the tray in the last 30 seconds. Otherwise it warns and tells
you how to start it. On a Linux without a desktop the line is simply *skipped*.

## ❓ Help centre and assistant

<img src="../assets/pets/pet-owl-waiting.png" alt="A pixel owl ready to help" width="64" height="64" align="right">

The dashboard's **Help** is a small help centre: topics grouped in sections, a search box, Previous / Next, related
topics, and links you can share (`#/help/<topic>`). Press `?` (or the `?` button in the header) on any page to open
a panel with help for exactly that page, and hover over a button to see what it does.

![The help centre: sections, search, the first topic with related topics and Next](../assets/serve/dashboard-help.png)

The **Assistant** tab answers questions about Reckon in plain words. *Getting started* introduces it and walks you
through the setup steps that still need attention; *Ask* takes any question. Good to know:

- It only explains. It answers from the help topics, gets no tools, and the service never acts on what it says.
- It uses your `RECKON_API_KEY` and the default model, so each answer costs a little (usually well under a cent).
- At most 50 questions a day (`RECKON_SERVE_ASSISTANT_DAILY`); `RECKON_SERVE_ASSISTANT=off` turns it off.
- The conversation stays in your browser tab; the service keeps only the day's counters.
- An agent's client token can't use it, and it isn't offered on a `--bind` address.

## 🪟 The local API

The same token opens the API the dashboard, the tray and scripts use. Answers are JSON unless noted.

| Endpoint | What it gives |
|---|---|
| `GET /api/status` | version, pid, port, allowed workspaces, pause state, queue |
| `GET /api/board` | the GitHub boards of the allowed workspaces: settings, limits used, issues and decisions ([guide](18-github-board.md)); read-only |
| `GET /api/jobs?workspace=&limit=` | jobs of every workspace under the state folder, newest first, with `origin`, `allowed`, the task's `brief` and, once it ended, its `outcome` |
| `GET /api/jobs/<id>` | one job, with its A2A task when there is one, the full `brief` and `outcome` |
| `GET /api/jobs/<id>/log?from=<byte>` | a redacted slice of the log (up to 256 KiB) and the offset to continue from |
| `GET /api/jobs/<id>/events?from=<seq>` | the job's typed events as SSE; closes after `run.finished` |
| `GET /api/metrics?days=7` | runs, verdicts, tokens, cache hits, median run time and cost per workspace |
| `GET /api/attention`, `GET /api/sessions` | what needs you; tasks by context and runs by thread |
| `POST /api/pause`, `POST /api/resume` | stop or restart taking new tasks |
| `POST /api/jobs/<id>/cancel`, `POST /api/jobs/<id>/steer {"text": "…"}` | the same doors as A2A, for allowed workspaces only |
| `POST /api/shutdown` | a clean stop (token only) |
| `GET /api/doctor[?quick=1]` | the self-check |
| `GET /api/workspaces`, `POST /api/workspaces {"path"}`, `POST /api/workspaces/remove {"path"}` | list, add or remove a workspace |
| `POST /api/autostart {"action": "enable" \| "disable"}` | start at logon |
| `POST /api/trial {"workspace"}` | the read-only trial run |
| `GET /api/clients`, `POST /api/clients {"name"}`, `POST /api/clients/<id>/revoke` | agent clients |
| `POST /api/tasks {"text", "workspace"?, "until"?, "dropId"?}` | a new task you start (the pet's Quick Chat); not for agent client tokens |
| `POST /api/drop {"files": [{"path", "data"}]}` | files dropped on the pet: read, kept and turned into suggested tasks; starts nothing |
| `GET/POST /api/pet`, `GET /api/pets/<folder>/<mood>.png` | the pet's settings and your own pets' pictures |
| `GET /api/pet/state`, `/api/pet/strip`, `/api/pet/icon`, `/api/pet/sound` | the pet as the tray and the desktop pet draw it |
| `GET/POST /api/pet/seen` | the results you have looked at, shared by every browser and the desktop pet |
| `GET/POST /api/telegram`, `POST /api/telegram/test` | Telegram notifications (the token is never returned) |
| `POST /api/refine {"text", "workspace"?, "dropId"?, "answers"?}` | the clarifying questions, then the task card, for a new task; starts nothing |

## 🛡 Safety

- **The token is full trust.** Whoever holds it can start a task, and a task may run its check command in an
  allowed workspace. That's the trust your own shell has, so keep the token file private and the allow-list short.
- **Loopback by default.** Without `--bind` the service binds `127.0.0.1` and nothing else. A request whose `Host` isn't
  `127.0.0.1:<port>`, `localhost:<port>` or `[::1]:<port>` is refused (DNS rebinding), and so is a browser request
  from another origin.
- **The browser never holds the token.** It signs in with a one-time code; its cookie is `HttpOnly` and
  `SameSite=Strict`, and every change it asks for carries a per-session CSRF value. A2A takes the token only.
- **Nothing secret leaves.** Responses, streams and `serve.log` go through the secret redactor; `serve.log` holds
  one line per request (method, path, status, time), never a body, a token or task text.
- Plain HTTP is fine for a loopback-only service and for a host-local bridge. Exposing it beyond your machine isn't supported.

### 🔌 The extra address (`--bind`)

```bash
node core/scripts/reckon-companion.mjs serve --workspace /path/to/repo --bind 172.17.0.1
node core/scripts/reckon-companion.mjs serve autostart enable --workspace /path/to/repo --bind 172.17.0.1
```

- **Only private IP literals:** `127/8`, `10/8`, `172.16/12`, `192.168/16`, `::1`, `fc00::/7`.
  `0.0.0.0`, `::`, a public or link-local address and any host name refuse the start with `serve-bind-refused`
  before anything listens. An address this host does not have refuses with `serve-bind-unavailable`.
- **What it serves:** `GET /.well-known/agent-card.json`, `POST /a2a/v1` and `GET /healthz`. The dashboard,
  `/login`, the session cookie and every `/api/*` route answer `403 loopback-only` there; sign in to the dashboard on
  `127.0.0.1` as before.
- **Its own Host only:** a request must name `<bind-ip>:<port>` (`[ip]:port` for IPv6); `127.0.0.1:<port>` or any
  other Host is `403 forbidden-host`, so DNS rebinding stays refused. Any `Origin` is `403`: browsers belong on
  loopback. A2A there takes the bearer token only.
- **The card names the address you asked:** fetched from `http://172.17.0.1:7710/.well-known/agent-card.json`, its
  `supportedInterfaces[0].url` is `http://172.17.0.1:7710/a2a/v1`; fetched on loopback, `http://127.0.0.1:7710/a2a/v1`.
- **Firewall the port.** A private address is not automatically a private network: on a rented server the bridge
  address can be reachable from the provider's segment. Allow the port only from `lo` and the bridge, for example
  with nftables: `iif "lo" accept; iifname "docker0" tcp dport 7710 accept; tcp dport 7710 drop`. The token is full
  trust (see above), now for every process that can reach the address.

## 🧭 Limits

- One active service job per workspace; later tasks for that workspace wait in arrival order.
- No push notifications, no extended card, no remote access beyond a private `--bind` address and its firewall.
- The tray's icons, menu, notifications, the desktop pet's window and the logon tasks are checked by hand on Windows
  and Linux; the test suite checks the generated autostart files, the service's routes and that no tray script writes
  the token, not the desktop itself.
- The pet's suggestions after a drop, a real Telegram bot and the browser's drag and drop are checked by hand.

The service can also take work from GitHub issues: [Work from a GitHub board](18-github-board.md). Issues of one epic
share what they learn: [Share knowledge across an epic](19-github-epics.md).

💡 Next: the [Cookbook](16-cookbook.md#-hand-tasks-to-reckon-from-another-agent) has ready-made recipes for the
service, and the [Handbook](15-handbook.md#-reckon-as-a-service) has the habits that keep it safe.
