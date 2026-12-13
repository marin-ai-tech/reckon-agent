// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  renderDesignPatternPreamble,
  detectArchitecture,
  renderArchitecturePreamble,
  architectureSummary,
  architectureEnabled,
  architectureEngagedByChanges,
} from "../scripts/lib/architecture.mjs";
import { withTempWorkspace } from "./helpers.mjs";

// BACKLOG P3: detect the repo's architecture and tell the agent to FOLLOW it. Lean + conservative (named
// style only when confident; nothing when unsure) per the research that verbose generated docs hurt.

const touch = (root, rel, body = "x") => {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body, "utf8");
};

test("architectureEnabled: on by default, off via RECKON_ARCH", () => {
  assert.equal(architectureEnabled({}), true);
  assert.equal(architectureEnabled({ RECKON_ARCH: "0" }), false);
  assert.equal(architectureEnabled({ RECKON_ARCH: "off" }), false);
});

// FEEDBACK (field, twice from the same operator): a repo-wide review of a PYTHON desktop app reported "двойной
// бэкенд Node+Python" in its verdict — because the rule was `jsSrc > 0 && pySrc > 0`, presence rather than
// proportion, and the repo carries a `qa-sandbox/` with a couple of .js files beside ~40 Python modules (the
// run's own count: 420 Python tests and ONE JS test). The engine injected that as an architecture directive
// and the model repeated it as a finding about the operator's project. A dual backend is a claim about
// BALANCE, and the operator knew it was false at a glance — twice.
test("detectArchitecture: a couple of stray .js files beside a Python app is NOT a dual backend", () => {
  withTempWorkspace((cwd) => {
    for (let i = 1; i <= 12; i += 1) touch(cwd, `src/module_${i}.py`);
    touch(cwd, "tests/test_main.py");
    touch(cwd, "qa-sandbox/add.js"); // the field case, verbatim: a sandbox file and one JS test
    touch(cwd, "qa-sandbox/add.test.js");
    const arch = detectArchitecture(cwd);
    assert.equal(arch?.dualBackend ?? false, false, "2 JS against 13 Python is a Python project with a sandbox");
  });
  return withTempWorkspace((cwd) => {
    touch(cwd, "src/main/java/com/arcade/GameModel.java");
    touch(cwd, "src/main/java/com/arcade/ArcadeGame.java");
    touch(cwd, "art-src/build-art.mjs");
    touch(cwd, "tools/extract-map.py");
    const arch = detectArchitecture(cwd);
    assert.equal(arch?.dualBackend ?? false, false, "real Arcade field shape: balanced support scripts are not mirrored runtimes");
    assert.doesNotMatch(renderArchitecturePreamble(arch), /DUAL BACKEND|mirrored|parity/i);
  });
});

test("detectArchitecture: a real mirror stays dual, and the claim carries its counts", () => {
  return withTempWorkspace((cwd) => {
    for (let i = 1; i <= 6; i += 1) {
      touch(cwd, `node-backend/svc_${i}.mjs`);
      touch(cwd, `py-backend/svc_${i}.py`);
    }
    const arch = detectArchitecture(cwd);
    assert.equal(arch?.dualBackend, true, "six against six is what the claim is for");
    assert.ok(
      (arch.signals ?? []).some((s) => /\d+ JS \/ \d+ PY/.test(s)),
      `the counts behind the claim are stated, so a wrong one is obvious: ${JSON.stringify(arch.signals)}`
    );
  });
});

test("detectArchitecture: ECS + dual backend from components/systems + .py mirror", () => {
  return withTempWorkspace((cwd) => {
    touch(cwd, "src/components/health.mjs");
    touch(cwd, "src/systems/alertSystem.mjs");
    touch(cwd, "src/systems/alert.test.mjs");
    touch(cwd, "server-py/systems/alert_system.py");
    touch(cwd, "server-py/test_alert.py");
    touch(cwd, "server/systems/alertSystem.mjs"); // positive runtime mirror evidence, not only language proportions
    const arch = detectArchitecture(cwd);
    assert.equal(arch.style, "ECS");
    assert.equal(arch.dualBackend, true);
    assert.equal(arch.testIdiom, "node:test + pytest");
  });
});

test("detectArchitecture: client-server when server.* + web client and no ECS dirs", () => {
  return withTempWorkspace((cwd) => {
    touch(cwd, "server.mjs");
    touch(cwd, "public/index.html", "<html></html>");
    touch(cwd, "app.js");
    const arch = detectArchitecture(cwd);
    assert.match(arch.style, /client-server/);
  });
});

test("detectArchitecture: returns null when nothing is confident (no style, single backend)", () => {
  return withTempWorkspace((cwd) => {
    touch(cwd, "util.mjs");
    touch(cwd, "helpers.mjs");
    assert.equal(detectArchitecture(cwd), null);
  });
});

test("detectArchitecture: layered + MVC + hexagonal signals", () => {
  return withTempWorkspace((cwd) => {
    touch(cwd, "controllers/userController.mjs");
    touch(cwd, "services/userService.mjs");
    assert.equal(detectArchitecture(cwd).style, "layered");
  });
});

test("renderArchitecturePreamble + summary: leads with follow-existing + dual-backend; anti-over-engineering", () => {
  const arch = { style: "ECS", dualBackend: true, testIdiom: "node:test + pytest", signals: ["components/ + systems/"] };
  const pre = renderArchitecturePreamble(arch);
  assert.match(pre, /FOLLOW the existing structure/);
  assert.match(pre, /Pattern: ECS/);
  assert.match(pre, /DUAL BACKEND/);
  assert.match(pre, /not a god-file \(SRP\/OCP\)/);
  assert.match(pre, /YAGNI\/KISS/);
  assert.ok(pre.length <= 800, "preamble stays lean");

  assert.equal(renderArchitecturePreamble(null), "");
  assert.equal(renderArchitecturePreamble({ style: null, dualBackend: false }), "");

  const sum = architectureSummary(arch);
  assert.equal(sum.style, "ECS");
  assert.equal(sum.dualBackend, true);
  assert.match(sum.label, /ECS, dual Node\+Python/);
  assert.equal(architectureSummary(null), null);
});

// FEEDBACK MD: detectArchitecture records the dir names that define the style, and architectureSummary carries them.
test("detectArchitecture + summary: carry the architecture directories (for change-engagement)", () => {
  return withTempWorkspace((cwd) => {
    touch(cwd, "components/health.mjs");
    touch(cwd, "systems/damage.mjs");
    const arch = detectArchitecture(cwd);
    assert.equal(arch.style, "ECS");
    assert.ok(arch.dirs.includes("components") && arch.dirs.includes("systems"));
    assert.deepEqual(architectureSummary(arch).dirs, arch.dirs, "summary carries dirs for the engagement check");
  });
});

// FEEDBACK MD (V10): a warm-start / standalone build must not claim it "followed" the repo's architecture.
test("architectureEngagedByChanges: a build outside the detected architecture is NOT engaged", () => {
  const ecsDual = { style: "ECS", dualBackend: true, label: "ECS, dual Node+Python", dirs: ["components", "systems"] };
  // V10 shape: a standalone Node messenger — no python, no components/systems dir -> not engaged
  assert.equal(architectureEngagedByChanges(ecsDual, ["messenger/server.mjs", "messenger/app.js"]), false);
  // a change under an architecture directory -> engaged
  assert.equal(architectureEngagedByChanges(ecsDual, ["server-py/systems/atmos.py"]), true);
  // a change that spans BOTH backends -> engaged (dual-backend adherence)
  assert.equal(architectureEngagedByChanges(ecsDual, ["src/foo.mjs", "src/foo.py"]), true);
  // nothing built -> not engaged (can't claim adherence)
  assert.equal(architectureEngagedByChanges(ecsDual, []), false);
  assert.equal(architectureEngagedByChanges(null, ["a.mjs"]), false);
});

// FEEDBACK (QA v3.24 appendix — the classifier contradicted itself): a Python-only cleanup that EDITED
// the pre-existing prototypes.py (+ a unittest test exactly like the repo's other 84) was judged "did
// not follow it (new/standalone code)" because the dual rule demanded BOTH backends. Editing a
// pre-existing file engages the existing structure by definition; only an all-new-files change still
// needs the dir/dual-span rules (the V10 standalone case above stays NOT engaged).
test("architectureEngagedByChanges: editing a PRE-EXISTING file engages, single-language or not", () => {
  const ecsDual = { style: "ECS", dualBackend: true, label: "ECS, dual Node+Python", dirs: ["components", "systems"] };
  // the literal appendix shape: modified prototypes.py + created test_prototype_uniqueness.py — py-only
  assert.equal(
    architectureEngagedByChanges(ecsDual, ["server-py/ecs/prototypes.py", "server-py/test_prototype_uniqueness.py"], {
      createdFiles: ["server-py/test_prototype_uniqueness.py"]
    }),
    true,
    "the modified pre-existing file is the engagement"
  );
  // all-new files outside the architecture stay NOT engaged (the V10 standalone build)
  assert.equal(
    architectureEngagedByChanges(ecsDual, ["messenger/server.mjs", "messenger/app.js"], {
      createdFiles: ["messenger/server.mjs", "messenger/app.js"]
    }),
    false
  );
  // without createdFiles info the old rules apply unchanged (back-compat)
  assert.equal(architectureEngagedByChanges(ecsDual, ["standalone/tool.py"]), false);
});

test("architectureEngagedByChanges: dir match is a path SEGMENT, not a substring", () => {
  const arch = { style: "MVC", dualBackend: false, label: "MVC", dirs: ["models", "views", "controllers"] };
  assert.equal(architectureEngagedByChanges(arch, ["app/models/user.js"]), true);
  assert.equal(architectureEngagedByChanges(arch, ["src/mymodelshelper.js"]), false, "substring must not match");
});

// P3 (tester — pattern catalog as a LENS for new structure, restraint-first).
test("renderDesignPatternPreamble: catalog lens for new-feature methods only; restraint leads", () => {
  for (const m of ["tdd", "ddd"]) {
    const out = renderDesignPatternPreamble(m);
    assert.match(out, /DESIGN \(no existing architecture detected/);
    assert.match(out, /SIMPLEST thing that works/, "YAGNI/restraint leads");
    assert.match(out, /Over-engineering is\n?\s*the main risk/);
    assert.match(out, /layered \/ hexagonal/);
    assert.match(out, /SOLID as a lens/);
  }
  // a bugfix / reproduce against existing code (or no method) gets nothing — no over-engineering pressure
  assert.equal(renderDesignPatternPreamble("bugfix"), "");
  assert.equal(renderDesignPatternPreamble("reproduce"), "");
  assert.equal(renderDesignPatternPreamble(""), "");
});
