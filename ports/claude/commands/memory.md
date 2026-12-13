---
description: Inspect, explain and correct this repository's project memory (what past runs learned about it)
argument-hint: '[list | search <query> | why <file> | forget <file> | prune]'
disable-model-invocation: true
allowed-tools: Bash(node:*)
---

!`node "${CLAUDE_PLUGIN_ROOT}/core/scripts/reckon-companion.mjs" memory "$ARGUMENTS"`

Present the command output to the user as-is.
