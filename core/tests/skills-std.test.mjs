// SPDX-License-Identifier: AGPL-3.0-or-later
// The Agent Skills standard (https://agentskills.io) — an open format, originally Anthropic's, now implemented
// by Claude Code, Cursor, Codex, Copilot, Gemini CLI, OpenCode and others. A skill is a DIRECTORY whose
// `SKILL.md` carries YAML frontmatter, plus optional `scripts/` `references/` `assets/` — and, as the CodeAlive
// collection uses them, `workflows/`.
//
// Two things this must not blur, and both are asserted below:
//
//   * A standard skill is AUTHORED; our own learned skills are GATE-PROVEN. They stay separate mechanisms and
//     are labelled differently where the model reads them, because merging them would launder authored prose
//     into the slot this engine reserves for evidence.
//   * Progressive disclosure is the point, not a nicety. Names and descriptions ride in the cacheable prefix;
//     a body loads only when a task matches; a workflow loads only when the body points at it. Flattening that
//     into "inject everything" is the always-on directive weight this project measured to be net-negative
//     twice (v1.15/v1.17) and rolled back.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  skillNameProblem,
  parseSkillFile,
  skillProblems,
  listSkillResources,
  discoverStandardSkills,
  renderSkillIndex,
  resolveSkillRef
} from "../scripts/lib/skills-std.mjs";
import { _internals } from "../scripts/lib/agent.mjs";
import { withTempWorkspace } from "./helpers.mjs";

const BUNDLED = path.resolve(new URL("../skills/", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));

test("skillNameProblem: every constraint the spec actually states", () => {
  assert.equal(skillNameProblem("pdf-processing"), null);
  assert.equal(skillNameProblem("a"), null);
  assert.equal(skillNameProblem("data-analysis-2"), null);
  // The spec's own invalid examples, verbatim.
  assert.match(skillNameProblem("PDF-Processing"), /lowercase/);
  assert.match(skillNameProblem("-pdf"), /start or end with a hyphen/);
  assert.match(skillNameProblem("pdf-"), /start or end with a hyphen/);
  assert.match(skillNameProblem("pdf--processing"), /consecutive hyphens/);
  assert.match(skillNameProblem(""), /required/);
  assert.match(skillNameProblem("x".repeat(65)), /max 64/);
  assert.equal(skillNameProblem("x".repeat(64)), null, "64 is allowed; the bound is inclusive");
  assert.match(skillNameProblem("has space"), /lowercase letters, numbers and hyphens/);
});

test("parseSkillFile: frontmatter, the nested metadata map, and a body that is left alone", () => {
  const parsed = parseSkillFile(
    ["---", "name: pdf-processing", "description: Extract PDF text. Use when handling PDFs.", "license: Apache-2.0", "metadata:", "  author: example-org", '  version: "1.0"', "---", "", "# Body", "", "text"].join("\n")
  );
  assert.equal(parsed.frontmatter.name, "pdf-processing");
  assert.equal(parsed.frontmatter.license, "Apache-2.0");
  // The nested map is the one shape a plain `key: value` reader gets wrong — it would otherwise flatten
  // `author` into the top level and silently lose that it belonged to `metadata`.
  assert.deepEqual(parsed.metadata, { author: "example-org", version: "1.0" });
  assert.equal(parsed.body, "# Body\n\ntext");

  // No frontmatter at all is a body, not a crash — and it will fail validation, which is where it is reported.
  assert.deepEqual(parseSkillFile("# just markdown").frontmatter, {});
  assert.equal(parseSkillFile("# just markdown").body, "# just markdown");
  assert.deepEqual(parseSkillFile(null).frontmatter, {});
  // CRLF is what a Windows checkout produces; a parser that only handles \n silently sees no frontmatter.
  assert.equal(parseSkillFile("---\r\nname: a\r\ndescription: d\r\n---\r\nbody").frontmatter.name, "a");
});

test("skillProblems: required fields, the length bounds, and the directory-name rule", () => {
  const good = { frontmatter: { name: "ok-skill", description: "does a thing, use when a thing" }, dirName: "ok-skill" };
  assert.deepEqual(skillProblems(good), []);

  // "Must match the parent directory name" is a hard rule, not a nicety: a mismatch is exactly how a
  // `skill_read` for one name resolves into a different directory.
  assert.match(skillProblems({ ...good, dirName: "other" })[0], /does not match its directory/);

  assert.match(skillProblems({ frontmatter: { name: "ok", description: "" } })[0] ?? "", /description is required/);
  assert.match(
    skillProblems({ frontmatter: { name: "ok", description: "x".repeat(1025) } }).join(" "),
    /description is 1025 characters \(max 1024\)/
  );
  assert.deepEqual(skillProblems({ frontmatter: { name: "ok", description: "x".repeat(1024) } }), [], "1024 is allowed");
  assert.match(
    skillProblems({ frontmatter: { name: "ok", description: "d", compatibility: "y".repeat(501) } }).join(" "),
    /compatibility is 501 characters/
  );
});

// ── the bundled distribution ──────────────────────────────────────────────────────────────────────

test("every skill shipped in the distribution is valid against the spec", () => {
  const { skills, invalid } = discoverStandardSkills([BUNDLED]);
  assert.deepEqual(invalid, [], "a shipped skill that fails validation would be silently unavailable to users");
  assert.ok(skills.length >= 2, `expected bundled skills, found ${skills.length}`);
  for (const s of skills) {
    assert.deepEqual(skillProblems({ frontmatter: s, metadata: s.metadata, dirName: path.basename(s.dir) }), []);
    assert.ok(fs.existsSync(path.join(s.dir, "SKILL.md")));
    // Vendored content must carry its licence. `bug-fix-protocol` is MIT from CodeAlive-AI, and MIT requires the
    // copyright notice to travel with the copy — an attribution that lives only in a changelog is not one.
    if (String(s.license ?? "").includes("MIT")) {
      assert.ok(fs.existsSync(path.join(s.dir, "LICENSE")), `${s.name}: MIT-licensed skill must ship its LICENSE`);
    }
  }
});

test("workflows are real files a skill points at, and every reference in a bundled SKILL.md resolves", () => {
  const { skills } = discoverStandardSkills([BUNDLED]);
  const proving = skills.find((s) => s.name === "proving-a-change");
  assert.ok(proving, "the authored skill ships");
  assert.ok(proving.resources.some((r) => r.startsWith("workflows/")), "and it carries workflows");

  // A dangling reference is the failure mode of partial vendoring: SKILL.md points at a file that was not
  // copied, the agent spends a turn on it, and gets nothing. Check every relative markdown link.
  for (const s of skills) {
    const body = fs.readFileSync(path.join(s.dir, "SKILL.md"), "utf8");
    for (const m of body.matchAll(/\]\((?!https?:)([^)#]+\.md)\)/g)) {
      const rel = m[1].replace(/^\.\//, "").replace(/^`|`$/g, "");
      assert.ok(fs.existsSync(path.join(s.dir, rel)), `${s.name}: SKILL.md links ${rel}, which does not exist`);
    }
  }
});

test("listSkillResources reports the four standard directories, one level deep", () => {
  const { skills } = discoverStandardSkills([BUNDLED]);
  const proving = skills.find((s) => s.name === "proving-a-change");
  assert.deepEqual(
    proving.resources.filter((r) => r.startsWith("workflows/")).sort(),
    ["workflows/add-behaviour.md", "workflows/fix-a-defect.md", "workflows/refactor-safely.md"]
  );
  assert.deepEqual(listSkillResources("/definitely/not/here"), [], "a missing directory is silence, not a throw");
});

// ── discovery, precedence, and the index ──────────────────────────────────────────────────────────

test("discovery: a project skill overrides a bundled one of the same name, and invalid ones are REPORTED", async () => {
  await withTempWorkspace(async (cwd) => {
    const projectRoot = path.join(cwd, ".reckon", "skills");
    const mk = (name, front) => {
      const dir = path.join(projectRoot, name);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "SKILL.md"), `---\n${front}\n---\n\nproject body\n`, "utf8");
    };
    mk("proving-a-change", "name: proving-a-change\ndescription: the operator's own replacement");
    mk("broken-one", "name: mismatched\ndescription: fine otherwise");
    mk("no-description", "name: no-description");
    fs.mkdirSync(path.join(projectRoot, "not-a-skill"), { recursive: true }); // no SKILL.md

    const { skills, invalid } = discoverStandardSkills([BUNDLED, projectRoot]);
    const proving = skills.find((s) => s.name === "proving-a-change");
    assert.equal(proving.description, "the operator's own replacement", "the editable copy wins");
    assert.equal(proving.root, projectRoot);
    assert.ok(skills.find((s) => s.name === "bug-fix-protocol"), "bundled skills the project did not override remain");

    // An invalid skill that simply vanished would look identical to one that was never installed — which is
    // precisely the class of silence this project keeps closing.
    assert.equal(invalid.length, 2);
    assert.ok(invalid.some((i) => i.problems.join(" ").includes("does not match its directory")));
    assert.ok(invalid.some((i) => i.problems.join(" ").includes("description is required")));
    // A directory without SKILL.md is not a skill and not an error.
    assert.equal(invalid.some((i) => i.name === "not-a-skill"), false);
  });
});

test("renderSkillIndex is stage 1 only — descriptions, never bodies", () => {
  const { skills } = discoverStandardSkills([BUNDLED]);
  const index = renderSkillIndex(skills);
  for (const s of skills) {
    assert.ok(index.includes(`\`${s.name}\``), `${s.name} is listed`);
    const body = fs.readFileSync(path.join(s.dir, "SKILL.md"), "utf8").split(/\n/).find((l) => l.startsWith("# "));
    if (body) {
      // The whole economy of the standard: many skills on hand for the cost of their descriptions.
      assert.equal(index.includes(body.slice(2, 40)) && body.length > 20, false, "the index must not carry bodies");
    }
  }
  assert.match(index, /AUTHORED procedures, not gate-proven/, "the model is told which kind of thing it is reading");
  assert.match(index, /skill_read/, "and how to load one");
  assert.match(index, /workflows/, "workflows are discoverable from the index");
  assert.equal(renderSkillIndex([]), "", "no skills means no preamble at all, not an empty header");
});

// ── the tool ──────────────────────────────────────────────────────────────────────────────────────

test("resolveSkillRef confines every path to its own skill directory", () => {
  const skills = [{ name: "s", dir: "/skills/s", resources: [] }];
  assert.equal(resolveSkillRef(skills, "s").relative, "SKILL.md", "a bare name means the skill's own SKILL.md");
  assert.equal(resolveSkillRef(skills, "s/workflows/a.md").relative, "workflows/a.md");
  assert.equal(resolveSkillRef(skills, "s\\workflows\\a.md").relative, "workflows/a.md", "windows separators normalise");

  // This is the one place a model-supplied string reaches a read outside the workspace, so traversal has to die
  // here rather than at the filesystem.
  assert.match(resolveSkillRef(skills, "s/../../etc/passwd").error, /Invalid skill resource path/);
  assert.match(resolveSkillRef(skills, "s/..").error, /Invalid skill resource path/);
  assert.match(resolveSkillRef(skills, "").error, /Missing skill reference/);
  assert.match(resolveSkillRef(skills, "unknown").error, /Unknown skill "unknown"/);
  assert.match(resolveSkillRef(skills, "unknown").error, /Available: s/, "and it says what IS available");
});

test("dispatchTool skill_read: loads a skill, then a workflow, and counts both", async () => {
  const { skills } = discoverStandardSkills([BUNDLED]);
  const ctx = { standardSkills: skills };

  const md = await _internals.dispatchTool("skill_read", JSON.stringify({ skill: "bug-fix-protocol" }), ctx);
  assert.equal(md.error, undefined);
  assert.equal(md.resource, "SKILL.md");
  assert.match(md.content, /bug-fix-protocol/);

  const wf = await _internals.dispatchTool("skill_read", JSON.stringify({ skill: "proving-a-change/workflows/fix-a-defect.md" }), ctx);
  assert.equal(wf.error, undefined);
  assert.equal(wf.resource, "workflows/fix-a-defect.md");
  assert.match(wf.content, /Reproduce it first/);

  // Measured like every other mechanism (v3.66.0): a bundled skill nobody ever loads costs distribution weight
  // and returns nothing, and that is only ever visible if it is counted.
  assert.equal(ctx.skillReads, 2);
  assert.deepEqual([...ctx.skillsRead].sort(), ["bug-fix-protocol", "proving-a-change"]);

  // A missing resource names what the skill actually carries rather than just failing.
  const miss = await _internals.dispatchTool("skill_read", JSON.stringify({ skill: "proving-a-change/workflows/nope.md" }), ctx);
  assert.match(miss.error, /No such resource/);
  assert.match(miss.error, /workflows\/fix-a-defect\.md/);

  const escape = await _internals.dispatchTool("skill_read", JSON.stringify({ skill: "proving-a-change/../../secrets" }), ctx);
  assert.match(escape.error, /Invalid skill resource path/);
});
