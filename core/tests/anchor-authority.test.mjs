// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Harness, items35 §3 (v3.143.0): a gate loop flips `hasAnchors`. Measured on real runners — Go's idiomatic
// `t.Fatalf("got:\n%s\nwant:\n%s", …)` prints values raw and multi-line, so a fenced block in a failing test's
// output survives into the gate prompt and reads as a pasted anchor; pytest and `node --test` escape newlines
// into one line and never trip it. `planMode` had no `!resume` guard, so whether a continuation PLANNED was
// decided by the formatting of a test failure.
//
// The shape of a task is a property of what the OPERATOR wrote. The companion now hands that text over as
// `anchorBrief`, and a continuation cannot change it by construction.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { runAgent, _internals } from "../scripts/lib/agent.mjs";
import { buildGateContinuePrompt } from "../scripts/lib/gate.mjs";
import { buildSseResponse, installFetchMock, setEnv, withTempWorkspace } from "./helpers.mjs";

const { taskHasExplicitAnchors } = _internals;

const BRIEF = "add a combo multiplier somewhere in the scoring code";
// Go, verbatim shape: a raw multi-line value in a failing assertion — the fence is the tested markdown.
const GO_TAIL = [
  "--- FAIL: TestRender (0.00s)",
  "    render_test.go:41: got:",
  "        ## Usage",
  "        ",
  "        ```go",
  "        client := ecm.New(base)",
  "        info, err := client.GetFileInfo(ctx, id)",
  "        ```",
  "        want:",
  "        ## Usage",
  "FAIL",
  "exit status 1"
].join("\n");
const GATE_PROMPT = buildGateContinuePrompt("go test ./...", GO_TAIL, 40);

function finishNow() {
  return buildSseResponse([
    {
      choices: [
        {
          delta: { tool_calls: [{ index: 0, id: "f", type: "function", function: { name: "finish", arguments: JSON.stringify({ summary: "done" }) } }] },
          finish_reason: "tool_calls"
        }
      ]
    }
  ]);
}

test("the measured flip: a Go failure tail inside the gate prompt reads as a pasted anchor", () => {
  assert.equal(taskHasExplicitAnchors([{ role: "user", content: BRIEF }]), false, "the brief itself is by-meaning");
  assert.equal(
    taskHasExplicitAnchors([{ role: "user", content: BRIEF }, { role: "user", content: GATE_PROMPT }]),
    true,
    "…and the continuation's messages flip it — the predicate is right about the text, the text is not the operator's"
  );
});

async function driveContinuation({ anchorBrief }) {
  const restore = [
    setEnv("RECKON_API_KEY", "sk-test"),
    setEnv("RECKON_BASE_URL", "https://api.example.com"),
    setEnv("RECKON_PLAN", undefined)
  ];
  const mock = installFetchMock(async () => finishNow());
  const events = [];
  try {
    await withTempWorkspace(async (cwd) => {
      fs.writeFileSync(path.join(cwd, "score.js"), "export const score = 1;\n", "utf8");
      await runAgent({
        workspaceRoot: cwd,
        initialMessages: [
          { role: "system", content: "s" },
          { role: "user", content: BRIEF },
          { role: "assistant", content: "(used tools)" },
          { role: "user", content: GATE_PROMPT }
        ],
        model: "deepseek-v4-pro",
        write: true,
        plan: true,
        resume: true,
        maxIterations: 8,
        ...(anchorBrief != null ? { anchorBrief } : {}),
        onProgress: (e) => events.push(typeof e === "string" ? e : e?.message ?? "")
      });
    });
  } finally {
    mock.restore();
    for (const undo of restore.reverse()) undo();
  }
  return events;
}

test("runAgent: with the operator's text in hand, a gate-loop continuation keeps its planning stage", async () => {
  const withBrief = await driveContinuation({ anchorBrief: BRIEF });
  assert.ok(
    withBrief.some((m) => /^Planning phase — locating all targets/.test(m)),
    `a by-meaning task plans, whatever the failing output looked like — saw ${JSON.stringify(withBrief.slice(0, 6))}`
  );
});

test("runAgent: without it, the same continuation is decided by the test failure's formatting (the defect, kept measurable)", async () => {
  const bare = await driveContinuation({ anchorBrief: null });
  assert.ok(
    !bare.some((m) => /^Planning phase — locating all targets/.test(m)),
    "the fallback path reads the gate tail as anchors and skips planning — which is why the companion no longer takes it"
  );
});

test("runAgent: an operator who pastes the exact code is still anchored — the authority is theirs, not the runner's", async () => {
  const pasted = `${BRIEF}\n\`\`\`js\nexport const score = 1;\nexport const combo = 2;\nexport const multiplier = combo * 2;\n\`\`\``;
  const events = await driveContinuation({ anchorBrief: pasted });
  assert.ok(!events.some((m) => /^Planning phase — locating all targets/.test(m)), "anchors given by the operator skip planning, as before");
});

test("the companion hands the operator's text over, and the continuations inherit it unchanged", () => {
  const src = fs.readFileSync(new URL("../scripts/reckon-companion.mjs", import.meta.url), "utf8");
  assert.match(src, /anchorBrief: briefText,/, "the same text the classifiers read since v3.135.0");
  // v3.145.0: the harness checked the whole repository — no port calls runAgent, and the one shipped caller
  // outside executeTaskRun is runResearch. Inert (write and plan are false there), pinned so it stays covered
  // the day that changes. A substring pin, proportionate to an exposure that cannot fire today.
  assert.match(src, /const researchAnchorBrief = String\(request\.prompt \?\? ""\);[\s\S]{0,400}anchorBrief: researchAnchorBrief,/, "runResearch carries the operator's question as its brief");
  const agent = fs.readFileSync(new URL("../scripts/lib/agent.mjs", import.meta.url), "utf8");
  assert.match(agent, /typeof anchorBrief === "string" && anchorBrief\.trim\(\)\s*\? taskHasExplicitAnchors\(\[\{ role: "user", content: anchorBrief \}\]\)/);
});
