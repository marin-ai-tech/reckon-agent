// SPDX-License-Identifier: AGPL-3.0-or-later
// FEATURE (QA campaign B9→B13 — the cross-backend PARITY ORACLE). "green ≠ parity": on a dual-backend
// project two independently-green suites can silently DISAGREE on a language primitive — Python banker's
// `round(66.5)=66` vs JS half-up `Math.round(66.5)=67` (B9), `%` sign on negatives (B10), `int()` vs
// `math.floor` (B11), `//` vs `Math.floor` (B12, un-mutatable — `blankNonCode` reads `//` as a comment),
// `str(float)` formatting (B13, outside both the steering and every mutant). Regex mutants are FORM-BOUND
// (B10's six-spelling probe); only DIFFERENTIAL EXECUTION is form-agnostic: import the REAL mirrored
// modules, run the shared functions in BOTH runtimes on ONE fuzz corpus, and flag any disagreement.
// Opt-in via RECKON_PARITY_CHECK (it executes project code); advisory — never a hard failure.
import path from "node:path";
import { pathToFileURL } from "node:url";

import { resolveBoolFlag } from "./env.mjs";
import { looksLikeTestFile } from "./test-hint.mjs";
import { findFunctionSignature } from "./metamorphic.mjs";

export function resolveParityCheck(env = process.env) {
  return resolveBoolFlag(env, "RECKON_PARITY_CHECK");
}

// ---- mirror detection --------------------------------------------------------------------------

const NODE_RUNNABLE_RE = /\.[cm]?js$/i; // node can import these; .ts/.tsx need a build → out of scope
const PY_RE = /\.py$/i;

function fileStem(p) {
  return path
    .basename(String(p))
    .replace(/\.[^.]+$/, "")
    .toLowerCase()
    .replace(/[-_]/g, ""); // powerBudget.mjs ↔ power_budget.py pair up
}

// Pair the run's changed files into JS↔Python mirrors by normalized basename stem. BOTH sides must be in
// the changed set — a one-sided change legitimately diverges mid-task, so comparing against an untouched
// mirror would be noise. Test files never pair (they assert, not implement).
export function mirrorPairs(changedFiles) {
  const files = (changedFiles ?? []).filter((f) => typeof f === "string" && f && !looksLikeTestFile(f));
  const pyByStem = new Map();
  for (const f of files) {
    if (PY_RE.test(f) && !pyByStem.has(fileStem(f))) pyByStem.set(fileStem(f), f);
  }
  const pairs = [];
  const used = new Set();
  for (const f of files) {
    if (!NODE_RUNNABLE_RE.test(f)) continue;
    const stem = fileStem(f);
    const py = pyByStem.get(stem);
    if (py && !used.has(stem)) {
      used.add(stem);
      pairs.push({ js: f, py, stem });
    }
  }
  return pairs;
}

// ---- shared-function discovery -----------------------------------------------------------------

// Top-level function names, declaration order. Python: module-level `def` only (methods need an
// instance). JS: `function name` and `const name = (…)` forms; generators are skipped (an iterator
// return value never compares meaningfully against a Python generator's repr). `_`-private skipped.
export function listFunctionNames(content, lang) {
  const src = String(content ?? "");
  const names = [];
  const seen = new Set();
  const push = (n) => {
    if (n && !n.startsWith("_") && !seen.has(n)) {
      seen.add(n);
      names.push(n);
    }
  };
  if (lang === "py") {
    for (const m of src.matchAll(/(?:^|\n)def\s+([A-Za-z_]\w*)\s*\(/g)) push(m[1]);
    return names;
  }
  // Source order (not per-form order) so the maxFns cap keeps the file's leading functions.
  const hits = [];
  for (const m of src.matchAll(/(?:^|\n)\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g)) hits.push({ i: m.index, name: m[1] });
  for (const m of src.matchAll(/(?:^|\n)\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(/g)) hits.push({ i: m.index, name: m[1] });
  for (const h of hits.sort((a, b) => a.i - b.i)) push(h.name);
  return names;
}

const normName = (n) => String(n).toLowerCase().replace(/_/g, ""); // wrapHeading ↔ wrap_heading

// Functions defined in BOTH mirror files (exact or snake↔camel name match) with EQUAL arity. Zero-arg
// functions are skipped (usually IO/stateful — nothing to fuzz); an arity mismatch means the two sides
// aren't the same function. Params prefer the Python side when it carries type annotations.
export function commonFunctions(jsContent, pyContent) {
  const pyByNorm = new Map();
  for (const p of listFunctionNames(pyContent, "py")) {
    if (!pyByNorm.has(normName(p))) pyByNorm.set(normName(p), p);
  }
  const out = [];
  for (const jsName of listFunctionNames(jsContent, "js")) {
    const pyName = pyByNorm.get(normName(jsName));
    if (!pyName) continue;
    const jsSig = findFunctionSignature(jsContent, jsName);
    const pySig = findFunctionSignature(pyContent, pyName);
    if (!jsSig || !pySig) continue;
    if (jsSig.params.length === 0 || jsSig.params.length !== pySig.params.length) continue;
    const params = pySig.params.some((x) => x.type) ? pySig.params : jsSig.params;
    out.push({ jsName, pyName, params });
  }
  return out;
}

// ---- fuzz corpus -------------------------------------------------------------------------------

// The campaign's divergence family lives at .5 halves (banker's vs half-up needs BOTH even- and
// odd-floor halves: 2.5→2 vs 3, 66.5 was B9's exact miss), negatives (`%`/`//`/`int()` sign), and
// zero. Every numeric-looking param gets the FULL merged int+float corpus — a param named `value`
// must still see 66.5, so there is no int-only bucket here (that near-miss is how B9 slipped a suite).
//
// QA §K (parity validation) found two corpus holes that made B12/B13 false-NEGATIVE:
//  • JSON cannot carry `3.0` distinctly from `3`, so Python always decoded an int and `str(3.0)="3.0"`
//    vs JS `"3"` never fired. Integer-valued FLOAT seeds ride as a `{__float__: n}` tag that survives
//    the JSON boundary — the Python runner reconstructs `float(n)`, the JS runner a plain number.
//  • The tuple generator (diagonal + one-arg-from-baseline) could never reach a two-arg COMBINATION
//    like `(-7, 2)` — every `t // t` is 1 and every `(t, 0)` divides by zero, so `//`-vs-trunc agreed.
//    Curated mixed-sign/magnitude PAIR_SEEDS close that class.
export const floatSeed = (n) => ({ __float__: n });
export function isFloatSeed(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 1 && "__float__" in v;
}
const NUM_SEEDS = [0, 1, -1, 2, 3, -3, 7, -7, 10, 0.5, 1.5, 2.5, -0.5, -1.5, -2.5, 66.5, 67.5, floatSeed(3), floatSeed(-7)];
const PAIR_SEEDS = [[-7, 2], [7, -2], [-7, -2], [-1, 3], [-7.5, 2], [floatSeed(7), 2]];
const STR_SEEDS = ["", "a", "Hello", "5.0"];
const LIST_SEEDS = [[], [1], [1, 2, 3], [-1, 0, 1], [2, 7, -3]];
const BOOL_SEEDS = [true, false];

function parityType(param) {
  const t = String(param?.type ?? "").toLowerCase();
  const n = String(param?.name ?? "");
  if (/bool|flag/.test(t) || /^(is_|has_|flag)/.test(n)) return "bool";
  if (/str|string|text|name|word|char/.test(t) || /(str|text|name|word)$/i.test(n)) return "str";
  if (/list|array|arr|seq|nums|items|elements/.test(t) || /(list|arr|nums|items)$/i.test(n)) return "list";
  return "num"; // ints AND halves — the whole point of the corpus
}

function seedsForParity(type) {
  switch (type) {
    case "str":
      return STR_SEEDS;
    case "bool":
      return BOOL_SEEDS;
    case "list":
      return LIST_SEEDS;
    default:
      return NUM_SEEDS;
  }
}

// Deterministic argument tuples: a diagonal sweep (edge cases line up), then curated mixed-sign
// COMBINATION pairs over adjacent numeric params (a `//`/`%` divergence needs BOTH args off-baseline —
// QA §K), then vary one param around the baseline (isolates a per-arg divergence).
export function generateParityInputs(params, { max = 32 } = {}) {
  const ps = Array.isArray(params) ? params : [];
  if (ps.length === 0) return [];
  const types = ps.map(parityType);
  const per = types.map(seedsForParity);
  const tuples = [];
  const rounds = Math.max(...per.map((s) => s.length));
  for (let i = 0; i < rounds && tuples.length < max; i += 1) {
    tuples.push(per.map((seeds) => seeds[i % seeds.length]));
  }
  // Combination pairs land BEFORE vary-one so the cap can't starve them (they carry B12's whole class).
  // Non-combo params sit at seeds[1] (1 for numerics), not 0 — a zero elsewhere trivially masks the op.
  const comboBase = per.map((seeds) => seeds[1] ?? seeds[0]);
  for (let p = 0; p + 1 < ps.length && tuples.length < max; p += 1) {
    if (types[p] !== "num" || types[p + 1] !== "num") continue;
    for (const [a, b] of PAIR_SEEDS) {
      if (tuples.length >= max) break;
      const t = comboBase.slice();
      t[p] = a;
      t[p + 1] = b;
      tuples.push(t);
    }
  }
  const baseline = per.map((seeds) => seeds[0]);
  for (let p = 0; p < ps.length && tuples.length < max; p += 1) {
    for (let i = 1; i < per[p].length && tuples.length < max; i += 1) {
      const t = baseline.slice();
      t[p] = per[p][i];
      tuples.push(t);
    }
  }
  const seen = new Set();
  const out = [];
  for (const t of tuples) {
    const k = JSON.stringify(t);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(t);
    }
    if (out.length >= max) break;
  }
  return out;
}

// ---- runner scripts ----------------------------------------------------------------------------
// Each runner imports the REAL module (so in-module helpers/constants/imports keep working), calls the
// target functions on the shared inputs, and prints ONE JSON object { fnName: [outcome…] } where an
// outcome is { value } | { error } — plus { missing: true } when the name isn't reachable. Values are
// NORMALIZED so equal answers serialize equally across languages: int-valued floats → int (Python 2.0
// IS JS 2), non-finite → "__NaN__"/"__Infinity__"/"__-Infinity__" tokens, tuples → lists, undefined →
// null (a JS procedure and a Python None-return agree), sets → sorted lists. Strings stay strings —
// "5.0" vs "5" is exactly the B13 formatting divergence the oracle exists to catch (reachable because
// `{__float__: n}` seeds reach Python as REAL floats — plain JSON ints never could, QA §K).

export function buildNodeParityRunner(absJsPath, fns) {
  const targets = (fns ?? []).map((f) => ({ name: f.name, inputs: f.inputs }));
  return [
    `const TARGET = ${JSON.stringify(pathToFileURL(absJsPath).href)};`,
    `const FNS = ${JSON.stringify(targets)};`,
    "const dec = (a) => {",
    "  if (Array.isArray(a)) return a.map(dec);",
    "  if (a && typeof a === 'object') {",
    "    if ('__float__' in a && Object.keys(a).length === 1) return Number(a.__float__);",
    "    const o = {};",
    "    for (const k of Object.keys(a)) o[k] = dec(a[k]);",
    "    return o;",
    "  }",
    "  return a;",
    "};",
    "const norm = (v, d = 0, stack = new WeakSet()) => {",
    "  if (v === undefined || v === null) return null;",
    "  if (typeof v === 'number') {",
    "    if (Number.isNaN(v)) return '__NaN__';",
    "    if (!Number.isFinite(v)) return v > 0 ? '__Infinity__' : '__-Infinity__';",
    "    return v;",
    "  }",
    "  if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : String(v);",
    "  if (typeof v !== 'object') return v;",
    "  if (d > 20 || stack.has(v)) return '__circular__';",
    "  stack.add(v);",
    "  let out;",
    "  if (v instanceof Set) out = [...v].map((x) => norm(x, d + 1, stack)).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));",
    "  else if (v instanceof Map) out = norm(Object.fromEntries(v), d + 1, stack);",
    "  else if (Array.isArray(v)) out = v.map((x) => norm(x, d + 1, stack));",
    "  else {",
    "    out = {};",
    "    for (const k of Object.keys(v)) out[k] = norm(v[k], d + 1, stack);",
    "  }",
    "  stack.delete(v);",
    "  return out;",
    "};",
    "let mod;",
    "try {",
    "  mod = await import(TARGET);",
    "} catch (e) {",
    "  console.log(JSON.stringify({ moduleError: String((e && e.message) || e).slice(0, 200) }));",
    "  process.exit(0);",
    "}",
    "const out = {};",
    "for (const f of FNS) {",
    "  let fn = mod && typeof mod[f.name] === 'function' ? mod[f.name] : null;",
    "  if (!fn && mod && mod.default && typeof mod.default[f.name] === 'function') fn = mod.default[f.name];",
    "  if (!fn) { out[f.name] = { missing: true }; continue; }",
    "  const rows = [];",
    "  for (const args of f.inputs) {",
    "    try {",
    "      let v = fn(...args.map(dec));",
    "      if (v && typeof v.then === 'function') v = await v;",
    "      rows.push({ value: norm(v) });",
    "    } catch (e) {",
    "      rows.push({ error: (e && e.name) || 'Error' });",
    "    }",
    "  }",
    "  out[f.name] = rows;",
    "}",
    "console.log(JSON.stringify(out));"
  ].join("\n");
}

export function buildPyParityRunner(absPyPath, fns, workspaceRoot) {
  const targets = (fns ?? []).map((f) => ({ name: f.name, inputs: f.inputs }));
  const targetDir = path.dirname(absPyPath);
  return [
    "import json, math, sys, importlib.util",
    `TARGET = ${JSON.stringify(absPyPath)}`,
    `FNS = json.loads(${JSON.stringify(JSON.stringify(targets))})`,
    `sys.path.insert(0, ${JSON.stringify(targetDir)})`,
    ...(workspaceRoot ? [`sys.path.insert(1, ${JSON.stringify(workspaceRoot)})`] : []),
    "def dec(a):",
    "    if isinstance(a, list):",
    "        return [dec(x) for x in a]",
    "    if isinstance(a, dict):",
    "        if '__float__' in a and len(a) == 1:",
    "            return float(a['__float__'])",
    "        return {k: dec(x) for k, x in a.items()}",
    "    return a",
    "def norm(v, d=0):",
    "    if isinstance(v, bool):",
    "        return v",
    "    if isinstance(v, float):",
    "        if math.isnan(v):",
    "            return '__NaN__'",
    "        if math.isinf(v):",
    "            return '__Infinity__' if v > 0 else '__-Infinity__'",
    "        return int(v) if v.is_integer() else v",
    "    if d > 20:",
    "        return '__circular__'",
    "    if isinstance(v, tuple):",
    "        v = list(v)",
    "    if isinstance(v, (set, frozenset)):",
    "        items = [norm(x, d + 1) for x in v]",
    "        return sorted(items, key=lambda x: json.dumps(x, default=str))",
    "    if isinstance(v, list):",
    "        return [norm(x, d + 1) for x in v]",
    "    if isinstance(v, dict):",
    "        return {str(k): norm(x, d + 1) for k, x in v.items()}",
    "    if v is None or isinstance(v, (int, str)):",
    "        return v",
    "    return repr(v)",
    "spec = importlib.util.spec_from_file_location('_reckon_parity_target', TARGET)",
    "mod = importlib.util.module_from_spec(spec)",
    "try:",
    "    spec.loader.exec_module(mod)",
    "except BaseException as e:",
    "    print(json.dumps({'moduleError': str(e)[:200]}))",
    "    raise SystemExit(0)",
    "out = {}",
    "for f in FNS:",
    "    fn = getattr(mod, f['name'], None)",
    "    if not callable(fn):",
    "        out[f['name']] = {'missing': True}",
    "        continue",
    "    rows = []",
    "    for args in f['inputs']:",
    "        try:",
    "            rows.append({'value': norm(fn(*[dec(x) for x in args]))})",
    "        except BaseException as e:",
    "            rows.append({'error': type(e).__name__})",
    "    out[f['name']] = rows",
    "print(json.dumps(out))"
  ].join("\n");
}

// The imported module may print (log lines, banners) before the runner's JSON — take the LAST line that
// parses as a JSON object.
export function parseParityRunnerOutput(stdout) {
  const lines = String(stdout ?? "").split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (!line.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      /* keep scanning */
    }
  }
  return null;
}

// ---- comparison --------------------------------------------------------------------------------

const NONFINITE = new Set(["__NaN__", "__Infinity__", "__-Infinity__"]);

function deepEq(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => deepEq(x, b[i]));
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a).sort();
    const kb = Object.keys(b).sort();
    return ka.length === kb.length && ka.every((k, i) => k === kb[i] && deepEq(a[k], b[k]));
  }
  return false;
}

function fmtOutcome(o) {
  if (o && Object.prototype.hasOwnProperty.call(o, "error")) return `raises ${o.error}`;
  try {
    return JSON.stringify(o?.value);
  } catch {
    return String(o?.value);
  }
}

// Per-input verdicts for one function. Agreement rules beyond deep equality:
//  • both sides RAISE → agree (both reject the input; cross-language error names never match)
//  • one side raises while the other returns a NON-FINITE (NaN/±Inf) → agree — JS answers `x % 0`
//    with NaN where Python raises ZeroDivisionError; both are "no finite answer", and counting that
//    as divergence would drown every mirrored div/mod function in noise.
export function compareParityOutputs(jsRows, pyRows, inputs) {
  const total = Math.min(Array.isArray(jsRows) ? jsRows.length : 0, Array.isArray(pyRows) ? pyRows.length : 0);
  const diverging = [];
  let skippedTypeErrors = 0;
  for (let i = 0; i < total; i += 1) {
    const a = jsRows[i];
    const b = pyRows[i];
    const aErr = Boolean(a && Object.prototype.hasOwnProperty.call(a, "error"));
    const bErr = Boolean(b && Object.prototype.hasOwnProperty.call(b, "error"));
    if (aErr && bErr) continue;
    if (aErr !== bErr) {
      const value = aErr ? b?.value : a?.value;
      if (typeof value === "string" && NONFINITE.has(value)) continue;
      // FEEDBACK (QA v3.22 CP1 — 32/32 false "divergences" on `dispose(state, itemId)`, untouched by
      // the run): a TYPE-class error on ONE side (Python AttributeError/TypeError, JS TypeError)
      // against a normal value on the other means the fuzz corpus does not fit the parameter — a
      // scalar fed where the round-state object belongs. That is a property of the two languages, not
      // of the simulation; reporting it would ADVISE pinning the garbage input as tests in both
      // suites, i.e. legitimizing junk (the exact weakening class this campaign kept catching). Skip
      // the input; divergences found on inputs the function genuinely accepts still report.
      const errText = String((aErr ? a?.error : b?.error) ?? "");
      if (/\b(?:TypeError|AttributeError)\b/.test(errText)) {
        skippedTypeErrors += 1;
        continue;
      }
      diverging.push({ input: (inputs ?? [])[i], js: fmtOutcome(a), py: fmtOutcome(b) });
      continue;
    }
    if (!deepEq(a?.value, b?.value)) diverging.push({ input: (inputs ?? [])[i], js: fmtOutcome(a), py: fmtOutcome(b) });
  }
  return { total: total - skippedTypeErrors, diverging, skippedTypeErrors };
}

// ---- orchestration -----------------------------------------------------------------------------

// Execution is injected (`exec({ cmd, ext, script }) → stdout`) so the pure parts stay testable and the
// companion keeps its temp-dir/timeout/minimal-env posture in one place. Returns per-pair reports.
export async function checkBackendParity({ workspaceRoot, changed, readFile, exec, maxPairs = 3, maxFns = 4, maxInputs = 32 }) {
  const reports = [];
  for (const pair of mirrorPairs(changed).slice(0, maxPairs)) {
    let jsContent;
    let pyContent;
    try {
      jsContent = readFile(pair.js);
      pyContent = readFile(pair.py);
    } catch {
      continue;
    }
    const shared = commonFunctions(jsContent, pyContent);
    const targets = shared.slice(0, maxFns).map((f) => ({ ...f, inputs: generateParityInputs(f.params, { max: maxInputs }) }));
    if (targets.length === 0) continue;
    let jsOut;
    let pyOut;
    try {
      jsOut = parseParityRunnerOutput(
        await exec({ cmd: "node", ext: "mjs", script: buildNodeParityRunner(path.join(workspaceRoot, pair.js), targets.map((t) => ({ name: t.jsName, inputs: t.inputs }))) })
      );
      pyOut = parseParityRunnerOutput(
        await exec({ cmd: "python", ext: "py", script: buildPyParityRunner(path.join(workspaceRoot, pair.py), targets.map((t) => ({ name: t.pyName, inputs: t.inputs })), workspaceRoot) })
      );
    } catch {
      continue;
    }
    if (!jsOut || !pyOut) continue;
    if (jsOut.moduleError || pyOut.moduleError) {
      reports.push({ pair, moduleError: String(jsOut.moduleError ?? pyOut.moduleError), fns: [], droppedFns: 0 });
      continue;
    }
    const fns = [];
    for (const t of targets) {
      const jsRows = jsOut[t.jsName];
      const pyRows = pyOut[t.pyName];
      if (!Array.isArray(jsRows) || !Array.isArray(pyRows)) continue; // unreachable on one side (not exported, etc.)
      fns.push({ name: t.jsName, pyName: t.pyName, ...compareParityOutputs(jsRows, pyRows, t.inputs) });
    }
    if (fns.length > 0) reports.push({ pair, fns, droppedFns: Math.max(0, shared.length - maxFns) });
  }
  return reports;
}

function fmtInput(input) {
  const fmtVal = (v) => {
    if (isFloatSeed(v)) {
      const n = Number(v.__float__);
      return Number.isInteger(n) ? `${n}.0` : String(n); // show what Python actually received
    }
    return JSON.stringify(v);
  };
  try {
    return `(${(Array.isArray(input) ? input : [input]).map(fmtVal).join(", ")})`;
  } catch {
    return String(input);
  }
}

// One advisory for the run. Loud on divergence; on full agreement a short positive signal (this is the
// one check whose PASS actually says "the backends agree", which two green suites never do). Null when
// nothing comparable ran.
export function summarizeParity(reports, { maxShow = 3 } = {}) {
  const rs = (reports ?? []).filter(Boolean);
  const moduleErrors = rs.filter((r) => r.moduleError);
  const checked = rs.flatMap((r) => (r.fns ?? []).map((f) => ({ pair: r.pair, ...f })));
  const dropped = rs.reduce((s, r) => s + (r.droppedFns ?? 0), 0);
  const bad = checked.filter((f) => f.diverging.length > 0);
  if (bad.length > 0) {
    const parts = bad.slice(0, maxShow).map((f) => {
      const ex = f.diverging.slice(0, 2).map((d) => `${fmtInput(d.input)} → JS ${d.js} vs Python ${d.py}`).join("; ");
      return `\`${f.name}\` ↔ \`${f.pyName}\` (${f.pair.js} ↔ ${f.pair.py}) disagrees on ${f.diverging.length}/${f.total} shared input(s): ${ex}${f.diverging.length > 2 ? ", …" : ""}`;
    });
    const more = bad.length - Math.min(bad.length, maxShow);
    return {
      diverged: true,
      message:
        `PARITY DIVERGENCE (cross-backend oracle): ${parts.join(". Also ")}${more > 0 ? `. +${more} more function(s) diverge` : ""}. ` +
        "Both suites can be green while the backends disagree — a per-language suite only checks its own expected values. " +
        "Align the implementations on the divergent input(s) and pin them as tests in BOTH suites."
    };
  }
  if (checked.length === 0) {
    if (moduleErrors.length > 0) {
      return {
        diverged: false,
        message:
          `Cross-backend parity: skipped — a mirrored module failed to load for differential execution ` +
          `(${String(moduleErrors[0].moduleError).slice(0, 120)}).`
      };
    }
    return null;
  }
  const totalInputs = checked.reduce((s, f) => s + f.total, 0);
  return {
    diverged: false,
    message:
      `Cross-backend parity: ${checked.length} mirrored function(s) AGREED on all ${totalInputs} shared input(s) ` +
      `(JS ↔ Python, corpus includes .5 halves and negatives)${dropped > 0 ? ` — ${dropped} additional shared function(s) beyond the cap were not checked` : ""}. ` +
      "This is a real parity signal — two green per-language suites alone never certify it."
  };
}
