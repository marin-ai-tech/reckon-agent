// Operator entry point for the file-authoring tranche of a field experiment.
import fs from "node:fs";
import { runAgent } from "/engine/scripts/lib/agent.mjs";
import { runFieldAuthoring } from "/engine/scripts/lib/field-authoring.mjs";

const events = [];
try {
  const plan = JSON.parse(fs.readFileSync("/task.json", "utf8"));
  const result = await runFieldAuthoring({
    workspaceRoot: "/workspace",
    plan,
    brief: fs.readFileSync("/workspace/TASK.md", "utf8"),
    buildsEnabled: process.env.PROBE_ALLOW_BUILD === "1",
    runAgent,
    engineOptions: {
      model: "deepseek-v4-flash",
      thinking: { type: "disabled" },
      apiKey: process.env.RECKON_API_KEY,
      baseUrl: "https://api.deepseek.com",
      maxIterations: Number(process.env.PROBE_MAX_REQUESTS ?? 5),
      resume: fs.existsSync("/workspace/settings.gradle"),
      env: {
        ...process.env, RECKON_MEMORY: "0", RECKON_HOOKS: "0", RECKON_FORMAT: "0", RECKON_LIVE_DIAGNOSTICS: "0",
        RECKON_SEMANTIC_CLASSIFY: "0", RECKON_LANGUAGE: plan.configuration?.language ?? "ru",
      },
      onProgress(value) {
        if (!value?.event) return;
        const { type, name, status, path } = value.event;
        if (["tool.call", "tool.result", "file.edit"].includes(type)) events.push({ type, name, status, path });
      },
    },
  });
  console.log(JSON.stringify({ status: "authoring-returned", events, ...result }));
} catch (error) {
  console.log(JSON.stringify({ status: "error", events, reason: error.message }));
  process.exitCode = 1;
}
