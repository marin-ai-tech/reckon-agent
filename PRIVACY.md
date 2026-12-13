# Privacy

This policy covers Reckon: the engine, its Claude Code plugin and its Codex and OpenCode ports. It is published by
marin-ai technologies (https://github.com/marin-ai-tech).

## What we collect

Nothing. Reckon runs on your machine. It has no telemetry, no account and no server of ours; marin-ai technologies
receives no data from it.

## What Reckon sends, and to whom

Reckon is an agent: to do a task it sends the model provider you configure the task text, the files and command output
the agent reads, and its own conversation with the model. The provider is DeepSeek (`https://api.deepseek.com`) unless
you set `RECKON_BASE_URL` to another OpenAI-compatible endpoint. The request carries your `RECKON_API_KEY`.

Only if you configure them, Reckon also contacts:

- web search and research services (for example Tavily, Keenable or OpenAlex) with the search queries the agent forms;
- MCP servers you list in your host's or project's configuration, with the tool calls the agent makes;
- a second model used as a judge or reviewer, with the texts it judges.

Each of these services handles the data under its own terms.

## What Reckon stores on your machine

- In the project, under `.reckon/`: project memory, learned skills, plans, partial reports and recoverable compaction
  segments. Reckon adds `.reckon/` to `.git/info/exclude` on a write run.
- In the host's plugin data directory (or the system temporary directory): threads, background jobs and trust
  receipts. Stored threads do not contain the model's reasoning text.

To remove this data, delete those directories. `RECKON_MEMORY=0` turns project memory off.

## Your API key

Reckon reads the key from the environment and never writes it to the project, to logs or to the model's context. Keep
it out of version control.

## Coding agents

The host you use (Claude Code, Codex CLI, OpenCode) reads Reckon's output like any other tool result, under that
host's own terms.

## Contact

Questions about this policy: dante@marin-ai.tech.
