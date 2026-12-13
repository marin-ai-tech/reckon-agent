// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import {
  EVENT_TYPES,
  ACP_MAPPING,
  ACP_VOCAB,
  mapStatus,
  mapKind,
  mapStopReason
} from "../scripts/lib/agent-events.mjs";

test("ACP_MAPPING covers every EVENT_TYPES name and no extras", () => {
  const keys = Object.keys(ACP_MAPPING).sort();
  const types = [...EVENT_TYPES].sort();
  assert.deepEqual(keys, types);
});

test("every ACP_MAPPING class is exact|lossy|none", () => {
  for (const [type, entry] of Object.entries(ACP_MAPPING)) {
    assert.ok(["exact", "lossy", "none"].includes(entry.class), `${type} class`);
    assert.ok(Array.isArray(entry.acp), `${type} acp array`);
    assert.equal(typeof entry.note, "string");
  }
});

test("every ACP identifier named in ACP_MAPPING is inside ACP_VOCAB", () => {
  const known = new Set([
    ...ACP_VOCAB.updates,
    ...ACP_VOCAB.statuses,
    ...ACP_VOCAB.kinds,
    ...ACP_VOCAB.planFields,
    ...ACP_VOCAB.planPriorities,
    ...ACP_VOCAB.planStatuses,
    ...ACP_VOCAB.permissionOptionKinds,
    ...ACP_VOCAB.stopReasons
  ]);
  for (const [type, entry] of Object.entries(ACP_MAPPING)) {
    for (const id of entry.acp) {
      assert.ok(known.has(id), `${type} names unknown ACP id "${id}"`);
    }
  }
});

test("mapStatus / mapKind / mapStopReason", () => {
  assert.equal(mapStatus("rejected"), "failed");
  assert.equal(mapStatus("completed"), "completed");
  assert.equal(mapStatus("failed"), "failed");
  assert.equal(mapStatus("pending"), "pending");
  assert.equal(mapStatus("in_progress"), "in_progress");

  assert.equal(mapKind("skill"), "other");
  assert.equal(mapKind("execute"), "execute");
  assert.equal(mapKind("edit"), "edit");

  assert.equal(mapStopReason("finished"), "end_turn");
  assert.equal(mapStopReason("max_iterations"), "max_turn_requests");
  assert.equal(mapStopReason("cancelled"), "cancelled");
  assert.equal(mapStopReason("timeout"), null);
  assert.equal(mapStopReason("usage_limit"), null);
  assert.equal(mapStopReason("error"), null);
});
