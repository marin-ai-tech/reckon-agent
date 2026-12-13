// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.180.0 (idea-event-ui): RECORD the event streams the chat view is built and tested against. Run by hand:
//
//   node core/tests/tools/record-chat-fixtures.mjs
//
// Each scenario is a REAL engine run (the companion, `task --write --events`) against a scripted local model server, so the fixtures are what
// the engine really emits — not hand-written JSON that drifts from the contract. The suite validates every committed line against
// core/schemas/agent-event.schema.json. The workspace path and the job id are replaced by stable placeholders so a re-recording diffs cleanly.
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import { appendSteering } from "../../scripts/lib/inbox.mjs";
import { resolveJobsDir } from "../../scripts/lib/state.mjs";
import { withTempWorkspace, runCompanion, childEnv, setEnv } from "../helpers.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(HERE, "..", "..", "..", "ports", "idea", "src", "main", "resources", "ui", "fixtures");

const ENV = {
  RECKON_PLAN: "0",
  RECKON_READINESS: "0",
  RECKON_BRIEF_JUDGE: "0",
  RECKON_AUTO_VERIFY: "0",
  RECKON_SAMPLES: "1",
  RECKON_PLAN_PANEL: "off",
  RECKON_REVIEW_PANEL: "off",
  RECKON_JUDGES: "off",
  RECKON_MAX_GATE_LOOPS: "5",
  RECKON_LOG_REASONING: "brief"
};
const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" });

function seedRepo(cwd, files = {}) {
  fs.writeFileSync(path.join(cwd, "README.md"), "# demo\n\nA small project.\n", "utf8");
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
    fs.writeFileSync(path.join(cwd, name), content, "utf8");
  }
  git(cwd, "init", "--initial-branch=main");
  git(cwd, "config", "user.email", "demo@example.com");
  git(cwd, "config", "user.name", "Demo");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", "init");
}

/** A scripted model: `turns[i]` answers the i-th AGENT request ({ reasoning?, content?, calls }); `{ status }` is an HTTP error. */
function scriptedServer(turns, { onAgentRequest = null } = {}) {
  let agentCalls = 0;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (d) => chunks.push(d));
    req.on("end", () => {
      let parsed = {};
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        // not JSON
      }
      const isAgent = Array.isArray(parsed.tools) && parsed.tools.some((t) => t?.function?.name === "finish");
      if (!/chat\/completions/.test(req.url ?? "")) {
        res.writeHead(404);
        return res.end("{}");
      }
      if (!isAgent) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })}\n\n`);
        res.write("data: [DONE]\n\n");
        return res.end();
      }
      const index = agentCalls;
      agentCalls += 1;
      onAgentRequest?.(index);
      const turn = turns[index] ?? { calls: [{ name: "finish", args: { summary: "Done." } }] };
      if (turn.status) {
        res.writeHead(turn.status, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: { message: "Insufficient Balance" } }));
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const delta = {
        ...(turn.reasoning ? { reasoning_content: turn.reasoning } : {}),
        ...(turn.content ? { content: turn.content } : {}),
        tool_calls: turn.calls.map((c, i) => ({ index: i, id: `call_${index}_${i}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }))
      };
      res.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: "tool_calls" }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 900, completion_tokens: 120, total_tokens: 1020 } })}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` })));
}

function normalize(line, ws, name) {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let out = line;
  for (const form of [ws, ws.replace(/\\/g, "/"), ws.replace(/\\/g, "\\\\")]) out = out.replace(new RegExp(esc(form), "gi"), form.includes("\\\\") ? "C:\\\\Users\\\\dev\\\\Projects\\\\demo" : form.includes("/") ? "C:/Users/dev/Projects/demo" : "C:\\Users\\dev\\Projects\\demo");
  return out.replace(/reckon-ws-[A-Za-z0-9]+/g, "demo").replace(/(?:task|review)-[a-z0-9]+-[a-z0-9]+/g, `task-demo-${name}`);
}

async function record(name, { files = {}, turns, flags = [], prompt, steer = null }) {
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd, files);
    const { server, base } = await scriptedServer(turns);
    try {
      const env = childEnv(cwd, base, ENV);
      const run = runCompanion(["task", "--write", "--events", ...flags, "--max-iterations", "12", "--cwd", cwd, prompt], { cwd, env, timeout: 300_000 });
      if (steer) {
        // Answer the run's question the way an operator does: a steer into the job's inbox, once the question is published.
        const restore = setEnv("CLAUDE_PLUGIN_DATA", path.join(cwd, ".plugin-data"));
        try {
          const dir = resolveJobsDir(cwd);
          for (let i = 0; i < 600; i += 1) {
            const q = fs.existsSync(dir) ? fs.readdirSync(dir).find((f) => f.endsWith(".question.json")) : null;
            if (q) {
              appendSteering(cwd, q.replace(/\.question\.json$/, ""), steer);
              break;
            }
            await new Promise((r) => setTimeout(r, 100));
          }
        } finally {
          restore();
        }
      }
      const r = await run;
      if (r.timedOut) throw new Error(`${name}: the run timed out`);
      const lines = r.stdout.split("\n").filter((l) => l.trim());
      for (const l of lines) JSON.parse(l); // every stdout line must be an event
      fs.mkdirSync(OUT, { recursive: true });
      fs.writeFileSync(path.join(OUT, `${name}.ndjson`), `${lines.map((l) => normalize(l, cwd, name)).join("\n")}\n`, "utf8");
      const types = {};
      for (const l of lines) {
        const t = JSON.parse(l).type;
        types[t] = (types[t] ?? 0) + 1;
      }
      console.log(`${name.padEnd(16)} ${String(lines.length).padStart(3)} events  ${JSON.stringify(types)}`);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
}

const call = (name, args) => ({ name, args });
const fin = (summary) => ({ calls: [call("finish", { summary })] });

await record("write-run", {
  prompt: "Add src/hello.js that prints a greeting, and check that it parses.",
  flags: ["--until", "node --check src/hello.js"],
  turns: [
    { reasoning: "The task is small: read the README for the project's conventions, create src/hello.js, then run the syntax check the gate uses.", content: "I'll read the README first, then add the file.", calls: [call("read_file", { path: "README.md" })] },
    { content: "Creating the greeting script.", calls: [call("write_file", { path: "src/hello.js", content: "console.log(\"hello from the demo project\");\n" })] },
    { calls: [call("run_command", { command: "node src/hello.js" })] },
    fin("Added `src/hello.js`, which prints a greeting. `node src/hello.js` prints `hello from the demo project`, and the syntax check passes.")
  ]
});

await record("refusal", {
  files: { "tests/spec.test.mjs": "export const spec = 1;\n" },
  prompt: "Add src/ok.js. Do not touch the tests.",
  flags: ["--forbidden", "tests/"],
  turns: [
    { reasoning: "The test file would be the quickest place to put it.", calls: [call("write_file", { path: "tests/spec.test.mjs", content: "export const spec = 2;\n" })] },
    { calls: [call("run_command", { command: "rm -rf build" })] },
    { calls: [call("run_command", { command: "git push --force origin main" })] },
    { content: "Those were refused; creating the file where it belongs.", calls: [call("write_file", { path: "src/ok.js", content: "export const ok = true;\n" })] },
    fin("Created `src/ok.js`. Writing to `tests/` and force-pushing were refused, as the task requires.")
  ]
});

await record("two-calls", {
  files: { "src/a.js": "export const a = 1;\n", "src/b.js": "export const b = 2;\n" },
  prompt: "Summarise the project layout.",
  turns: [
    { content: "Looking at the layout and the README together.", calls: [call("read_file", { path: "README.md" }), call("list_directory", { path: "src" })] },
    fin("The project is a README and a `src/` directory with `src/a.js` and `src/b.js`.")
  ]
});

await record("gate-fail-pass", {
  files: { "gate.mjs": "import fs from 'node:fs';\nconst n = Number(fs.existsSync('.gate-runs') ? fs.readFileSync('.gate-runs','utf8') : '0');\nfs.writeFileSync('.gate-runs', String(n + 1));\nif (n < 1) { console.log('FAIL: expected feature.js to export attempt === 2'); process.exit(1); }\nconsole.log('ok'); \n" },
  prompt: "Add feature.js that exports attempt.",
  flags: ["--until", "node gate.mjs"],
  turns: [
    { calls: [call("write_file", { path: "feature.js", content: "export const attempt = 1;\n" })] },
    fin("Added feature.js."),
    { reasoning: "The gate reports attempt must be 2.", calls: [call("write_file", { path: "feature.js", content: "export const attempt = 2;\n" })] },
    fin("Fixed `feature.js` so that `attempt` is 2; the gate passes.")
  ]
});

await record("question-steer", {
  prompt: "Add a helper, wherever it fits.",
  steer: "src/b.js",
  turns: [
    { content: "I need to know where the helper should live.", calls: [call("ask_user_question", { question: "Which file should the helper live in?", options: ["src/a.js", "src/b.js"] })] },
    { calls: [call("write_file", { path: "src/b.js", content: "export const helper = () => 1;\n" })] },
    fin("Added the helper to `src/b.js`, as you chose.")
  ]
});

await record("limit-stop", {
  prompt: "Add src/partial.js and tests.",
  turns: [
    { content: "Starting with the module.", calls: [call("write_file", { path: "src/partial.js", content: "export const partial = true;\n" })] },
    { status: 402 }
  ]
});

console.log(`written to ${OUT}`);
void os;
