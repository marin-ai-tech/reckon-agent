// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (operator, after the Cursor refusal): "check the other ports for their hosts' distribution formats."
// Two more had the same gap Cursor did — a packaging format now exists and the port predates it:
//
//   Codex — `.codex-plugin/plugin.json`, with `skills` and `mcpServers` pointing at `./skills` and `./.mcp.json`.
//           The port shipped `AGENTS-reckon.md` plus a `codex mcp add` registration.
//   Cline — a plugin PACKAGE: `package.json` carrying a `cline.plugins` manifest whose entries declare `paths`
//           and a non-empty `capabilities` array, with an ES-module entry. The port shipped `.clinerules/`.
//
// Both are checked here against the published shape. What no test here can check is that the host accepts the
// result — that needs a real Codex and a real Cline. The Cline entry module IS executed, though: its contract
// is visible from outside, so it is exercised rather than assumed.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
const CODEX = path.join(ROOT, "ports", "codex", "dist", "reckon-codex-plugin");
const CLINE = path.join(ROOT, "ports", "cline", "dist", "reckon-cline-plugin");
const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));

// The tools the canonical MCP server exposes. Both plugins lean on this being the whole surface — it is
// why neither needs the agent to know a filesystem path. v3.171.0: `reckon_steer` and `reckon_memory`, which
// the Cursor plugin's skills needed once they called the tools instead of the launcher (the field rework).
const MCP_TOOLS = [
  "reckon_adversarial_review",
  "reckon_advise",
  "reckon_cancel",
  "reckon_memory",
  "reckon_refine", // v3.194.0 (ENG-12): the shared non-executing refinement front.
  "reckon_rescue",
  "reckon_result",
  "reckon_review",
  "reckon_setup",
  "reckon_skills",
  "reckon_status",
  "reckon_steer"
];

test("the canonical MCP server really does expose the whole surface", () => {
  // Stated because both plugin designs depend on it: if a tool were dropped, a plugin that deliberately
  // registers no tools of its own would silently lose that capability.
  const src = fs.readFileSync(path.join(ROOT, "core", "port-kit", "mcp-server.mjs"), "utf8");
  const found = [...new Set([...src.matchAll(/"(reckon_[a-z_]+)"/g)].map((m) => m[1]))].sort();
  assert.deepEqual(found, MCP_TOOLS);
});

test("Codex: the manifest is where the format requires, with the three required fields", () => {
  if (!fs.existsSync(CODEX)) return; // gitignored build output
  const manifest = path.join(CODEX, ".codex-plugin", "plugin.json");
  assert.ok(fs.existsSync(manifest), ".codex-plugin/plugin.json is the required entry point");
  const m = readJson(manifest);
  assert.match(m.name, /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/, "name is a stable kebab-case identifier");
  assert.equal(m.version, VERSION);
  assert.ok(typeof m.description === "string" && m.description.length > 20);
  // Component references are relative paths starting with `./`, and must point at something that exists.
  for (const field of ["skills", "mcpServers"]) {
    assert.match(m[field], /^\.\//, `${field} must be a ./-relative path`);
    assert.ok(fs.existsSync(path.join(CODEX, m[field])), `${field} points at ${m[field]}, which is not shipped`);
  }
});

test("Codex: the skill is in the Agent Skills shape and the MCP server is bundled", () => {
  if (!fs.existsSync(CODEX)) return;
  const skills = fs.readdirSync(path.join(CODEX, "skills"), { withFileTypes: true });
  assert.ok(skills.length > 0, "the manifest points at ./skills — it cannot be empty");
  for (const s of skills) {
    assert.ok(s.isDirectory(), `skills/${s.name} must be a directory`);
    const body = fs.readFileSync(path.join(CODEX, "skills", s.name, "SKILL.md"), "utf8");
    assert.match(body, /^---\r?\nname:/, "SKILL.md needs frontmatter with a name");
    assert.match(body, /\ndescription:/, "and a description — that is what the host indexes");
  }
  const mcp = readJson(path.join(CODEX, ".mcp.json"));
  const server = mcp.reckon ?? mcp.mcp_servers?.reckon;
  assert.ok(server, ".mcp.json must declare the reckon server");
  assert.equal(server.command, "node");
  assert.ok(fs.existsSync(path.join(CODEX, ...server.args[0].split("/"))), "the server path must be shipped");
});

test("Cline: the manifest lives in package.json under cline.plugins, and the module is ESM", () => {
  if (!fs.existsSync(CLINE)) return;
  const m = readJson(path.join(CLINE, "package.json"));
  assert.equal(m.type, "module", "Cline plugins MUST be ES modules");
  assert.equal(m.version, VERSION);
  const entries = m.cline?.plugins;
  assert.ok(Array.isArray(entries) && entries.length > 0, "cline.plugins must be a non-empty array");
  for (const e of entries) {
    assert.ok(Array.isArray(e.paths) && e.paths.length > 0, "paths is required");
    for (const p of e.paths) assert.ok(fs.existsSync(path.join(CLINE, p)), `${p} is declared but not shipped`);
    assert.ok(Array.isArray(e.capabilities) && e.capabilities.length > 0, "capabilities must be non-empty");
    const VALID = ["tools", "commands", "rules", "messageBuilders", "providers", "automationEvents", "hooks"];
    for (const c of e.capabilities) assert.ok(VALID.includes(c), `${c} is not a valid capability`);
  }
});

test("Cline: the entry module registers exactly what it declared — executed, not assumed", async () => {
  if (!fs.existsSync(CLINE)) return;
  const declared = new Set(readJson(path.join(CLINE, "package.json")).cline.plugins.flatMap((p) => p.capabilities));
  const mod = await import(new URL(`file:///${path.join(CLINE, "index.mjs").replace(/\\/g, "/")}`));
  const plugin = mod.default;
  assert.ok(plugin && typeof plugin.setup === "function", "a plugin is a default export with setup()");

  // The host throws when a contribution has no matching capability. A stub api records what was attempted, so
  // the same rule is checked here rather than at someone's session start.
  const calls = { rules: [], tools: [], commands: [], messageBuilders: [], providers: [] };
  const api = {
    registerRule: (r) => calls.rules.push(r),
    registerTool: (t) => calls.tools.push(t),
    registerCommand: (c) => calls.commands.push(c),
    registerMessageBuilder: (b) => calls.messageBuilders.push(b),
    registerProvider: (p) => calls.providers.push(p)
  };
  plugin.setup(api, {});

  for (const [kind, made] of Object.entries(calls)) {
    if (made.length > 0) assert.ok(declared.has(kind), `registered ${kind} without declaring the capability`);
  }
  assert.equal(calls.rules.length, 1, "the delegation rule is the contribution");
  const rule = calls.rules[0];
  assert.ok(rule.id && rule.source, "a rule needs an id and a source");
  assert.ok(rule.content.includes("reckon_rescue"), "and must carry the real guidance, not a placeholder");
  // Tools deliberately stay on the MCP surface — one engine, one set of tools.
  assert.equal(calls.tools.length, 0, "tools reach Cline through MCP, not through a second plugin surface");
  assert.ok(!declared.has("tools"), "so `tools` must not be declared either");
});

test("both plugins carry the engine, and it is the same engine every other port ships", () => {
  for (const [host, root] of [["codex", CODEX], ["cline", CLINE]]) {
    if (!fs.existsSync(root)) continue;
    assert.ok(fs.existsSync(path.join(root, "reckon", "mcp-server.mjs")), `${host}: the MCP server`);
    assert.match(fs.readFileSync(path.join(root, "reckon", "resolve-engine.mjs"), "utf8"), /walkUp\(HERE\)/);
    for (const dir of ["prompts", "schemas", "skills", "scripts/lib"]) {
      assert.ok(fs.existsSync(path.join(root, "reckon", "engine", ...dir.split("/"))), `${host}: engine/${dir}`);
    }
    assert.ok(fs.existsSync(path.join(root, "reckon", "engine", "prompts", "directives")), `${host}: directive assets`);
  }
});
