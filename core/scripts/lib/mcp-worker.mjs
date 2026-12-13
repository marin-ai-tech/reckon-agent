// SPDX-License-Identifier: AGPL-3.0-or-later
// Internal IPC entry only. No request JSON/credentials in argv, and no project stdout on the protocol pipe.
import { dispatchMcpFrame } from "./mcp-server.mjs";
import { executeTaskRun, executeReviewRun, computeRefine } from "../reckon-companion.mjs";
import { resolveGateChain } from "./gate.mjs";
import { redactSecrets } from "./redact.mjs";

if (typeof process.send !== "function") throw new Error("MCP worker requires an owned IPC channel");
process.once("disconnect", () => process.exit(1)); // A dead parent cannot leave a provider request alive.
process.once("message", async ({ message, protocolVersion }) => {
  const send = value => {
    if (Buffer.byteLength(JSON.stringify(value)) > 1048576) throw new Error("MCP worker output limit exceeded");
    process.send(value);
  };
  try {
    const response = await dispatchMcpFrame(message, { executeTaskRun, executeReviewRun, computeRefine, resolveGateChain },
      { protocolVersion }, value => {
        if (value.method === "notifications/progress") send({ kind: "progress", message: value.params.message });
      });
    const final = { kind: "result", response };
    if (Buffer.byteLength(JSON.stringify(final)) > 1048576) throw new Error("MCP worker output limit exceeded");
    process.send(final, () => process.exit(0));
  } catch (error) {
    process.send({ kind: "result", response: { error: { code: -32000, message: redactSecrets(String(error?.message ?? "Engine failure")).slice(0, 512) } } }, () => process.exit(0));
  }
});
