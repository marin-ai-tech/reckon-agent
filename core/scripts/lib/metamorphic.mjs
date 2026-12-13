// SPDX-License-Identifier: AGPL-3.0-or-later

import { loadDirective } from "./directive-assets.mjs";
// FEATURE (free-search — metamorphic verification). Two composable modes under one opt-in knob, chosen by
// situation (CmaMetamorphicAgent 2511.18249 + Metamorphic Prompt Testing 2406.06864):
//   • spec  (CMA) — proactive metamorphic REASONING: derive the relations that must hold across related inputs,
//     use them to DISAMBIGUATE the spec and to add oracle-free metamorphic TESTS. Cheap, applies to any write task,
//     no execution. Shipped as a directive.
//   • check (MPT) — reactive differential EXECUTION: paraphrase the prompt into N equivalents, generate N
//     implementations, run them on fuzz inputs, and flag DIVERGENCE (a majority-vote disagreement => a likely bug),
//     with NO ground-truth. Function-level + oracle-free only; heavier. (Pure fuzz/compare core here; the execution
//     effects are injected by the caller.)
// Principle: intrinsic consistency exists among CORRECT code but not among flawed ones — so divergence is a bug
// signal even without an oracle. Advisory (majority vote can be wrong on hard tasks — never a hard failure).

// Resolve the mode(s) from RECKON_METAMORPHIC. off | spec/cma/relations | check/mpt/execute | on/true/1/both.
export function resolveMetamorphic(env = process.env) {
  const raw = String(env?.RECKON_METAMORPHIC ?? "").trim().toLowerCase();
  if (raw === "" || raw === "0" || raw === "off" || raw === "false") return { spec: false, check: false };
  if (raw === "spec" || raw === "cma" || raw === "relations") return { spec: true, check: false };
  if (raw === "check" || raw === "mpt" || raw === "execute" || raw === "exec") return { spec: false, check: true };
  return { spec: true, check: true }; // on / true / 1 / both / anything else truthy
}

// CMA — the proactive metamorphic-reasoning directive (cheap, any write task, no execution).
export const METAMORPHIC_SPEC_DIRECTIVE = loadDirective("metamorphic-spec");

// ---- MPT: locate the target function + build the differential-execution harness (all pure/testable) ----

// The operator names the function to cross-check (MPT needs a concrete, runnable target — no fuzzy guessing).
export function resolveMetamorphicFn(env = process.env) {
  const raw = String(env?.RECKON_METAMORPHIC_FN ?? "").trim();
  return /^[A-Za-z_$][\w$]*$/.test(raw) ? raw : null;
}

// Fallback: a function name the BRIEF explicitly names — a backticked identifier, or "the function <name>". Narrow.
export function briefFunctionName(text) {
  const t = String(text ?? "");
  const m =
    t.match(/\bfunction\s+`?([A-Za-z_$][\w$]*)`?/) ||
    t.match(/`([A-Za-z_$][\w$]*)`\s*(?:function|method|helper)/i) ||
    t.match(/\bimplement\s+`?([A-Za-z_$][\w$]*)`?\b/i) ||
    t.match(/`([A-Za-z_$][\w$]*)\s*\(/); // `foo(` in the brief
  return m ? m[1] : null;
}

// Split a parameter list at top-level commas (respecting () [] {} <>). Pure helper.
function splitTopLevel(text) {
  const out = [];
  let depth = 0;
  let cur = "";
  for (const ch of String(text ?? "")) {
    if ("([{<".includes(ch)) depth += 1;
    else if (")]}>".includes(ch)) depth -= 1;
    if (ch === "," && depth <= 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

// Parse the INSIDE of a signature's parens into [{ name, type }]. Skips *args/**kw/...rest, destructuring, self/cls,
// strips defaults (`=…`) and annotations (`: T`). Pure.
export function parseSignatureParams(paramsText) {
  const out = [];
  for (let raw of splitTopLevel(paramsText)) {
    raw = raw.trim();
    if (!raw || /^[*.]/.test(raw) || /^[[{]/.test(raw)) continue; // *args/**kw/...rest or destructuring
    let annotated = raw.split("=")[0].trim(); // drop default value
    let name = annotated;
    let type = "";
    const colon = annotated.indexOf(":");
    if (colon >= 0) {
      name = annotated.slice(0, colon).trim();
      type = annotated.slice(colon + 1).trim();
    }
    name = name.replace(/^\.\.\./, "").trim();
    if (!name || name === "self" || name === "cls" || !/^[A-Za-z_$][\w$]*$/.test(name)) continue;
    out.push({ name, type });
  }
  return out;
}

// Locate `fnName`'s definition in `content` and return { lang: "py"|"js", paramsText, params }, or null. Handles a
// Python `def`, a JS `function` declaration, and a `const/let/var name = (…) =>` arrow/expression. Captures the
// balanced parameter parens even across lines.
export function findFunctionSignature(content, fnName) {
  const src = String(content ?? "");
  const esc = String(fnName).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let m = new RegExp(`\\bdef\\s+${esc}\\s*\\(`).exec(src);
  let lang = m ? "py" : null;
  if (!m) {
    m =
      new RegExp(`\\bfunction\\s*\\*?\\s*${esc}\\s*\\(`).exec(src) ||
      new RegExp(`\\b(?:const|let|var)\\s+${esc}\\s*=\\s*(?:async\\s*)?\\(`).exec(src);
    if (m) lang = "js";
  }
  if (!m) return null;
  const open = src.indexOf("(", m.index);
  if (open < 0) return null;
  let depth = 0;
  let i = open;
  for (; i < src.length; i += 1) {
    if (src[i] === "(") depth += 1;
    else if (src[i] === ")") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  if (depth !== 0) return null;
  const paramsText = src.slice(open + 1, i);
  return { lang, paramsText, params: parseSignatureParams(paramsText) };
}

// Pull the first fenced ``` code block from a model reply (any language tag), else the trimmed text. Pure.
export function extractFencedCode(text) {
  const m = String(text ?? "").match(/```[\w+-]*\n([\s\S]*?)```/);
  return (m ? m[1] : String(text ?? "")).trim();
}

// Build a self-contained runner SCRIPT that defines each implementation in isolation, grabs the function named
// `fnName` from each, and prints a JSON matrix out[input][impl] = { value } | { error }. Pure — returns
// { cmd, ext, script }. Python `exec` per impl (own namespace); JS `new Function` per impl (export stripped).
export function buildRunnerScript(lang, fnName, impls, inputs) {
  const inputsJson = JSON.stringify(inputs);
  if (lang === "py") {
    const implsPy = "[\n" + impls.map((s) => "r'''" + String(s).replace(/'''/g, "'' '") + "'''").join(",\n") + "\n]";
    const script = [
      "import json",
      `FN = ${JSON.stringify(fnName)}`,
      `IMPLS = ${implsPy}`,
      `INPUTS = json.loads(${JSON.stringify(inputsJson)})`,
      "funcs = []",
      "for _src in IMPLS:",
      "    _ns = {}",
      "    try:",
      "        exec(_src, _ns); funcs.append(_ns.get(FN))",
      "    except Exception:",
      "        funcs.append(None)",
      "out = []",
      "for args in INPUTS:",
      "    row = []",
      "    for fn in funcs:",
      "        if fn is None:",
      "            row.append({'error': 'no_impl'}); continue",
      "        try:",
      "            row.append({'value': fn(*args)})",
      "        except Exception as e:",
      "            row.append({'error': type(e).__name__})",
      "    out.append(row)",
      "print(json.dumps(out, default=str))"
    ].join("\n");
    return { cmd: "python", ext: "py", script };
  }
  const implsJs = "[" + impls.map((s) => "`" + String(s).replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${") + "`").join(",") + "]";
  const suffix = `;return typeof ${fnName} !== 'undefined' ? ${fnName} : undefined;`;
  const script = [
    `const FN = ${JSON.stringify(fnName)};`,
    `const INPUTS = ${inputsJson};`,
    `const SRCS = ${implsJs};`,
    `const SUFFIX = ${JSON.stringify(suffix)};`,
    "const funcs = SRCS.map((src) => { try { const f = new Function(String(src).replace(/\\bexport\\s+/g, '') + SUFFIX)(); return typeof f === 'function' ? f : null; } catch { return null; } });",
    "const out = INPUTS.map((args) => funcs.map((fn) => { if (!fn) return { error: 'no_impl' }; try { return { value: fn(...args) }; } catch (e) { return { error: (e && e.name) || 'Error' }; } }));",
    "console.log(JSON.stringify(out));"
  ].join("\n");
  return { cmd: "node", ext: "mjs", script };
}

// Parse the runner's stdout (the JSON matrix) back into [{ input, outputs }] aligned to `inputs`. Pure.
export function parseRunnerOutput(stdout, inputs) {
  const text = String(stdout ?? "");
  const m = text.match(/\[[\s\S]*\]/);
  let arr;
  try {
    arr = JSON.parse(m ? m[0] : text.trim());
  } catch {
    return [];
  }
  if (!Array.isArray(arr)) return [];
  return arr.map((outputs, i) => ({ input: (inputs ?? [])[i], outputs: Array.isArray(outputs) ? outputs : [] }));
}

// ---- MPT pure core: fuzz-input generation + differential-output comparison (execution is injected) ----

// A tiny, deterministic, dependency-free type-directed input generator for a function's parameters. `params` is an
// array of { name, type? }; type is a hint ("int"/"float"/"str"/"bool"/"list"/"dict") or inferred from the name.
// Returns an array of argument-tuples (each a list of values). Deterministic (fixed seed values), so the check is
// reproducible. Coverage here is intentionally simple (edge + a few ordinary values) — enough to expose divergence.
const INT_SEEDS = [0, 1, -1, 2, 10, -7, 100];
const FLOAT_SEEDS = [0.0, 1.5, -2.25, 3.14];
const STR_SEEDS = ["", "a", "abc", "Hello, World", " ", "aba"];
const LIST_SEEDS = [[], [1], [1, 2, 3], [3, 1, 2], [-1, 0, 1]];
const BOOL_SEEDS = [true, false];
function inferType(param) {
  const t = String(param?.type ?? "").toLowerCase();
  if (/int|integer|num|count|n\b|idx|index|size|len/.test(t) || /^(n|i|j|k|x|y|count|num|idx|size|len)$/i.test(param?.name ?? "")) return "int";
  if (/float|double|real/.test(t)) return "float";
  if (/bool|flag/.test(t) || /^(is_|has_|flag)/.test(param?.name ?? "")) return "bool";
  if (/str|string|text|name|word|char/.test(t) || /(str|text|name|word|s)$/i.test(param?.name ?? "")) return "str";
  if (/list|array|arr|seq|nums|items|elements/.test(t) || /(list|arr|nums|items|s)$/i.test(param?.name ?? "")) return "list";
  return "int"; // safe default — ints exercise the most operators
}
function seedsFor(type) {
  switch (type) {
    case "float": return FLOAT_SEEDS;
    case "str": return STR_SEEDS;
    case "bool": return BOOL_SEEDS;
    case "list": return LIST_SEEDS;
    default: return INT_SEEDS;
  }
}
export function generateFuzzInputs(params, { max = 8 } = {}) {
  const ps = Array.isArray(params) ? params : [];
  if (ps.length === 0) return [[]];
  const types = ps.map(inferType);
  const perParam = types.map(seedsFor);
  const tuples = [];
  // 1) a "diagonal" sweep: the i-th seed of every parameter (edge cases line up), then wrap
  const rounds = Math.max(...perParam.map((s) => s.length));
  for (let i = 0; i < rounds && tuples.length < max; i += 1) {
    tuples.push(perParam.map((seeds) => seeds[i % seeds.length]));
  }
  // 2) vary ONE parameter at a time around a baseline (isolates a per-arg divergence)
  const baseline = perParam.map((seeds) => seeds[0]);
  for (let p = 0; p < ps.length && tuples.length < max; p += 1) {
    for (let i = 1; i < perParam[p].length && tuples.length < max; i += 1) {
      const t = baseline.slice();
      t[p] = perParam[p][i];
      tuples.push(t);
    }
  }
  // dedup structurally, cap
  const seen = new Set();
  const out = [];
  for (const t of tuples) {
    const k = JSON.stringify(t);
    if (!seen.has(k)) { seen.add(k); out.push(t); }
    if (out.length >= max) break;
  }
  return out;
}

// Compare the per-implementation outputs for ONE input. `outputs` is an array aligned to the implementations; each
// is { value } for a normal return or { error } for a crash/timeout. Groups equal outcomes; when there is more than
// one group, the implementations in the LARGEST group are the majority and the rest are the "minority" (likely-wrong)
// on this input. Returns { diverged, majorityKey, minority: [implIndex...] }.
function normalizeOutcome(o) {
  if (o && Object.prototype.hasOwnProperty.call(o, "error")) return `E:${String(o.error).slice(0, 60)}`;
  try {
    return `V:${JSON.stringify(o?.value)}`;
  } catch {
    return `V:${String(o?.value)}`;
  }
}
export function compareOutputs(outputs) {
  const groups = new Map();
  outputs.forEach((o, i) => {
    const k = normalizeOutcome(o);
    (groups.get(k) ?? groups.set(k, []).get(k)).push(i);
  });
  if (groups.size <= 1) return { diverged: false, majorityKey: [...groups.keys()][0] ?? null, minority: [] };
  let majorityKey = null;
  let best = -1;
  for (const [k, idxs] of groups) {
    if (idxs.length > best || (idxs.length === best && k < majorityKey)) { best = idxs.length; majorityKey = k; }
  }
  const minority = [];
  for (const [k, idxs] of groups) if (k !== majorityKey) minority.push(...idxs);
  return { diverged: true, majorityKey, minority: minority.sort((a, b) => a - b) };
}

// Aggregate a differential run. `results` is [{ input, outputs }]. Returns the diverging inputs and, per
// implementation, how many inputs put it in the minority (a per-impl "suspicion" count). Advisory only.
export function metamorphicDivergence(results, implCount) {
  const diverging = [];
  const minorityCount = new Array(implCount).fill(0);
  for (const r of results ?? []) {
    const cmp = compareOutputs(r.outputs ?? []);
    if (cmp.diverged) {
      diverging.push({ input: r.input, majorityKey: cmp.majorityKey, minority: cmp.minority });
      for (const i of cmp.minority) minorityCount[i] += 1;
    }
  }
  return { total: (results ?? []).length, diverging, minorityCount };
}

// Advisory for the footer. Quiet when the implementations AGREE on every input (a consistency signal for correctness);
// surfaces the diverging inputs otherwise. Never a hard failure — majority vote is a heuristic, not a proof.
export function summarizeMetamorphic(divergence, { fn = "the function", maxShow = 3 } = {}) {
  if (!divergence || divergence.diverging.length === 0) return null;
  const shown = divergence.diverging.slice(0, maxShow).map((d) => `input ${fmtInput(d.input)}`);
  const more = divergence.diverging.length - shown.length;
  return (
    `Metamorphic check: ${divergence.diverging.length}/${divergence.total} fuzz input(s) made the independent ` +
    `implementations of ${fn} DISAGREE (${shown.join("; ")}${more > 0 ? `, +${more} more` : ""}). Correct solutions ` +
    "converge; a disagreement means at least one is wrong — inspect those inputs (there's no oracle, so this is a " +
    "divergence signal, not a verdict)."
  );
}
function fmtInput(input) {
  try {
    return `(${(Array.isArray(input) ? input : [input]).map((v) => JSON.stringify(v)).join(", ")})`;
  } catch {
    return String(input);
  }
}
