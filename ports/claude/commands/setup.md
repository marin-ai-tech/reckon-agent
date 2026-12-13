---
description: Check whether RECKON_API_KEY is set, ping the DeepSeek API, and toggle the optional stop-time review gate
argument-hint: '[--enable-review-gate|--disable-review-gate]'
allowed-tools: Bash(node:*), AskUserQuestion
---

Run:

```bash
node "${CLAUDE_PLUGIN_ROOT}/core/scripts/reckon-companion.mjs" setup --json $ARGUMENTS
```

Output rules:

- Present the final setup output to the user.
- If `RECKON_API_KEY` is missing, preserve the guidance the script printed (how to set the env var, where to get a key).
- Do not paraphrase, summarize, or attempt to set the variable yourself.

You may use `AskUserQuestion` exactly once if you need to confirm whether the user wants to toggle the review gate, but only when the user did not pass an explicit flag and the report shows the gate is in an unexpected state.
