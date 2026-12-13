// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.178.0 (agent-event-stream): a typed-only progress event (an explicit `event`, an empty message) exists for the events
// file. The MCP progress sender must not turn it into an empty `notifications/progress` — what a host received before the
// stream existed is unchanged.
import test from "node:test";
import assert from "node:assert/strict";

import { makeProgressSender } from "../scripts/lib/mcp-server.mjs";

function sender() {
  const out = [];
  const pending = new Map([["call-1", { progressToken: "tok" }]]);
  return { out, send: makeProgressSender("call-1", pending, (m) => out.push(m)) };
}

test("an ordinary progress event is forwarded as a notification", () => {
  const { out, send } = sender();
  send({ message: "Reading files", phase: "investigating" });
  assert.equal(out.length, 1);
  assert.equal(out[0].method, "notifications/progress");
  assert.equal(out[0].params.message, "Reading files");
});

test("a typed-only event (explicit event, empty message) is NOT forwarded", () => {
  const { out, send } = sender();
  send({ message: "", event: { type: "gate.step", step: "unit", status: "running", loop: 0 } });
  assert.deepEqual(out, []);
});

test("a typed event that also carries a message is still forwarded", () => {
  const { out, send } = sender();
  send({ message: "Tool call: write_file", event: { type: "tool.call", call_id: "c1", name: "write_file" } });
  assert.equal(out.length, 1);
  assert.equal(out[0].params.message, "Tool call: write_file");
});

test("no progress token, no notification (unchanged)", () => {
  const out = [];
  makeProgressSender("call-2", new Map(), (m) => out.push(m))({ message: "x" });
  assert.deepEqual(out, []);
});
