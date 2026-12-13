# Reckon delegation (MCP tools)

This project has the **Reckon** MCP server configured (`opencode mcp list` shows `reckon`): a DeepSeek delegation
engine whose completion is proven by an objective gate (a passing command and the real diff), never by the model's own
claim. OpenCode lists its tools with the server prefix, for example `reckon_reckon_rescue`.

- **`reckon_rescue`**: delegate a substantial coding task (it reads and edits files and runs commands). Always pass
  `workspace` = the absolute path of this repository and name real file paths. Pass `until: "npm test"` (or
  `gate_preset`) so it loops until the command passes. Tuning in one word: `tier: "quick" | "deep" | "campaign" |
  "auto"`. Follow-ups: `resume: true` with `patch_only: true`.
- **`reckon_review` / `reckon_adversarial_review`**: read-only reviews of the git state.
- **Long tasks**: `background: true`, then `reckon_status` and `reckon_result`; `reckon_steer` corrects a running job.
- **Vague brief?** Ask one or two clarifying questions first, or call `reckon_refine` to turn it into a card.
- Commands: /reckon-rescue, /reckon-review, /reckon-adversarial-review, /reckon-status, /reckon-result,
  /reckon-cancel, /reckon-steer, /reckon-setup, /reckon-memory, /reckon-refine; subagent: @reckon-rescue.
- Do not delegate trivial edits you can finish yourself.
