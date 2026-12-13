// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { looksLikeProfilerCommand, profileFirstHint, resolveAllowNoProfile, summarizeProfileOutput } from "../scripts/lib/profile-hint.mjs";

// FEEDBACK (tester — `--method optimize` not enforced): the agent "optimized by inspection" with no profiler in
// the log. The enforcement is structural — a profiler must actually have run — so the detector must recognise the
// common profilers and ignore look-alikes.

test("looksLikeProfilerCommand: recognises profilers across stacks", () => {
  for (const cmd of [
    "python -m cProfile -s cumulative app.py",
    "python -m profile script.py",
    "py-spy record -o out.svg -- python app.py",
    "pyspy top --pid 1234",
    "scalene app.py",
    "kernprof -l -v app.py",
    "node --cpu-prof server.js",
    "node --prof app.js",
    "node --prof-process isolate-0x.log",
    "clinic flame -- node app.js",
    "java -XX:StartFlightRecording=duration=60s,filename=rec.jfr App",
    "asprof -d 30 -f flame.html 1234",
    "go test -bench=. -cpuprofile=cpu.out",
    "perf record -g -- ./bin",
    "perf stat ./bin",
    "valgrind --tool=callgrind ./bin",
    "gprof ./bin gmon.out",
    "EXPLAIN ANALYZE SELECT * FROM t",
    "explain (analyze, buffers) select 1",
  ]) {
    assert.equal(looksLikeProfilerCommand(cmd), true, `should detect profiler in: ${cmd}`);
  }
});

test("looksLikeProfilerCommand: ignores look-alikes (no false positives)", () => {
  for (const cmd of [
    "cargo build --profile release",   // --profile is NOT --prof
    "aws s3 ls --profile prod",
    "node --version",
    "npm run build",
    "python app.py",
    "cat src/profiler.py",             // a path/word, not an invocation
    "EXPLAIN SELECT * FROM t",         // plain EXPLAIN does not execute/measure
    "echo done",
    "",
    "git log --oneline",
  ]) {
    assert.equal(looksLikeProfilerCommand(cmd), false, `should NOT detect profiler in: ${cmd}`);
  }
});

test("profileFirstHint: fires only for optimize + source change + zero profilers", () => {
  // optimize, source changed, no profiler -> flagged
  assert.deepEqual(profileFirstHint("optimize", ["src/hot.py", "src/util.py"], 0), { changed: 2 });
  // optimize, a profiler ran -> satisfied
  assert.equal(profileFirstHint("optimize", ["src/hot.py"], 1), null);
  // not optimize mode -> never fires (even with no profiler)
  assert.equal(profileFirstHint("tdd", ["src/hot.py"], 0), null);
  assert.equal(profileFirstHint(null, ["src/hot.py"], 0), null);
  // optimize but only a test/no source changed -> not an "optimization by inspection"
  assert.equal(profileFirstHint("optimize", ["tests/test_hot.py"], 0), null);
  assert.equal(profileFirstHint("optimize", [], 0), null);
  // tolerant of nullish
  assert.equal(profileFirstHint("optimize", null, 0), null);
});

test("summarizeProfileOutput: extracts the cProfile cumulative-top hotspot (#3 observability)", () => {
  const cprofile = [
    "         1000003 function calls in 0.456 seconds",
    "",
    "   Ordered by: cumulative time",
    "",
    "   ncalls  tottime  percall  cumtime  percall filename:lineno(function)",
    "        1    0.001    0.001    0.456    0.456 app.py:1(<module>)",
    "        1    0.100    0.100    0.455    0.455 app.py:10(main)",
    "   500000    0.355    0.000    0.355    0.000 util.py:5(compute)",
  ].join("\n");
  assert.equal(summarizeProfileOutput(cprofile), "cumulative top=app.py:1(<module>)");

  // a built-in as the top row (braces form)
  const builtinTop = [
    "   ncalls  tottime  percall  cumtime  percall filename:lineno(function)",
    "  1000000    0.355    0.000    0.355    0.000 {built-in method builtins.len}",
  ].join("\n");
  assert.equal(summarizeProfileOutput(builtinTop), "cumulative top={built-in method builtins.len}");

  // recursive ncalls (12/3) still parses
  const recursive = [
    "   ncalls  tottime  percall  cumtime  percall filename:lineno(function)",
    "     12/3    0.010    0.001    0.200    0.017 rec.py:7(walk)",
  ].join("\n");
  assert.equal(summarizeProfileOutput(recursive), "cumulative top=rec.py:7(walk)");
});

test("summarizeProfileOutput: null for output we don't parse", () => {
  assert.equal(summarizeProfileOutput("py-spy dump\nThread 12345\n  main (app.py:10)"), null);
  assert.equal(summarizeProfileOutput("just some build log\nDONE"), null);
  assert.equal(summarizeProfileOutput(""), null);
  assert.equal(summarizeProfileOutput(null), null);
});

test("resolveAllowNoProfile: opt-out via RECKON_ALLOW_NO_PROFILE", () => {
  assert.equal(resolveAllowNoProfile({}), false);
  assert.equal(resolveAllowNoProfile({ RECKON_ALLOW_NO_PROFILE: "1" }), true);
  assert.equal(resolveAllowNoProfile({ RECKON_ALLOW_NO_PROFILE: "true" }), true);
  assert.equal(resolveAllowNoProfile({ RECKON_ALLOW_NO_PROFILE: "0" }), false);
});
