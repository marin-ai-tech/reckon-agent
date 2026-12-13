// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (operator, during the Java→Go migration campaign): "to know for certain which version is running,
// the log needs minimal information about the agent at the very start."
//
// He was right, and it had already cost a session: five runs printed a false NO-OP banner, the defect had been
// fixed the same day, and NOTHING in ~300 lines of run log said which engine produced them — so the first
// question ("is this the bug we fixed, or a new one?") could not be answered from the artifact. A run log that
// cannot identify its own binary is not evidence, it is an anecdote.
//
// One line, at the top of every run, carrying only what a diagnosis actually needs:
//   * version — is this the build that has the fix?
//   * engine root — WHICH copy is running (a port bundles its own; a stale install is the usual answer)
//   * node + platform — the runtime the tools inherit
//   * shell — the process every run_command and gate step goes through. `&&` is valid in cmd.exe and a parse
//     error in Windows PowerShell, and six identical failures across four runs were spent not knowing which
//     one was on the other end.
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { consoleEncoding } from "./process.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url)); // core/scripts/lib
export const ENGINE_ROOT = path.resolve(HERE, "..", ".."); // core/

export function engineVersion(root = ENGINE_ROOT) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version || "unknown";
  } catch {
    return "unknown";
  }
}

// The shell a command line is actually handed to. Node's `shell: true` resolves ComSpec on Windows and
// /bin/sh on POSIX — so this is the real answer, not a guess about the operator's terminal.
export function commandShell(env = process.env) {
  if (process.platform === "win32") return path.basename(env?.ComSpec || "cmd.exe");
  return env?.SHELL ? path.basename(env.SHELL) : "/bin/sh";
}

// FEEDBACK (operator): "the beginning and the end of the log should also carry a line about who develops the
// agent and about the licence."
//
// Kept OUT of the header line above on purpose: that line is a diagnosis instrument and every field in it earns
// its place by answering a question a failing run raises. Attribution answers a different question — whose
// software is this and under what terms — so it gets its own line rather than diluting the one a bug report
// depends on. It prints at both ends because a log gets truncated, pasted, and quoted from the middle, and
// either end alone is a coin flip on which half survives.
//
// Read from the engine's own package.json for the same reason the version is: a hardcoded string is a claim
// that stops being true the moment the manifest changes, and this one carries a LICENCE. The AGPL's offer of
// source is the reason the repository URL rides along rather than a bare licence id.
//
// The author's e-mail is deliberately dropped. A contact address repeated at both ends of every run log is
// noise, and these logs are pasted into issues by people who did not choose to publish it there; the homepage
// is the durable way to reach the developer. Every segment is omitted rather than guessed when the manifest
// does not carry it.
export function packageMeta(root = ENGINE_ROOT) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) ?? {};
  } catch {
    return {};
  }
}

export function authorName(author) {
  if (author && typeof author === "object") return String(author.name ?? "").trim();
  // npm's shorthand: "Name <email> (url)" — everything from the first bracket on is contact detail.
  return String(author ?? "").split(/[<(]/)[0].trim();
}

export function runAttributionLine(root = ENGINE_ROOT) {
  const pkg = packageMeta(root);
  const parts = [];
  const name = authorName(pkg.author);
  parts.push(name ? `Reckon by ${name}` : "Reckon");
  const license = String(pkg.license ?? "").trim();
  if (license) parts.push(license);
  const home = String(pkg.homepage ?? "").trim();
  if (home) parts.push(`source: ${home}`);
  return parts.join(" · ");
}

// FEEDBACK (operator): "it would be useful to understand what encoding the shell works in." The header already
// named the SHELL for exactly this class of reason — `&&` is valid in cmd.exe and a parse error in PowerShell,
// and six identical failures were spent not knowing which was on the other end. The encoding is the same kind
// of fact one layer down: a Windows console emits its OEM code page, and the mojibake that cost that campaign
// four runs was unanswerable from the log because nothing said which code page was speaking.
//
// It costs one `chcp.com` on Windows, once per process, cached — and it is the same probe the decoder uses, so
// this makes the decoder's first fallback cheaper rather than adding a second read. Absent (a code page we
// carry no decoder for) is REPORTED, not hidden: that is precisely the case whose output falls through to
// latin1, and knowing it in advance is worth more than the line it costs.
export function consoleEncodingField(env = process.env, encodingImpl = consoleEncoding) {
  const enc = encodingImpl(env);
  if (!enc) return null;
  if (enc.cp != null) {
    if (enc.cp === 65001) return "console cp65001 (UTF-8)";
    return enc.label ? `console cp${enc.cp} (${enc.label})` : `console cp${enc.cp} (no decoder — output falls back to latin1)`;
  }
  return `console ${enc.label} (locale)`;
}

export function runHeaderLine({ workspaceRoot = null, env = process.env, root = ENGINE_ROOT } = {}) {
  const parts = [
    `Reckon ${engineVersion(root)}`,
    `engine ${root}`,
    `node ${process.version}`,
    `${process.platform}-${process.arch}`,
    `shell ${commandShell(env)}`
  ];
  const encoding = consoleEncodingField(env);
  if (encoding) parts.push(encoding);
  if (workspaceRoot) parts.push(`workspace ${workspaceRoot}`);
  return parts.join(" · ");
}
