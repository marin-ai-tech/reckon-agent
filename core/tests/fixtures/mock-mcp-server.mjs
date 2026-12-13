// SPDX-License-Identifier: AGPL-3.0-or-later
// Minimal stdio MCP server used by mcp.test.mjs. Speaks newline-delimited JSON-RPC:
// answers `initialize`, accepts `notifications/initialized`, and handles `tools/call` for a
// couple of codegraph tools. Stays alive after responding (like a real `serve` process) so
// the test exercises the client's kill-on-response path. Behavior is tweakable via argv[2]:
//   "ok" (default) | "toolerror" (tools/call -> JSON-RPC error) | "isError" (result.isError)
const mode = process.argv[2] || "ok";
let buffer = "";

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  if (mode === "hang") return; // never respond -> exercises the client timeout
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (msg.method === "initialize") {
      send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: mode==='unsupported'?'2099-01-01':"2024-11-05", capabilities: {tools:{}}, serverInfo: { name: "mock", version: "0" } } });
    } else if (msg.method === "tools/list") {
      // MCP Phase 2: advertise a couple of tools so the agent can forward them.
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          tools: [
            { name: "echo", description: "Echo the text back", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
            { name: "ping", description: "Ping", inputSchema: { type: "object", properties: {} } }
          ]
        }
      });
    } else if (msg.method === "tools/call") {
      if (mode === "toolerror") {
        send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "boom" } });
      } else if (mode === "isError") {
        send({ jsonrpc: "2.0", id: msg.id, result: { isError: true, content: [{ type: "text", text: "tool failed" }] } });
      } else if (msg.params?.name === "codegraph_node") {
        // Emit a codegraph_node-shaped reply; the symbol's line span is configured via env so a
        // test can align it with a temp file it controls (FEEDBACK R3.2).
        const file = process.env.MOCK_NODE_FILE || "game.js";
        const start = process.env.MOCK_NODE_START || "1";
        const end = process.env.MOCK_NODE_END || start;
        const text =
          `## ${msg.params?.arguments?.symbol} (function)\n\n` +
          `**Location:** ${file}:${start}\n\n` +
          "```javascript\n" +
          `${start}\tSTART\n${end}\tEND\n` +
          "```";
        send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text }] } });
      } else {
        const args = msg.params?.arguments ?? {};
        const label = args.query ?? args.symbol ?? args.text ?? "";
        send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: `MOCK ${msg.params?.name} -> ${label} @ x.js:1` }] } });
      }
    }
    // notifications/initialized: no response. Intentionally keep the process running.
  }
});
