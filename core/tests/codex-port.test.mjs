// SPDX-License-Identifier: AGPL-3.0-or-later
// ports/codex installer: dry-run plans without side effects; AGENTS.md create/append/idempotent with
// backup; a missing codex CLI degrades to the manual-TOML fallback while AGENTS guidance still lands.
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import { withTempWorkspace } from "./helpers.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const INSTALL = path.join(REPO, "ports", "codex", "install.mjs");

// PATH without a codex CLI -> the installer must fall back to the manual TOML block.
function noCodexEnv() {
  return { ...process.env, PATH: path.dirname(process.execPath), Path: path.dirname(process.execPath) };
}

function run(args, cwd) {
  return spawnSync(process.execPath, [INSTALL, ...args], { cwd, env: noCodexEnv(), encoding: "utf8" });
}

test("codex install --dry-run: prints the plan, writes nothing", () => {
  return withTempWorkspace((cwd) => {
    const r = run(["--target", cwd, "--dry-run"], cwd);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /\[dry-run\] would run: codex mcp add reckon/);
    assert.equal(fs.existsSync(path.join(cwd, "AGENTS.md")), false, "dry-run created nothing");
  });
});

test("codex install without the CLI: TOML fallback printed, AGENTS.md still created + idempotent", () => {
  return withTempWorkspace((cwd) => {
    const first = run(["--target", cwd], cwd);
    assert.match(first.stderr, /\[mcp_servers\.reckon\]/, "manual TOML block offered");
    const agents = fs.readFileSync(path.join(cwd, "AGENTS.md"), "utf8");
    assert.match(agents, /<!-- reckon:start -->/);
    assert.match(agents, /reckon_rescue/);
    const second = run(["--target", cwd], cwd);
    assert.match(second.stdout, /markers found.*left untouched/);
    assert.equal(fs.readFileSync(path.join(cwd, "AGENTS.md"), "utf8"), agents, "no duplicate section");
  });
});

test("codex install appends to an EXISTING AGENTS.md with a backup", () => {
  return withTempWorkspace((cwd) => {
    fs.writeFileSync(path.join(cwd, "AGENTS.md"), "# My rules\n\nBe nice.\n", "utf8");
    run(["--target", cwd], cwd);
    const agents = fs.readFileSync(path.join(cwd, "AGENTS.md"), "utf8");
    assert.match(agents, /^# My rules/, "existing content preserved");
    assert.match(agents, /<!-- reckon:start -->/, "section appended");
    assert.equal(fs.readFileSync(path.join(cwd, "AGENTS.md.bak"), "utf8"), "# My rules\n\nBe nice.\n", "backup taken");
  });
});
