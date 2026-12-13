// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.151.0 (field, ECM port run 1): the engine accepted eleven PORT-SKIPs from the model's chat text, printed a
// one-line note-to-self as the Final output, and the operator's agent — reading only that — concluded twenty
// symbols were still undeclared and ordered a second run. The report now enumerates what the engine ACCEPTED,
// from its own record, whatever the model's prose said. This drives the real footer, not the helper.
import test from "node:test";
import assert from "node:assert/strict";

import { buildTaskFooter } from "../scripts/lib/render.mjs";

const footer = (portMap) => [].concat(buildTaskFooter({ portMap })).join("\n");

test("the task footer enumerates the accepted declarations under the coverage line", () => {
  const out = footer({
    source: "java", target: "go", ported: 99, skipped: 8, missingCount: 0,
    types: { total: 26, notGated: 26 },
    skips: [{ name: "handleError", reason: "internal status/error classification folded into Client.execute" }],
    maps: [{ name: "status", target: "Client.MultipartStatus" }],
    aliases: [{ name: "revoke", target: "Revoke", delegatesTo: "RevokeFolderPermission" }],
    mapFile: ".reckon/migration-map.json"
  });
  assert.match(out, /Port coverage: 99\/107 ported · 8 skipped \(declared\) · 26 type\(s\) not gated · java → go · map: \.reckon\/migration-map\.json/);
  assert.match(out, /Declared skips \(1\):\n\s+· handleError — internal status\/error classification folded into Client\.execute/);
  assert.match(out, /Declared renames \(1\):\n\s+· status -> Client\.MultipartStatus/);
  assert.match(out, /Resolved through an alias \(1\):\n\s+· revoke -> Revoke, which only delegates to RevokeFolderPermission/);
  // Order: the coverage line first, then the enumeration directly under it — a reader sees the number and the list.
  assert.ok(out.indexOf("Port coverage:") < out.indexOf("Declared skips"), "the list follows the headline number");
});

test("a port that declared nothing shows the coverage line alone — no empty headings", () => {
  const out = footer({ source: "java", target: "go", ported: 66, skipped: 0, missingCount: 0, skips: [], maps: [], aliases: [] });
  assert.match(out, /Port coverage: 66\/66 ported · java → go/);
  assert.doesNotMatch(out, /Declared skips|Declared renames|Resolved through an alias/);
});

// v3.155.0: the completeness vector rides under the port line (or alone, on a non-port run), labeled as a
// record and pointing at the ledger. Absent when nothing was judged — an empty line would read as "0 of 0".
test("the completeness vector is printed with the ledger path, and only when there is one", () => {
  const withVector = [].concat(buildTaskFooter({ obligations: { vector: "brief 2/3 (1 declared) · ops 20/20 · tests 0/14", file: ".reckon/obligations.json" } })).join("\n");
  assert.match(withVector, /ℹ️ Completeness — brief 2\/3 \(1 declared\) · ops 20\/20 · tests 0\/14 · ledger: \.reckon\/obligations\.json/);
  const without = [].concat(buildTaskFooter({ obligations: null })).join("\n");
  assert.doesNotMatch(without, /Completeness/);
});
