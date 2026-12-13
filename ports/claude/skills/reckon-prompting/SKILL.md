---
name: reckon-prompting
description: Notes for prompting DeepSeek V4 (flash/pro, thinking modes) effectively from this plugin — when to use each model and effort level, how to write rescue task text, and how to interpret reasoning content.
---

# Prompting DeepSeek V4 effectively

## Which model / effort

| Situation | Model | Effort |
| --- | --- | --- |
| Code review, refactor suggestion, explanation, small bug fix | `flash` (default) | default (`high`) |
| Quick mechanical edits where reasoning is overhead | `flash` | `low` (thinking off) |
| Tricky bug hunt, multi-step planning | `flash` | `xhigh` (thinking max) |
| Adversarial review, architecture-level challenge | `pro` | `xhigh` |

Shortcut: instead of hand-picking, pass `--tier quick|deep|campaign` (or `--tier auto`) — quick ≈ flash/low,
deep ≈ pro/xhigh + plan & review panels, campaign adds best-of-3 with judges. Explicit `--model`/`--effort` win.

Notes:

- Thinking is enabled by default (`reasoning_effort: high`). Disabling it (`--effort low`) makes simple tasks faster and cheaper.
- `--effort xhigh` maps to `reasoning_effort: "max"` — DeepSeek's deepest setting, intended for complex agent runs.
- The model reasons between tool calls too; expect more reasoning time on the first iteration of a rescue.

## Rescue task text

The forwarded text becomes a single `user` message. Good prompts:

- name the file or component to focus on
- describe the failure mode or the goal
- say what was already tried, if anything
- end with a concrete request ("propose a fix", "investigate root cause", "apply the smallest safe patch")

Avoid:

- multi-paragraph context dumps — the plugin already provides repo access via tools
- vague phrasing like "make this better"

## Reasoning output

`reasoning_content` from each iteration is captured into the job log and the result payload's `reasoningSummary`. It is never echoed back to the API (the docs forbid it), so resumed threads replay only `content` and `tool_calls`.

## Read-only vs write mode

By default `/reckon:rescue` runs with `--write`. Pass `--read-only` to disable file writes and shell side effects when you only want diagnosis or a patch suggestion.

## Resuming

`--resume` reuses the latest thread for this repository, replaying full history. Use it for follow-ups like "continue", "apply the suggested fix", "now also handle case X".
