// SPDX-License-Identifier: AGPL-3.0-or-later
// Shared env helpers. Kept dependency-free and import-free (a leaf module) so any lib can use it without cycles.

// The canonical opt-in boolean flag: `1` / `true` / `on` (case-insensitive, trimmed) is ON, everything else OFF.
// This one shape was copy-pasted across ~16 one-off resolvers; they all delegate here now so the accepted spellings
// can never drift apart. NOTE: a tri-state flag that also honors an explicit `off` (e.g. RECKON_PROJECT_MAP) is
// deliberately NOT this — it keeps its own resolver.
export function resolveBoolFlag(env, name) {
  return /^(1|true|on)$/i.test(String(env?.[name] ?? "").trim());
}

// v3.153.1 (abstraction-police, 2026-09-08): `resolveProgressEvery` and `resolveSelfStatusEvery` were
// byte-identical apart from the env key they read — the same off/number/fallback parsing in two modules. The
// risk is not duplication for its own sake: a fix to one spelling (accepting "none", handling a negative)
// silently would not reach the other, which is the drift class this project fixes everywhere else. Lives here
// rather than in a new module, because env parsing is what this file is.
const INTERVAL_OFF = new Set(["0", "off", "false", "no"]);

/** An "every N iterations" interval from `env[key]`: 0 when switched off, `fallback` when unset or unparseable. */
export function resolveEveryInterval(env, key, fallback) {
  const raw = String(env?.[key] ?? "").trim().toLowerCase();
  if (raw === "") return fallback;
  if (INTERVAL_OFF.has(raw)) return 0;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
