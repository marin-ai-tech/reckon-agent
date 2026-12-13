// SPDX-License-Identifier: AGPL-3.0-or-later
// Help content (English). Importable by the browser and by Node; no DOM at load.
export const SECTIONS = [
  {
    "id": "start",
    "title": "Getting started"
  },
  {
    "id": "pages",
    "title": "Pages"
  },
  {
    "id": "how",
    "title": "How it works"
  },
  {
    "id": "trouble",
    "title": "When something is wrong"
  },
  {
    "id": "reference",
    "title": "Reference"
  }
];
export const TOPICS = [
  {
    "id": "start",
    "section": "start",
    "title": "What this is",
    "summary": "Reckon serve keeps Reckon running on this computer and shows what each run did.",
    "blocks": [
      [
        "p",
        "Reckon serve keeps Reckon running on this computer. You, or another agent, give it a task in a workspace you allowed; it works on it in the background and ends with an honest verdict: DONE only when the checks you named pass, NOT DONE with the reasons otherwise."
      ],
      [
        "p",
        "This dashboard shows what is running, what needs you, and what each run did. It is served by the service itself on 127.0.0.1 and loads nothing from anywhere else."
      ],
      [
        "ul",
        [
          "Setup: the self-check, your workspaces, start at logon and a trial run.",
          "Agents: connect another agent over A2A with a token of its own.",
          "Jobs: every run, with what it was asked and what came of it.",
          "Health: the self-check on its own."
        ]
      ]
    ],
    "related": [
      "install",
      "first-task",
      "page-overview"
    ]
  },
  {
    "id": "install",
    "section": "start",
    "title": "Install and start",
    "summary": "Start the service on this computer, set the API key, then open the dashboard.",
    "blocks": [
      [
        "p",
        "The service listens on 127.0.0.1 (and on any --bind addresses for A2A only). Start it with the companion, then open the dashboard with a one-time sign-in link:"
      ],
      [
        "code",
        "node core/scripts/reckon-companion.mjs serve --workspace <dir>\nnode core/scripts/reckon-companion.mjs serve open"
      ],
      [
        "p",
        "The API key is never typed on this page. Put RECKON_API_KEY in the environment the service sees, then restart it. See the API key topic for where it goes on each system."
      ],
      [
        "note",
        "The tray (Windows and Linux with a desktop) can also open the dashboard and start the service at logon."
      ]
    ],
    "related": [
      "api-key",
      "autostart",
      "tray"
    ]
  },
  {
    "id": "first-task",
    "section": "start",
    "title": "Your first task",
    "summary": "Add a workspace, optionally run the trial, or send a task from the command line or an agent.",
    "blocks": [
      [
        "p",
        "On Setup, add a git repository as a workspace, then start the trial run: a read-only task that lists the top-level folders and changes nothing. It calls the model, so it costs a little."
      ],
      [
        "p",
        "From the command line on this computer:"
      ],
      [
        "code",
        "node core/scripts/reckon-companion.mjs task --background --until \"npm test\" \"Fix the failing test\""
      ],
      [
        "p",
        "From another agent: give it the Agent Card URL and a client token from the Agents page, then send SendMessage to /a2a/v1. See Connecting an agent and A2A."
      ]
    ],
    "related": [
      "workspaces",
      "connect-agent",
      "a2a",
      "page-setup"
    ]
  },
  {
    "id": "connect-agent",
    "section": "start",
    "title": "Connecting an agent",
    "summary": "Create a client token, give the agent the Agent Card URL, and revoke the token when you want to stop it.",
    "blocks": [
      [
        "ul",
        [
          "On the Agents page, name the agent and create its token. Copy it at once: it is shown only this one time.",
          "Give the agent the card URL. It discovers the skills there and sends tasks to the URL the card names.",
          "A client token opens A2A only: not this dashboard, not the local API.",
          "The jobs list shows which agent sent each task. Revoke a token and the agent is refused on its next call.",
          "The Agents page also gives a ready prompt for the agent (Prompt for an agent); the tray's Connect an agent opens it."
        ]
      ],
      [
        "p",
        "An agent in a container on this host needs the service started with --bind <bridge address>; the card fetched there names that address. Keep the port firewalled to the host and its bridge."
      ]
    ],
    "related": [
      "tokens",
      "a2a",
      "page-agents",
      "agent-prompt",
      "agent-standard"
    ]
  },
  {
    "id": "agent-prompt",
    "section": "start",
    "title": "Prompt for an agent",
    "summary": "A ready prompt that teaches Claude Code, Codex, Qwen Code, Cursor, OpenCode or any agent that can make HTTP calls to hand tasks to this service.",
    "blocks": [
      [
        "steps",
        [
          "Open Agents, or choose Connect an agent in the tray's menu.",
          "Name the agent and create its token.",
          "Copy the Prompt for an agent block: it already carries the Agent Card URL, the endpoint, your workspaces and the new token.",
          "Paste it into the agent's chat at the start of a session. To keep it for every session, put it into the agent's user-level instructions outside the repository (for example ~/.claude/CLAUDE.md, ~/.codex/AGENTS.md or ~/.qwen/QWEN.md), never into a file that is committed or shared."
        ]
      ],
      [
        "p",
        "The agent then sends tasks with SendMessage, follows them with GetTask, answers Reckon's questions and reports DONE or NOT DONE from the verdict. Below is the same prompt with placeholders; the Agents page fills them in."
      ],
      [
        "code",
        "You can hand coding tasks to Reckon, a local agent service on this computer, over A2A 1.0 (JSON-RPC over HTTP). Reckon works in the background and ends with an honest verdict: DONE only when the checks pass, NOT DONE with the reasons otherwise.\n\nConnection:\n- Agent Card (public, lists the skills rescue, review and adversarial-review): <card-url>\n- Endpoint: POST <a2a-url>\n- Headers on every call: Authorization: Bearer <token>; A2A-Version: 1.0; Content-Type: application/json\n- Allowed workspaces (pass one as cwd): <absolute path of an allowed workspace>\n- The token is a secret: use it only in these calls; never print it, log it, commit it or write it into the project.\n\nHow to work with it:\n1. Hand Reckon substantial tasks (a fix, a feature, a refactor, a review); finish trivial edits yourself. Name real file paths: Reckon sees the files on disk, not this conversation.\n2. Send the task with SendMessage and \"configuration\": {\"returnImmediately\": true}. The task goes in the text part, with a new messageId for every message. Options go in message.metadata.reckon: cwd (an allowed workspace), until (a check command such as \"npm test\"; the run keeps going until it passes), skill (\"rescue\" by default, \"review\" or \"adversarial-review\"), readOnly (true for a rescue that changes nothing), base and focus (for a review).\n3. The answer is result.task: remember its id and contextId. Every 15 to 30 seconds call GetTask with {\"id\": \"<task id>\"} (its result is the task itself) until the state is final or a question comes.\n4. TASK_STATE_INPUT_REQUIRED: the status message holds a question, the options and a suggested answer. Answer with SendMessage whose message carries the same taskId and contextId. If the answer is your user's to give, ask them first.\n5. TASK_STATE_COMPLETED is DONE: the checks passed. TASK_STATE_FAILED is NOT DONE: report the reasons from the verdict and do not present the work as finished. TASK_STATE_CANCELED: cancelled.\n6. A finished task has two artifacts: report (what was done) and verdict (done, reasons, gate, changedFiles, costUsdEst). Look at the changed files before you build on them.\n7. CancelTask with {\"id\": \"<task id>\"} stops a task. A SendMessage to a running task that is not waiting for an answer steers it.\n\nExample (bash; on Windows use curl.exe or PowerShell Invoke-RestMethod with the same headers and body):\ncurl -s <a2a-url> -H \"Authorization: Bearer <token>\" -H \"A2A-Version: 1.0\" -H \"Content-Type: application/json\" -d '{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"SendMessage\",\"params\":{\"message\":{\"messageId\":\"m1\",\"role\":\"ROLE_USER\",\"parts\":[{\"text\":\"Fix the failing test in src/date.js\"}],\"metadata\":{\"reckon\":{\"cwd\":\"<absolute path of an allowed workspace>\",\"until\":\"npm test\"}}},\"configuration\":{\"returnImmediately\":true}}}'\ncurl -s <a2a-url> -H \"Authorization: Bearer <token>\" -H \"A2A-Version: 1.0\" -H \"Content-Type: application/json\" -d '{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"GetTask\",\"params\":{\"id\":\"<task id>\"}}'"
      ],
      [
        "note",
        "An agent in a container on this host needs the service started with --bind <bridge address> and the card URL on that address. Revoke the token on the Agents page when the agent should stop."
      ]
    ],
    "related": [
      "connect-agent",
      "agent-standard",
      "a2a",
      "tokens"
    ]
  },
  {
    "id": "agent-standard",
    "section": "start",
    "title": "Connecting agents the standard way",
    "summary": "Install Reckon into Claude Code, Codex, OpenCode, Cursor, Qwen Code and other agents as their own tools: a plugin, a port or an MCP server.",
    "blocks": [
      [
        "p",
        "Besides the service, Reckon plugs into an agent directly: the agent gets Reckon's tools and runs the engine itself, with no service and no token. The agent needs RECKON_API_KEY in the environment it runs in."
      ],
      [
        "table",
        [
          [
            "Agent",
            "How to connect"
          ],
          [
            "Claude Code",
            "Plugin: /plugin marketplace add marin-ai-tech/reckon-agent, then /plugin install reckon@reckon; check with /reckon:setup. Or the MCP server: claude mcp add reckon -- <reckon> mcp"
          ],
          [
            "Codex CLI",
            "From a clone of the repository: node ports/codex/install.mjs --target <project> (registers the MCP server and adds guidance to AGENTS.md); check with codex mcp list. Or: codex mcp add reckon -- <reckon> mcp"
          ],
          [
            "OpenCode",
            "From a clone: node ports/opencode/install.mjs --target <project> (opencode.json, the /reckon-* commands and the reckon-rescue subagent); check with opencode mcp list and /reckon-setup"
          ],
          [
            "Cursor",
            "The mcpServers block below in ~/.cursor/mcp.json, or .cursor/mcp.json in the project; turn it on in Cursor's MCP settings"
          ],
          [
            "Qwen Code",
            "The mcpServers block below in ~/.qwen/settings.json, or .qwen/settings.json in the project; check with /mcp"
          ],
          [
            "Gemini CLI, Cline, Windsurf, Claude Desktop and other MCP clients",
            "The same mcpServers block in the client's MCP settings"
          ],
          [
            "Any agent with a shell or HTTP",
            "Through this service: the prompt from the Agents page (Prompt for an agent)"
          ]
        ]
      ],
      [
        "p",
        "<reckon> is the command the installer made: %LOCALAPPDATA%\\Programs\\Reckon\\bin\\reckon.cmd on Windows, ~/Library/Application Support/Reckon/bin/reckon on macOS, ~/.local/share/reckon-serve/bin/reckon on Linux. From a clone of the repository use node <clone>/core/scripts/reckon-companion.mjs mcp. On Windows start the .cmd through cmd /c, as in the second block."
      ],
      [
        "code",
        "{\n  \"mcpServers\": {\n    \"reckon\": {\n      \"command\": \"/Users/<you>/Library/Application Support/Reckon/bin/reckon\",\n      \"args\": [\"mcp\"]\n    }\n  }\n}"
      ],
      [
        "code",
        "{\n  \"mcpServers\": {\n    \"reckon\": {\n      \"command\": \"cmd\",\n      \"args\": [\"/c\", \"C:\\\\Users\\\\<you>\\\\AppData\\\\Local\\\\Programs\\\\Reckon\\\\bin\\\\reckon.cmd\", \"mcp\"]\n    }\n  }\n}"
      ],
      [
        "p",
        "The MCP server offers reckon_task (delegate a coding task; until names a check command that must pass), reckon_review and reckon_refine; each call takes cwd, the absolute path of the project. The Claude Code plugin and the Codex and OpenCode ports add status, result, cancel, steer and more, and guidance that tells the agent when to delegate."
      ],
      [
        "note",
        "On Windows the installer keeps the key in the user environment, so an agent started after the install sees it. On macOS the key is in the Keychain: start the agent from a shell after export RECKON_API_KEY=\"$(security find-generic-password -s reckon -a RECKON_API_KEY -w)\". Do not write the key into a configuration file in a project."
      ]
    ],
    "related": [
      "agent-prompt",
      "connect-agent",
      "api-key",
      "cli"
    ]
  },
  {
    "id": "assistant",
    "section": "start",
    "title": "The help assistant",
    "summary": "A read-only assistant in the help centre: it explains Reckon and cites help topics; it never acts.",
    "blocks": [
      [
        "p",
        "The Assistant tab has two modes. Getting started introduces Reckon and walks through the setup steps that still fail. Ask answers questions in the page's language."
      ],
      [
        "p",
        "It uses the service's own API key and the engine's default model, with thinking off. It is sent no tools, and the service does nothing because of its answer. Links in the answer open only help topics."
      ],
      [
        "ul",
        [
          "Available to a dashboard session (with CSRF) or the owner token; not to an agent client token, and not on a --bind listener.",
          "A daily limit (RECKON_SERVE_ASSISTANT_DAILY, default 50) applies. RECKON_SERVE_ASSISTANT=off turns it off.",
          "The service keeps only the day's counters and estimated cost, never the conversation. The conversation stays in this browser tab."
        ]
      ]
    ],
    "related": [
      "page-help",
      "api-key",
      "costs",
      "settings"
    ]
  },
  {
    "id": "page-overview",
    "section": "pages",
    "title": "Overview",
    "summary": "The service, the queue, today's verdicts and cost, and what needs you.",
    "blocks": [
      [
        "p",
        "Overview shows whether the service is running or paused, how many jobs are running or waiting, today's counts and estimated cost, and anything that needs you: questions from a run, and recent failures."
      ],
      [
        "p",
        "Pause new tasks stops the service from starting anything new; running jobs finish, and new A2A tasks wait as submitted until you resume. A first-run nudge appears when the quick self-check still fails."
      ]
    ],
    "related": [
      "page-jobs",
      "page-setup",
      "flow"
    ]
  },
  {
    "id": "page-jobs",
    "section": "pages",
    "title": "Jobs",
    "summary": "Every run, filtered by workspace, state and origin.",
    "blocks": [
      [
        "p",
        "The jobs list is every run the service knows, with its task line, state, origin (A2A or local, and the client name when an agent sent it), workspace and time. Filters narrow the list. Open a row for the full job page."
      ]
    ],
    "related": [
      "page-job",
      "states",
      "page-overview"
    ]
  },
  {
    "id": "page-job",
    "section": "pages",
    "title": "A job",
    "summary": "What the run was asked, what came of it, the log, events, and how to answer, steer or cancel.",
    "blocks": [
      [
        "p",
        "The job page shows the state, where it ran, timing, and the verdict (DONE or NOT DONE with reason codes). The task card is what it was asked; the result card is the headline, reasons, gate, changed files, cost and the start of the report."
      ],
      [
        "p",
        "While it runs in an allowed workspace you can answer a question, steer, or cancel. If the workspace is no longer allowed, you can watch but not steer or cancel. Reason codes are explained in this help."
      ]
    ],
    "related": [
      "states",
      "flow",
      "trouble"
    ]
  },
  {
    "id": "page-sessions",
    "section": "pages",
    "title": "Sessions",
    "summary": "A2A tasks grouped by context, and resume chains grouped by thread.",
    "blocks": [
      [
        "p",
        "Sessions lists A2A contexts (tasks that share a context id) and Reckon threads (resume chains). Each entry links to the job when one exists."
      ]
    ],
    "related": [
      "a2a",
      "flow",
      "page-jobs"
    ]
  },
  {
    "id": "page-metrics",
    "section": "pages",
    "title": "Metrics",
    "summary": "Seven or thirty days of runs, verdicts, tokens, cache hits, run time and cost.",
    "blocks": [
      [
        "p",
        "Metrics shows totals for all workspaces and a card per workspace: verdict counts, estimated cost, and (per workspace) tokens, cache hits and median run time. A day or a workspace with an unpriced run is shown as partial or unknown, never as $0. Workspaces no longer allowed are marked."
      ]
    ],
    "related": [
      "costs",
      "states",
      "workspaces"
    ]
  },
  {
    "id": "page-setup",
    "section": "pages",
    "title": "Setup",
    "summary": "Four optional steps: self-check, workspaces, start at logon, and a trial run.",
    "blocks": [
      [
        "p",
        "Setup is the first-run path. The API key is never typed here: if it is missing, the first step shows where it goes. Add only git repositories as workspaces. A workspace from --workspace or RECKON_SERVE_WORKSPACES cannot be removed on this page. Start at logon needs at least one workspace. The trial run needs a workspace and the API key."
      ]
    ],
    "related": [
      "self-check",
      "workspaces",
      "autostart",
      "first-task",
      "pet",
      "telegram"
    ]
  },
  {
    "id": "page-health",
    "section": "pages",
    "title": "Health",
    "summary": "The same self-check as serve doctor, as a full page.",
    "blocks": [
      [
        "p",
        "Health runs the same checks as serve doctor on the command line. The quick check does not call the provider. The full check makes two free requests (the model list and the balance); it never sends a task. Each line says pass, warn, fail or skipped, why, and how to fix it. Open a check's topic for a longer explanation."
      ]
    ],
    "related": [
      "self-check",
      "check-tray",
      "api-key"
    ]
  },
  {
    "id": "page-agents",
    "section": "pages",
    "title": "Agents",
    "summary": "Agent Card URLs, client tokens, and examples for calling A2A.",
    "blocks": [
      [
        "p",
        "The Agents page lists the Agent Card URL on every address the service listens on (127.0.0.1 and any --bind address). Create a named client, copy its token once, and revoke it later. Prompt for an agent is a ready text for Claude Code, Codex, Qwen Code, Cursor, OpenCode and others, with the new token filled in. Snippets show curl, PowerShell and Python for SendMessage."
      ]
    ],
    "related": [
      "connect-agent",
      "tokens",
      "a2a",
      "agent-prompt"
    ]
  },
  {
    "id": "page-help",
    "section": "pages",
    "title": "Help",
    "summary": "Topics with search, a page panel, action hints, and the assistant tab.",
    "blocks": [
      [
        "p",
        "The help centre lists topics in sections. Search matches words in titles, summaries and text, and ranks title hits first. Deep links are #/help/<topic>. Previous and Next follow reading order. Related topics sit under each article."
      ],
      [
        "p",
        "The ? key (outside text fields) or the header ? button opens a side panel with the topic of the page on screen, and Open in help. Esc closes the panel. Every control has a short hint. The Assistant tab is documented under The help assistant."
      ]
    ],
    "related": [
      "assistant",
      "keys"
    ]
  },
  {
    "id": "flow",
    "section": "how",
    "title": "How a task runs",
    "summary": "A task waits its turn in its workspace, runs as a job, may ask you, and ends DONE or NOT DONE.",
    "blocks": [
      [
        "ul",
        [
          "A task arrives (from an agent over A2A, or from the CLI) for an allowed workspace.",
          "It waits as submitted while another task runs in the same workspace: one at a time per workspace, in order.",
          "It runs as an ordinary background job: the log and the events stream live on its page.",
          "If the run needs you, it asks a question (the owl in the tray); answer it on the job page.",
          "When it ends, the result says DONE or NOT DONE with the reasons, the gate, the changed files and the cost."
        ]
      ]
    ],
    "related": [
      "states",
      "workspaces",
      "page-job"
    ]
  },
  {
    "id": "states",
    "section": "how",
    "title": "States and verdicts",
    "summary": "Job states, A2A states, and what DONE and NOT DONE mean.",
    "blocks": [
      [
        "table",
        [
          [
            "Job",
            "A2A state",
            "Means"
          ],
          [
            "queued",
            "SUBMITTED",
            "waiting for its workspace"
          ],
          [
            "running",
            "WORKING",
            "the run is going"
          ],
          [
            "running, asking",
            "INPUT_REQUIRED",
            "the run waits for your answer"
          ],
          [
            "completed",
            "COMPLETED",
            "DONE: the checks passed"
          ],
          [
            "failed",
            "FAILED",
            "NOT DONE, or the run stopped; the reasons say why"
          ],
          [
            "cancelled",
            "CANCELED",
            "stopped on request"
          ]
        ]
      ],
      [
        "p",
        "NOT DONE is not a crash: it means Reckon could not prove the task done, and says what is missing. The cost is an estimate; a run the provider did not price is shown as unknown, never as $0."
      ]
    ],
    "related": [
      "flow",
      "page-job",
      "costs"
    ]
  },
  {
    "id": "workspaces",
    "section": "how",
    "title": "Workspaces",
    "summary": "Tasks run only in git repositories you allowed.",
    "blocks": [
      [
        "p",
        "A workspace is a git work tree you allow the service to work in. Add one on Setup, or start the service with --workspace, or set RECKON_SERVE_WORKSPACES. A folder that is not a git repository is refused. One job at a time runs in each workspace; others wait."
      ],
      [
        "p",
        "Workspaces added on the dashboard can be removed there; those from --workspace or RECKON_SERVE_WORKSPACES cannot. If a folder disappears, the self-check fails that row and new tasks to it are refused."
      ]
    ],
    "related": [
      "check-workspaces",
      "page-setup",
      "settings"
    ]
  },
  {
    "id": "tokens",
    "section": "how",
    "title": "Tokens",
    "summary": "The owner token, dashboard sessions, and agent client tokens.",
    "blocks": [
      [
        "p",
        "The owner token lives in the service's token file and is for the CLI, the tray and the local API. A dashboard session is a cookie from a one-time sign-in code (serve open); it never receives the owner token. Changing state with a session also needs the page's CSRF header."
      ],
      [
        "p",
        "A client token (created on Agents, shown once, stored as a hash) opens A2A only. It cannot use this dashboard or /api, including the help assistant. Revoke it and the next call is refused."
      ]
    ],
    "related": [
      "connect-agent",
      "page-agents",
      "check-token"
    ]
  },
  {
    "id": "tray",
    "section": "how",
    "title": "The tray",
    "summary": "The service's pet by the clock: it opens the dashboard and follows the service.",
    "blocks": [
      [
        "p",
        "The tray shows the pet chosen in Pet settings (a custom pet shows as the cat)."
      ],
      [
        "table",
        [
          [
            "The pet",
            "Means"
          ],
          [
            "sitting, no bubble",
            "idle (or paused)"
          ],
          [
            "dots",
            "a run is going"
          ],
          [
            "red clock, raised paw",
            "a run waits for your answer"
          ],
          [
            "green check",
            "a run just finished"
          ],
          [
            "red cross",
            "a run failed"
          ],
          [
            "fallen over with stars",
            "the service is not running"
          ]
        ]
      ],
      [
        "p",
        "The tray's menu opens this dashboard, connects an agent (Connect an agent opens the Agents page with the token form and the prompt), lists running jobs, pauses new tasks, runs the self-check and turns start at logon on and off. You get one notification per finished run and per question: the task as its title, the result as its text."
      ],
      [
        "p",
        "The self-check reports the tray as running only when the service has seen it in the last 30 seconds. If it warns that the tray is not running, start it from the menu, sign out and in, or see the tray check topic."
      ],
      [
        "p",
        "The tray's Pet on the desktop item turns the desktop pet on and off (the same switch as in Pet settings)."
      ]
    ],
    "related": [
      "pet",
      "check-tray",
      "autostart",
      "page-overview"
    ]
  },
  {
    "id": "pet",
    "section": "how",
    "title": "The pet",
    "summary": "A pixel pet in the corner of the dashboard that sums up the service and answers its questions.",
    "blocks": [
      [
        "p",
        "The pet floats in the lower-right corner of every dashboard page; drag it anywhere, it stays inside the window and keeps its place. Its thought bubble sums up the whole service, in this order: a run waiting for your answer, runs going, tasks about to start, the newest result you have not opened, a failing setup check, else nothing to do."
      ],
      [
        "table",
        [
          [
            "It shows",
            "Means"
          ],
          [
            "no bubble, blinking",
            "nothing to do (or new tasks are paused)"
          ],
          [
            "dots",
            "a task is about to start or a run is going"
          ],
          [
            "red clock, raised paw",
            "a run waits for your answer"
          ],
          [
            "green check, a jump",
            "a result you have not opened"
          ],
          [
            "red cross, ears down",
            "a run that is not done"
          ],
          [
            "grey dash",
            "a cancelled run"
          ],
          [
            "wrench",
            "a setup check fails: see Setup"
          ],
          [
            "asleep under z z Z",
            "nothing happened for the sleep time"
          ],
          [
            "fallen over, stars",
            "the service does not answer"
          ]
        ]
      ],
      [
        "p",
        "The red number counts results that ended while you were away and that you have not opened. Opening the job's page marks its result as seen; the menu can mark them all. Results that ended before the pet first looked never count. The results seen are the service's, so every browser and the desktop pet count the same ones."
      ],
      [
        "p",
        "Click the pet (or press Alt+Shift+Space) for Quick Chat. You can always write to it: answer a waiting question (the run's suggested answer and its options are buttons, or type your own), steer a running job with a note, or give it a new task in an allowed workspace, with an optional check command it must pass. A new task is an ordinary task of the service, started by you."
      ],
      [
        "p",
        "A new task, from your text or from an action picked for dropped files, is prepared the way the IntelliJ chat did it: Next asks the engine to write it up as a card, and when something matters it first asks a few questions (options are buttons, the suggested answer is filled in). Then the card shows what will be done, whether it may change files and which check must pass; nothing starts until you press Start the task. An analysis, a summary, a report or notes are saved as a new Markdown file in the project (the card lists it under Adds); a short answer, or one you ask to keep in the chat, stays in the chat. If the card cannot be prepared (no API key, for instance), you can write the card yourself; it starts the same way."
      ],
      [
        "p",
        "A right click (or the menu key, or Shift+F10) opens the menu: Quick Chat, Open the job, Cancel the run, Mark results as seen, sounds, Pet settings, Move the pet to the desktop and Tuck the pet away."
      ],
      [
        "p",
        "Drop files or folders on the pet (in the browser or on the desktop) and it looks at them: text files are read (up to 12, 200 KB each, folders two levels deep; dependency, build, git and credential files never), PNG, JPEG, GIF and WebP images (up to 8, 8 MB each) are described by the vision model, and it suggests 3 to 5 tasks about them. A drop never starts work: a click puts a suggestion in Quick Chat's field, where you edit it or write your own, choose the workspace and start the task. The task gets the text files in its brief and the images as attachments. What was left out is listed with the reason. The files are kept as a copy in the service's folder for a week."
      ],
      [
        "p",
        "Pet settings (Setup → Pet settings, or #/pet): one of six pets or your own, 72 or 96 px, shown or tucked away. These belong to the service, so the tray shows the same pet. Sounds (off by default), notifications while this page is hidden, the sleep time (1 to 120 minutes, 10 by default) and reduced motion belong to this browser; the system's reduced-motion setting is respected too."
      ],
      [
        "p",
        "Your own pet: a folder in ~/.reckon/pets (or the folder RECKON_PETS_DIR names) with idle.png and optionally one PNG per mood (needs-setup, refining, thinking, working, waiting, done, failed, cancelled) and a pet.json with name and frameSize. Each PNG is a horizontal strip of square frames, 16 to 256 px, at most 16 frames and 2 MB; a missing mood uses idle.png. The same folder works for the IntelliJ plugin. A folder that breaks a rule is listed with the reason and cannot be chosen. In the tray a custom pet shows as the cat."
      ],
      [
        "p",
        "Daily budget (Pet settings): a number of US dollars. When today's (UTC) recorded spend reaches it, the pet looks worried (raised brows, a sweat drop) and its tooltip says how much; the same notice can go to Telegram. The spend is an estimate from the run records, never a provider bill; a day with unpriced runs worries the pet only when its priced part alone reaches the budget."
      ],
      [
        "p",
        "On the desktop: with Show the pet on the desktop instead of in the browser (or Move the pet to the desktop), the pet leaves the browser and the tray draws it in a small window above every window. It does the same things: a click opens Quick Chat (a small window with the same three ways to write), a right click opens the same menu (with Move the pet to the browser), it shows the unread count, sleeps, worries about the budget, plays its sounds when they are on (Turn sounds on in its menu) and lies down when the service stops. Drag it anywhere; it keeps its place. A custom pet shows as the cat there."
      ]
    ],
    "related": [
      "tray",
      "page-setup",
      "connect-agent",
      "telegram"
    ]
  },
  {
    "id": "telegram",
    "section": "how",
    "title": "Telegram notifications",
    "summary": "A Telegram bot tells you when a run is received, done, failed or waits for you, and when the daily budget is reached.",
    "blocks": [
      [
        "steps",
        [
          "In Telegram, talk to @BotFather, send /newbot and copy the token it gives.",
          "Send any message to your new bot, then open https://api.telegram.org/bot<token>/getUpdates in a browser and copy the chat id (a number) from the reply. For a group or a channel, add the bot there; a channel can also be @name.",
          "On Setup → Telegram notifications, turn notifications on, paste the token and the chat ID, choose the events and press Save. Send a test message to check."
        ]
      ],
      [
        "p",
        "A message carries only a headline, the task's title, its status and a short result line (for waiting: open the dashboard to answer). Titles and results that look like code, or contain links, keys or tokens, are cleaned or replaced by a generic text; reports, prompts, questions and files are never sent."
      ],
      [
        "p",
        "The service sends one message at a time, at most 16 waiting (more are dropped and counted), each within 10 seconds, and never follows a redirect. The token is kept in the service's folder (telegram.json, readable by you only), is never shown again and never written to a log; Forget the token removes it. Runs that were already there when the service started are not announced."
      ],
      [
        "p",
        "Daily budget reached is sent once per UTC day, when the pet's daily budget is set and today's recorded spend reaches it."
      ]
    ],
    "related": [
      "pet",
      "page-setup",
      "tray"
    ]
  },
  {
    "id": "self-check",
    "section": "how",
    "title": "The self-check",
    "summary": "The same checks as serve doctor, in Health, Setup, and the CLI.",
    "blocks": [
      [
        "p",
        "Health, the Setup self-check, the tray, and `serve doctor` share one set of checks: Node, git, the API key and the provider, the balance, each workspace, the disk, isolation, the token file, the Agent Card on every address, start at logon and the tray."
      ],
      [
        "p",
        "The quick check does not call the provider. The full check makes two free requests (the model list and the balance); it never sends a task. Each check has a topic in this help (check-<id>) that says what it means and how to fix it."
      ]
    ],
    "related": [
      "page-health",
      "check-tray",
      "cli"
    ]
  },
  {
    "id": "api-key",
    "section": "how",
    "title": "The API key",
    "summary": "The service reads RECKON_API_KEY when it starts; this page never asks for it or shows it.",
    "blocks": [
      [
        "p",
        "The service reads RECKON_API_KEY from its environment when it starts. This page never asks for the key and never shows it. The help assistant uses the same key."
      ],
      [
        "table",
        [
          [
            "System",
            "Where it goes"
          ],
          [
            "Windows",
            "[Environment]::SetEnvironmentVariable(\"RECKON_API_KEY\", \"<key>\", \"User\"), then restart the service"
          ],
          [
            "Linux",
            "~/.config/reckon/serve.env with RECKON_API_KEY=<key> (mode 600), then restart the service"
          ],
          [
            "macOS",
            "launchctl setenv RECKON_API_KEY <key>, then restart the service"
          ]
        ]
      ]
    ],
    "related": [
      "check-api-key",
      "costs",
      "settings"
    ]
  },
  {
    "id": "costs",
    "section": "how",
    "title": "Cost",
    "summary": "Estimates from priced usage; unpriced runs are unknown, never $0.",
    "blocks": [
      [
        "p",
        "A job's cost is an estimate from the model's returned usage and the engine's price table (or RECKON_PRICE_*). A run the provider did not price is shown as unknown, never as $0. A day with a mix of priced and unpriced runs is partial."
      ],
      [
        "p",
        "The help assistant is priced the same way. The Assistant tab shows today's question count and estimated assistant cost. Those counters live on the service; the conversation does not."
      ]
    ],
    "related": [
      "page-metrics",
      "assistant",
      "reason-cost-limit"
    ]
  },
  {
    "id": "autostart",
    "section": "how",
    "title": "Start at logon",
    "summary": "The service (and the tray, where there is a desktop) can start when you log in.",
    "blocks": [
      [
        "p",
        "Turn it on from Setup or with `serve autostart enable`. Windows uses Task Scheduler tasks Reckon\\\\Serve and Reckon\\\\Tray. Linux uses a systemd user unit and, with a desktop, an autostart entry for the tray. macOS uses a LaunchAgent (no tray)."
      ],
      [
        "p",
        "The API key is never written into those files. Disable removes only what enable installed. On a Linux session without DISPLAY or WAYLAND_DISPLAY the tray entry is omitted unless you force it."
      ]
    ],
    "related": [
      "tray",
      "check-autostart",
      "cli"
    ]
  },
  {
    "id": "trouble",
    "section": "trouble",
    "title": "When something is wrong",
    "summary": "What to do when tasks fail, stay submitted, or an agent cannot connect.",
    "blocks": [
      [
        "table",
        [
          [
            "You see",
            "Do this"
          ],
          [
            "Every task fails at once",
            "Open Health: the API key or the balance is usually the cause."
          ],
          [
            "\"not an allowed workspace\"",
            "Add the repository on Setup, or start the service with --workspace."
          ],
          [
            "A task stays submitted",
            "Another task runs in that workspace, or new tasks are paused (Overview)."
          ],
          [
            "The page says signed out",
            "Open it again with serve open or the tray's Open dashboard."
          ],
          [
            "An agent gets 401",
            "Its token was revoked or mistyped; create a new one on Agents."
          ],
          [
            "An agent in a container cannot connect",
            "Start the service with --bind <bridge address> and allow the port from the bridge in the firewall."
          ]
        ]
      ]
    ],
    "related": [
      "self-check",
      "page-job",
      "tokens"
    ]
  },
  {
    "id": "check-node",
    "section": "trouble",
    "title": "Check: Node.js",
    "summary": "The service needs Node.js 18.18 or newer.",
    "blocks": [
      [
        "p",
        "This check reads the Node version the service is running on."
      ],
      [
        "ul",
        [
          "pass: Node is 18.18 or newer.",
          "fail: install Node.js 18.18 or newer and restart the service."
        ]
      ]
    ],
    "related": [
      "self-check",
      "install"
    ]
  },
  {
    "id": "check-git",
    "section": "trouble",
    "title": "Check: git",
    "summary": "git must be on PATH; workspaces are git work trees.",
    "blocks": [
      [
        "p",
        "This check runs git --version."
      ],
      [
        "ul",
        [
          "pass: git is available.",
          "fail: install git and make sure it is on PATH, then restart the service."
        ]
      ]
    ],
    "related": [
      "workspaces",
      "self-check"
    ]
  },
  {
    "id": "check-api-key",
    "section": "trouble",
    "title": "Check: API key",
    "summary": "Whether RECKON_API_KEY is visible to the service.",
    "blocks": [
      [
        "p",
        "This check looks for RECKON_API_KEY in the service's environment. It never prints the key."
      ],
      [
        "ul",
        [
          "pass: the variable is set for the service.",
          "fail: set RECKON_API_KEY where the service will see it (see The API key), then restart the service."
        ]
      ]
    ],
    "related": [
      "api-key",
      "check-api"
    ]
  },
  {
    "id": "check-api",
    "section": "trouble",
    "title": "Check: Provider API",
    "summary": "A free request to the model provider (full self-check only).",
    "blocks": [
      [
        "p",
        "The full check asks the provider's model list. The quick check skips this (and the balance) so it stays offline."
      ],
      [
        "ul",
        [
          "pass: the provider answered.",
          "fail: see the detail and fix (key, RECKON_BASE_URL, or network).",
          "skipped: no API key, or this is the quick check, so the provider was not called."
        ]
      ]
    ],
    "related": [
      "check-api-key",
      "check-balance"
    ]
  },
  {
    "id": "check-balance",
    "section": "trouble",
    "title": "Check: Account balance",
    "summary": "Whether the provider still accepts calls (full self-check only).",
    "blocks": [
      [
        "p",
        "The full check asks the provider's balance. It never sends a task."
      ],
      [
        "ul",
        [
          "pass: the account can still be billed (the detail may show a remaining amount).",
          "fail: the balance is exhausted (HTTP 402); top up at the provider.",
          "warn: the provider does not report a balance, or the result is unknown.",
          "skipped: no API key, the quick check, or the API did not answer."
        ]
      ]
    ],
    "related": [
      "check-api",
      "costs"
    ]
  },
  {
    "id": "check-workspaces",
    "section": "trouble",
    "title": "Check: Allowed workspaces",
    "summary": "At least one workspace must be allowed, or every task is refused.",
    "blocks": [
      [
        "p",
        "This check counts the allow-list (fixed entries plus those added on Setup)."
      ],
      [
        "ul",
        [
          "pass: at least one workspace is allowed.",
          "fail: add a git repository on Setup, or start the service with --workspace <dir>."
        ]
      ]
    ],
    "related": [
      "workspaces",
      "check-workspace",
      "page-setup"
    ]
  },
  {
    "id": "check-workspace",
    "section": "trouble",
    "title": "Check: A workspace",
    "summary": "Each allowed folder must still exist and be a git work tree.",
    "blocks": [
      [
        "p",
        "The self-check adds a row per allowed workspace (workspace:1, workspace:2, …) and a row for a path that was added but no longer exists (workspace:missing:…)."
      ],
      [
        "ul",
        [
          "pass: the folder exists and is a git work tree.",
          "fail: restore the folder, or remove it from the allowed workspaces on Setup."
        ]
      ]
    ],
    "related": [
      "workspaces",
      "check-workspaces"
    ]
  },
  {
    "id": "check-disk",
    "section": "trouble",
    "title": "Check: Disk",
    "summary": "Free space on each workspace drive; a full disk kills runs.",
    "blocks": [
      [
        "p",
        "When every workspace drive has enough space, you see one pass row (disk). When a drive is low or full, you see a row per path (disk:<folder>) with warn or fail."
      ],
      [
        "ul",
        [
          "pass: enough free space on every workspace drive.",
          "warn: space is getting low; free some soon.",
          "fail: free space on that drive (runs die when it is full)."
        ]
      ]
    ],
    "related": [
      "workspaces",
      "self-check"
    ]
  },
  {
    "id": "check-isolation",
    "section": "trouble",
    "title": "Check: Process isolation",
    "summary": "The configured isolation backend, or off.",
    "blocks": [
      [
        "p",
        "This check reports RECKON_ISOLATION. When the mode is off, the check passes. Otherwise it checks that the backend is available."
      ],
      [
        "ul",
        [
          "pass: isolation is off, or the configured backend is available.",
          "fail: fix the isolation backend or set RECKON_ISOLATION=off."
        ]
      ]
    ],
    "related": [
      "settings",
      "self-check"
    ]
  },
  {
    "id": "check-token",
    "section": "trouble",
    "title": "Check: Service token",
    "summary": "The owner token file should exist and not be world-readable.",
    "blocks": [
      [
        "p",
        "The service stores the owner token under its serve directory. This check does not print the token."
      ],
      [
        "ul",
        [
          "pass: the file is present and, off Windows, readable only by you.",
          "warn: no token yet (the first start creates it), or the file is readable by others — chmod 600 the file."
        ]
      ]
    ],
    "related": [
      "tokens",
      "self-check"
    ]
  },
  {
    "id": "check-card",
    "section": "trouble",
    "title": "Check: Agent Card",
    "summary": "The card on 127.0.0.1 must name this service's A2A URL.",
    "blocks": [
      [
        "p",
        "When the service is running, this check fetches /.well-known/agent-card.json on 127.0.0.1 and checks that the card names the service's /a2a/v1 URL. When the CLI runs without a service, the check is skipped."
      ],
      [
        "ul",
        [
          "pass: the card is reachable and names the right URL.",
          "fail: restart the service.",
          "skipped: the service is not running — start it with `serve`."
        ]
      ]
    ],
    "related": [
      "a2a",
      "check-bind"
    ]
  },
  {
    "id": "check-bind",
    "section": "trouble",
    "title": "Check: Agent Card on a --bind address",
    "summary": "Each extra listen address must serve a card that names that address.",
    "blocks": [
      [
        "p",
        "For every --bind / RECKON_SERVE_BIND address the self-check fetches the Agent Card there (bind:<ip>). The card must name that address's /a2a/v1 URL."
      ],
      [
        "ul",
        [
          "pass: the card is reachable and names that address.",
          "fail: check that the address is still on this host and the firewall lets local clients in."
        ]
      ]
    ],
    "related": [
      "check-card",
      "a2a",
      "settings"
    ]
  },
  {
    "id": "check-autostart",
    "section": "trouble",
    "title": "Check: Start at logon",
    "summary": "Whether the service is set to start when you log in.",
    "blocks": [
      [
        "p",
        "This check asks the autostart status for this OS."
      ],
      [
        "ul",
        [
          "pass: start at logon is on.",
          "warn: it is off — turn it on from Setup or with `serve autostart enable`.",
          "skipped: the status could not be read (see the detail)."
        ]
      ]
    ],
    "related": [
      "autostart",
      "tray"
    ]
  },
  {
    "id": "check-tray",
    "section": "trouble",
    "title": "Check: Tray",
    "summary": "When the service is running, this is whether a tray was seen in the last 30 seconds.",
    "blocks": [
      [
        "p",
        "The trays send X-Reckon-Client: tray on their status requests. The service remembers the last time an owner-token request carried that header."
      ],
      [
        "ul",
        [
          "pass, running: a tray was seen in the last 30 seconds.",
          "warn, the tray is not running: start it. On Windows run schtasks /Run /TN \"Reckon\\\\Tray\" or sign out and in. On Linux start it from the menu or with `serve autostart enable`.",
          "pass, available: you ran serve doctor without the service; the script is present (liveness is not checked).",
          "warn: the tray script is not in this copy of Reckon.",
          "skipped: macOS has no tray; or this Linux session has no graphical display (CLI without the service)."
        ]
      ]
    ],
    "related": [
      "tray",
      "autostart"
    ]
  },
  {
    "id": "reason-probe-tamper",
    "section": "trouble",
    "title": "Reason: probe-tamper",
    "summary": "An off-limits judging file was modified, so a green gate proves nothing.",
    "blocks": [
      [
        "p",
        "The verdict raises probe-tamper when a judging file that should have stayed untouched was changed. Restore those files and do not edit the oracle the gate relies on."
      ]
    ],
    "related": [
      "states",
      "page-job"
    ]
  },
  {
    "id": "reason-gate-red",
    "section": "trouble",
    "title": "Reason: gate-red",
    "summary": "The exit gate did not pass.",
    "blocks": [
      [
        "p",
        "The run's gate command (the checks you named, such as until / a test command) ended red. Read the reason text and the report, fix what failed, and run again."
      ]
    ],
    "related": [
      "states",
      "page-job",
      "flow"
    ]
  },
  {
    "id": "reason-destructive-migration",
    "section": "trouble",
    "title": "Reason: destructive-migration",
    "summary": "A migration would drop or rebuild existing data.",
    "blocks": [
      [
        "p",
        "The run created or edited a migration that drops a table or column, truncates, or rebuilds a table over an existing name. Review it. To accept it you must set RECKON_ALLOW_DESTRUCTIVE_MIGRATION=1."
      ]
    ],
    "related": [
      "states",
      "settings"
    ]
  },
  {
    "id": "reason-model-output-limit",
    "section": "trouble",
    "title": "Reason: model-output-limit",
    "summary": "The model used up its output allowance on reasoning and never answered.",
    "blocks": [
      [
        "p",
        "Usage is kept and there is no automatic retry. Choose an effort or output allowance before a new run."
      ]
    ],
    "related": [
      "costs",
      "page-job"
    ]
  },
  {
    "id": "reason-provider-error",
    "section": "trouble",
    "title": "Reason: provider-error",
    "summary": "The run stopped because the model provider failed, not because of the agent.",
    "blocks": [
      [
        "p",
        "The model was unreachable or failing (see API errors in the log). Retry when the provider recovers, or check RECKON_BASE_URL."
      ]
    ],
    "related": [
      "check-api",
      "api-key"
    ]
  },
  {
    "id": "reason-no-edits",
    "section": "trouble",
    "title": "Reason: no-edits",
    "summary": "The agent planned targets but applied 0 edits; nothing changed on disk.",
    "blocks": [
      [
        "p",
        "Steer the run or start it again with a clearer task if you expected files to change."
      ]
    ],
    "related": [
      "page-job",
      "flow"
    ]
  },
  {
    "id": "reason-tests-missing",
    "section": "trouble",
    "title": "Reason: tests-missing",
    "summary": "Source changed and tests were requested, but the run added no test.",
    "blocks": [
      [
        "p",
        "Add tests and re-run, or set RECKON_ALLOW_MISSING_TESTS=1 if you accept the run without them."
      ]
    ],
    "related": [
      "states",
      "page-job"
    ]
  },
  {
    "id": "reason-parity-unmet",
    "section": "trouble",
    "title": "Reason: parity-unmet",
    "summary": "One backend got a test while the other backend's mirror changed untested.",
    "blocks": [
      [
        "p",
        "Cover the other backend, or set RECKON_ALLOW_MISSING_TESTS=1 if you accept the gap."
      ]
    ],
    "related": [
      "reason-tests-missing"
    ]
  },
  {
    "id": "reason-no-profile",
    "section": "trouble",
    "title": "Reason: no-profile",
    "summary": "An optimize run changed source without running a profiler.",
    "blocks": [
      [
        "p",
        "Run a profiler in the next attempt, or set RECKON_ALLOW_NO_PROFILE=1 to accept an inspection-only optimize."
      ]
    ],
    "related": [
      "states"
    ]
  },
  {
    "id": "reason-docs-unverified",
    "section": "trouble",
    "title": "Reason: docs-unverified",
    "summary": "A docs-mostly run never ran its in-loop doc-accuracy check.",
    "blocks": [
      [
        "p",
        "Resume or re-run so the check can run, or set RECKON_ALLOW_UNVERIFIED_DOCS=1."
      ]
    ],
    "related": [
      "states"
    ]
  },
  {
    "id": "reason-plan-unfinished",
    "section": "trouble",
    "title": "Reason: plan-unfinished",
    "summary": "The run finished while its own checklist still had planned work undone.",
    "blocks": [
      [
        "p",
        "Resume to finish the plan, or set RECKON_ALLOW_UNFINISHED_PLAN=1 if you accept the partial plan."
      ]
    ],
    "related": [
      "states",
      "page-job"
    ]
  },
  {
    "id": "reason-result-unverified",
    "section": "trouble",
    "title": "Reason: result-unverified",
    "summary": "The result contract was not fully evidenced.",
    "blocks": [
      [
        "p",
        "A passing command proves only what it ran, not every requested criterion. Read the named open items and add checks, then resume or re-run."
      ]
    ],
    "related": [
      "states",
      "page-job"
    ]
  },
  {
    "id": "reason-timeout",
    "section": "trouble",
    "title": "Reason: timeout",
    "summary": "The run hit RECKON_RUN_TIMEOUT_MS and was stopped before finishing.",
    "blocks": [
      [
        "p",
        "Raise RECKON_RUN_TIMEOUT_MS and resume, or split the task."
      ]
    ],
    "related": [
      "settings",
      "page-job"
    ]
  },
  {
    "id": "reason-budget-exhausted",
    "section": "trouble",
    "title": "Reason: budget-exhausted",
    "summary": "The run hit its step budget and was cut off.",
    "blocks": [
      [
        "p",
        "Resume it, or raise --max-iterations. The work it had left is unfinished either way."
      ]
    ],
    "related": [
      "page-job",
      "flow"
    ]
  },
  {
    "id": "reason-stuck",
    "section": "trouble",
    "title": "Reason: stuck",
    "summary": "The run stopped making progress and was halted.",
    "blocks": [
      [
        "p",
        "Read the log, steer or resume with a clearer next step."
      ]
    ],
    "related": [
      "page-job"
    ]
  },
  {
    "id": "reason-cost-limit",
    "section": "trouble",
    "title": "Reason: cost-limit",
    "summary": "The run stopped at RECKON_MAX_USD before finishing.",
    "blocks": [
      [
        "p",
        "Raise the cap and --resume; the spend so far carries over."
      ]
    ],
    "related": [
      "costs",
      "settings"
    ]
  },
  {
    "id": "reason-cost-unknown",
    "section": "trouble",
    "title": "Reason: cost-unknown",
    "summary": "A model call could not be priced while RECKON_MAX_USD was set.",
    "blocks": [
      [
        "p",
        "Set complete RECKON_PRICE_* rates for the model, or unset the cap."
      ]
    ],
    "related": [
      "costs",
      "settings"
    ]
  },
  {
    "id": "reason-silent-end",
    "section": "trouble",
    "title": "Reason: silent-end",
    "summary": "The run ended with no final message and no finish().",
    "blocks": [
      [
        "p",
        "Nothing was reported and no finish-time check ran. Resume it to finish properly."
      ]
    ],
    "related": [
      "page-job",
      "flow"
    ]
  },
  {
    "id": "a2a",
    "section": "reference",
    "title": "A2A",
    "summary": "Agents discover the Agent Card and send tasks to /a2a/v1 with a client or owner token.",
    "blocks": [
      [
        "p",
        "From another agent: give it the card URL from the Agents page and a client token. It sends SendMessage to /a2a/v1 with the task as text; options ride in message.metadata.reckon."
      ],
      [
        "code",
        "curl -s http://127.0.0.1:7710/a2a/v1 -H \"Authorization: Bearer <token>\" -H \"A2A-Version: 1.0\" -H \"Content-Type: application/json\" -d '{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"SendMessage\",\"params\":{\"message\":{\"messageId\":\"m1\",\"role\":\"ROLE_USER\",\"parts\":[{\"text\":\"Fix the failing test\"}],\"metadata\":{\"reckon\":{\"until\":\"npm test\"}}}}}'"
      ],
      [
        "table",
        [
          [
            "Option",
            "Meaning"
          ],
          [
            "skill",
            "rescue (default), review or adversarial-review"
          ],
          [
            "cwd",
            "the workspace, when more than one is allowed"
          ],
          [
            "until",
            "a command; the run keeps going until it passes"
          ],
          [
            "readOnly",
            "a rescue that changes nothing"
          ],
          [
            "base, focus",
            "for a review: the base ref and what to look at"
          ]
        ]
      ]
    ],
    "related": [
      "connect-agent",
      "tokens",
      "cli"
    ]
  },
  {
    "id": "cli",
    "section": "reference",
    "title": "Command line",
    "summary": "Companion commands for the service, the dashboard, the self-check and a local task.",
    "blocks": [
      [
        "code",
        "node core/scripts/reckon-companion.mjs serve --workspace <dir>\nnode core/scripts/reckon-companion.mjs serve open\nnode core/scripts/reckon-companion.mjs serve doctor\nnode core/scripts/reckon-companion.mjs serve doctor --quick\nnode core/scripts/reckon-companion.mjs serve autostart enable --workspace <dir>\nnode core/scripts/reckon-companion.mjs task --background --until \"npm test\" \"Fix the failing test\""
      ],
      [
        "p",
        "serve open prints or opens a one-time sign-in link. serve doctor exits 1 when something fails. The full service reference is the A2A and serve guide in the repository documentation."
      ]
    ],
    "related": [
      "install",
      "self-check",
      "a2a"
    ]
  },
  {
    "id": "settings",
    "section": "reference",
    "title": "Settings",
    "summary": "RECKON_SERVE_* and related variables the service reads.",
    "blocks": [
      [
        "table",
        [
          [
            "Variable",
            "Meaning"
          ],
          [
            "RECKON_SERVE_WORKSPACES",
            "Allow-list (path-delimiter separated). --workspace overrides it."
          ],
          [
            "RECKON_SERVE_PORT",
            "Port on 127.0.0.1 and on bind addresses. Default 7710; 0 picks a free port."
          ],
          [
            "RECKON_SERVE_BIND",
            "Extra private listen addresses; card and A2A only, not the dashboard or /api."
          ],
          [
            "RECKON_SERVE_ASSISTANT",
            "Help assistant; default on, off disables it."
          ],
          [
            "RECKON_SERVE_ASSISTANT_DAILY",
            "Daily assistant questions; default 50."
          ],
          [
            "RECKON_API_KEY",
            "Provider key; never typed on the dashboard."
          ],
          [
            "RECKON_BASE_URL",
            "Provider base URL, when you are not using the engine default."
          ]
        ]
      ],
      [
        "p",
        "Verdict-related flags such as RECKON_MAX_USD and RECKON_RUN_TIMEOUT_MS are named on the reason topics that mention them."
      ]
    ],
    "related": [
      "api-key",
      "assistant",
      "workspaces"
    ]
  },
  {
    "id": "keys",
    "section": "reference",
    "title": "Keyboard shortcuts",
    "summary": "Keys that work on the dashboard outside text fields.",
    "blocks": [
      [
        "table",
        [
          [
            "Key",
            "Action"
          ],
          [
            "?",
            "Open or close the help panel for the page on screen"
          ],
          [
            "Esc",
            "Close the help panel"
          ]
        ]
      ],
      [
        "p",
        "The header ? button and, when a second language is installed, the language switch (EN | RU) are in the header. The language is remembered in this browser only (reckon.lang)."
      ]
    ],
    "related": [
      "page-help"
    ]
  }
];
export const ACTIONS = {
  "header-lang-en": {
    "hint": "Show the dashboard in English",
    "topic": "keys"
  },
  "header-lang-ru": {
    "hint": "Show the dashboard in Russian",
    "topic": "keys"
  },
  "header-help": {
    "hint": "Open help for this page (also the ? key)",
    "topic": "page-help"
  },
  "overview-pause": {
    "hint": "Pause so nothing new starts; running jobs finish",
    "topic": "page-overview"
  },
  "overview-open-setup": {
    "hint": "Open Setup to finish what is failing",
    "topic": "page-setup"
  },
  "jobs-filter-workspace": {
    "hint": "Show jobs for one workspace only",
    "topic": "page-jobs"
  },
  "jobs-filter-status": {
    "hint": "Show jobs in one state only",
    "topic": "page-jobs"
  },
  "jobs-filter-origin": {
    "hint": "Show jobs from A2A or from this computer",
    "topic": "page-jobs"
  },
  "job-back": {
    "hint": "Back to the jobs list",
    "topic": "page-jobs"
  },
  "job-answer-text": {
    "hint": "Type your answer to the run's question",
    "topic": "page-job"
  },
  "job-answer-option": {
    "hint": "Send this suggested answer",
    "topic": "page-job"
  },
  "job-answer-send": {
    "hint": "Send the answer in the box",
    "topic": "page-job"
  },
  "job-steer-text": {
    "hint": "Tell the running job what to do differently",
    "topic": "page-job"
  },
  "job-steer-send": {
    "hint": "Queue this steering message",
    "topic": "page-job"
  },
  "job-cancel": {
    "hint": "Stop this run",
    "topic": "page-job"
  },
  "metrics-days": {
    "hint": "Show this many recent days",
    "topic": "page-metrics"
  },
  "health-quick": {
    "hint": "Run the self-check without calling the provider",
    "topic": "page-health"
  },
  "health-full": {
    "hint": "Run the full self-check, including two free provider requests",
    "topic": "page-health"
  },
  "setup-open-health": {
    "hint": "Open Health for every check",
    "topic": "page-health"
  },
  "setup-check-again": {
    "hint": "Run the quick self-check again",
    "topic": "self-check"
  },
  "setup-workspace-path": {
    "hint": "Absolute path of a git repository to allow",
    "topic": "workspaces"
  },
  "setup-workspace-add": {
    "hint": "Allow tasks in this repository",
    "topic": "workspaces"
  },
  "setup-workspace-remove": {
    "hint": "Stop allowing this workspace (does not delete the folder)",
    "topic": "workspaces"
  },
  "setup-autostart-on": {
    "hint": "Start the service when you log in",
    "topic": "autostart"
  },
  "setup-autostart-off": {
    "hint": "Do not start the service at logon",
    "topic": "autostart"
  },
  "setup-trial-workspace": {
    "hint": "Workspace for the read-only trial run",
    "topic": "first-task"
  },
  "setup-trial-start": {
    "hint": "Start a read-only trial task that changes nothing",
    "topic": "first-task"
  },
  "agents-client-name": {
    "hint": "A name for this agent, shown on its jobs",
    "topic": "connect-agent"
  },
  "agents-create-token": {
    "hint": "Create a client token; it is shown only once",
    "topic": "tokens"
  },
  "agents-revoke": {
    "hint": "Refuse this agent's next call",
    "topic": "tokens"
  },
  "agents-copy": {
    "hint": "Copy this text",
    "topic": "connect-agent"
  },
  "help-search": {
    "hint": "Find topics by words in the title or text",
    "topic": "page-help"
  },
  "help-tab-topics": {
    "hint": "Browse help topics",
    "topic": "page-help"
  },
  "help-tab-assistant": {
    "hint": "Open the read-only help assistant",
    "topic": "assistant"
  },
  "help-prev": {
    "hint": "Previous topic in reading order",
    "topic": "page-help"
  },
  "help-next": {
    "hint": "Next topic in reading order",
    "topic": "page-help"
  },
  "help-related": {
    "hint": "Open this related topic",
    "topic": "page-help"
  },
  "help-open-in-help": {
    "hint": "Open this page's topic in the help centre",
    "topic": "page-help"
  },
  "help-mode-intro": {
    "hint": "A guided introduction from the current self-check",
    "topic": "assistant"
  },
  "help-mode-ask": {
    "hint": "Ask a question about Reckon",
    "topic": "assistant"
  },
  "help-ask-text": {
    "hint": "Your question for the assistant",
    "topic": "assistant"
  },
  "help-ask-send": {
    "hint": "Send the question",
    "topic": "assistant"
  },
  "help-new-conversation": {
    "hint": "Clear this conversation (it is only in this tab)",
    "topic": "assistant"
  },
  "agents-standard-help": {
    "hint": "Open the help topic on connecting agents as plugins or MCP servers",
    "topic": "agent-standard"
  },
  "pet-open": {
    "hint": "Click for Quick Chat; right click for the pet's menu; drag to move it",
    "topic": "pet"
  },
  "pet-menu-chat": {
    "hint": "Answer a waiting question or steer a running job",
    "topic": "pet"
  },
  "pet-menu-open-job": {
    "hint": "Open the job the pet is showing",
    "topic": "pet"
  },
  "pet-menu-cancel": {
    "hint": "Cancel the newest running job (asks first)",
    "topic": "pet"
  },
  "pet-menu-seen": {
    "hint": "Mark every finished result as seen",
    "topic": "pet"
  },
  "pet-menu-sounds": {
    "hint": "Turn the pet's sounds on or off in this browser",
    "topic": "pet"
  },
  "pet-menu-settings": {
    "hint": "Choose the pet, its size, sounds and notifications",
    "topic": "pet"
  },
  "pet-menu-tuck": {
    "hint": "Hide the pet; bring it back in Pet settings",
    "topic": "pet"
  },
  "pet-chat-close": {
    "hint": "Close Quick Chat (Esc)",
    "topic": "pet"
  },
  "pet-chat-pick-question": {
    "hint": "Choose which waiting question to answer",
    "topic": "pet"
  },
  "pet-chat-open-job": {
    "hint": "Open the job that asks",
    "topic": "pet"
  },
  "pet-chat-option": {
    "hint": "Answer with this option",
    "topic": "pet"
  },
  "pet-chat-send": {
    "hint": "Send your answer or note to the run",
    "topic": "pet"
  },
  "pet-chat-pick-job": {
    "hint": "Choose which running job gets the note",
    "topic": "pet"
  },
  "pet-chat-agents": {
    "hint": "Open Agents to connect an agent that sends tasks",
    "topic": "pet"
  },
  "pet-chat-jobs": {
    "hint": "Open the job list",
    "topic": "pet"
  },
  "pet-chat-result": {
    "hint": "Open this result (it then counts as seen)",
    "topic": "pet"
  },
  "pet-chat-text": {
    "hint": "Type an answer or a note; Enter sends, Shift+Enter is a new line",
    "topic": "pet"
  },
  "pet-settings-kind": {
    "hint": "Use this pet here and in the tray",
    "topic": "pet"
  },
  "pet-settings-sleep": {
    "hint": "Minutes without change before the pet falls asleep",
    "topic": "pet"
  },
  "pet-settings-size": {
    "hint": "The pet's size on the page",
    "topic": "pet"
  },
  "pet-settings-notify": {
    "hint": "Browser notifications while this page is hidden",
    "topic": "pet"
  },
  "pet-settings-shown": {
    "hint": "Show or hide the floating pet",
    "topic": "pet"
  },
  "pet-settings-sounds": {
    "hint": "Short sounds when a run is done, waits or fails",
    "topic": "pet"
  },
  "pet-settings-motion": {
    "hint": "Keep the pet still",
    "topic": "pet"
  },
  "pet-settings-seen": {
    "hint": "Mark every finished result as seen",
    "topic": "pet"
  },
  "pet-settings-place": {
    "hint": "Move the pet back to the lower-right corner",
    "topic": "pet"
  },
  "setup-open-pet": {
    "hint": "Open the pet's settings",
    "topic": "pet"
  },
  "tg-enabled": {
    "hint": "Turn Telegram notifications on or off",
    "topic": "telegram"
  },
  "tg-token": {
    "hint": "The bot token from @BotFather; it is never shown again after saving",
    "topic": "telegram"
  },
  "tg-chat": {
    "hint": "The chat to write to: a number or @channelname",
    "topic": "telegram"
  },
  "tg-event": {
    "hint": "Which events send a message",
    "topic": "telegram"
  },
  "tg-clear": {
    "hint": "Forget the stored bot token and turn notifications off",
    "topic": "telegram"
  },
  "tg-save": {
    "hint": "Save the Telegram settings",
    "topic": "telegram"
  },
  "tg-test": {
    "hint": "Send a test message with the values in the form (not saved)",
    "topic": "telegram"
  },
  "pet-settings-desktop": {
    "hint": "Let the tray draw the pet above every window, outside the browser",
    "topic": "pet"
  },
  "pet-settings-budget": {
    "hint": "Today's spend that worries the pet, in US dollars; empty for none",
    "topic": "pet"
  },
  "pet-chat-mode": {
    "hint": "Choose: answer the question, steer a running job, or a new task",
    "topic": "pet"
  },
  "pet-chat-workspace": {
    "hint": "The workspace the new task runs in",
    "topic": "pet"
  },
  "pet-chat-until": {
    "hint": "A check command the new task must pass (optional)",
    "topic": "pet"
  },
  "pet-chat-setup": {
    "hint": "Open Setup to add a workspace",
    "topic": "pet"
  },
  "pet-menu-desktop": {
    "hint": "Move the pet out of the browser onto the desktop (the tray draws it)",
    "topic": "pet"
  },
  "pet-drop-suggestion": {
    "hint": "Put this suggestion in the text field, to edit or send",
    "topic": "pet"
  },
  "pet-drop-forget": {
    "hint": "Forget the dropped files; the next task starts without them",
    "topic": "pet"
  },
  "pet-ask-answer": {
    "hint": "Your answer to this question (the suggested one is filled in)",
    "topic": "pet"
  },
  "pet-ask-option": {
    "hint": "Answer with this option",
    "topic": "pet"
  },
  "pet-ask-continue": {
    "hint": "Send the answers and get the task card",
    "topic": "pet"
  },
  "pet-ask-back": {
    "hint": "Back to the text of the task",
    "topic": "pet"
  },
  "pet-card-start": {
    "hint": "Start the task as the card says",
    "topic": "pet"
  },
  "pet-card-change": {
    "hint": "Go back and change the task",
    "topic": "pet"
  },
  "pet-ask-cancel": {
    "hint": "Stop waiting for this step; nothing has started",
    "topic": "pet"
  },
  "pet-ask-other": {
    "hint": "Answer in your own words",
    "topic": "pet"
  },
  "pet-ask-retry": {
    "hint": "Ask the model again with the same task",
    "topic": "pet"
  },
  "pet-ask-skip": {
    "hint": "Take the suggestions for this and the later questions and write the card",
    "topic": "pet"
  },
  "pet-ask-use": {
    "hint": "Take the suggested answer and go to the next question",
    "topic": "pet"
  },
  "pet-card-fold": {
    "hint": "Fold or unfold this part of the card",
    "topic": "pet"
  },
  "pet-card-full": {
    "hint": "Show the whole card as it will run",
    "topic": "pet"
  },
  "pet-card-own": {
    "hint": "Write the task card yourself; it still starts only when you press Start task",
    "topic": "pet"
  },
  "pet-chat-back": {
    "hint": "Back one step (Esc)",
    "topic": "pet"
  },
  "pet-chat-move": {
    "hint": "Drag (or use the arrow keys) to move the pet and the panel",
    "topic": "pet"
  },
  "pet-own-start": {
    "hint": "Start the task with your own card",
    "topic": "pet"
  },
  "pet-own-text": {
    "hint": "Your task card: what to do and when it is done",
    "topic": "pet"
  },
  "pet-own-until": {
    "hint": "A check command that tells when the task is done (optional)",
    "topic": "pet"
  },
  "pet-own-write": {
    "hint": "Whether the task may change files in the project",
    "topic": "pet"
  },
  "outcome-report-raw": {
    "hint": "Switch the report between formatted and the text as written",
    "topic": "page-job"
  }
};
