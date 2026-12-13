// SPDX-License-Identifier: AGPL-3.0-or-later
import process from "node:process";

// FEEDBACK (audit B — config sprawl): the plugin has ~72 flat RECKON_* env flags with no catalog, no validation, no
// discoverable interaction matrix. This module is the single declarative source of truth: each flag's type, default,
// range, purpose, group, and any depends/conflicts. From it we derive (a) `validateConfig` — catch typos, bad
// types/ranges, no-effect flags, and conflicts at startup — and (b) `renderConfigCatalog` — a `--help-config` catalog.
//
// Schema entry shape:
//   { name, type: 'bool'|'int'|'enum'|'string', default, min?, max?, values?, group, purpose, depends?, conflicts?, hidden? }
// `default` is the effective value when unset (null if none). `depends` = names that must be enabled for this to have
// effect. `conflicts` = names that shouldn't be set together. `hidden` = internal/debug (kept out of the user catalog).

export const CONFIG_GROUPS = [
  "core", "gate", "orchestration", "methodology", "reliability", "scanners",
  "metamorphic", "research", "mcp", "cost", "debug", "internal"
];

const BOOL_TRUE = new Set(["1", "true", "on", "yes"]);
const BOOL_FALSE = new Set(["0", "false", "off", "no"]);

// Is a flag "enabled" (truthy) in the given env? Used for depends-checks. Unset/empty/false-ish → false.
export function isFlagEnabled(env, name) {
  const raw = env?.[name];
  if (raw === undefined || raw === null) return false;
  const v = String(raw).trim().toLowerCase();
  if (v === "") return false;
  if (BOOL_FALSE.has(v)) return false;
  return true; // any non-false-ish value (incl. a gate command string, an int, "on", …) counts as set
}

// Validate one raw value against its spec. Returns an { level, msg } problem or null if fine.
export function validateValue(spec, raw) {
  const v = String(raw).trim();
  if (v === "") return null; // empty == unset, handled by the caller
  switch (spec.type) {
    case "bool": {
      if (!BOOL_TRUE.has(v.toLowerCase()) && !BOOL_FALSE.has(v.toLowerCase())) {
        return { level: "error", msg: `expected a boolean (1/0/true/false/on/off), got "${v}"` };
      }
      return null;
    }
    case "int":
    case "float": {
      const n = Number(v);
      if (!Number.isFinite(n) || (spec.type === "int" && !Number.isInteger(n))) {
        return { level: "error", msg: `expected ${spec.type === "int" ? "an integer" : "a number"}, got "${v}"` };
      }
      if (typeof spec.min === "number" && n < spec.min) {
        return { level: "warn", msg: `${n} is below the minimum ${spec.min}; it will be clamped` };
      }
      if (typeof spec.max === "number" && n > spec.max) {
        return { level: "warn", msg: `${n} is above the maximum ${spec.max}; it will be clamped` };
      }
      return null;
    }
    case "enum": {
      const allowed = (spec.values ?? []).map((s) => String(s).toLowerCase());
      if (allowed.length && !allowed.includes(v.toLowerCase())) {
        return { level: "error", msg: `expected one of ${spec.values.join("|")}, got "${v}"` };
      }
      return null;
    }
    default:
      return null; // string — anything goes
  }
}

// Pure validator: check an env object against an arbitrary schema. Returns a list of { name, level, msg }.
export function validateEnvAgainst(schema, env = process.env) {
  const byName = new Map(schema.map((s) => [s.name, s]));
  const problems = [];
  // 1) unknown RECKON_* variables actually set in the env (likely typos).
  for (const key of Object.keys(env)) {
    if (!key.startsWith("RECKON_")) continue;
    if (env[key] === undefined || env[key] === "") continue;
    if (!byName.has(key)) problems.push({ name: key, level: "warn", msg: "unknown RECKON_ variable (typo? or removed)" });
  }
  // 2) per-flag type/range + depends/conflicts, only for flags that ARE set.
  for (const spec of schema) {
    const raw = env[spec.name];
    if (raw === undefined || String(raw).trim() === "") continue;
    const problem = validateValue(spec, raw);
    if (problem) problems.push({ name: spec.name, ...problem });
    for (const dep of spec.depends ?? []) {
      if (!isFlagEnabled(env, dep)) problems.push({ name: spec.name, level: "warn", msg: `has no effect unless ${dep} is set` });
    }
    for (const other of spec.conflicts ?? []) {
      if (isFlagEnabled(env, other)) problems.push({ name: spec.name, level: "warn", msg: `may conflict with ${other} (both set)` });
    }
  }
  return problems;
}

// Render a human catalog grouped by area. `opts.all` includes hidden/internal flags.
export function renderCatalog(schema, opts = {}) {
  const lines = [];
  const groups = new Map();
  for (const spec of schema) {
    if (spec.hidden && !opts.all) continue;
    if (!groups.has(spec.group)) groups.set(spec.group, []);
    groups.get(spec.group).push(spec);
  }
  const order = CONFIG_GROUPS.filter((g) => groups.has(g)).concat([...groups.keys()].filter((g) => !CONFIG_GROUPS.includes(g)));
// How each flag gets its value, shown in the catalog so the operator can tell what they must set themselves from
// what the engine already handles. `operator-only` is deliberately unlabelled: it is the DEFAULT expectation for a
// flag in a catalog, and printing it 36 times would bury the six labels that carry information.
const AUTO_MODE_LABEL = {
  advisor: "set by --auto",
  tier: "set by --tier",
  "default-on": "on by default",
  "tuned-default": "calibrated default — change only with a measurement",
  never: "never set automatically"
};

  for (const group of order) {
    lines.push(`\n## ${group}`);
    for (const spec of groups.get(group)) {
      const bits = [spec.type];
      if (spec.default !== undefined && spec.default !== null) bits.push(`default ${spec.default}`);
      if (spec.type === "int" && (spec.min != null || spec.max != null)) bits.push(`range ${spec.min ?? "−∞"}..${spec.max ?? "∞"}`);
      if (spec.type === "enum" && spec.values) bits.push(spec.values.join("|"));
      if (spec.depends?.length) bits.push(`needs ${spec.depends.join("+")}`);
      // v3.62.0: say who is expected to SET this. Without it the catalog answered "what does this flag do" and
      // left "do I have to set it myself" to be guessed — which is how five flags shipped that neither `--auto`
      // nor `--tier` had ever heard of.
      if (spec.autoMode && spec.autoMode !== "operator-only") bits.push(AUTO_MODE_LABEL[spec.autoMode] ?? spec.autoMode);
      lines.push(`  ${spec.name}  [${bits.join(", ")}]`);
      lines.push(`    ${spec.purpose}`);
    }
  }
  return lines.join("\n").trim();
}

// The real catalog is populated in config-catalog.mjs (kept separate so the pure logic above is trivially testable and
// the large data table doesn't clutter the engine). Re-exported convenience bindings:
export { CONFIG_SCHEMA } from "./config-catalog.mjs";
import { CONFIG_SCHEMA as SCHEMA } from "./config-catalog.mjs";

export function validateConfig(env = process.env) {
  return validateEnvAgainst(SCHEMA, env);
}

export function renderConfigCatalog(opts = {}) {
  return renderCatalog(SCHEMA, opts);
}
