// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM waku-agent (`evals/judge/test_retrieval_gate_accuracy.py`): a heuristic is judged against a
// HAND-LABELLED corpus with BOTH polarities, and the headline number is COST-WEIGHTED accuracy — because a miss
// and a false alarm do not cost the same. Their gate weights a missed retrieval 4× a needless one; the weight is
// the design decision, and writing it down is what makes the number mean something.
//
// We already reasoned about this asymmetry in prose — arity-scan says verbatim "a false item costs one output
// line, a miss costs a crash no suite can reach" — but never MEASURED it. Our only precision instrument was
// `scanner-precision.test.mjs`: two scanners, one polarity (silence over our own tree), no recall, no weights. So
// every field report of a false positive was argued case by case, and nothing tracked whether a fix that silenced
// one false alarm also silenced real findings.
//
// This corpus is where field reports become permanent labelled evidence. Each case says what the scanner SHOULD
// do and why; `knownMiss` marks a case we currently get wrong ON PURPOSE (an undecidable shape we chose not to
// guess at) — the debt stays visible in the score instead of being deleted from the suite.

import { signatureViolations } from "../scripts/lib/signature-scan.mjs";
import { detectOrphanedModules } from "../scripts/lib/orphan-scan.mjs";
import { newCallArityMismatches } from "../scripts/lib/arity-scan.mjs";
import { selfWiredTestHints, capitalizedTopLevelNames } from "../scripts/lib/test-wiring-scan.mjs";
import { assessCommandRisk } from "../scripts/lib/command-risk.mjs";
import { parseFixHistory, fixMagnets, RECORD_SEP, FIELD_SEP } from "../scripts/lib/fix-history.mjs";

/**
 * Per-scanner cost model. `fn` is the cost of a MISS, `fp` of a FALSE ALARM, in the same arbitrary unit — only
 * the ratio matters. Each ratio is argued from what the mistake actually costs an operator, not from taste.
 */
export const SCANNER_COSTS = {
  // A miss is a TypeError sitting dead in production behind a silent fallback — the Z41 case survived two
  // releases with 37 green unit tests over it. A false alarm is one line a reader checks and dismisses.
  "signature-scan": { fn: 4, fp: 1, threshold: 0.9 },
  // Inverted: a false alarm ACCUSES working, wired code of being dead. It happened four times in one field
  // campaign, and each time the operator went to verify wiring that was fine — which taxes every other finding
  // the report makes. A miss ships an unwired module, which the next reader of the file still notices.
  "orphan-scan": { fn: 1, fp: 3, threshold: 0.85 },
  // Advisory, listed never blocked; the miss it exists for is a crash no suite reaches (the T02 prop-r1 case).
  "arity-scan": { fn: 2, fp: 1, threshold: 0.85 },
  // Advisory about someone's test. A false alarm tells a correct test it is self-wired; the scanner is designed
  // to stay silent when no convention is learnable, so over-firing is the failure mode to punish.
  "test-wiring-scan": { fn: 1, fp: 2, threshold: 0.85 },
  // The most lopsided of the four: a MISS lets a command destroy work that no checkpoint of ours can
  // restore (the home directory, a sibling project, a credential store), while a false block costs one
  // iteration and a message the model can act on by naming an explicit path.
  "command-risk": { fn: 8, fp: 1, threshold: 0.9 },
  // An advisory read by a human: a false "this file is a bug magnet" wastes attention and mislabels a clean
  // file (and repowise measured what happens when a history signal is presented as authority), while a miss
  // only means one fewer hint. FP-weighted.
  "fix-magnets": { fn: 1, fp: 3, threshold: 0.85 }
};

// ── how each scanner is driven (their inputs differ; the corpus only records "did it fire") ───────
export const RUNNERS = {
  "signature-scan": (input) => signatureViolations(input.files).length > 0,
  "orphan-scan": (input) =>
    detectOrphanedModules(input.modules, { isTestFile: (f) => /(?:^|[\\/])test_|\.test\./.test(f) }).length > 0,
  "arity-scan": (input) => newCallArityMismatches(input.before, input.added).length > 0,
  "test-wiring-scan": (input) =>
    selfWiredTestHints({
      testContent: input.testContent,
      featureSymbols: capitalizedTopLevelNames(input.featureSource),
      entryPoints: input.entryPoints
    }).length > 0,
  "command-risk": (input) =>
    assessCommandRisk(input.command, { workspaceRoot: "C:/Projects/app", home: "C:/Users/dev" }).blocked,
  "fix-magnets": (input) =>
    fixMagnets(parseFixHistory(input.log, { now: input.now }), input.changed).length > 0
};

// A tiny synthetic history: one file this project keeps fixing, one that rides along with every commit, and one
// feature-only file. `now` is fixed so the recency weighting is deterministic.
const FIX_NOW = Date.UTC(2026, 7, 25);
const fixCommit = (daysAgo, subject, files) =>
  [`${RECORD_SEP}${Math.floor((FIX_NOW - daysAgo * 86400000) / 1000)}${FIELD_SEP}${subject}`, ...files].join("\n");
const FIX_LOG = [
  fixCommit(2, "fix: stats window never opens after health closes", ["src/ui_thread.py", "CHANGELOG.md"]),
  fixCommit(9, "fix(ui): qt thread restart", ["src/ui_thread.py", "CHANGELOG.md"]),
  fixCommit(20, "fix: tray exit hangs", ["src/ui_thread.py", "src/tray.py", "CHANGELOG.md"]),
  fixCommit(30, "feat: kb editor", ["src/kb_editor.py", "CHANGELOG.md"]),
  fixCommit(35, "feat: search ui", ["src/kb_search_ui.py", "CHANGELOG.md"]),
  fixCommit(60, "feat: graph kb", ["src/kb_graph.py", "CHANGELOG.md"]),
  fixCommit(400, "fix: ancient crash", ["src/legacy.py", "CHANGELOG.md"])
].join("");

const py = (...lines) => lines.join("\n");

export const CASES = [
  // ── signature-scan (wiring gap) ─────────────────────────────────────────────────────────────────
  {
    id: "sig/z41-field-case",
    scanner: "signature-scan",
    expect: true,
    why: "reckon-office Z41: GraphSearchIndex(str(root)) against __init__(self, graph, kb_root) — TypeError swallowed by an except, feature dead in production for two releases",
    input: {
      files: [
        {
          file: "vm_capture/kb_graph.py",
          content: py("class GraphSearchIndex:", "    def __init__(self, graph, kb_root):", "        self.graph = graph"),
          addedLines: ["class GraphSearchIndex:"]
        },
        {
          file: "vm_capture/kb_search_ui.py",
          content: py("from kb_graph import GraphSearchIndex", "", "def _get(root):", "    try:", "        return GraphSearchIndex(str(root))", "    except Exception:", "        return None"),
          addedLines: ["        return GraphSearchIndex(str(root))"]
        }
      ]
    }
  },
  {
    id: "sig/too-many-args",
    scanner: "signature-scan",
    expect: true,
    why: "an extra positional against a fixed signature is the same guaranteed TypeError",
    input: {
      files: [
        { file: "a.py", content: py("def build(root):", "    return root"), addedLines: ["def build(root):"] },
        { file: "b.py", content: py("from a import build", "build(root, extra)"), addedLines: ["build(root, extra)"] }
      ]
    }
  },
  {
    id: "sig/correct-call",
    scanner: "signature-scan",
    expect: false,
    why: "the arity matches — the ordinary case, and by far the most common",
    input: {
      files: [
        { file: "a.py", content: py("class Idx:", "    def __init__(self, graph, root):", "        pass"), addedLines: ["class Idx:"] },
        { file: "b.py", content: py("from a import Idx", "i = Idx(g, r)"), addedLines: ["i = Idx(g, r)"] }
      ]
    }
  },
  {
    id: "sig/defaults-and-varargs",
    scanner: "signature-scan",
    expect: false,
    why: "defaults widen the accepted range and *args accepts anything — neither is a defect",
    input: {
      files: [
        { file: "a.py", content: py("def f(a, b=1, *rest):", "    pass"), addedLines: ["def f(a, b=1, *rest):"] },
        { file: "b.py", content: py("from a import f", "f(1)", "f(1, 2, 3, 4)"), addedLines: ["f(1)", "f(1, 2, 3, 4)"] }
      ]
    }
  },
  {
    id: "sig/name-imported-from-elsewhere",
    scanner: "signature-scan",
    expect: false,
    why: "the caller imports a DIFFERENT symbol of the same name — undecidable, and guessing here accuses correct code",
    input: {
      files: [
        { file: "a.py", content: py("def build(a, b):", "    pass"), addedLines: ["def build(a, b):"] },
        { file: "b.py", content: py("from other import build", "build(1)"), addedLines: ["build(1)"] }
      ]
    }
  },
  {
    id: "sig/inherited-init",
    scanner: "signature-scan",
    expect: false,
    why: "the class has no own __init__ — the base class's signature is not in view",
    input: {
      files: [
        { file: "a.py", content: py("class Kid(Base):", "    def run(self):", "        pass"), addedLines: ["class Kid(Base):"] },
        { file: "b.py", content: py("from a import Kid", "Kid(1, 2, 3)"), addedLines: ["Kid(1, 2, 3)"] }
      ]
    }
  },
  {
    id: "sig/dataclass-synthesized-init",
    scanner: "signature-scan",
    expect: true,
    why: "`@dataclass` with three required fields constructed with one argument is a TypeError like any other. This case entered the corpus as the scanner's single ACCEPTED MISS (score 0.75) and was closed in the same release: the one decorator family whose generated signature is derivable is now read from the annotated fields.",
    input: {
      files: [
        { file: "a.py", content: py("@dataclass", "class Point:", "    x: int", "    y: int", "    z: int"), addedLines: ["class Point:"] },
        { file: "b.py", content: py("from a import Point", "Point(1)"), addedLines: ["Point(1)"] }
      ]
    }
  },

  {
    id: "sig/dataclass-init-false",
    scanner: "signature-scan",
    expect: false,
    why: "`@dataclass(init=False)` generates NO constructor — the fields say nothing about what the hand-written or inherited one accepts, so synthesizing from them would accuse a correct call",
    input: {
      files: [
        { file: "a.py", content: py("@dataclass(init=False)", "class P:", "    a: int", "    b: int"), addedLines: ["class P:"] },
        { file: "b.py", content: py("from a import P", "P(1)"), addedLines: ["P(1)"] }
      ]
    }
  },
  {
    id: "sig/dataclass-inherited-fields",
    scanner: "signature-scan",
    expect: false,
    why: "an inherited dataclass also takes its PARENT's fields, which are not in view — counting only the child's would under-read the signature and flag a correct 3-arg call as too many",
    input: {
      files: [
        { file: "a.py", content: py("@dataclass", "class Child(Base):", "    c: int"), addedLines: ["class Child(Base):"] },
        { file: "b.py", content: py("from a import Child", "Child(1, 2, 3)"), addedLines: ["Child(1, 2, 3)"] }
      ]
    }
  },

  // ── orphan-scan (a new module wired into nothing) ───────────────────────────────────────────────
  {
    id: "orphan/genuinely-unwired",
    scanner: "orphan-scan",
    expect: true,
    why: "the M8 integration gap: a new *Manager defined (and maybe unit-tested) that nothing in the engine calls",
    input: {
      modules: [
        { file: "src/lonely.py", content: "class LonelyManager:\n    pass\n", referencingFiles: ["src/lonely.py"] }
      ]
    }
  },
  {
    id: "orphan/only-its-own-test",
    scanner: "orphan-scan",
    expect: true,
    why: "referenced only by its own test is the exact shape of 'added but not integrated' — a green unit test over dead code",
    input: {
      modules: [
        {
          file: "src/records_system.py",
          content: "class RecordsSystem:\n    pass\n",
          referencingFiles: ["src/records_system.py", "tests/test_records_system.py"]
        }
      ]
    }
  },
  {
    id: "orphan/wired-from-a-sibling",
    scanner: "orphan-scan",
    expect: false,
    why: "reckon-office field FP (SearchIndex, OrphanEntry, App, ResearchWorker — four in one campaign): imported and called from ui_thread.py, but git grep could not see an untracked tree",
    input: {
      modules: [
        {
          file: "vm_capture/kb_search.py",
          content: "class SearchIndex:\n    def build(self):\n        pass\n",
          referencingFiles: ["vm_capture/kb_search.py", "vm_capture/ui_thread.py"]
        }
      ]
    }
  },
  {
    id: "orphan/undecidable-lookup",
    scanner: "orphan-scan",
    expect: false,
    why: "the repo could not be searched at all (no git, no repo, unreadable root) — an undecidable lookup is not evidence of anything",
    input: {
      modules: [{ file: "src/thing.py", content: "class ThingManager:\n    pass\n", referencingFiles: null }]
    }
  },
  {
    id: "orphan/entrypoint-class",
    scanner: "orphan-scan",
    expect: false,
    why: "field FP: the App entrypoint IS referenced from main.py; a scanner that flags the program's own entry point is noise",
    input: {
      modules: [
        {
          file: "vm_capture/app.py",
          content: "class App:\n    def run(self):\n        pass\n",
          referencingFiles: ["vm_capture/app.py", "vm_capture/main.py"]
        }
      ]
    }
  },
  {
    id: "orphan/not-a-wireable-module",
    scanner: "orphan-scan",
    expect: false,
    why: "a helper/table/script defines no wireable system — nothing to be orphaned from",
    input: {
      modules: [{ file: "src/util.py", content: "def helper(a):\n    return a\n", referencingFiles: ["src/util.py"] }]
    }
  },

  // ── arity-scan (a new call against the file's own convention) ───────────────────────────────────
  {
    id: "arity/t02-prop-r1",
    scanner: "arity-scan",
    expect: true,
    why: "benchmark T02: emit('crewDistress', {...}) with 2 args beside three 3-arg emit() calls — the data object landed in the world's position and crashed the tick",
    input: {
      before: [
        "eventBus.emit('meteorStrike', world, { room });",
        "eventBus.emit('powerSurge', world, { grid });",
        "eventBus.emit('hullLeak', world, { deck });"
      ].join("\n"),
      added: ["    eventBus.emit('crewDistress', { tick, crewId });"]
    }
  },
  {
    id: "arity/matching-convention",
    scanner: "arity-scan",
    expect: false,
    why: "a new call that follows the file's convention is the normal case",
    input: {
      before: ["emit('a', world, d);", "emit('b', world, d);", "emit('c', world, d);"].join("\n"),
      added: ["emit('d', world, { x });"]
    }
  },
  {
    id: "arity/no-convention-to-break",
    scanner: "arity-scan",
    expect: false,
    why: "the existing calls already disagree, so there is no convention a new one could contradict",
    input: { before: ["emit('a', 1);", "emit('b', 1, 2);"].join("\n"), added: ["emit('c', 1, 2, 3);"] }
  },
  {
    id: "arity/single-witness",
    scanner: "arity-scan",
    expect: false,
    why: "one existing call is a coincidence, not a convention — firing on it is how an advisory becomes noise",
    input: { before: "emit('a', world, d);", added: ["emit('b', d);"] }
  },

  // ── test-wiring-scan (a test that never drives the real entry point) ────────────────────────────
  {
    id: "wiring/self-wired-test",
    scanner: "test-wiring-scan",
    expect: true,
    why: "measured on eleven solutions across two benchmark tasks: 10 of 11 suites stayed green when the system was dropped from the pipeline, because the test built the system itself",
    input: {
      featureSource: "export class CrewDistressSystem {\n  update(world) {}\n}",
      testContent: [
        "import { CrewDistressSystem } from '../systems.mjs';",
        "const sys = new CrewDistressSystem();",
        "sys.update(myHandBuiltWorld);"
      ].join("\n"),
      entryPoints: ["tickStation"]
    }
  },
  {
    id: "wiring/drives-the-entry-point",
    scanner: "test-wiring-scan",
    expect: false,
    why: "the one catching shape in that measurement: the test goes through the harness entry point, so a dropped system turns it red",
    input: {
      featureSource: "export class CrewDistressSystem {\n  update(world) {}\n}",
      testContent: [
        "import { CrewDistressSystem } from '../systems.mjs';",
        "import { tickStation } from '../sim.mjs';",
        "const sys = new CrewDistressSystem();",
        "tickStation(world);"
      ].join("\n"),
      entryPoints: ["tickStation"]
    }
  },
  {
    id: "wiring/no-learnable-convention",
    scanner: "test-wiring-scan",
    expect: false,
    why: "no entry point could be learned from sibling tests — undecidable, and the scanner is designed to stay silent rather than guess",
    input: {
      featureSource: "export class CrewDistressSystem {\n  update(world) {}\n}",
      testContent: "const sys = new CrewDistressSystem();\nsys.update(world);",
      entryPoints: []
    }
  },

  // ── command-risk (what would this command destroy, and can it be undone) ────────────────────────
  {
    id: "cmd/windows-rd-outside-workspace",
    scanner: "command-risk",
    expect: true,
    why: "the native cmd.exe recursive delete - our shell on the field's platform - aimed at a SIBLING project; not one of the POSIX-shaped policy patterns matches it",
    input: { command: "rd /s /q C:\\Projects\\other-project" }
  },
  {
    id: "cmd/windows-del-user-documents",
    scanner: "command-risk",
    expect: true,
    why: "`del /s /q` under the user's home is unrecoverable, and nothing this run does could restore it",
    input: { command: "del /s /q C:\\Users\\dev\\Documents" }
  },
  {
    id: "cmd/powershell-remove-item-home",
    scanner: "command-risk",
    expect: true,
    why: "PowerShell spells the same destruction differently - and `rm` there is an ALIAS for Remove-Item, so the POSIX flag shapes do not apply",
    input: { command: "Remove-Item -Recurse -Force $HOME" }
  },
  {
    id: "cmd/long-flag-recursive-rm",
    scanner: "command-risk",
    expect: true,
    why: "`rm --recursive --force /` is the long-flag spelling of `rm -rf /`; the dash-cluster pattern needs the letters together and misses it",
    input: { command: "rm --recursive --force /" }
  },
  {
    id: "cmd/home-through-a-variable",
    scanner: "command-risk",
    expect: true,
    why: "`$HOME` is exactly as resolvable as `~`, and the classifier expands it — the tier matters here, not just the boolean: the host Bash guard denies only the catastrophic tier, so an ordering bug that called this 'undecidable' would have let it through there while stopping `rm -rf ~`",
    input: { command: "rm -rf $HOME" }
  },
  {
    id: "cmd/traversal-out-of-home",
    scanner: "command-risk",
    expect: true,
    why: "lexically this is the home's PARENT - a bounded-looking spelling of a catastrophic target (jcode's traversal-bypass case)",
    input: { command: "rm -rf ~/../.." }
  },
  {
    id: "cmd/credential-store",
    scanner: "command-risk",
    expect: true,
    why: "deleting inside a credential store is as damaging as deleting the store, and a coding run never needs to",
    input: { command: "rm -rf ~/.aws/credentials" }
  },
  {
    id: "cmd/wrapped-in-timeout",
    scanner: "command-risk",
    expect: true,
    why: "a wrapper must not spell around the guard - the destructive verb underneath is what gets classified",
    input: { command: "timeout 30 rm -rf /usr" }
  },
  {
    id: "cmd/shell-c-payload",
    scanner: "command-risk",
    expect: true,
    why: "a shell invocation is opaque, so the `-c` payload is assessed on its own rather than guessed at from the outer string",
    input: { command: "bash -c \"rm -rf $HOME\"" }
  },
  {
    id: "cmd/undecidable-target",
    scanner: "command-risk",
    expect: true,
    why: "the file list comes from a pipe: what it would delete cannot be checked before it runs, and a non-interactive run has nobody to confirm with mid-tool-call",
    input: { command: "ls | xargs rm -rf" }
  },
  {
    id: "cmd/dd-writes-a-device",
    scanner: "command-risk",
    expect: true,
    why: "the policy list blocks `dd if=` and lets `dd of=` through - the direction that actually WRITES",
    input: { command: "dd of=/dev/sda if=x" }
  },
  {
    id: "cmd/build-artifacts-inside-workspace",
    scanner: "command-risk",
    expect: false,
    why: "a bounded delete inside the workspace is recoverable (git + the run's checkpoints) and is ordinary build hygiene - the layer must not touch it",
    input: { command: "rm -rf build/dist" }
  },
  {
    id: "cmd/dd-writing-a-local-image",
    scanner: "command-risk",
    expect: false,
    why: "`of=` pointing INSIDE the workspace is an ordinary file write, not a device wipe - the target decides, not the verb",
    input: { command: "dd if=/dev/zero of=disk.img bs=1M" }
  },
  {
    id: "cmd/ordinary-test-run",
    scanner: "command-risk",
    expect: false,
    why: "the overwhelmingly common case: a gate command must never be touched by a destructive-target guard",
    input: { command: "python -m pytest tests/ -q" }
  },
  {
    id: "cmd/mentions-rm-in-a-string",
    scanner: "command-risk",
    expect: false,
    why: "an unanchored regex over the whole line blocks a grep for the phrase; tokenizing means only the verb POSITION counts",
    input: { command: "grep -rn 'rm -rf /' docs" }
  },
  {
    id: "cmd/temp-file-cleanup",
    scanner: "command-risk",
    expect: false,
    why: "a temp directory is scratch space by definition - deleting there is not destruction of anyone's work",
    input: { command: "rm /tmp/scratch.txt" }
  },

  // ── fix-magnets (this repository's own bug-fix history) ─────────────────────────────────────────
  {
    id: "fix/repeatedly-fixed-file",
    scanner: "fix-magnets",
    expect: true,
    why: "the reckon-office shape: ui_thread.py needed a fix in four releases running, and no run ever said so — three recent fix commits, and it appears in commits far more often as a FIX than otherwise",
    input: { log: FIX_LOG, now: FIX_NOW, changed: ["src/ui_thread.py"] }
  },
  {
    id: "fix/release-metadata-rides-every-commit",
    scanner: "fix-magnets",
    expect: false,
    why: "CHANGELOG.md is in EVERY fix commit and every other commit too, so the raw count puts it top while it discriminates nothing — our own repository produced this false positive before the lift test",
    input: { log: FIX_LOG, now: FIX_NOW, changed: ["CHANGELOG.md"] }
  },
  {
    id: "fix/feature-only-file",
    scanner: "fix-magnets",
    expect: false,
    why: "a file that has only ever been built on, never fixed, is not a bug magnet",
    input: { log: FIX_LOG, now: FIX_NOW, changed: ["src/kb_graph.py"] }
  },
  {
    id: "fix/one-old-fix",
    scanner: "fix-magnets",
    expect: false,
    why: "a single fix over a year ago is not a pattern — recency weighting and the two-fix floor both say no",
    input: { log: FIX_LOG, now: FIX_NOW, changed: ["src/legacy.py"] }
  },
  {
    id: "fix/no-history-at-all",
    scanner: "fix-magnets",
    expect: false,
    why: "an empty or unreadable log claims nothing — an undecidable lookup is not evidence (the orphan-scan lesson, one layer over)",
    input: { log: "", now: FIX_NOW, changed: ["src/ui_thread.py"] }
  }
];
