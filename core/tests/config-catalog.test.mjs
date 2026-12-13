// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

import { CONFIG_SCHEMA } from "../scripts/lib/config-catalog.mjs";
import { CONFIG_GROUPS } from "../scripts/lib/config-schema.mjs";

const SCRIPTS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts");

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(full));
    else if (e.name.endsWith(".mjs")) out.push(full);
  }
  return out;
}

// FEEDBACK (tester v2.49 P2): a LIVE recursive FS walk races the ~90 sibling tests running in `node --test` workers —
// a transient/untracked `.mjs` under `scripts/` (or a mid-write file) made this test flaky ~1-in-3. Snapshot the
// TRACKED file list from git instead (deterministic, immune to untracked/mid-write files); fall back to the walk only
// if git is unavailable. This is the campaign's own lesson — "a scan not isolated from concurrent writes is
// non-deterministic" — applied to the plugin's own gate.
// v3.153.1: `git ls-files` lists TRACKED files, and the files a release adds are untracked while it is being
// prepared — so this gate was blind to exactly the code a release introduces. Measured: v3.153.0 added
// `cassette.mjs` with `RECKON_CASSETTE_DIR`, the full suite ran GREEN because the new file was not yet tracked,
// and the flag shipped uncatalogued; the gate noticed one release later, after the commit made the file
// visible. Untracked-but-not-ignored files are listed too now, which keeps the determinism this was chosen for
// (git decides what counts; build output and ignored trees stay out) and closes the blind spot.
function gitFiles(repoRoot, args) {
  const out = execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" });
  return out.split(/\r?\n/).map((s) => s.trim()).filter((f) => f.endsWith(".mjs")).map((f) => path.resolve(repoRoot, f));
}

function sourceFiles() {
  try {
    const repoRoot = path.resolve(SCRIPTS_DIR, "..");
    const tracked = gitFiles(repoRoot, ["ls-files", "scripts"]);
    const added = gitFiles(repoRoot, ["ls-files", "--others", "--exclude-standard", "scripts"]);
    const files = [...new Set([...tracked, ...added])];
    if (files.length) return files;
  } catch {
    /* git unavailable — fall back to the (non-deterministic) walk */
  }
  return walk(SCRIPTS_DIR);
}

function allEnvNamesUsedInCode() {
  const names = new Set();
  for (const file of sourceFiles()) {
    // skip the catalog itself (it lists every name by definition)
    if (file.endsWith("config-catalog.mjs")) continue;
    const text = fs.readFileSync(file, "utf8");
    for (const m of text.matchAll(/RECKON_[A-Z0-9_]+/g)) {
      const n = m[0];
      if (n.endsWith("_")) continue; // a prefix fragment like RECKON_PRICE_ (names are built by concatenation)
      names.add(n);
    }
  }
  return names;
}

// FEEDBACK (audit B — config sprawl): the catalog must stay COMPLETE. This walks the runtime code, extracts every
// RECKON_* name it references, and asserts each is catalogued — so adding a flag without documenting it fails CI.
test("config catalog: every RECKON_* flag used in the code is catalogued", () => {
  const catalogued = new Set(CONFIG_SCHEMA.map((s) => s.name));
  const missing = [...allEnvNamesUsedInCode()].filter((n) => !catalogued.has(n)).sort();
  assert.deepEqual(missing, [], `these RECKON_* flags are used in code but missing from config-catalog.mjs: ${missing.join(", ")}`);
});

test("config catalog: no stale entries (every catalogued flag is referenced in code)", () => {
  const used = allEnvNamesUsedInCode();
  const stale = CONFIG_SCHEMA.map((s) => s.name).filter((n) => !used.has(n)).sort();
  assert.deepEqual(stale, [], `these catalogued flags are no longer used in code (remove them): ${stale.join(", ")}`);
});

test("config catalog: entries are well-formed (unique name, known type & group, enum has values)", () => {
  const seen = new Set();
  const validTypes = new Set(["bool", "int", "float", "enum", "string"]);
  for (const s of CONFIG_SCHEMA) {
    assert.ok(s.name && s.name.startsWith("RECKON_"), `bad name: ${s.name}`);
    assert.ok(!seen.has(s.name), `duplicate entry: ${s.name}`);
    seen.add(s.name);
    assert.ok(validTypes.has(s.type), `${s.name}: bad type ${s.type}`);
    assert.ok(CONFIG_GROUPS.includes(s.group), `${s.name}: unknown group ${s.group}`);
    assert.ok(typeof s.purpose === "string" && s.purpose.length > 0, `${s.name}: missing purpose`);
    if (s.type === "enum") assert.ok(Array.isArray(s.values) && s.values.length, `${s.name}: enum needs values`);
  }
});

test("config catalog: every default validates against its own spec (defaults are self-consistent)", async () => {
  const { validateValue } = await import("../scripts/lib/config-schema.mjs");
  for (const s of CONFIG_SCHEMA) {
    if (s.default === null || s.default === undefined) continue;
    const problem = validateValue(s, String(s.default));
    assert.ok(!problem || problem.level !== "error", `${s.name}: its own default "${s.default}" fails validation: ${problem?.msg}`);
  }
});

// ── auto-mode: every flag has to have been CONSIDERED for auto (v3.62.0) ──────────────────────────
//
// The completeness test above asks whether a flag is catalogued and whether it is used in code. It never asked
// the question that actually keeps a flag from going dark: *should `--auto` / `--tier` set this?* Nothing
// prompted it, so five flags shipped across v3.44–v3.56 without either machine ever hearing of them.
//
// This is the same instrument as the schema-required-field check (v3.45.0): a fact the suite enforces instead of
// a question someone has to remember. `autoMode` records the ANSWER, and the assertions below check the answer
// against the code in BOTH directions — a flag that claims the advisor sets it but is mentioned nowhere is as
// wrong as a flag the advisor sets while the catalog says it never should.
import { readFileSync as readSource } from "node:fs";
import { fileURLToPath as toPath } from "node:url";
import { TIERS, AUTO_APPLIED_ENV } from "../scripts/lib/tiers.mjs";

const AUTO_MODES = new Set(["advisor", "tier", "default-on", "tuned-default", "operator-only", "never"]);
const ADVISOR_SRC = readSource(toPath(new URL("../scripts/lib/config-advisor.mjs", import.meta.url)), "utf8");
const TIERS_SRC = readSource(toPath(new URL("../scripts/lib/tiers.mjs", import.meta.url)), "utf8");
// v3.160.0: "a tier sets it" is read off the tier DATA — the flags a preset writes plus the provenance record —
// not off the source text. The text check was green on two wrong claims at once: RECKON_PLAN claimed "tier" while
// no tier sets it (the substring lives inside RECKON_PLAN_PANEL), and a flag the router READS (RECKON_TIER_DEFAULT)
// would have counted as one it writes.
const TIER_WRITES = new Set([...Object.values(TIERS).flatMap((t) => Object.keys(t.flags)), AUTO_APPLIED_ENV]);

test("config catalog: every flag records whether auto mode should set it", () => {
  const missing = CONFIG_SCHEMA.filter((e) => !AUTO_MODES.has(e.autoMode)).map((e) => `${e.name} (${e.autoMode})`);
  assert.deepEqual(
    missing,
    [],
    `every flag needs an autoMode from ${[...AUTO_MODES].join(" | ")} — adding one without deciding is how a flag goes dark`
  );
});

test("config catalog: an autoMode claim and the code agree, in BOTH directions", () => {
  const wrong = [];
  for (const e of CONFIG_SCHEMA) {
    const inAdvisor = ADVISOR_SRC.includes(e.name);
    const inTier = TIER_WRITES.has(e.name);
    // A claim that is not backed by code: the flag says auto sets it and nothing does.
    if (e.autoMode === "advisor" && !inAdvisor) wrong.push(`${e.name}: autoMode "advisor" but config-advisor.mjs never names it`);
    if (e.autoMode === "tier" && !inTier) wrong.push(`${e.name}: autoMode "tier" but tiers.mjs never names it`);
    // Code that is not backed by a claim: auto sets it while the catalog says it should not be set at all.
    if ((inAdvisor || inTier) && ["never", "operator-only", "tuned-default"].includes(e.autoMode)) {
      wrong.push(`${e.name}: autoMode "${e.autoMode}" but ${inAdvisor ? "config-advisor.mjs" : "tiers.mjs"} sets it`);
    }
  }
  assert.deepEqual(wrong, []);
});

test("config catalog: 'default-on' has to actually be on by default", () => {
  // The cheapest way for this field to become a lie: claim a flag needs no auto-setting because it is already on,
  // when it is not. The catalog's own default is the witness.
  const lying = CONFIG_SCHEMA.filter((e) => e.autoMode === "default-on" && e.default !== true).map(
    (e) => `${e.name} (default ${JSON.stringify(e.default)})`
  );
  assert.deepEqual(lying, []);
});

test("config catalog: the flags auto must NEVER set are named, and stay named", () => {
  // Recorded rather than implied. RECKON_GUARD_BASH is the one that matters: auto-arming a guard over the
  // OPERATOR's own Bash is the footprint change v3.44.0 refused to make, and the reason belongs where the next
  // person adding a tier will read it.
  const never = CONFIG_SCHEMA.filter((e) => e.autoMode === "never").map((e) => e.name);
  assert.ok(never.includes("RECKON_GUARD_BASH"), "the host's own Bash is never armed on the operator's behalf");
  for (const name of never) {
    assert.ok(!ADVISOR_SRC.includes(name) && !TIERS_SRC.includes(name), `${name} is marked never but auto references it`);
  }
});
