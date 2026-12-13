---
description: Delegate a coding task to Reckon (DeepSeek agent with an objective gate)
---
Call the Reckon MCP tool `reckon_rescue` (OpenCode lists it as `reckon_reckon_rescue`) with `workspace` set to the absolute path of this project and `task` set to the request below.

- Name real file paths in the task; the engine reads the filesystem, not this conversation.
- If the request names a check command (for example `npm test`), pass it as `until` so the run loops until it passes.
- For a long task pass `background: true` and report the job id; follow up with /reckon-status and /reckon-result.

Return the tool's output as it is. Do not redo the work yourself.

Request:
$ARGUMENTS
