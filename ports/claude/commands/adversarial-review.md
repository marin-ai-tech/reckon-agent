---
description: Run a DeepSeek review that challenges the implementation approach and design choices
argument-hint: '[--wait|--background] [--base <ref>] [--scope auto|working-tree|branch] [--model <name>] [focus ...]'
disable-model-invocation: true
allowed-tools: Read, Glob, Grep, Bash(node:*), Bash(git:*), AskUserQuestion
---

Run an adversarial DeepSeek review through the plugin runtime.
Position it as a challenge review that questions the chosen implementation, design choices, tradeoffs, and assumptions.
It is not just a stricter pass over implementation defects.
Every finding's cited anchors (file / line range / quoted code) are integrity-checked against the real tree automatically; phantom citations are re-anchored or marked `⚠ Unverified anchor` — treat marked findings with suspicion.
For a multi-lens critic panel (correctness / security / regressions / tests / formal logic, merged with consensus notes), the user can set `RECKON_REVIEW_PANEL=on` (or `2`–`5`) in the environment.

Raw slash-command arguments:
`$ARGUMENTS`

Core constraint:
- This command is review-only.
- Do not fix issues, apply patches, or suggest that you are about to make changes.
- Your only job is to run the review and return DeepSeek's output verbatim to the user.
- Keep the framing focused on whether the current approach is the right one, what assumptions it depends on, and where the design could fail under real-world conditions.

Execution mode rules:
- If the raw arguments include `--wait`, do not ask. Run in the foreground.
- If the raw arguments include `--background`, do not ask. Run in a Claude background task.
- Otherwise, estimate the review size before asking:
  - For working-tree review, start with `git status --short --untracked-files=all`.
  - For working-tree review, also inspect both `git diff --shortstat --cached` and `git diff --shortstat`.
  - For base-branch review, use `git diff --shortstat <base>...HEAD`.
  - Treat untracked files or directories as reviewable work for auto or working-tree review even when `git diff --shortstat` is empty.
  - Only conclude there is nothing to review when the relevant scope is actually empty.
  - Recommend waiting only when the scoped review is clearly tiny, roughly 1-2 files total and no sign of a broader directory-sized change.
  - In every other case, including unclear size, recommend background.
- Then use `AskUserQuestion` exactly once with two options, putting the recommended option first and suffixing its label with `(Recommended)`:
  - `Wait for results`
  - `Run in background`

Argument handling:
- Preserve the user's arguments exactly.
- Do not strip `--wait` or `--background` yourself.
- Do not weaken the adversarial framing or rewrite the user's focus text.
- Defaults to `deepseek-v4-pro` with `reasoning_effort: "max"` — the heaviest challenge pass. Override with `--model flash` if you want a faster, cheaper run.
- Reasoning (chain-of-thought) is hidden from the output by default; pass `--verbose` to include it.
- If files are excluded from the review context (large/binary/untracked) the output prints a "Review coverage" warning — re-run with `--base <ref>` or inspect a file via `/reckon:rescue --read-only`.

Foreground flow:
- Run:
```bash
node "${CLAUDE_PLUGIN_ROOT}/core/scripts/reckon-companion.mjs" adversarial-review "$ARGUMENTS"
```
- Return the command stdout verbatim, exactly as-is.

Background flow:
- Launch the review with `Bash` in the background:
```typescript
Bash({
  command: `node "${CLAUDE_PLUGIN_ROOT}/core/scripts/reckon-companion.mjs" adversarial-review "$ARGUMENTS"`,
  description: "DeepSeek adversarial review",
  run_in_background: true
})
```
- After launching the command, tell the user: "DeepSeek adversarial review started in the background. Check `/reckon:status` for progress."
