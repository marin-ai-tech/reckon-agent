# Reckon delegation (MCP tools)

This project has the **Reckon** MCP server registered (`codex mcp list` → `reckon`) — an honest-gate
DeepSeek delegation engine. Completion is proven by an objective gate (a passing command + the real
diff), never by the model's own claim.

- **`reckon_rescue`** — delegate a substantial coding task (it reads/edits files and runs commands).
  Always pass `workspace` = the absolute path of this repo. Reference REAL file paths on disk — the
  engine sees the filesystem, not your session context. Drive to a verifiable result: pass
  `until: "npm test"` (or `gate_preset`) so it loops until the command passes. One-word tuning:
  `tier: "quick" | "deep" | "campaign" | "auto"`. On follow-ups use `resume: true` +
  `patch_only: true` (surgical edits only). On a dual-backend change (mirrored JS + Python files) add
  `parity: true` — the engine runs the mirrored functions in BOTH runtimes and flags any divergence
  even when the gate is green.
- **`reckon_review` / `reckon_adversarial_review`** — read-only reviews of the git state; the
  adversarial one accepts `panel: "on"` for 3–5 parallel lens-scoped critics. Finding anchors are
  integrity-checked automatically.
- **Long tasks:** set `background: true`, then poll `reckon_status` and read `reckon_result`.
- **Vague brief ("make it prettier/better")?** Ask the user 1-2 clarifying questions BEFORE dispatching
  (what specifically, measured how) — or dispatch as-is: the engine detects it and forces the agent to
  derive checkable acceptance criteria and report against each.
- **Fresh non-trivial write task, no explicit tuning?** Call `reckon_advise` (no args) to get the
  short config interview, ask the user, pass the answers as `config_answers`; or set `auto: true`
  when asking isn't practical. Skip for read-only runs, resumes, and trivial one-line fixes.
- Don't delegate trivial edits you can finish yourself — delegate the substantial ones.
