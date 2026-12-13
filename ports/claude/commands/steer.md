---
description: Send a mid-run correction to a running DeepSeek job (claimed at its next iteration)
argument-hint: '[job-id] <what the run should do differently>'
disable-model-invocation: true
allowed-tools: Bash(node:*)
---

!`node "${CLAUDE_PLUGIN_ROOT}/core/scripts/reckon-companion.mjs" steer "$ARGUMENTS"`
