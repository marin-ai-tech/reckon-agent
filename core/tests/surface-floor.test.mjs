// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (field, ECM Java→Go, two runs on 3.133.0): both logs carried this line —
//
//   Port mode: could not derive a java surface — the coverage hold is OFF.
//
// on a workspace holding 27 Java files. Everything the port discipline is made of rests on that one list: the
// coverage hold, the block decomposition, and the scaled iteration budget. All three were off, the run finished
// DONE on a green `go build`/`go test`, and the reviewer then found in the artifact exactly what the hold
// exists to refuse (`getFileInfos` with no Go counterpart). The same workspace had yielded 140 symbols across
// 27 files the day before.
//
// The cause is a single point of failure: `git ls-files` lists TRACKED files. Untracked tree, or no repository,
// reads as "there is no source here".
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { listLanguageFiles, walkLanguageFiles, deriveSourceSurface, portSourceFiles, surfaceCoverage, surfaceCoverageNote } from "../scripts/lib/migration-map.mjs";
import { extractReferencedPaths } from "../scripts/lib/anchor-check.mjs";
import { runAgent } from "../scripts/lib/agent.mjs";
import { buildSseResponse, installFetchMock, setEnv, withTempWorkspace } from "./helpers.mjs";

const JAVA = [
  "package com.ddt.ecm.clients;",
  "public class FolderClient {",
  "  public ResponseEntity<PagedModel<FileInfoDTO>> getFileInfos(UUID folder, Boolean archive) { return null; }",
  "  public ResponseEntity<Void> removeFolder(String folder) { return null; }",
  "}"
].join("\n");

function tree({ git }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "surface-"));
  const dir = path.join(root, "src", "main", "java", "com", "ddt", "ecm", "clients");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "FolderClient.java"), JAVA, "utf8");
  if (git) {
    spawnSync("git", ["init", "-q"], { cwd: root });
    spawnSync("git", ["add", "-A"], { cwd: root });
  }
  return root;
}

test("the field case: a tree full of Java with nothing tracked still yields a surface", () => {
  const root = tree({ git: false });
  try {
    assert.equal(listLanguageFiles(root, "java").length, 1, "the walk is the floor under git");
    const surface = deriveSourceSurface(root, "java", { referencedFiles: [] });
    assert.equal(surface.entries.length, 3, "class + two public methods");
    assert.ok(surface.entries.some((e) => e.name === "getFileInfos"), "…including the symbol the reviewer found missing in Go");
    assert.equal(portSourceFiles(root, "java", []).length, 1, "and the block planner sees the work too");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("git stays FIRST — it is deterministic and honours .gitignore", () => {
  const root = tree({ git: true });
  try {
    let walked = false;
    const files = listLanguageFiles(root, "java", {
      walkImpl: () => {
        walked = true;
        return [];
      }
    });
    assert.equal(files.length, 1);
    assert.equal(walked, false, "a tracked tree never reaches the walk");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the walk skips build output — `target/` holds GENERATED java nobody wrote", () => {
  const root = tree({ git: false });
  try {
    for (const dir of ["target/generated-sources", "node_modules/pkg", ".git/hooks", "src/test/java", "build/classes"]) {
      const abs = path.join(root, dir);
      fs.mkdirSync(abs, { recursive: true });
      fs.writeFileSync(path.join(abs, "Generated.java"), JAVA, "utf8");
    }
    const files = walkLanguageFiles(root, "java");
    assert.deepEqual(files, ["src/main/java/com/ddt/ecm/clients/FolderClient.java"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the walk is bounded, and an unreadable directory contributes nothing rather than throwing", () => {
  const root = tree({ git: false });
  try {
    const many = path.join(root, "src", "main", "java", "bulk");
    fs.mkdirSync(many, { recursive: true });
    for (let i = 0; i < 12; i += 1) fs.writeFileSync(path.join(many, `C${i}.java`), JAVA, "utf8");
    assert.equal(walkLanguageFiles(root, "java", { maxFiles: 5 }).length, 5, "the cap is a cap");
    assert.deepEqual(
      walkLanguageFiles(root, "java", {
        readdirImpl: () => {
          throw new Error("EACCES");
        }
      }),
      [],
      "an unreadable tree is empty, not a crash"
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("runAgent: when the surface is still empty, the log says WHICH emptiness it is", async () => {
  // "could not derive a java surface" on a tree visibly full of Java reads as an engine bug and cannot be acted
  // on. v3.136.0's rule: a reason is actionable, a symptom is not.
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  const mock = installFetchMock(async () =>
    buildSseResponse([
      {
        choices: [
          {
            delta: { tool_calls: [{ index: 0, id: "f", type: "function", function: { name: "finish", arguments: JSON.stringify({ summary: "nothing to do" }) } }] },
            finish_reason: "tool_calls"
          }
        ]
      }
    ])
  );
  try {
    const events = [];
    await withTempWorkspace(async (cwd) => {
      await runAgent({
        workspaceRoot: cwd, // no java anywhere
        methodId: "port",
        initialMessages: [
          { role: "system", content: "s" },
          { role: "user", content: "Migrate the Java client to an idiomatic Go library in pkg/." }
        ],
        model: "deepseek-v4-pro",
        write: true,
        maxIterations: 3,
        onProgress: (e) => events.push(typeof e === "string" ? e : e.message)
      });
    });
    const line = events.find((m) => /could not derive a java surface/.test(m ?? ""));
    assert.ok(line, "the honest admission still prints");
    assert.match(line, /no java files found in the workspace/, "…and now names the cause");
    assert.match(line, /the coverage hold is OFF/, "the consequence stays stated");
  } finally {
    mock.restore();
    restoreBase();
    restoreKey();
  }
});

// v3.143.0 — the harness measured the two silences on real repositories: 1 tracked of 27 → the hold saw 4% of the
// symbols; 300 of 350 → 86%. Git keeps the surface; the walk now runs beside it as a comparison, and says so.
test("one tracked file among twenty-seven: the hold is armed against the tracked one, and the run SAYS so", () => {
  const root = tree({ git: true });
  try {
    const dir = path.join(root, "src", "main", "java", "com", "ddt", "ecm", "clients");
    for (let i = 0; i < 26; i += 1) fs.writeFileSync(path.join(dir, `Extra${i}.java`), JAVA.replace("FolderClient", `Extra${i}`), "utf8");
    const listed = listLanguageFiles(root, "java");
    assert.equal(listed.length, 1, "git found the one tracked file — and stopped the walk, by design");
    const coverage = surfaceCoverage(root, "java", listed);
    assert.deepEqual({ listed: coverage.listed, onDisk: coverage.onDisk, capped: coverage.capped }, { listed: 1, onDisk: 27, capped: false });
    const note = surfaceCoverageNote("java", coverage);
    assert.match(note, /^Port mode: 27 java files on disk, 1 tracked — the coverage hold is armed against the tracked file\(s\) only/);
    assert.match(note, /4% of the tree/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the cap is fine; a cap nobody is told about is not", () => {
  const root = tree({ git: false });
  try {
    const bulk = path.join(root, "src", "main", "java", "bulk");
    fs.mkdirSync(bulk, { recursive: true });
    for (let i = 0; i < 349; i += 1) fs.writeFileSync(path.join(bulk, `C${i}.java`), JAVA, "utf8");
    const listed = listLanguageFiles(root, "java"); // the walk leg, capped at 300
    assert.equal(listed.length, 300);
    const coverage = surfaceCoverage(root, "java", listed);
    assert.deepEqual({ listed: coverage.listed, onDisk: coverage.onDisk, capped: coverage.capped }, { listed: 300, onDisk: 350, capped: true });
    assert.match(surfaceCoverageNote("java", coverage), /^Port mode: the java surface is capped at 300 files \(350 on disk\) — the coverage hold covers 86% of the tree\./);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a complete surface is silent — the note exists for the gap, not for the routine", () => {
  const root = tree({ git: false });
  try {
    const listed = listLanguageFiles(root, "java");
    const coverage = surfaceCoverage(root, "java", listed);
    assert.equal(coverage.ratio, 1);
    assert.equal(surfaceCoverageNote("java", coverage), null);
    assert.equal(surfaceCoverageNote("java", null), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the brief's own pointer never saved it — and that is by design, not a second bug", () => {
  // `extractReferencedPaths` requires a file EXTENSION: "a bare directory is intentionally NOT matched". So the
  // operator's `Source: src/main/java/com/ddt/ecm` contributes zero paths, correctly for the anchor check that
  // owns that function — which is why the port path must not lean on it, and now does not.
  const brief =
    "Port the Java ECM REST client library to Go, maximally preserving HTTP behaviour. " +
    "Source: src/main/java/com/ddt/ecm. Go appears in go/, module github.com/ddt/ecm-rest-client.";
  assert.deepEqual(extractReferencedPaths(brief), [], "a directory reference is invisible to it, deliberately");
});
