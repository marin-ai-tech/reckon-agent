// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM opencode (plugins): their hook surface is broad (tool.execute.before/after, file.edited,
// session.compacting, custom tools); this seam is deliberately its smallest useful slice — an OPERATOR can
// intercept tool calls without forking the engine, in the same spirit as "directives are editable assets".
//
// SECURITY, stated before mechanics: a hook is JavaScript executed IN-PROCESS with the engine's privileges.
// A repository can ship `.reckon/hooks/` in its tree, so loading them implicitly would hand every cloned
// repo arbitrary code execution — the supply-chain hole. Therefore: hooks load ONLY when the operator sets
// RECKON_HOOKS explicitly ("1" for the workspace's .reckon/hooks/, or an absolute directory path of their
// own), and the default is OFF. A hook that throws is isolated and reported; it can never crash the run.
//
// v3.161.0 (adopted from coddy-agent): the env switch was a gate per OPERATOR, not per FILE — with RECKON_HOOKS=1
// standing, `git pull` could change the hook and nothing asked again. A hook module inside the workspace now
// loads only with a trust receipt for its current bytes (RECKON_PROJECT_TRUST=ask, the default); a held one is
// named with its digest and the command that approves it. A directory OUTSIDE the workspace is the operator's
// own and needs no receipt.
//
// Contract (v1, deliberately narrow):
//   export async function toolExecuteBefore({ name, args, write, workspaceRoot })
//     -> { block: "reason" }  refuse the call (the model sees the reason as a tool error)
//     -> { args: {...} }      replace the arguments
//     -> anything else        observe only
//   export async function toolExecuteAfter({ name, args, result, write, workspaceRoot })
//     -> observe only (the result is not replaceable in v1 — rewriting evidence is a scanner's job to catch,
//        not a seam to offer)
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { canonicalWorkspace, fileDigest, gateWorkspaceDeclaration, loadTrustStore, resolveProjectTrust } from "./trust.mjs";
import { resolveIsolation } from "./isolation.mjs";

export const HOOKS_ENV = "RECKON_HOOKS";

export function resolveHooksDir(workspaceRoot, env = process.env) {
  const raw = String(env?.[HOOKS_ENV] ?? "").trim();
  if (!raw || /^(0|false|off)$/i.test(raw)) return null;
  return /^(1|true|on)$/i.test(raw) ? path.join(workspaceRoot, ".reckon", "hooks") : raw;
}

/** Is this hooks directory inside the workspace — i.e. did it arrive with the checkout? */
export function hooksDirIsWorkspace(workspaceRoot, dir) {
  const root = canonicalWorkspace(workspaceRoot);
  const abs = canonicalWorkspace(dir);
  return abs === root || abs.startsWith(root + path.sep);
}

/** The hook files in the workspace's own directory with their digests — what `trust list` and `trust add` read. */
export function workspaceHookDeclarations(workspaceRoot) {
  const dir = path.join(workspaceRoot, ".reckon", "hooks");
  let entries;
  try {
    entries = fs.readdirSync(dir).filter((f) => f.endsWith(".mjs")).sort();
  } catch {
    return [];
  }
  const out = [];
  for (const f of entries) {
    try {
      out.push({ name: f, file: path.join(dir, f), digest: fileDigest(fs.readFileSync(path.join(dir, f))), subject: `.reckon/hooks/${f}` });
    } catch {
      /* unreadable: not a declaration */
    }
  }
  return out;
}

/** Load hook modules from the resolved dir. Broken modules are reported and skipped, never fatal. */
export async function loadHooks(workspaceRoot, env = process.env, { emit = () => {} } = {}) {
  const dir = resolveHooksDir(workspaceRoot, env);
  if (!dir) return [];
  const inWorkspace = hooksDirIsWorkspace(workspaceRoot, dir);
  // ENG-36: a workspace hook runs INSIDE the engine, next to the provider key - no process boundary can contain it.
  if (inWorkspace && resolveIsolation(env).mode !== "off") {
    emit("Workspace hooks are skipped: RECKON_ISOLATION is on and a hook would run inside the engine process, beside the provider key.");
    return [];
  }
  let entries;
  try {
    entries = fs.readdirSync(dir).filter((f) => f.endsWith(".mjs")).sort();
  } catch {
    return [];
  }
  const store = inWorkspace && resolveProjectTrust(env) === "ask" ? loadTrustStore(env) : null;
  const hooks = [];
  for (const f of entries) {
    if (inWorkspace) {
      let digest;
      try {
        digest = fileDigest(fs.readFileSync(path.join(dir, f)));
      } catch (error) {
        emit(`Operator hook ${f} could not be read and is skipped: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      const gate = gateWorkspaceDeclaration({ env, store, workspaceRoot, kind: "hook", name: f, digest, subject: `.reckon/hooks/${f}`, emit });
      if (!gate.load) continue;
    }
    try {
      const mod = await import(pathToFileURL(path.join(dir, f)).href);
      if (typeof mod.toolExecuteBefore === "function" || typeof mod.toolExecuteAfter === "function") {
        hooks.push({ file: f, before: mod.toolExecuteBefore, after: mod.toolExecuteAfter });
      }
    } catch (error) {
      emit(`Operator hook ${f} failed to load and is skipped: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (hooks.length > 0) emit(`Operator hooks loaded (${HOOKS_ENV}): ${hooks.map((h) => h.file).join(", ")} — they run in-process; only enable on trees you trust.`);
  return hooks;
}

/** Run before-hooks in order. First {block} wins; {args} replaces for the rest. Errors are isolated. */
export async function runBeforeHooks(hooks, payload, { emit = () => {} } = {}) {
  let args = payload.args;
  for (const h of hooks ?? []) {
    if (typeof h.before !== "function") continue;
    try {
      const out = await h.before({ ...payload, args });
      if (out && typeof out.block === "string" && out.block.trim()) {
        return { block: `${out.block.trim()} (operator hook ${h.file})` };
      }
      if (out && out.args && typeof out.args === "object") args = out.args;
    } catch (error) {
      emit(`Operator hook ${h.file} threw in toolExecuteBefore and was ignored: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { args };
}

/** Run after-hooks, observe-only. Errors are isolated. */
export async function runAfterHooks(hooks, payload, { emit = () => {} } = {}) {
  for (const h of hooks ?? []) {
    if (typeof h.after !== "function") continue;
    try {
      await h.after(payload);
    } catch (error) {
      emit(`Operator hook ${h.file} threw in toolExecuteAfter and was ignored: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
