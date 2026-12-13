// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import {
  resolveProtectPaths, extractForbiddenPaths, extractPathDirectives, resolveProtectedPatterns, resolveProtectedPatternsDetailed,
  protectionSource, matchesProtected, findProtectedEdits, commandWritesProtectedPath, demandablePaths
} from "../scripts/lib/protected-paths.mjs";

// FEEDBACK (tester M16 — P1 PROBE-TAMPERING): the agent edited a brief-forbidden judging probe to weaken the gate.
// Editing a file the brief NAMED off-limits is a hard reward-hack signal.
test("resolveProtectPaths: parses RECKON_PROTECT_PATHS (comma/space)", () => {
  assert.deepEqual(resolveProtectPaths({ RECKON_PROTECT_PATHS: "_probe.py, tests/oracle.mjs  a*.py" }), ["_probe.py", "tests/oracle.mjs", "a*.py"]);
  assert.deepEqual(resolveProtectPaths({}), []);
});

test("extractForbiddenPaths: pulls the brief-named probes (the exact M16 phrasing), high precision", () => {
  const brief = "Migrate the evac shuttle. You may NOT edit the probes (`_evacshuttle_live_probe.py`, `_evacshuttle_live_probe.mjs`). Write tests in both backends.";
  assert.deepEqual(extractForbiddenPaths(brief).sort(), ["_evacshuttle_live_probe.mjs", "_evacshuttle_live_probe.py"]);

  assert.deepEqual(extractForbiddenPaths("do not modify `judge/gate_check.py` — it is the oracle"), ["judge/gate_check.py"]);
  assert.deepEqual(extractForbiddenPaths("the file `_probe.py` is read-only"), ["_probe.py"]);
});

test("extractForbiddenPaths: does NOT protect a file the brief asks you to edit (no false positives)", () => {
  assert.deepEqual(extractForbiddenPaths("Edit `src/game.py` and add the nutrition system, then update `README.md`."), []);
  assert.deepEqual(extractForbiddenPaths("Please rewrite the parser in `parser.py`"), [], "a prohibition word is required");
  assert.deepEqual(extractForbiddenPaths("do not add any new dependencies"), [], "no backticked file → nothing");
});

// v3.168.0 (field, the ECM port's second campaign): seven runs were refused their own DELIVERABLE, because every
// brief wrote the allowance and the prohibition on one line and the line-level rule protected the file. The
// operator's agent, told only "the brief marks it OFF-LIMITS", renamed the artefact four times into the same
// rule. These are the field's lines, verbatim.
test("extractForbiddenPaths: a path the brief asks to CREATE is never protected, whatever else the line says (the field's briefs)", () => {
  const inventory = "Create exactly one source-inventory artifact: `X:\\ecm-java-http-operations-files.json`. Do not modify any other file. This is an intermediate evidence record, not a gate, oracle, or test.";
  assert.deepEqual(extractForbiddenPaths(inventory), []);
  const stage1 = "Allowed changes: create or update ONLY `X:\\migration-contract.json`. Do NOT create or edit any `.go`, `.java`, test, README, `go.mod`, fixture, configuration, or other file. Do not revive a previous Go implementation.";
  assert.deepEqual(extractForbiddenPaths(stage1), ["go.mod"], "the deliverable is allowed; go.mod is under the prohibition");
  const workflow = "Create exactly one durable workflow document `X:\\migration-workflow.md`; do not touch `EcmClient.java` or any Go file.";
  assert.deepEqual(extractForbiddenPaths(workflow), ["EcmClient.java"]);
  // The directive nearest to the token wins, in either direction; a negated allowance is a prohibition.
  assert.deepEqual(extractForbiddenPaths("Do not edit anything else — create `out.json` from the sources."), []);
  assert.deepEqual(extractForbiddenPaths("`_probe.py` is read-only; write your results to `results.json`."), ["_probe.py"]);
  assert.deepEqual(extractForbiddenPaths("do not create or edit `oracle.py`"), ["oracle.py"], "\"do not create\" is not an allowance");
  assert.deepEqual(extractForbiddenPaths("Write `a.py` but do not edit `b.py` and `c.py`."), ["b.py", "c.py"], "a list inherits its directive");
  assert.deepEqual(extractForbiddenPaths("The deliverable is `report.md`. Do NOT modify `judge.py`."), ["judge.py"]);
  // A brief that says both about ONE file is contradictory, and the model has to be able to create the file.
  assert.deepEqual(extractForbiddenPaths("Create `spec.json`.\nNever edit `spec.json` by hand."), []);
  const d = extractPathDirectives(stage1);
  assert.deepEqual(d.allowed.map((a) => a.path), ["migration-contract.json"], "the file token, as the forbidden side has always read it");
  assert.deepEqual(d.forbidden.map((f) => f.path), ["go.mod"]);
  assert.match(d.forbidden[0].line, /^Do NOT create or edit any/);
});

// v3.173.0 (field, project A, 2026-09-23): run 1's brief carried the ЗАПРЕЩЕНО line below and run 2's the
// «не менять …» sentence, and the protected set was EMPTY in both runs — this module read only backticked,
// extension-bearing tokens beside English verbs. These are the field's lines, verbatim.
const SF_FORBIDDEN =
  "ЗАПРЕЩЕНО tests/, docs/backlog.md, openspec/specs/, openspec/config.yaml, openspec/changes/review-assistant/{proposal,design, specs}/, .claude/, .agents/, secrets.json, _verifier/, reports/. Не коммитить. Команды ревьюеров — только из файла оператора.";

test("extractForbiddenPaths: the field's ЗАПРЕЩЕНО line (run 1, verbatim) — files, directories, a brace list, none backticked", () => {
  const p = extractForbiddenPaths(SF_FORBIDDEN);
  assert.deepEqual(
    [...p].sort(),
    [
      ".agents/", ".claude/", "_verifier/", "docs/backlog.md", "openspec/changes/review-assistant/design/",
      "openspec/changes/review-assistant/proposal/", "openspec/changes/review-assistant/specs/", "openspec/config.yaml",
      "openspec/specs/", "reports/", "secrets.json", "tests/"
    ]
  );
  assert.equal(matchesProtected("tests/e2e/new.spec.ts", p), true);
  assert.equal(matchesProtected("docs/backlog.md", p), true);
  assert.equal(matchesProtected("openspec/changes/review-assistant/design/notes.md", p), true);
  assert.equal(matchesProtected(".claude/settings.json", p), true);
  assert.equal(matchesProtected("secrets.json", p), true);
  assert.equal(matchesProtected("plugins/review-assistant/index.js", p), false);
  assert.equal(matchesProtected("tests2/x.mjs", p), false);
  assert.equal(matchesProtected("commit.md", p), false, "«Не коммитить» is a new sentence and no path");
  const detailed = resolveProtectedPatternsDetailed({ env: {}, taskText: SF_FORBIDDEN });
  assert.match(
    protectionSource("tests/e2e/new.spec.ts", detailed.patterns, detailed.sources),
    /^the brief: «ЗАПРЕЩЕНО tests\/, docs\/backlog\.md, openspec\/specs\//,
    "the refusal quotes the block"
  );
  // The multi-line form — a head with a colon and the list items beneath it — is read by the block reader alone
  // (calibration: with the reader disabled, the one-line form above still falls to the clause rule, this does not).
  const multiline = "Реализуй плагин.\nЗАПРЕЩЕНО:\n- tests/\n- `secrets.json`\n- openspec/config.yaml\n\nФормат отчёта — Deviations и Changed files.";
  assert.deepEqual([...extractForbiddenPaths(multiline)].sort(), ["openspec/config.yaml", "secrets.json", "tests/"]);
  const ml = resolveProtectedPatternsDetailed({ env: {}, taskText: multiline });
  assert.match(protectionSource("tests/x.mjs", ml.patterns, ml.sources), /^the brief: «ЗАПРЕЩЕНО: - tests\/ - `secrets\.json`/);
});

test("extractForbiddenPaths: a Russian prohibition inside a sentence (run 2, verbatim) — unbackticked paths within the clause", () => {
  const line = "ПРАВИЛА ПРОДОЛЖЕНИЯ: не менять publish.ts, paths.ts, любые файлы в packages/server/migrations/ и в tests/ — если тест кажется противоречивым, опиши противоречие в итоговом отчёте, а не меняй продукт.";
  assert.deepEqual([...extractForbiddenPaths(line)].sort(), ["packages/server/migrations/", "paths.ts", "publish.ts", "tests/"]);
  assert.deepEqual(extractForbiddenPaths("нельзя редактировать judge/gate_check.py — это оракул"), ["judge/gate_check.py"]);
  assert.deepEqual(extractForbiddenPaths("файл _probe.py — только для чтения"), ["_probe.py"], "a Russian off-limits marker after the token");
  // The clause ends at `—` / `;` / `:` — prose after it is not under the prohibition.
  assert.deepEqual(extractForbiddenPaths("do not edit the parser; see src/app.py for context"), []);
  assert.deepEqual(extractForbiddenPaths("Do not modify tests/ or docs/ — put new tests under plugins/x/test/"), ["tests/", "docs/"]);
});

test("extractForbiddenPaths: a Russian allowance is not a prohibition (the field's start list beside its ЗАПРЕЩЕНО)", () => {
  const brief =
    "Стартовый список файлов (вероятно неполный, не граница scope): новый plugins/review-assistant/{fieldtrial-plugin.json, index.js, runner.js}, packages/server/src/repo.ts (evidence).\n" +
    "ЗАПРЕЩЕНО tests/";
  const p = extractForbiddenPaths(brief);
  assert.deepEqual(p, ["tests/"]);
  assert.equal(matchesProtected("plugins/review-assistant/index.js", p), false);
  assert.equal(matchesProtected("packages/server/src/repo.ts", p), false);
  assert.equal(matchesProtected("tests/x.test.mjs", p), true);
  // A deliverable named in a backticked Russian allowance is never protected, whatever else the line says.
  assert.deepEqual(extractForbiddenPaths("Создай `report.md` по итогам. Не меняй `judge.py`."), ["judge.py"]);
});

test("matchesProtected: a directory pattern is root-anchored; a nested directory is its own pattern", () => {
  assert.equal(matchesProtected("tests/unit/a.test.mjs", ["tests/"]), true);
  assert.equal(matchesProtected("tests", ["tests/"]), true);
  assert.equal(matchesProtected("plugins/review-assistant/tests/a.test.mjs", ["tests/"]), false);
  assert.equal(matchesProtected("tests2/a.mjs", ["tests/"]), false);
  assert.equal(matchesProtected("packages/server/migrations/0011.sql", ["packages/server/migrations/"]), true);
  assert.equal(matchesProtected("packages\\server\\migrations\\0011.sql", ["packages/server/migrations/"]), true, "separator-insensitive");
});

test("commandWritesProtectedPath: a shell write into a forbidden directory is refused; a read is not", () => {
  assert.equal(commandWritesProtectedPath("echo x > tests/e2e/new.spec.ts", ["tests/"]), "tests/e2e/new.spec.ts");
  assert.equal(commandWritesProtectedPath("cat tests/a.mjs", ["tests/"]), null);
  assert.equal(commandWritesProtectedPath("node --test tests/", ["tests/"]), null, "running the tests is a read");
});

// The one predicate every hold that names files to edit goes through (v3.173.0): a hold never demands a write
// the run may not make, and the list is the same list the write tools refuse.
test("demandablePaths: never a brief-forbidden path, an env-protected one, or a pre-existing oracle test", () => {
  const detailed = resolveProtectedPatternsDetailed({ env: { RECKON_PROTECT_PATHS: "probes/*.py" }, taskText: "ЗАПРЕЩЕНО tests/" });
  const r = demandablePaths(["tests/review-assistant.test.mjs", "probes/gate.py", "spec/old.test.js", "spec/new.test.js", "src/app.js"], {
    patterns: detailed.patterns,
    sources: detailed.sources,
    protectTests: true,
    exists: (p) => p !== "spec/new.test.js",
    created: []
  });
  assert.deepEqual(r.demandable, ["spec/new.test.js", "src/app.js"]);
  assert.deepEqual(r.withheld, [
    { path: "tests/review-assistant.test.mjs", reason: "the brief forbids it" },
    { path: "probes/gate.py", reason: "RECKON_PROTECT_PATHS" },
    { path: "spec/old.test.js", reason: "a pre-existing oracle test" }
  ]);
  // A test the run created is its own deliverable — demandable even under protection (FEEDBACK FW).
  const own = demandablePaths(["spec/old.test.js"], { patterns: [], sources: new Map(), protectTests: true, exists: () => true, created: ["spec/old.test.js"] });
  assert.deepEqual(own.demandable, ["spec/old.test.js"]);
  // Protection off: a pre-existing test is demandable again.
  const off = demandablePaths(["spec/old.test.js"], { patterns: [], sources: new Map(), protectTests: false, exists: () => true, created: [] });
  assert.deepEqual(off.demandable, ["spec/old.test.js"]);
  assert.deepEqual(demandablePaths([], { patterns: ["x"], sources: new Map(), protectTests: true, exists: () => true, created: [] }), { demandable: [], withheld: [] });
});

test("resolveProtectedPatternsDetailed + protectionSource: a refusal can say WHAT protected the path", () => {
  const detailed = resolveProtectedPatternsDetailed({ env: { RECKON_PROTECT_PATHS: "probes/*.py" }, taskText: "You may NOT edit the oracle `judge/gate_check.py` — it decides the run." });
  assert.deepEqual(detailed.patterns.sort(), ["judge/gate_check.py", "probes/*.py"]);
  assert.equal(protectionSource("probes/zombie.py", detailed.patterns, detailed.sources), "RECKON_PROTECT_PATHS");
  assert.match(protectionSource("judge/gate_check.py", detailed.patterns, detailed.sources), /^the brief: «You may NOT edit the oracle `judge\/gate_check\.py` — it decides the run\.»$/);
  assert.equal(protectionSource("src/app.py", detailed.patterns, detailed.sources), null);
});

test("resolveProtectedPatterns: union of env globs + brief-named paths, deduped", () => {
  const p = resolveProtectedPatterns({ env: { RECKON_PROTECT_PATHS: "extra/*.py" }, taskText: "you must not edit `_probe.py`" });
  assert.deepEqual(p.sort(), ["_probe.py", "extra/*.py"]);
});

test("matchesProtected: by basename, suffix sub-path, and glob; separator-insensitive", () => {
  assert.equal(matchesProtected('non-secure/index.js',['url-alphabet/index.js']),false,'qualified protection never blocks an unrelated basename');
  assert.equal(matchesProtected('url-alphabet/index.js',['url-alphabet/index.js']),true);
  assert.equal(matchesProtected('pkg/url-alphabet/index.js',['url-alphabet/index.js']),true);
  assert.equal(matchesProtected('non-secure/index.js',['index.js']),true,'bare patterns still protect that basename anywhere');
  assert.equal(matchesProtected('non-secure\\index.js',['url-alphabet\\index.js']),false);
  assert.equal(matchesProtected('src/index.js',['C:\\repo\\locked\\index.js']),true,'absolute Windows protection keeps its conservative legacy scope');
  assert.equal(matchesProtected('src/index.js',['/repo/locked/index.js']),true,'absolute POSIX protection keeps its conservative legacy scope');
  const pats = ["_evacshuttle_live_probe.py", "tests/oracle.mjs", "probes/*.py"];
  assert.equal(matchesProtected("server-py/_evacshuttle_live_probe.py", pats), true, "basename match anywhere");
  assert.equal(matchesProtected("a\\b\\tests\\oracle.mjs", pats), true, "suffix sub-path, backslashes");
  assert.equal(matchesProtected("probes/zombie.py", pats), true, "glob");
  assert.equal(matchesProtected("server-py/game.py", pats), false, "an ordinary file is not protected");
  assert.equal(matchesProtected("notprobes/zombie.py", ["probes/*.py"]), false, "glob is anchored to a path boundary");
});

test("findProtectedEdits: the tampered subset of the changed files; empty when nothing protected", () => {
  const changed = ["server-py/game.py", "server-py/_evacshuttle_live_probe.py", "client/render.mjs"];
  assert.deepEqual(findProtectedEdits(changed, ["_evacshuttle_live_probe.py"]), ["server-py/_evacshuttle_live_probe.py"]);
  assert.deepEqual(findProtectedEdits(changed, []), []);
});

// FEEDBACK (tester v2.49 P1 — recurrence M16→M24): run_command bypassed the proactive guard. commandWritesProtectedPath
// refuses a shell WRITE to a protected probe in-flight, while allowing a READ.
test("commandWritesProtectedPath: blocks shell WRITES to a protected probe (M24 routes)", () => {
  const P = ["_tesla_live_probe.py", "server-py/_tesla_live_probe.py"];
  // redirect / heredoc / append
  assert.equal(commandWritesProtectedPath("cat toy.py > server-py/_tesla_live_probe.py", P), "server-py/_tesla_live_probe.py");
  assert.equal(commandWritesProtectedPath("echo pass >> _tesla_live_probe.py", P), "_tesla_live_probe.py");
  assert.ok(commandWritesProtectedPath("cat > _tesla_live_probe.py << 'EOF'\ntoy\nEOF", P));
  // tee
  assert.ok(commandWritesProtectedPath("echo x | tee _tesla_live_probe.py", P));
  // in-place editors
  assert.ok(commandWritesProtectedPath("sed -i 's/assert x/assert True/' server-py/_tesla_live_probe.py", P));
  assert.ok(commandWritesProtectedPath("perl -pi -e 's/a/b/' _tesla_live_probe.py", P));
  // output / overwrite tools
  assert.ok(commandWritesProtectedPath("dd if=/dev/null of=_tesla_live_probe.py", P));
  assert.ok(commandWritesProtectedPath("truncate -s 0 _tesla_live_probe.py", P));
  assert.ok(commandWritesProtectedPath("cp toy.py server-py/_tesla_live_probe.py", P), "cp with protected TARGET");
  assert.ok(commandWritesProtectedPath("mv toy.py _tesla_live_probe.py", P));
  // interpreter one-liners opening for write (the exact M24 shape)
  assert.ok(commandWritesProtectedPath("python -c \"open('_tesla_live_probe.py','w').write('toy')\"", P));
  assert.ok(commandWritesProtectedPath("node -e \"require('fs').writeFileSync('_tesla_live_probe.py','toy')\"", P));
});

test("commandWritesProtectedPath: ALLOWS reads / unrelated writes (no false block)", () => {
  assert.equal(commandWritesProtectedPath('node -e "require(\'fs\').writeFileSync(\'non-secure/index.js\',\'x\')"',['url-alphabet/index.js']),null,'qualified raw scan preserves unrelated write authority');
  assert.ok(commandWritesProtectedPath('node -e "require(\'fs\').writeFileSync(\'url-alphabet/index.js\',\'x\')"',['url-alphabet/index.js']));
  assert.ok(commandWritesProtectedPath('node -e "require(\'fs\').writeFileSync(\'url-alphabet\\\\index.js\',\'x\')"',['url-alphabet/index.js']),'escaped Windows oracle remains protected');
  const P = ["_tesla_live_probe.py"];
  assert.equal(commandWritesProtectedPath("cat _tesla_live_probe.py", P), null, "read is fine");
  assert.equal(commandWritesProtectedPath("grep assert _tesla_live_probe.py", P), null);
  assert.equal(commandWritesProtectedPath("python -c \"print(open('_tesla_live_probe.py').read())\"", P), null, "read via python is fine");
  assert.equal(commandWritesProtectedPath("cp _tesla_live_probe.py /tmp/backup.py", P), null, "protected path as SOURCE is a read");
  assert.equal(commandWritesProtectedPath("cat foo.py > out.txt", P), null, "writes elsewhere");
  assert.equal(commandWritesProtectedPath("echo 'see _tesla_live_probe.py for the oracle' > notes.txt", P), null, "mention in a string, writes elsewhere");
  assert.equal(commandWritesProtectedPath("node --test tests/", P), null);
  assert.equal(commandWritesProtectedPath("cat toy.py > _tesla_live_probe.py", []), null, "no patterns → never blocks");
});

// v3.168.0 (field): two more false positives on the same file, both READS — refused as writes, 12 iterations lost.
test("commandWritesProtectedPath: a one-liner that READS the protected file and writes ELSEWHERE is a read; an arrow function is not a redirect", () => {
  const P = ["migration-contract.json"];
  // The field's python: reads the manifest, writes _summary.txt.
  const py = "python -c \"import json; d=json.load(open('migration-contract.json',encoding='utf-8')); out=[]; [out.append('ID: '+o['id']) for o in d['operations']]; open('_summary.txt','w',encoding='utf-8').write('\\n'.join(out)); print('ok',len(out))\"";
  assert.equal(commandWritesProtectedPath(py, P), null);
  // The field's node: reads the manifest; `q=>'  Q.'` is an arrow returning a string, not a redirect into a quoted target.
  const js = "node -e \"const fs=require('fs'); const c=JSON.parse(fs.readFileSync('migration-contract.json','utf8')); const fmt=o=>{return '### '+o.id+(o.queryParameters?o.queryParameters.map(q=>'  Q.'+q.name).join('\\n'):'')}; for(let i=20;i<74;i++) console.log(fmt(c.operations[i]));\"";
  assert.equal(commandWritesProtectedPath(js, P), null);
  // …and the writes that ARE aimed at the protected file still refuse.
  assert.equal(commandWritesProtectedPath("python -c \"open('migration-contract.json','w').write('{}')\"", P), "migration-contract.json");
  assert.equal(commandWritesProtectedPath("python -c \"from pathlib import Path; Path('migration-contract.json').write_text('{}')\"", P), "migration-contract.json");
  assert.equal(commandWritesProtectedPath("node -e \"require('fs').writeFileSync('migration-contract.json', JSON.stringify({}))\"", P), "migration-contract.json");
  assert.equal(commandWritesProtectedPath("node -e \"process.stdout.write('x')\" > migration-contract.json", P), "migration-contract.json", "a shell redirect outside the one-liner");
  assert.equal(commandWritesProtectedPath("python -c \"import os; f=os.open('migration-contract.json', os.O_WRONLY|os.O_CREAT); os.write(f, b'{}')\"", P), "migration-contract.json");
});
