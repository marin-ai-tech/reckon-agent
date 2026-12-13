// SPDX-License-Identifier: AGPL-3.0-or-later
// reckon-office field campaign §5.25 / Z41 (v3.33.0): a call whose argument count cannot match the callee's
// DECLARED signature — the P0 "green unit tests ≠ production wired" class. The literal field shape is pinned,
// together with the guards that keep the check to the PROVABLE subset.
import test from "node:test";
import assert from "node:assert/strict";

import {
  pythonSignatures,
  countParams,
  insideTryBlock,
  maskPython,
  resolvePyImportTargets,
  signatureViolations,
  describeSignatureViolation
} from "../scripts/lib/signature-scan.mjs";

// ---- the literal Z41 case ------------------------------------------------------------------------

const KB_GRAPH = [
  "class GraphKB:",
  "    def __init__(self, kb_root):",
  "        self.kb_root = kb_root",
  "",
  "class GraphSearchIndex:",
  '    """Graph-backed search index."""',
  "    def __init__(self, graph: GraphKB, kb_root):",
  "        self.graph = graph",
  "",
  "    def build(self):",
  "        return self"
].join("\n");

const KB_SEARCH_UI = [
  "from kb_search import SearchIndex",
  "from kb_graph import GraphSearchIndex",
  "",
  "def _get_search_index(kb_root_path):",
  "    try:",
  "        return GraphSearchIndex(str(kb_root_path))",
  "    except Exception:",
  "        return SearchIndex(str(kb_root_path))"
].join("\n");

test("signatureViolations: the literal Z41 wiring gap — GraphSearchIndex(1 arg) against a 2-arg __init__", () => {
  const out = signatureViolations([
    { file: "vm_capture/kb_graph.py", content: KB_GRAPH, addedLines: ["class GraphSearchIndex:"] },
    { file: "vm_capture/kb_search_ui.py", content: KB_SEARCH_UI, addedLines: ["        return GraphSearchIndex(str(kb_root_path))"] }
  ]);
  assert.equal(out.length, 1);
  assert.deepEqual(
    { name: out[0].name, args: out[0].args, min: out[0].min, max: out[0].max, kind: out[0].kind, silent: out[0].silent },
    { name: "GraphSearchIndex", args: 1, min: 2, max: 2, kind: "class", silent: true }
  );
  assert.equal(out[0].definedIn, "vm_capture/kb_graph.py");
  assert.equal(out[0].file, "vm_capture/kb_search_ui.py");
  const text = describeSignatureViolation(out[0]);
  assert.match(text, /TypeError/);
  // The SILENT half is the reason the field case survived releases: the except swallows it and the unit tests,
  // which construct the class themselves, stay green.
  assert.match(text, /SWALLOWED/);
  assert.match(text, /stay GREEN/);
});

test("pythonSignatures: top-level defs and a class's own __init__, self dropped", () => {
  assert.deepEqual([...pythonSignatures(KB_GRAPH)], [
    ["GraphKB", { min: 1, max: 1, kind: "class" }],
    ["GraphSearchIndex", { min: 2, max: 2, kind: "class" }]
  ]);
  assert.deepEqual(countParams("self, graph, kb_root", { dropSelf: true }), { min: 2, max: 2 });
  assert.deepEqual(countParams("a, b=1"), { min: 1, max: 2 });
  assert.deepEqual(countParams("a, *, b"), { min: 2, max: 2 }, "a keyword-only param is still REQUIRED");
  assert.deepEqual(countParams("a, *rest"), { min: 1, max: Infinity });
  assert.deepEqual(countParams("self, x: Dict[str, int] = None", { dropSelf: true }), { min: 0, max: 1 },
    "a comma inside an annotation is not a parameter separator");
});

// ---- the guards: everything undecidable stays silent ----------------------------------------------

const decl = (content, added) => ({ file: "a.py", content, addedLines: [added] });
const call = (content, added) => ({ file: "b.py", content, addedLines: [added] });

test("signatureViolations: only the provable subset fires", () => {
  const cases = [
    ["a matching call", decl("class Idx:\n    def __init__(self, graph, root):\n        pass\n", "class Idx:"),
      call("from a import Idx\ni = Idx(g, r)\n", "i = Idx(g, r)"), 0],
    ["keyword args count toward the total", decl("def f(a, b):\n    pass\n", "def f(a, b):"),
      call("from a import f\nf(b=2)\n", "f(b=2)"), 1],
    ["a default widens the range", decl("def f(a, b=1):\n    pass\n", "def f(a, b=1):"),
      call("from a import f\nf(1)\n", "f(1)"), 0],
    ["*args accepts anything", decl("def f(a, *rest):\n    pass\n", "def f(a, *rest):"),
      call("from a import f\nf(1, 2, 3)\n", "f(1, 2, 3)"), 0],
    ["unpacking at the call site is undecidable", decl("def f(a, b):\n    pass\n", "def f(a, b):"),
      call("from a import f\nf(*args)\n", "f(*args)"), 0],
    ["a decorated declaration is undecidable", decl("@lru_cache\ndef f(a, b):\n    pass\n", "def f(a, b):"),
      call("from a import f\nf(1)\n", "f(1)"), 0],
    ["the name is imported from ANOTHER module", decl("def build(a, b):\n    pass\n", "def build(a, b):"),
      call("from other import build\nbuild(1)\n", "build(1)"), 0],
    ["an attribute call is not a bare call", decl("def build(a, b):\n    pass\n", "def build(a, b):"),
      call("obj.build(1)\n", "obj.build(1)"), 0],
    ["a class with no own __init__ (inherited)", decl("class Kid(Base):\n    def run(self):\n        pass\n", "class Kid(Base):"),
      call("from a import Kid\nKid(1, 2, 3)\n", "Kid(1, 2, 3)"), 0],
    ["a call inside a string/comment", decl("def f(a, b):\n    pass\n", "def f(a, b):"),
      call('from a import f\nx = "f(1)"  # f(1)\n', 'x = "f(1)"  # f(1)'), 0],
    ["too MANY arguments is a defect too", decl("def f(a):\n    pass\n", "def f(a):"),
      call("from a import f\nf(1, 2)\n", "f(1, 2)"), 1]
  ];
  for (const [label, a, b, expected] of cases) {
    assert.equal(signatureViolations([a, b]).length, expected, label);
  }
});

test("signatureViolations: a call line the run did NOT write is never a finding", () => {
  const out = signatureViolations([
    decl("def f(a, b):\n    pass\n", "def f(a, b):"),
    { file: "b.py", content: "from a import f\nf(1)\n", addedLines: [] }
  ]);
  assert.deepEqual(out, [], "a pre-existing call is the reader's business, not this run's defect");
});

test("signatureViolations: two changed files declaring the same name is ambiguous → silence", () => {
  const out = signatureViolations([
    { file: "a.py", content: "def build(a, b):\n    pass\n", addedLines: ["def build(a, b):"] },
    { file: "c.py", content: "def build(a):\n    pass\n", addedLines: ["def build(a):"] },
    { file: "b.py", content: "build(1)\n", addedLines: ["build(1)"] }
  ]);
  assert.deepEqual(out, []);
});

test("signatureViolations: a pre-existing declaration (an imported module) is checked, and says so", () => {
  const out = signatureViolations([
    { file: "ui.py", content: "from kb import Index\nIndex(1)\n", addedLines: ["Index(1)"] },
    { file: "kb.py", content: "class Index:\n    def __init__(self, a, b):\n        pass\n", addedLines: [], existing: true }
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].existing, true);
  assert.match(describeSignatureViolation(out[0]), /class declared in kb\.py/);
  assert.doesNotMatch(describeSignatureViolation(out[0]), /this run declared/);
});

test("maskPython / insideTryBlock: comments and strings are length-preserved; try-nesting is walked outward", () => {
  const src = 'x = "abc"  # def f(\ny = 1\n';
  assert.equal(maskPython(src).length, src.length, "offsets must stay valid");
  assert.match(maskPython(src), /^x = +\n/, "the string and the comment are blanked, the line break is intact");
  assert.doesNotMatch(maskPython(src), /abc|def|#|"/, "nothing quotable survives to fool a call regex");
  assert.equal(insideTryBlock(["def f():", "    try:", "        if x:", "            g(1)", "    except Exception:", "        pass"], 3), true);
  assert.equal(insideTryBlock(["def f():", "    if x:", "        g(1)"], 2), false);
});

test("resolvePyImportTargets: project modules resolve, third-party names do not", () => {
  const onDisk = new Set(["vm_capture/kb_graph.py", "vm_capture/pkg/__init__.py"]);
  const src = ["import os", "import pytest", "from kb_graph import GraphSearchIndex", "import pkg", "# from nope import Nope"].join("\n");
  assert.deepEqual(
    resolvePyImportTargets(src, "vm_capture/kb_search_ui.py", (p) => onDisk.has(p)),
    ["vm_capture/kb_graph.py", "vm_capture/pkg/__init__.py"]
  );
});
