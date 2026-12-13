// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { resolveContractPath, readContract, renderContractPreamble, contractSummary } from "../scripts/lib/contract.mjs";

// VECTOR 3 (tester proposal): conform to a PROVIDED external reference/contract (--contract / RECKON_CONTRACT).

test("resolveContractPath: explicit > env > null", () => {
  assert.equal(resolveContractPath("ref/api.md", {}), "ref/api.md");
  assert.equal(resolveContractPath(null, { RECKON_CONTRACT: "contract.json" }), "contract.json");
  assert.equal(resolveContractPath("  ", { RECKON_CONTRACT: "c.json" }), "c.json", "blank explicit falls back to env");
  assert.equal(resolveContractPath(null, {}), null);
});

test("readContract: reads the file; null on empty/blank/unreadable (never throws)", () => {
  const files = { "/ws/ref/api.md": "POST /run -> {id: uuid, wall_ms: int}\n" };
  const read = (abs) => {
    const norm = String(abs).replace(/\\/g, "/"); // path.join uses backslashes on win32
    if (norm in files) return files[norm];
    throw new Error("ENOENT");
  };
  const ok = readContract("ref/api.md", "/ws", read);
  assert.equal(ok.path, "ref/api.md");
  assert.match(ok.content, /POST \/run/);
  assert.equal(readContract("", "/ws", read), null, "no path -> null");
  assert.equal(readContract("missing.md", "/ws", read), null, "unreadable -> null (no throw)");
  assert.equal(readContract("blank.md", "/ws", () => "   \n  "), null, "blank file -> null");
});

test("renderContractPreamble: injects the contract as a hard conformance constraint; '' when none", () => {
  assert.equal(renderContractPreamble(null), "");
  assert.equal(renderContractPreamble({ path: "x", content: "" }), "");
  const out = renderContractPreamble({ path: "ref/api.md", content: "field: requestId (camelCase)" });
  assert.match(out, /EXTERNAL CONTRACT \(`ref\/api\.md`\)/);
  assert.match(out, /MUST conform to EXACTLY/);
  assert.match(out, /the CONTRACT WINS/);
  assert.match(out, /--- CONTRACT BEGIN ---[\s\S]*requestId \(camelCase\)[\s\S]*--- CONTRACT END ---/);
});

test("renderContractPreamble: clips an oversized contract", () => {
  const big = "x".repeat(20000);
  const out = renderContractPreamble({ path: "c", content: big });
  assert.match(out, /\[contract truncated\]/);
  assert.ok(out.length < 20000 + 1000, "the body is clipped to the cap");
});

test("contractSummary: path + byte count, or null", () => {
  assert.equal(contractSummary(null), null);
  assert.deepEqual(contractSummary({ path: "c.md", content: "abcd" }), { path: "c.md", bytes: 4 });
});
