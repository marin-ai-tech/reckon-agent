// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.187.0 (cost-cap, ENG-1): the cost cap through the REAL CLI (`reckon-companion.mjs task`, spawned as a child
// process, against a local scripted model server - no network, no paid traffic). A run that crosses RECKON_MAX_USD
// stops with the named `cost-limit` reason and a PARTIAL account, the crossing response's edit is not run and nothing
// more is sent; a gate-loop continuation is charged to the same chain; a `--resume-last` in a NEW process carries the
// chain's spend (refused at the same cap, continued under a higher one); a malformed cap fails before any request; an
// unpriced model reads `cost: unknown` with the cap off and stops `cost-unknown` before dispatch with it on.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { spawnSync } from "node:child_process";

import { withTempWorkspace, withModelServer as withBaseModelServer, runCompanion, childEnv } from "./helpers.mjs";

// v3.187.0 (integrated-release): these fixtures count every dispatch and its cost exactly. The baseline complete suite
// lost one gate-loop response as `fetch failed` on a reused loopback socket (Node 24, Windows), which the product correctly
// charged as cost-unknown. The parent test server closes each connection - the helper's existing opt-in, as in the
// task-result-contract e2e files; product networking, the budget and every assertion are unchanged.
const withModelServer = (answer, fn) => withBaseModelServer(answer, fn, { connectionClose: true });

const gitAvailable = () => {
  const r = spawnSync("git", ["--version"], { encoding: "utf8" });
  return !r.error && r.status === 0;
};
const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" });
const RUN_ENV = { RECKON_READINESS: "0", RECKON_BRIEF_JUDGE: "0", RECKON_AUTO_VERIFY: "0", RECKON_SAMPLES: "1", RECKON_PLAN_PANEL: "off", RECKON_REVIEW_PANEL: "off", RECKON_JUDGES: "off", RECKON_PLAN: "0" };
const BRIEF = "in calc.js replace `return a - b` with `return a + b`";
const ORIGINAL = "function add(a,b){ return a - b; }\n";
// v3.187.0 (cost-cap, round 2): the local model server is NOT the engine's trusted DeepSeek origin, so the engine table no
// longer prices it by model id alone. A capped run against it carries the operator's complete RECKON_PRICE_* trio - the
// engine table's own numbers, so every dollar figure below is unchanged.
const PRICED = { RECKON_PRICE_INPUT_HIT: "0.07", RECKON_PRICE_INPUT_MISS: "0.27", RECKON_PRICE_OUTPUT: "1.1" };

// $0.27 per agent request (1M uncached prompt tokens at the engine table's rate); side calls cost a fraction of a cent.
const BIG = { prompt_tokens: 1_000_000, completion_tokens: 0, total_tokens: 1_000_000 };
const SMALL = { prompt_tokens: 1000, completion_tokens: 10, total_tokens: 1010 };
const withUsage = (events, usage) => (usage ? [...events, { choices: [], usage }] : events);
const toolEvents = (calls, usage) =>
  withUsage([{ choices: [{ delta: { tool_calls: calls.map((c, i) => ({ index: i, id: `c${i}`, type: "function", function: c })) }, finish_reason: "tool_calls" }] }], usage);
const textEvents = (text, usage) => withUsage([{ choices: [{ delta: { content: text }, finish_reason: "stop" }] }], usage);
const isAgentRequest = (parsed) => Array.isArray(parsed.tools) && parsed.tools.some((t) => t?.function?.name === "finish");
const edit = (usage) => toolEvents([{ name: "edit_file", arguments: JSON.stringify({ path: "calc.js", old_string: "a - b", new_string: "a + b" }) }], usage);
const finish = (usage) => toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "done" }) }], usage);

function seedRepo(cwd) {
  fs.writeFileSync(path.join(cwd, "calc.js"), ORIGINAL, "utf8");
  git(cwd, "init", "--initial-branch=main");
  git(cwd, "config", "user.email", "t@t.local");
  git(cwd, "config", "user.name", "T");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", "init");
}

// A scripted model: every response carries usage; agent requests are numbered and answered by `agent(n)`.
function scripted(agent) {
  const log = { agent: 0, side: 0, order: [] };
  const answer = (body) => {
    const parsed = JSON.parse(body);
    if (!isAgentRequest(parsed)) {
      log.side += 1;
      log.order.push("side");
      return textEvents("ok", SMALL);
    }
    log.agent += 1;
    log.order.push(`agent${log.agent}`);
    return agent(log.agent);
  };
  return { answer, log };
}

function findJsonWith(dir, key) {
  const out = [];
  const walk = (d) => {
    let entries = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".json")) {
        try {
          const text = fs.readFileSync(p, "utf8");
          if (text.includes(`"${key}"`)) out.push({ file: p, json: JSON.parse(text) });
        } catch {
          /* not ours */
        }
      }
    }
  };
  walk(dir);
  return out;
}

test(
  "e2e: crossing RECKON_MAX_USD stops the run as cost-limit, the crossing edit is not run, nothing more is sent - and a new-process --resume-last keeps the chain's spend",
  { skip: !gitAvailable() },
  async () => {
    await withTempWorkspace(async (cwd) => {
      seedRepo(cwd);
      const first = scripted((n) => (n === 1 ? edit(BIG) : finish(SMALL)));
      await withModelServer(first.answer, async (base, seen) => {
        const env = childEnv(cwd, base, { ...RUN_ENV, ...PRICED, RECKON_MAX_USD: "0.2" });
        const r = await runCompanion(["task", "--write", "--cwd", cwd, BRIEF], { cwd, env, timeout: 300_000 });
        assert.equal(r.timedOut, false);
        const out = `${r.stdout}\n${r.stderr}`;
        assert.notEqual(r.status, 0, "a cost-limit stop is not a success");
        assert.match(out, /Cost cap: \$0\.200 \(RECKON_MAX_USD\) — \$0\.0+ already recorded on this chain\./, out);
        assert.match(out, /cost-limit: recorded spend ≈\$0\.2\d+ reached the \$0\.200 cap \(RECKON_MAX_USD\) — no further model requests; the response that crossed it was kept and its tool calls were not run\./, out);
        assert.match(out, /PARTIAL — stopped by cost-limit/, out);
        assert.equal(fs.readFileSync(path.join(cwd, "calc.js"), "utf8"), ORIGINAL, "the crossing response's edit was run");
        assert.equal(first.log.agent, 1, `agent requests after the crossing: ${first.log.order.join(",")}`);
        assert.equal(first.log.order[first.log.order.length - 1], "agent1", `a request was sent after the crossing: ${first.log.order.join(",")}`);
        assert.equal(seen.length, first.log.order.length);
        // The tracked job / thread carry the chain's spend.
        const records = findJsonWith(path.join(cwd, ".plugin-data"), "costBudget");
        assert.ok(records.length > 0, "no job/thread record carries costBudget");
        assert.ok(
          records.some((r) => JSON.stringify(r.json).match(/"chainSpentUsd":0\.2\d+/) && JSON.stringify(r.json).includes('"stopped":"cost-limit"')),
          records.map((r) => r.file).join("\n")
        );
      });

      // A NEW process resumes the chain under the SAME cap: refused before any request.
      const resumed = scripted(() => finish(SMALL));
      await withModelServer(resumed.answer, async (base, seen) => {
        const env = childEnv(cwd, base, { ...RUN_ENV, ...PRICED, RECKON_MAX_USD: "0.2" });
        const r = await runCompanion(["task", "--resume-last", "--write", "--cwd", cwd, "continue"], { cwd, env, timeout: 300_000 });
        assert.equal(r.timedOut, false);
        const out = `${r.stdout}\n${r.stderr}`;
        assert.notEqual(r.status, 0);
        assert.match(out, /cost-limit: this chain has already recorded ≈\$0\.2\d+ of the \$0\.200 cap \(RECKON_MAX_USD\) — no model request is sent/, out);
        assert.equal(resumed.log.agent, 0, "the resumed run sent an agent request");
        assert.equal(seen.length, 0, `requests sent by a refused resume: ${resumed.log.order.join(",")}`);
      });

      // Under a higher cap the same chain continues, and says what it already spent.
      const raised = scripted((n) => (n === 1 ? edit(SMALL) : finish(SMALL)));
      await withModelServer(raised.answer, async (base) => {
        const env = childEnv(cwd, base, { ...RUN_ENV, ...PRICED, RECKON_MAX_USD: "5" });
        const r = await runCompanion(["task", "--resume-last", "--write", "--cwd", cwd, "continue"], { cwd, env, timeout: 300_000 });
        assert.equal(r.timedOut, false);
        const out = `${r.stdout}\n${r.stderr}`;
        assert.match(out, /Cost cap: \$5\.00 \(RECKON_MAX_USD\) — \$0\.2\d+ already recorded on this chain\./, out);
        assert.ok(raised.log.agent >= 1, out);
      });
    });
  }
);

test("e2e: a gate-loop continuation is charged to the same chain - the cap stops the loop, not a per-attempt allowance", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd);
    fs.writeFileSync(path.join(cwd, "gate.js"), 'console.log("not ok 1 - sum");\nconsole.log("# tests 1");\nconsole.log("# pass 0");\nconsole.log("# fail 1");\nprocess.exit(1);\n', "utf8");
    git(cwd, "add", "-A");
    git(cwd, "commit", "-m", "gate");
    // Every agent request costs $0.27: attempt 1 is edit + finish ($0.54), the gate is red, the gate loop resumes, and
    // its second request brings the CHAIN to $1.08 >= $1.00. A budget that restarted per attempt would never stop.
    const model = scripted((n) => (n % 2 === 1 ? edit(BIG) : finish(BIG)));
    await withModelServer(model.answer, async (base) => {
      const env = childEnv(cwd, base, { ...RUN_ENV, ...PRICED, RECKON_MAX_USD: "1", RECKON_MAX_GATE_LOOPS: "6", RECKON_GATE_REPEAT_STOP: "0", RECKON_GATE_REGRESSION_STOP: "0" });
      const r = await runCompanion(["task", "--write", "--until", "node gate.js", "--cwd", cwd, BRIEF], { cwd, env, timeout: 600_000 });
      assert.equal(r.timedOut, false);
      const out = `${r.stdout}\n${r.stderr}`;
      assert.match(out, /gate loop 1\//, `the gate loop never resumed:\n${out}`);
      assert.match(out, /cost-limit: recorded spend ≈\$1\.08 reached the \$1\.00 cap/, out);
      assert.equal(model.log.agent, 4, `agent requests: ${model.log.order.join(",")}`);
      assert.equal(model.log.order[model.log.order.length - 1], "agent4", `a request was sent after the crossing: ${model.log.order.join(",")}`);
      assert.notEqual(r.status, 0);
    });
  });
});

test("e2e: a malformed RECKON_MAX_USD fails by name before any request", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd);
    const model = scripted(() => finish(SMALL));
    await withModelServer(model.answer, async (base, seen) => {
      const env = childEnv(cwd, base, { ...RUN_ENV, RECKON_MAX_USD: "ten dollars" });
      const r = await runCompanion(["task", "--write", "--cwd", cwd, BRIEF], { cwd, env, timeout: 300_000 });
      assert.equal(r.timedOut, false);
      const out = `${r.stdout}\n${r.stderr}`;
      assert.notEqual(r.status, 0);
      assert.match(out, /cost-cap-invalid: RECKON_MAX_USD="ten dollars" is not a finite non-negative USD amount — nothing was sent to the model/, out);
      assert.equal(seen.length, 0);
    });
  });
});

test("e2e: an unpriced model reads `cost: unknown` with the cap off, and stops cost-unknown before dispatch with it on", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd);
    const model = scripted((n) => (n === 1 ? edit(SMALL) : finish(SMALL)));
    await withModelServer(model.answer, async (base) => {
      const env = childEnv(cwd, base, RUN_ENV);
      const r = await runCompanion(["task", "--write", "--model", "local-llama", "--cwd", cwd, BRIEF], { cwd, env, timeout: 300_000 });
      assert.equal(r.timedOut, false);
      const out = `${r.stdout}\n${r.stderr}`;
      assert.match(out, /cost: unknown this run/, out);
      assert.doesNotMatch(out, /cost: ≈\$0\.0000 this run/, "an unpriced run was printed as free");
      assert.ok(model.log.agent >= 1);
    });
  });
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd);
    const model = scripted(() => finish(SMALL));
    await withModelServer(model.answer, async (base) => {
      const env = childEnv(cwd, base, { ...RUN_ENV, RECKON_MAX_USD: "5",RECKON_LANGUAGE:'ru' });
      const r = await runCompanion(["task", "--write", "--model", "local-llama", "--cwd", cwd, BRIEF], { cwd, env, timeout: 300_000 });
      assert.equal(r.timedOut, false);
      const out = `${r.stdout}\n${r.stderr}`;
      assert.notEqual(r.status, 0);
      assert.match(out, /cost-unknown: точная стоимость запроса неизвестна/, out);
      assert.doesNotMatch(out,/unset RECKON_MAX_USD/);
      assert.equal(model.log.agent, 0, "a local-llama agent request was sent under the cap");
      assert.equal(fs.readFileSync(path.join(cwd, "calc.js"), "utf8"), ORIGINAL);
    });
  });
});

test("e2e: `cost --json` after a capped run shows today's row from the run, read-only", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd);
    const model = scripted((n) => (n === 1 ? edit(SMALL) : finish(SMALL)));
    await withModelServer(model.answer, async (base) => {
      const env = childEnv(cwd, base, { ...RUN_ENV, ...PRICED, RECKON_MAX_USD: "5" });
      const r = await runCompanion(["task", "--write", "--cwd", cwd, BRIEF], { cwd, env, timeout: 300_000 });
      assert.equal(r.timedOut, false);
      const view1 = await runCompanion(["cost", "--json", "--cwd", cwd], { cwd, env, timeout: 60_000 });
      const view2 = await runCompanion(["cost", "--json", "--cwd", cwd], { cwd, env, timeout: 60_000 });
      assert.equal(view1.status, 0, view1.stderr);
      const v = JSON.parse(view1.stdout);
      assert.equal(v.schema, "reckon.cost-ledger/1");
      assert.equal(v.status, "available");
      assert.equal(v.today?.runs, 1, view1.stdout);
      assert.equal(v.today.status, "known");
      assert.ok(v.today.cost_usd > 0);
      // v3.187.0 (cost-cap, round 2): priced by the operator's rates at the local provider - the engine table's provenance
      // is reserved for the trusted DeepSeek origin (cost-cap.test pins it there with a mocked fetch).
      assert.ok(v.today.models.some((m) => /^deepseek-v4-(flash|pro)$/.test(m.model) && /RECKON_PRICE_\*/.test(m.provenance ?? "") && /^127\.0\.0\.1:\d+$/.test(m.provider)), view1.stdout);
      assert.deepEqual(JSON.parse(view2.stdout).today, v.today, "reading twice changes nothing");
    });
  });
});

// ── v3.187.0 (cost-cap, round 2): cross-process resume of an UNKNOWN history, and a lost dispatch through the real CLI ──

test("e2e: --resume-last of a thread with no recorded spend (pre-cost-cap) stops cost-unknown under a cap before any request; cap off continues and keeps it unknown", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd);
    const first = scripted((n) => (n === 1 ? edit(SMALL) : finish(SMALL)));
    await withModelServer(first.answer, async (base) => {
      const r = await runCompanion(["task", "--write", "--cwd", cwd, BRIEF], { cwd, env: childEnv(cwd, base, { ...RUN_ENV, ...PRICED }), timeout: 300_000 });
      assert.equal(r.timedOut, false);
    });
    // Make the chain a pre-cost-cap one: strip every persisted costBudget (thread and job), as a thread written before
    // this change has none.
    const records = findJsonWith(path.join(cwd, ".plugin-data"), "costBudget");
    assert.ok(records.length > 0, "the first run persisted no costBudget");
    for (const { file, json } of records) {
      const strip = (o) => {
        if (!o || typeof o !== "object") return;
        delete o.costBudget;
        for (const v of Object.values(o)) strip(v);
      };
      strip(json);
      fs.writeFileSync(file, JSON.stringify(json, null, 2), "utf8");
    }
    const refused = scripted(() => finish(SMALL));
    await withModelServer(refused.answer, async (base, seen) => {
      const r = await runCompanion(["task", "--resume-last", "--write", "--cwd", cwd, "continue"], { cwd, env: childEnv(cwd, base, { ...RUN_ENV, ...PRICED, RECKON_MAX_USD: "5" }), timeout: 300_000 });
      assert.equal(r.timedOut, false);
      const out = `${r.stdout}\n${r.stderr}`;
      assert.notEqual(r.status, 0, "an unknown history under a cap is not a success");
      assert.match(out, /cost-unknown: this chain's earlier spend is unknown - pre-cost-cap thread \(no spend recorded\)/, out);
      assert.equal(seen.length, 0, `requests sent by a resume with unknown history: ${refused.log.order.join(",")}`);
    });
    const continued = scripted(() => finish(SMALL));
    await withModelServer(continued.answer, async (base) => {
      const r = await runCompanion(["task", "--resume-last", "--write", "--cwd", cwd, "continue"], { cwd, env: childEnv(cwd, base, { ...RUN_ENV, ...PRICED }), timeout: 300_000 });
      assert.equal(r.timedOut, false);
      assert.ok(continued.log.agent >= 1, "cap off: the resumed chain continues");
    });
    const after = findJsonWith(path.join(cwd, ".plugin-data"), "costBudget");
    assert.ok(after.some((r) => JSON.stringify(r.json).includes('"historyUnknown":true')), "the unknown history was laundered on the next write");
  });
});

test("e2e: a capped CLI run whose request is accepted and then dropped sends exactly ONE request and stops cost-unknown", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd);
    let requests = 0;
    const server = http.createServer((req, res) => {
      req.on("data", () => {});
      req.on("end", () => {
        requests += 1;
        req.socket.destroy();
      });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const r = await runCompanion(["task", "--write", "--cwd", cwd, BRIEF], { cwd, env: childEnv(cwd, base, { ...RUN_ENV, ...PRICED, RECKON_MAX_USD: "5" }), timeout: 300_000 });
      assert.equal(r.timedOut, false);
      const out = `${r.stdout}\n${r.stderr}`;
      assert.notEqual(r.status, 0);
      assert.match(out, /cost-unknown: a deepseek-v4-\w+ request was dispatched but its response was lost/, out);
      assert.equal(requests, 1, `a potentially billed request was re-sent ${requests - 1} time(s)`);
      assert.equal(fs.readFileSync(path.join(cwd, "calc.js"), "utf8"), ORIGINAL);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});
