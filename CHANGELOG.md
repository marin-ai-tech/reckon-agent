# Changelog

## 3.234.0 — tasks of one epic share what they learn

Suite 3334 / 0 with 5 declared skips across 328 files in one complete run on Linux.

- **Findings in the epic's issue.** When an issue is a sub-issue of an epic, the service posts what a run learned as short
  comments on the epic: a fact, a decision, a risk or a contract, with the issue and the commit. The next task of the epic
  gets them as reference data. A finding about a file that has changed since is marked. No setting is needed. See
  [Share knowledge across an epic](docs/en/19-github-epics.md).
- **You can write findings too.** A comment that starts with `/note decision` counts when it is from an approver, and can
  replace an earlier one. A run cannot replace what a person wrote. Comments of other people are ignored.
- **Large results are commits.** They go to the branch `reckon/data/epic-<n>`, and the finding names the commit and the
  path. They do not enter the pull request.
- **People accept decisions.** A run may propose files in `docs/decisions`, `docs/contracts` and `docs/diagrams`.
  Accepted ones are given to every later run. A run that accepts one itself, or changes an
  accepted one, is not delivered.
- **The rule waits for blockers.** An issue that another open issue blocks is not taken by the rule.
- **A wrong API key says so.** Text that cannot be a key is refused when the service starts and before a request. It used
  to end a run with "the cost is unknown". `board take` now says when the service is not running.

## 3.233.0 — work from a GitHub board

Suite 3331 / 0 with 5 declared skips across 328 files in one complete run on Linux.

- **Issues become pull requests.** `board take 12` gives one GitHub issue to the service. It works in a separate
  worktree from the remote's base branch, with your checks and your cost and time limits. When the checks pass, it
  pushes one commit and opens a pull request that names the issue. When they do not, it gives the branch back and writes
  the reasons on the issue. Reckon never merges. See [Work from a GitHub board](docs/en/18-github-board.md).
- **A rule starts only after you have watched it.** In `observe` the service records which labelled issues it would take
  and changes nothing on GitHub. `auto` needs at least three of your ratings, 80 % of them good, and your approval of
  these exact settings. Any changed setting returns it to `observe`.
- **The issue's text gives no permissions.** Only a label put on by a listed person counts, and an edit after it voids
  the approval. Checks, forbidden paths and limits come from your settings. A change to the git configuration, a
  forbidden path, a link or something that looks like a credential is not delivered.
- **Follow-ups are limited.** Failed checks on GitHub and change requests by a listed person start at most two more runs
  on the same pull request (`--max-revisions`). A push by somebody else ends the automation.
- **An interrupted run is recognised after a restart.** A background run whose process number had been taken by another
  program stayed "running" for ever, and so did a service task whose worker had died. `recover` now reports
  `recovery-required`, the service reports the task as interrupted, and nothing is repeated by itself.
- `GET /api/board` shows the boards to the local API. `task --worktree-base <commit>` starts a worktree from an exact
  commit. `gh api` writes and `gh auth token` are now among the outbound commands that a run is refused by default.

## 3.232.4 — nothing of a compacted history goes out of reach

Suite 3321 / 0 with 5 declared skips across 327 files in one complete run on Linux.

- **A large compaction is archived whole.** When a long run compacts its history, the dropped turns are saved verbatim
  under `.reckon/compaction/` so the model can read them back. A compaction larger than one 512 KB segment was cut at
  the cap and its newest turns were saved nowhere; this happened readily with Russian or other two-byte text, or a few
  large tool outputs. It is now split across consecutive segments, and the summary names them all.
- **Every archive stays named.** From the third compaction on, the summary named only the latest archives; the older
  ones stayed on disk but out of the model's sight. A summary now carries every earlier archive's name, one line each.
- Found by a new recall test: facts planted across five compactions must stay on disk verbatim, and every archive must
  stay named in the live history. Summaries are still built by the engine, not retold by the model.

## 3.232.3 — JSON in a brief, tool results kept with their calls

Suite 3319 / 0 with 5 declared skips across 327 files in one complete run on Linux.

- **A brief with compact JSON no longer crashes the run.** The path reader took each JSON object for a `{a,b}` list of
  files, with its neighbours as prefix and suffix, and multiplied the text until the run died with `Invalid string
  length` before its first step. Only a list of path names is expanded now, JSON stays as written, and all lists of one
  text together may add at most 64 KiB.
- **Tool results stay with their calls.** When one call of a turn with several tool calls raised an engine note (the
  same error repeated, a refused finish), the note went between two tool results. DeepSeek refuses such a history, and
  every later request carried it, so the run spent its budget on refusals. The notes now follow the turn's last result,
  and every request is checked before it is sent: a call answered by no result gets one that says so.
- `RECKON_REASONING_PASSBACK` keeps its default (off).

## 3.232.2 — why Reckon is built this way

Suite 3315 / 0 with 5 declared skips across 327 files in one complete run on Linux.

- **Why Reckon is built this way, and Reckon in a swarm.** The [overview](docs/en/01-overview.md) explains each
  design choice by what it gives a calling program, and how several agents share one Reckon: A2A with a token per
  agent, a queue per workspace, worktrees for parallel runs in one repository, background jobs, steering, and
  questions as `INPUT_REQUIRED`. The README sums it up; the commands page lists the engine's `mcp` command.
- **The pet's help no longer offers a start without a card.** The Quick Chat topic said a task could "still start as
  written" when its card could not be prepared; that button left in 3.231.0. It now says what happens instead: you
  write the card yourself, and it starts the same way.
- **The service help names the A2A and serve guide** instead of a file path.
- The engine, the ports and A2A are unchanged.

## 3.232.1 — an analysis from the pet is a file

Suite 3315 / 0 with 5 declared skips across 327 files in one complete run on Linux.

- **The pet saves a substantial result as a file.** A task started from the pet's Quick Chat that asks for an
  analysis, a summary, a report, a review, notes, a plan or a comparison now gets a card that writes one new Markdown
  file in the project (for example `meeting-analysis.md`), checked like any other artifact; the final message is a
  short summary and the file's path. Before, such a result was only the final message, found later in the job log.
- **A short answer stays in the chat.** Ask for a short answer, a quick conclusion, a yes or no, or say "no file" or
  "answer in the chat", and there is no file. The card shows the file under *Adds* before anything starts; *Edit*
  changes its name or place.
- Claude Code, Codex, OpenCode, the IntelliJ chat and A2A tasks are unchanged.

## 3.232.0 — Qwen on Model Studio, fewer false refusals, a lean profile

Suite 3314 / 0 with 5 declared skips across 327 files in one complete run on Linux.

- **Qwen on Alibaba Cloud Model Studio.** With `RECKON_BASE_URL` on DashScope, reasoning is sent as its
  `enable_thinking` and the request follows its dialect. The engine's helper calls (classification, the task-contract
  check, the result assessment) take `RECKON_AUX_MODEL` (for example `qwen3.8-flash`); on Model Studio a run without it
  is refused with a reason naming the setting.
- **Fewer false refusals.** A resumed run's earlier tool-only turn is shown to the model as an engine note, and a
  reply that only repeats it is asked once for the real answer. A review or other answer-only task no longer reads
  "no change allowed" as "a change required". The result assessment has room for a full verdict, retries once a reply
  cut at its limit and once a complete reply that is not valid JSON, and fills an empty reason or evidence from its own
  supported, quoted checks.
- **No stray files.** On Linux and macOS `2>nul` and `>nul` mean `/dev/null` instead of creating a file named `nul`. A
  write run that leaves a test file the request never asked for is asked once to remove it, and a file still there
  makes the run NOT DONE (`RECKON_ALLOW_UNREQUESTED_TESTS=1` accepts it).
- **Fewer turns lost on edits.** An `edit_file` whose text is not found returns the file's current text (a small file
  whole, otherwise the region most like the snippet), so the model does not read it again. The prompt asks for the
  files a task names to be read in one turn.
- **An experimental lean profile.** `RECKON_PROFILE=lean` runs with a short prompt, no advice preambles and eight basic
  tools in short form (about 2.2 KB a request instead of 8.9 KB); every guard, the agreed check and the result
  assessment stay. It is off by default: in the measurements it still cost about twice the bare tool loop on DeepSeek
  and four times on Qwen.

## 3.231.3 — source files, a formatted report, the result in a line

Suite 3303 / 0 with 5 declared skips across 327 files in one complete run on Linux.

- **A card that works from a file is not refused any more.** "Make a summary from meeting-materials.md" beside "do not
  change meeting-materials.md" was read as a card that both forbids and targets the file. A path introduced as the
  material the work is made from (*from*, *based on*, *using*, *по*, *из*, *на основе*, *согласно*) is now its source,
  not its target; "Fix publish.ts" while forbidding publish.ts is still refused.
- **The report is formatted.** A run's report on its job page shows headings, lists, tables, code and links instead of
  raw Markdown, with *Show the text as written* to see the original. Nothing is inserted as HTML; only http(s) links
  are links.
- **The pet says the result.** When a run ends, the pet's bubble, its tooltip, the desktop panel's *Ready to review*
  row and the tray's notification show the result in one plain line: "Done: <task> — <result>".

## 3.231.2 — the focus stays, a long card fits

Suite 3303 / 0 with 5 declared skips across 327 files in one complete run on Linux.

- **Typing keeps the focus.** On Windows an install now replaces the tray that is already running (before, the old
  one kept its code until the next logon, with the 3.231.0 focus bug). In the browser the open chat is no longer
  redrawn on every poll: it refreshes only its first view, only when the activity changed, never while you type and
  never by moving the focus.
- **A long task card fits.** The card scrolls in its own frame (about half the screen at most), so *Edit* and
  *Start task* stay in view, and its parts fold: *What will change* open, *Steps* open when there are three or fewer,
  *Reckon assumes* and *The full card* closed.
- If a 3.231.0 or 3.231.1 tray is still running, quit it from its menu (or sign out and in) once after installing.

## 3.231.1 — the Windows desktop chat, fixed

Suite 3303 / 0 with 5 declared skips across 327 files in one complete run on Linux.

- **Sending a message no longer fails.** On Windows the desktop pet's chat could end a click with "property 'files'
  not found" (PowerShell's strict mode refuses a missing field); everything the panel reads is now complete before
  it is used.
- **Typing keeps the focus.** The short notes by the pet no longer take the focus from the window you type in; where
  they cannot be shown without it, the tray's own notification is used.

## 3.231.0 — the pet's chat, redesigned

Suite 3303 / 0 with 5 declared skips across 327 files in one complete run on Linux.

- **One panel that moves with the pet.** Quick Chat in the browser and on the Windows and Linux desktops is a compact
  panel anchored to the pet, on the side with room. Its header has a move handle: drag it to move the pet and the
  panel together. Esc goes back a step, then closes; on Windows Ctrl+Alt+Space opens it from anywhere.
- **No more frozen window.** Reading dropped files, the questions and the card run in the background. The panel shows
  the steps, the seconds and *Cancel*; close it and the pet says when the answer is there.
- **Questions one at a time**: *Question 1 of 3*, options you pick with a click or the keys 1–9, *Something else* with
  a text field, *Use the suggestion*, *Skip the rest*, and Back that keeps your answers.
- **A card in plain words.** Before *Start task* the card lists the files it may add, change or leave alone, Reckon's
  assumptions, where it works and the check; the full card is one click away.
- **No start without a card.** *Start as written* is gone: when the card cannot be prepared (no key, for instance) you
  can write the card yourself, and it starts the same way. Picking an answer to a running task's question no longer
  sends it at once.
- After *Start task* a note by the pet says what started, with *Stop* and *View*, and the focus returns to your window.

## 3.230.0 — questions and a task card before the pet starts work

Suite 3303 / 0 with 5 declared skips across 327 files in one complete run on Linux.

- **The pet asks before it starts.** A task from Quick Chat — typed, or an action picked for dropped files — first gets
  the engine's clarifying questions (options as buttons, the suggested answer filled in), then a task card: what will
  be done, whether files may change, which check must pass. Nothing starts until you press *Start the task*.
- **A drop always gets suggestions.** When the model gives none (no key, an error), the pet offers plain actions that
  fit the files, and asks what to do with them. The files reach the questions and the task as context.
- **The desktop pet's chat** is a compact dark panel above the pet, in the manner of the Codex pets: what needs your
  input first, then what runs and what is ready, the drop's actions, the questions and the card. A short bubble over
  the pet says when its state changes.
- **The Windows desktop shortcut** no longer runs `conhost --headless cmd.exe` minimised, the shape antivirus
  heuristics report as a malicious shortcut (Kaspersky: HEUR:Trojan.WinLNK.Agent.gen); it runs the installed node.exe
  with plain arguments. Reinstall to replace the old shortcut.

## 3.229.0 — drop files on the pet

Suite 3302 / 0 with 5 declared skips across 327 files in one complete run on Linux.

- **Drop files, folders or screenshots on the pet** — in the browser or on the desktop. It reads the text files and,
  with the vision model, the PNG, JPEG, GIF and WebP images, and suggests 3 to 5 tasks about them. Nothing starts by
  itself: pick a suggestion, edit it or write your own, choose the workspace and start it. The task gets the text
  files in its brief and the images as attachments.
- Dependency, build and git folders and key files are never read; PDF and Office files are left out; everything left
  out is listed with the reason. Without an API key the files are still kept, and you write the task yourself.
- The service guide is brought up to date: dropping files on the pet, and every route of the local API in its
  table.

## 3.228.0 — write to the pet, in the browser or on the desktop

Suite 3299 / 0 with 5 declared skips across 326 files in one complete run on Linux.

- **Write to the pet.** Quick Chat always has a text field: answer the question a run is waiting on, steer a running
  job with a note, or start a new task in one of your workspaces (with an optional check command it must pass).
- **One place for the pet.** With the pet on the desktop it leaves the browser; *Move the pet to the desktop* and *Move
  the pet to the browser* switch it from either menu.
- **The desktop pet does what the browser pet does:** the same menu (Quick Chat, open or cancel the run, mark results
  seen, sounds, settings, move, tuck away), its own Quick Chat window, the unread count, sleep and sounds.
- **Results seen are shared.** A result opened in any browser is no longer new for the desktop pet either.

## 3.227.0 — Telegram, the daily budget and the pet on the desktop

Suite 3299 / 0 with 5 declared skips across 326 files in one complete run on Linux.

- **Telegram notifications.** Setup → Telegram notifications: a bot token, a chat ID and the events (task received,
  done, failed, waiting for an answer, daily budget reached). Off by default. A message carries only the task's title,
  its status and a short result line, cleaned of code, links and keys; the token is never shown again and never
  logged. A test message checks the setup.
- **The daily budget.** Set a daily budget in US dollars in Pet settings: when today's recorded spend reaches it, the
  pet looks worried and its tooltip says how much. Spend that is not fully known never worries it by mistake.
- **The pet on the desktop.** Turn on *Show the pet on the desktop too* (or the tray's *Pet on the desktop*) and the
  tray draws the pet in a small window above every window, outside the browser, on Windows and Linux. Drag it
  anywhere; a click opens the dashboard at its job; it lies down when the service stops.
- Help topic *Telegram notifications*; the pet and tray topics cover the budget and the desktop pet.

## 3.226.0 — the IntelliJ pet in the dashboard and the tray

Suite 3293 / 0 with 5 declared skips across 325 files in one complete run on Linux.

- **The pet comes to the service.** Every dashboard page shows the IntelliJ plugin's pixel pet (cat, dog, fox, owl,
  robot or blob, 72 or 96 px), drawn by the same sprites and poses. Its thought bubble sums the whole service up: a run
  waiting for your answer, work going or about to start, the newest result you have not opened, a failing setup check.
  A red badge counts results that ended while you were away; opening the job's page marks a result seen. It falls
  asleep when nothing happens and falls over while the service does not answer.
- **Quick Chat.** Click the pet (or Alt+Shift+Space) to answer a waiting question with the run's suggestion, one of its
  options or your own text, or to steer a running job. A right click opens its menu: open or cancel the run, mark
  results seen, sounds, settings, tuck it away.
- **Pet settings** (`#/pet`, or Setup → Pet settings): the pet, its size and visibility belong to the service, so every
  browser and the tray show the same one; sounds (off by default), notifications while the page is hidden, the sleep
  time and reduced motion belong to the browser.
- **Your own pets** from `~/.reckon/pets` (or `RECKON_PETS_DIR`), under the same rules as the IntelliJ plugin; a folder
  that breaks them is listed with the reason.
- **The tray** shows the service's pet in each state instead of a different animal per state; the bundled pictures
  stay as the fallback.
- Help topic *The pet* and an updated tray topic, with hints for every new control.

## 3.225.0 — a prompt that connects any agent to the service

Suite 3287 / 0 with 5 declared skips across 324 files in one complete run on Linux.

- **Prompt for an agent.** The dashboard's Agents page has a ready prompt for Claude Code, Codex, Qwen Code, Cursor,
  OpenCode or any agent that can make HTTP calls: the Agent Card and A2A addresses, the allowed workspaces, how to send
  a task with a check command, follow it, answer Reckon's questions, read the verdict and never present NOT DONE as
  finished. Create a token on the page and the prompt carries it; copy it with one click.
- **Help: two new topics.** *Prompt for an agent* shows the same prompt with placeholders and
  where to keep it. *Connecting agents the standard way* covers the Claude Code plugin, the Codex and OpenCode ports
  and the `reckon mcp` server block for Cursor, Qwen Code, Gemini CLI, Cline, Windsurf, Claude Desktop and other MCP
  clients, with the installed command's path on each system and where the agent gets the API key.
- **Tray: Connect an agent…** on Windows and Linux opens the Agents page at the token form.
- The Agents screenshot in the documentation is retaken with the prompt; the documentation's screenshots are all in
  English.
- **The dashboard is in English.** The language switch appears only when a second language is installed with both
  its strings and its help topics; this repository ships English only.

## 3.224.2 — a cleaner public tree

Suite 3287 / 0 with 5 declared skips across 324 files in one complete run on Linux.

- **No change in behaviour.** Internal test-server tooling leaves the repository; the two evaluation helpers the tests
  use move to `tools/evaluation/`.
- The names of two field projects disappear from comments, test names, test data and fixture file names; the
  dashboard's example client name is now `build-agent`.

## 3.224.1 — the Windows desktop icon is no longer blank

Suite 3287 / 0 with 5 declared skips across 324 files in one complete run on Linux.

- **The desktop icon shows the Reckon logo on Windows.** The icon file had only one 256-pixel frame, and Windows drew
  the desktop shortcut blank on some machines. It now carries frames of 16, 24, 32, 48, 64 and 128 pixels as
  bitmaps and the 256-pixel frame as PNG, so Windows finds a frame of the size it needs.

## 3.224.0 — a one-click installer and a help centre for the service

Suite 3287 / 0 with 5 declared skips across 324 files in one complete run on Linux.

- **One-click install**: a zip per system (Windows x64, macOS arm64 and x64) with its own checked Node.js.
  Double-click `Install.cmd` or open `Install.command`: no administrator rights, an optional workspace, the API key
  typed hidden and kept in the user environment (Windows) or the login Keychain (macOS), start at logon, the service
  and the tray started, the self-check run and the dashboard opened. Running it again upgrades in place and keeps the
  data and the key; `Uninstall` asks before removing either.
- **Start at logon on Windows works without elevation.** The logon tasks are now registered for the signed-in user
  only, which Windows allows from an ordinary prompt (an any-user trigger was refused with "Access is denied", so no
  task and no tray icon appeared); they no longer stop after 72 hours, run with no console window (Windows Terminal
  ignored the hidden-window flag and left two windows open), and a refused step prints the system's reason.
- **A desktop icon on Windows** that opens the dashboard; uninstall removes it.
- **Help centre** in the dashboard: topics in sections, search, deep links, Previous / Next, a `?` panel for the page
  on screen and a hint on every control.
- **English and Russian**: the **EN | RU** switch translates the whole dashboard and the help.
- **Help assistant**: *Getting started* and *Ask*, answering from the help topics only, with no tools, on the service's
  key and default model; at most `RECKON_SERVE_ASSISTANT_DAILY` questions a day (50), off with
  `RECKON_SERVE_ASSISTANT=off`. Agent client tokens cannot use it.
- **The tray check tells the truth**: the self-check reports the tray as running only when it has heard from it in the
  last 30 seconds, and otherwise says how to start it.

## 3.223.0 — a self-check, help, a guided start and agent clients for the service

Suite 3280 / 0 with 5 declared skips across 324 files in one complete run on Linux.

- **Self-check.** `serve doctor` (and **Health** in the dashboard, **Self-check** in the tray) checks Node, git, the API
  key and the provider, the balance, each workspace, the disk, isolation, the token file, the card on every address,
  start at logon and the tray. Each line says ok, warn, fail or skipped, why, and how to fix it; the key never appears.
  The quick check does not call the provider; the full one makes two free requests.
- **Help** inside the dashboard, with a `?` on every view.
- **Setup** for a new user: the self-check (with the command that sets the key; the page never asks for it), workspaces
  added and removed while the service runs (git work trees only), start at logon, and a read-only trial run that says
  it costs a little before it starts.
- **Agent clients.** Each agent gets a token of its own on the dashboard's **Agents** page or with `serve clients
  add <name>`: shown once, stored as a hash, good for A2A only, named on its tasks and in `serve.log`, revocable at once.
  The page shows the card URL on every address and copy-ready calls.
- **Autostart without a tray**: `serve autostart enable --no-tray`, and a Linux without a graphical session
  gets no tray entry unless `--tray` asks; `disable` removes only the files `enable` generated.

## 3.222.0 — A2A on one more private address

Suite 3276 / 0 with 5 declared skips across 323 files in one complete run on Linux.

`reckon serve` can be reached by a client on the same host that cannot use loopback, such as a container on the
Docker bridge, without giving up the DNS-rebinding defence.

- **`serve --bind <ip>`** (repeatable, or `RECKON_SERVE_BIND`) adds a listener on a private IP literal (`127/8`,
  `10/8`, `172.16/12`, `192.168/16`, `::1`, `fc00::/7`) on the same port. `0.0.0.0`, `::`, public and link-local
  addresses and host names refuse the start with `serve-bind-refused` before anything listens; an address the host
  does not have refuses with `serve-bind-unavailable`.
- **The extra address serves the Agent Card and A2A only.** Its Host must be `<ip>:<port>`, any `Origin` is refused,
  the bearer token is the only credential; the dashboard, `/login` and every `/api/*` route answer `403 loopback-only`.
- **The card names the address it was fetched on**, so a client on the bridge is told the bridge URL.
- **Autostart** passes `--bind` on Windows, Linux and macOS and still never writes the API key.
- The docs say what the extra address exposes and that the port must be firewalled to the host and its bridge.

## 3.221.0 — what a job was asked, and what came of it

Suite 3271 / 0 with 5 declared skips across 322 files in one complete run on Linux.

The service's dashboard, its jobs list and the tray now describe each job in words.

- **The task.** The A2A message or the task prompt, the checks it must pass (`--until`, `untilAll`) and whether it
  may write: one line in the jobs list and the tray, the full text on the job page, from the moment the job is queued.
- **The result.** Once the job ends, one line leads with the verdict, then the gate, the changed files and the
  estimated cost, then the first NOT DONE reason or what the run said it did. The job page adds the reasons, the
  changed files, the edit and iteration counts and the start of the report.
- **The tray** titles each notification with the task and gives the result line as its text.
- **The API** returns the same as `brief` and `outcome` on `/api/jobs`, `/api/jobs/<id>` and `/api/attention`; every
  text passes the secret redactor.
- **Fix.** The A2A `verdict` artifact carried `changedFiles: null` and `edits: null` on every task in 3.220.0: it read
  two fields the result never had. It now names the changed files and the edit count.

Limits: a job that finished before 3.221.0 shows its task text on its own page only, and an A2A task that has not
started yet appears under Sessions, not in the jobs list.

## 3.220.1 — skills, rules, hooks and AGENTS.md in the Handbook

Documentation only; the engine is unchanged. Suite 3268 / 0 with 5 declared skips across 321 files in one complete
run on Linux.

- **Handbook.** A new section, [Skills, rules, hooks and AGENTS.md](docs/en/15-handbook.md#-skills-rules-hooks-and-agentsmd),
  says on one page what the Reckon agent reads from your repository and what it does not: the root and nested
  `AGENTS.md`, the editor rule formats with their scoping, Agent Skills (bundled and `.reckon/skills/` only; other
  hosts' skill folders are not read), engine hooks and the Claude Code plugin hooks, and how to turn each on.

## 3.220.0 — Reckon as a service

Suite 3268 / 0 with 5 declared skips across 321 files in one complete run on Linux. The dashboard, the tray and its
notifications were checked by hand on Windows; the logon tasks after a real sign-out were not.

Reckon can now keep running in the background on your machine and take work from other agents. See
[Reckon as a service](docs/en/17-a2a-and-serve.md).

- **A2A 1.0 server.** `serve --workspace <dir>` listens on 127.0.0.1 only, behind a bearer token kept in the state
  folder. Any A2A client can discover it at `/.well-known/agent-card.json` and send `rescue`, `review` or
  `adversarial-review` tasks; questions come back as `TASK_STATE_INPUT_REQUIRED`, and the verdict as artifacts.
  Tasks run only in allowed workspaces, one per workspace in order, as ordinary background jobs.
- **Dashboard.** `serve open` signs your browser in with a one-time link: an overview, jobs with live log and events,
  answer / steer / cancel, sessions and metrics whose cost is never a made-up $0.
- **Tray.** A pixel pet next to the Windows clock shows the service's state, lists running jobs and tells you once
  when a run finishes or asks something. A Linux tray runs where AppIndicator is installed.
- **Autostart.** `serve autostart enable|disable|status` starts the service (and the tray) at logon on Windows, Linux
  and macOS, without ever writing the API key into a file.
- **Local API.** Status, jobs, log slices, events, metrics, attention, sessions, pause / resume and a clean stop, all
  behind the same token.

## 3.219.0 — first public release

Suite 3246 / 0 with 5 declared skips across 317 files in one complete run on Linux. Windows behaviour and real host
sessions are checked by hand, not by this run.

The first public release of Reckon: the engine and its ports for Claude Code, Codex CLI and OpenCode.

- **Engine.** Delegated coding and review runs on DeepSeek V4 or any OpenAI-compatible endpoint. A write run ends
  DONE only when its exit gate passes against the final files; otherwise NOT DONE or PARTIAL with the reasons.
  Methodologies, auto-configuration, background jobs with steering, project memory, learned skills and Agent Skills.
- **Safety.** Workspace containment, a command policy, protected tests, an outbound-action filter, trust receipts for
  files that arrive with a checkout, and `RECKON_ISOLATION` (verified on Linux; the Windows mode is experimental).
- **Claude Code.** The plugin: `/reckon:*` commands, the rescue subagent, skills and hooks.
- **Codex CLI.** The shared MCP server registered with `codex mcp add`, plus an `AGENTS.md` section.
- **OpenCode.** The shared MCP server in `opencode.json` (`mcp.servers.reckon`, the key as an `{env:RECKON_API_KEY}`
  reference), ten `/reckon-*` commands, the `@reckon-rescue` subagent and an `AGENTS.md` section. Not yet tried in a
  real OpenCode session.
