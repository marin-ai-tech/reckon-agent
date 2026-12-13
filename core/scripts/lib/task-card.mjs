// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.179.0 (task-refine, D2-D4): `refine` makes the model return the task card as DATA and the engine owns the
// layout. A card the model laid out itself drifts with its mood - a second `TASK` line, a heading of its own, a
// "do not change" beside a path list - and the v3.176.0 defect (a brief that forbids AND targets one path) was
// exactly a layout the parsers read differently from what the writer meant. So this module normalises the
// model's fields, renders them in ONE layout, feeds the rendered text back through the engine's own brief
// parsers and lints the card against the facts of the workspace before anyone sees it.
// It is PURE on purpose: it never calls a model, never spawns a process and never writes a file - a lint that
// ran the card's commands to see whether they work would be the run itself, unasked.
import fs from "node:fs";
import path from "node:path";
import { resolveHostCommand } from "./command-runtime.mjs";
import { readForbiddenBlocks, extractPathDirectives, contestedPaths } from "./protected-paths.mjs";

export const CARD_SECTIONS = Object.freeze([
  "CONTEXT",
  "WHAT TO DO",
  "ACCEPTANCE CRITERIA",
  "CHECKS",
  "NEGATIVE CASES",
  "KNOWN TRAPS",
  "ALLOWED PATHS",
  "FORBIDDEN",
  "ASSUMPTIONS",
]);
export const CARD_KINDS = Object.freeze(["feature", "bugfix", "tests", "optimize", "research", "review"]);
export const CARD_RISKS = Object.freeze(["low", "medium", "high", "critical"]);
// task-result-contract (field report 2026-10-21: a project-description task inherited `npm test` and an
// `ac-without-command` demand): a card may say WHAT it delivers and HOW each criterion is verified. Both are
// additive - a card without them is a legacy coding card and keeps every command rule it had.
export const CARD_RESULT_TYPES = Object.freeze(["response", "artifact", "change", "mixed"]);
export const CARD_VERIFICATIONS = Object.freeze(["response", "artifact", "command", "manual"]);
const ARTIFACT_FORMATS = Object.freeze(["markdown", "json", "text", "yaml", "csv"]);

const MIDDLE_DOT = "\u00b7";
const EM_DASH = "\u2014";
const CREATE_RE = /\s\(create\)$/i;

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const str = (v) => (typeof v === "string" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : "");
const clip = (s, n) => (s.length > n ? s.slice(0, n) : s);

function stringList(value, { each, max }) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    const s = clip(str(item).trim(), each);
    if (s) out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

function pathList(value, max = 40) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const item of value) {
    const s = str(item).trim().replace(/\\/g, "/");
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

function acceptanceList(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    let entry;
    if (typeof item === "string") entry = { text: clip(item.trim(), 300), command: "", expected: "" };
    else if (isPlainObject(item)) {
      entry = {
        text: clip(str(item.text).trim(), 300),
        command: clip(str(item.command).trim(), 300),
        expected: clip(str(item.expected).trim(), 300),
      };
      typedFields(item, entry, out.length);
    } else continue;
    if (!entry.text && !entry.command) continue;
    out.push(entry);
    if (out.length >= 20) break;
  }
  return out;
}

// task-result-contract: the typed fields ride only when the model wrote them, and a wrong value rejects the card -
// a response criterion silently read as a command one (or the reverse) is exactly the drift this change closes.
function typedFields(item, entry, i) {
  if (item.command_outcome !== undefined && item.command_outcome !== null) {
    if (!["success", "report"].includes(item.command_outcome)) throw new Error(`acceptance[${i}].command_outcome must be success|report`);
    entry.command_outcome = item.command_outcome;
  }
  // v3.189.0 (October22 IDE rejection after scope answers): optional producer metadata can be explicit JSON null.
  // Null means absent here, never a guessed file or a waived required check. Non-null malformed fields still fail;
  // lintCard/contractFromCard retain required artifact paths, code commands and manual evidence semantics.
  // A command may check a response or an artifact. Dropping that explicit domain silently turns an agreed
  // calculation/validator into a code gate and makes the IDE grant or demand the wrong authority.
  if (item.deliverable !== undefined && item.deliverable !== null) {
    const d = str(item.deliverable).trim().toLowerCase();
    if (!["response", "artifact", "change"].includes(d)) throw new Error(`acceptance[${i}].deliverable must be response|artifact|change`);
    entry.deliverable = d;
  }
  if (item.verification !== undefined && item.verification !== null) {
    const v = str(item.verification).trim().toLowerCase();
    if (!CARD_VERIFICATIONS.includes(v)) throw new Error(`acceptance[${i}].verification must be one of ${CARD_VERIFICATIONS.join("|")}`);
    entry.verification = v;
  }
  if (item.sections !== undefined && item.sections !== null) {
    if (!Array.isArray(item.sections)) throw new Error(`acceptance[${i}].sections must be a list`);
    entry.sections = stringList(item.sections, { each: 80, max: 12 });
  }
  if (item.artifact !== undefined && item.artifact !== null) {
    if (!isPlainObject(item.artifact) || !str(item.artifact.path).trim()) throw new Error(`acceptance[${i}].artifact must be { path, format }`);
    const format = str(item.artifact.format || "text").trim().toLowerCase();
    if (!ARTIFACT_FORMATS.includes(format)) throw new Error(`acceptance[${i}].artifact.format must be one of ${ARTIFACT_FORMATS.join("|")}`);
    entry.artifact = { path: clip(str(item.artifact.path).trim().replace(/\\/g, "/"), 300), format };
  }
  if (item.visual !== undefined && item.visual !== null) {
    if (typeof item.visual !== "boolean") throw new Error(`acceptance[${i}].visual must be a boolean`);
    if (item.visual) entry.visual = true;
  }
  if (item.origin !== undefined && item.origin !== null) {
    const o = str(item.origin).trim().toLowerCase();
    if (!["human", "inferred"].includes(o)) throw new Error(`acceptance[${i}].origin must be human|inferred`);
    entry.origin = o;
  }
}

// The title is the one line the `TASK` header carries: a model title with a newline, a `## ` or a bullet would
// otherwise open a second header or a heading of its own.
function normalizeTitle(raw) {
  const parts = String(raw)
    .split(/\r?\n|\r/)
    .map((line) => line.trim().replace(/^#+\s*/, "").replace(/^(?:[-*+\u2022]|\d+[.)])\s+/, "").replace(/^#+\s*/, "").trim())
    .filter(Boolean);
  return clip(parts.join(" ").replace(/\s+/g, " ").trim(), 120);
}

/** The model's raw card -> `{ card }` with exactly the card's keys, or `{ error }`; never a repaired guess. */
export function normalizeCard(raw) {
  if (!isPlainObject(raw)) return { error: "card is not a plain object" };
  if (typeof raw.title !== "string" || !raw.title.trim()) return { error: "card has no title" };
  const title = normalizeTitle(raw.title);
  if (!title) return { error: "card title is empty after normalisation" };
  const kind = str(raw.kind).trim().toLowerCase();
  const risk = str(raw.risk).trim().toLowerCase();
  let acceptance;
  try {
    acceptance = acceptanceList(raw.acceptance);
  } catch (err) {
    return { error: String(err?.message ?? err) };
  }
  const typed = {};
  if(raw.allow_no_changes!==undefined){if(typeof raw.allow_no_changes!=='boolean')return {error:'card allow_no_changes must be a boolean'};typed.allow_no_changes=raw.allow_no_changes;}
  if (raw.result_type !== undefined && raw.result_type !== null) {
    const rt = str(raw.result_type).trim().toLowerCase();
    if (!CARD_RESULT_TYPES.includes(rt)) return { error: `card result_type must be one of ${CARD_RESULT_TYPES.join("|")}` };
    typed.result_type = rt;
  }
  if (raw.output_language !== undefined && raw.output_language !== null) {
    if (typeof raw.output_language !== "string") return { error: "card output_language must be a string" };
    const lang = raw.output_language.trim();
    if (lang.length > 32) return { error: "card output_language is longer than 32 characters" };
    typed.output_language = lang || null;
  }
  const card = {
    title,
    kind: CARD_KINDS.includes(kind) ? kind : "feature",
    risk: CARD_RISKS.includes(risk) ? risk : "medium",
    context: clip(str(raw.context).trim(), 1500),
    what_to_do: stringList(raw.what_to_do, { each: 400, max: 20 }),
    acceptance,
    checks: stringList(raw.checks, { each: 300, max: 20 }),
    negative_cases: stringList(raw.negative_cases, { each: 300, max: 20 }),
    known_traps: stringList(raw.known_traps, { each: 300, max: 20 }),
    allowed_paths: pathList(raw.allowed_paths),
    forbidden_paths: pathList(raw.forbidden_paths),
    assumptions: stringList(raw.assumptions, { each: 300, max: 20 }),
    ...typed,
  };
  if (card.what_to_do.length === 0 && card.acceptance.length === 0) return { error: "card has neither what_to_do nor acceptance" };
  return { card };
}

/** `"src/x.ts (create)"` -> `{ path: "src/x.ts", create: true }`. */
export function splitCreate(entry) {
  const s = str(entry).trim();
  if (CREATE_RE.test(s)) return { path: s.replace(CREATE_RE, "").trim(), create: true };
  return { path: s, create: false };
}

// A list item is one line: an item with a newline would otherwise start a line the parsers read on its own.
const oneLine = (s) => String(s).replace(/\s*[\r\n]+\s*/g, " ").trim();

/** The ONE layout: the `TASK` line, then the nine headings in order; `(none)` for an empty section. LF only. */
export function renderCard(card, { id = "R1" } = {}) {
  const c = card || {};
  const list = (items) => (Array.isArray(items) && items.length ? items.map((i) => `- ${oneLine(i)}`) : ["(none)"]);
  const sections = {
    CONTEXT: c.context ? String(c.context).replace(/\r\n?/g, "\n").split("\n") : ["(none)"],
    "WHAT TO DO": list(c.what_to_do),
    "ACCEPTANCE CRITERIA": Array.isArray(c.acceptance) && c.acceptance.length
      ? c.acceptance.map((a, i) => {
          // task-result-contract: a typed content criterion says how it is checked instead of a `run: (none)` that reads as a gap
          const method = effectiveVerification(c, a);
          const how = method === "command" ? `run: ${a.command ? oneLine(a.command) : "(none)"}` : `check: ${method}${a.artifact ? ` ${oneLine(a.artifact.path)} (${a.artifact.format})` : ""}${Array.isArray(a.sections) && a.sections.length ? ` sections ${a.sections.map(oneLine).join(" | ")}` : ""}`;
          return `AC${i + 1} ${oneLine(a.text || "")} ${EM_DASH} ${how} ${EM_DASH} expect: ${a.expected ? oneLine(a.expected) : "(unspecified)"}${a.command_outcome === "report" ? " [report actual outcome; success not required]" : ""}`;
        })
      : ["(none)"],
    CHECKS: list(c.checks),
    "NEGATIVE CASES": list(c.negative_cases),
    "KNOWN TRAPS": list(c.known_traps),
    "ALLOWED PATHS": Array.isArray(c.allowed_paths) && c.allowed_paths.length
      ? [`ALLOWED PATHS (write): ${c.allowed_paths.map((p) => { const { path: bare, create } = splitCreate(p); return create ? `\`${bare}\` (create)` : `\`${bare}\``; }).join(", ")}.`]
      : ["(none)"],
    // The head word plus `- path` lines is the form `readForbiddenBlocks` reads (a head followed by list items).
    FORBIDDEN: list(c.forbidden_paths),
    ASSUMPTIONS: list(c.assumptions),
  };
  const lines = [`TASK ${id} ${MIDDLE_DOT} ${oneLine(c.risk || "medium")} ${MIDDLE_DOT} ${oneLine(c.title || "")}`];
  if(c.allow_no_changes===true)lines.push(/^(?:ru|рус)/i.test(c.output_language??'')?'Допускается результат без изменений, если исходное состояние независимо проходит все согласованные критерии.':'No changes permitted as an outcome only if the original state independently satisfies every agreed criterion.');
  for (const heading of CARD_SECTIONS) lines.push("", heading, ...sections[heading]);
  return `${lines.join("\n")}\n`;
}

const dedupe = (xs) => [...new Set(xs)];

/** The rendered text read back by the engine's own brief parsers - the guard against the v3.176.0 defect. */
export function parseBack(text) {
  const t = String(text ?? "");
  const directives = extractPathDirectives(t);
  const blockPaths = readForbiddenBlocks(t).flatMap((b) => b.tokens);
  return {
    forbidden: dedupe([...blockPaths, ...directives.forbidden.map((f) => f.path)]),
    allowed: dedupe(directives.allowed.map((a) => a.path)),
    contested: dedupe(contestedPaths(t).map((r) => r.path)),
  };
}

const SHELL_BUILTINS = new Set(["cd", "echo", "exit", "set", "type", "dir", "copy", "del", "mkdir", "rmdir", "rm", "ls", "cat", "grep", "test", "true", "false", "pwd", "mv", "cp", "find", "sort", "head", "tail", "wc", "node", "npm", "npx", "cmd", "powershell", "pwsh"]);

function envValue(env, name, platform) {
  if (!env) return undefined;
  if (env[name] !== undefined) return env[name];
  if (platform === "win32") {
    const key = Object.keys(env).find((k) => k.toUpperCase() === name);
    return key === undefined ? undefined : env[key];
  }
  return undefined;
}

/** True when `program` is a builtin or a file on PATH (PATHEXT on win32) - `fs.existsSync` only, nothing is spawned. */
export function programExists(program, { env = process.env, platform = process.platform, workspaceRoot = null } = {}) {
  const name = str(program).trim().replace(/^["']|["']$/g, "");
  if (!name) return false;
  if (SHELL_BUILTINS.has(name.toLowerCase())) return true;
  const exts = platform === "win32"
    ? ["", ...String(envValue(env, "PATHEXT", platform) || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)]
    : [""];
  const exists = (base) => exts.some((ext) => {
    try {
      return fs.existsSync(base + ext);
    } catch {
      return false;
    }
  });
  if (/[\\/]/.test(name)) return exists(path.resolve(workspaceRoot ?? process.cwd(),name));
  const delimiter = platform === "win32" ? ";" : platform === process.platform ? path.delimiter : ":";
  const dirs = String(envValue(env, "PATH", platform) || "").split(delimiter).map((d) => d.trim().replace(/^"|"$/g, "")).filter(Boolean);
  return dirs.some((dir) => exists(path.join(dir, name)));
}

// Split on `&&`, `||`, `;` and `|` outside quotes: a `node -e "a; b"` is one segment, not two programs.
function splitCommand(command) {
  const out = [];
  let cur = "";
  let quote = null;
  const s = String(command);
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if ((ch === "&" && s[i + 1] === "&") || (ch === "|" && s[i + 1] === "|")) {
      out.push(cur);
      cur = "";
      i += 1;
      continue;
    }
    if (ch === ";" || ch === "|") {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out.map((seg) => seg.trim()).filter(Boolean);
}

function words(segment) {
  return (String(segment).match(/"[^"]*"|'[^']*'|\S+/g) || []).map((w) => w.replace(/^["']|["']$/g, ""));
}

const NOT_SCRIPT = new Set(["install", "i", "ci", "add", "remove", "rm", "uninstall", "exec", "dlx", "create", "init", "upgrade", "update", "link", "unlink", "publish", "pack", "audit", "outdated", "config", "set", "info", "why", "list", "ls", "version", "help"]);

/** The script a package-manager segment runs, or null when it runs none (`npm install`, `npm ci`, ...). */
function scriptOf(pm, args) {
  const rest = args.filter((a) => !a.startsWith("-"));
  const sub = (rest[0] || "").toLowerCase();
  if (!sub) return null;
  if (sub === "test" || sub === "t" || sub === "tst") return "test";
  if (sub === "start") return "start";
  if (sub === "run" || sub === "run-script") return rest[1] || null;
  if (pm === "yarn" && !NOT_SCRIPT.has(sub)) return rest[0];
  return null;
}

/** The first problem with one acceptance command, or null - read, never executed. */
function commandProblem(command, facts, opts) {
  // v3.193.0 (screenshot51f9f6dc): refine must see the SAME launcher as tools/gates, not demand PATH Maven
  // when a project wrapper or configured home will run. No guessed process cwd, subprocess or env in model facts.
  if (opts.workspaceRoot && resolveHostCommand(command, { cwd: opts.workspaceRoot, env: opts.env, platform: opts.platform }).resolution) return null;
  const scripts = facts && facts.scripts && typeof facts.scripts === "object" ? facts.scripts : {};
  let contextualPath = false;
  let commandCwd = opts.workspaceRoot;
  const packageScripts = directory => {
    if (!opts.workspaceRoot || !directory || /[$`%*!?]/.test(directory)) return null;
    try {
      const root=fs.realpathSync(opts.workspaceRoot), abs=path.resolve(commandCwd??root,directory);
      if(abs!==root&&!abs.startsWith(root+path.sep))return null;
      const real=fs.realpathSync(abs);if(real!==root&&!real.startsWith(root+path.sep))return null;
      const file=path.join(real,"package.json");if(fs.statSync(file).size>256*1024||fs.lstatSync(file).isSymbolicLink())return null;
      const pkg=JSON.parse(fs.readFileSync(file,"utf8"));
      return pkg?.scripts&&typeof pkg.scripts==="object"&&!Array.isArray(pkg.scripts)?pkg.scripts:{};
    } catch { return null; }
  };
  for (const segment of splitCommand(command)) {
    const w = words(segment);
    // v3.194.0 (ENG-12): shell-provided PATH is context, not proof that a later program is absent.
    if (/^(?:export\s+PATH\s*=|set\s+"?PATH\s*=|\$env:PATH\s*=)/i.test(segment)) { contextualPath=true; continue; }
    if (/^(?:source|\.)\s+/.test(segment)) { contextualPath=true; continue; }
    if (/^call\s+(?:"[^"\r\n]+\.(?:bat|cmd)"|'[^'\r\n]+\.(?:bat|cmd)'|[^\s]+\.(?:bat|cmd))(?:\s|$)/i.test(segment)) { contextualPath=true; continue; }
    while (w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0])) { if(/^PATH=/i.test(w[0]))contextualPath=true; w.shift(); }
    if (!w.length) continue;
    const program = w[0];
    const base = program.toLowerCase();
    if (base === "cd") { const directory=w[1]==="--"?w[2]:w[1]; if(commandCwd&&directory)commandCwd=path.resolve(commandCwd,directory); continue; }
    if (base === "npm" || base === "pnpm" || base === "yarn") {
      let selected=null, selectedGiven=false, dynamicSelection=false; const args=[];
      for(let i=1;i<w.length;i++) {
        if(w[i]==="--"){args.push(...w.slice(i));break;}
        if(/^(?:--workspaces|--recursive|-r|-ws)$/.test(w[i])){dynamicSelection=true;continue;}
        const filter=w[i].match(/^(?:--filter|-F)(?:=(.*))?$/);
        if(filter){dynamicSelection=true;if(filter[1]===undefined)i++;continue;}
        const flag=w[i].match(/^(--(?:prefix|dir|cwd|workspace)|-[Cw])(?:=(.*))?$/);
        if(flag){selectedGiven=true;selected=flag[2]??w[++i];continue;}
        args.push(w[i]);
      }
      if(base==="yarn"&&args[0]==="workspace"){selectedGiven=true;selected=args[1];args.splice(0,2);}
      if(base==="yarn"&&args[0]==="workspaces")dynamicSelection=true;
      const script = scriptOf(base, args);
      const local=dynamicSelection?null:selectedGiven?packageScripts(selected):(commandCwd!==opts.workspaceRoot?packageScripts("."):scripts);
      // Unreadable/named-workspace selection is UNKNOWN; don't invent a root-package failure for it.
      if (script && local && !Object.prototype.hasOwnProperty.call(local, script)) {
        return opts.russian ? `\`${command}\`: скрипт "${script}" не определён в package.json` : `\`${command}\` runs the script "${script}", which package.json does not define`;
      }
      continue;
    }
    // FEEDBACK (Arcade greenfield): an agreed workspace executable marked
    // (create) is an output, not an already-installed prerequisite. It must still
    // be created and actually run by acceptance; unrelated absent tools stay blocking.
    const relative=program.replace(/\\/g,"/").replace(/^(?:\.\/)+/,"");
    const future=!contextualPath && opts.futurePrograms?.has(relative) &&
      commandCwd===opts.workspaceRoot && /^(?:\.\/|\.\\)/.test(program) && !relative.split("/").includes("..");
    if (!contextualPath && !future && !programExists(program, { ...opts,workspaceRoot:commandCwd })) return opts.russian ? `\`${command}\`: программа "${program}" не найдена среди встроенных команд, доступных файлов или в PATH` : `\`${command}\` runs the program "${program}", which is neither a shell builtin nor on PATH`;
  }
  return null;
}

const pathKey = (p) => str(p).trim().replace(/\\/g, "/").replace(/^(?:\.\/)+/, "").toLowerCase();

// Does an allowed path exist? Three sources, strongest first:
//   1. the caller's `exists(path)` (the command layer checks the workspace itself: the only decisive answer for a path
//      the MODEL wrote, which the facts never saw);
//   2. `facts.paths` when the path is listed;
//   3. the depth-2 tree, which is only evidence in one direction: an exact entry means it exists, and a path of at most
//      two segments that is absent from a tree that was not cut short means it does not. A deeper path, or any path
//      when the tree hit its 80-entry cap, is UNKNOWN — a listed `dir/` being its prefix proves nothing about a file
//      beneath it (the first draft of this rule said it did, and `core/missing.mjs` passed beside a listed `core/`).
// An unknown path is not a finding.
const TREE_CAP = 80;
function knownExists(p, facts, exists) {
  const key = pathKey(p);
  if (typeof exists === "function") {
    try {
      const answer = exists(String(p).replace(/\\/g, "/").replace(/^(?:\.\/)+/, ""));
      if (typeof answer === "boolean") return answer;
    } catch {
      // an existence check that throws is no answer: fall through to the facts
    }
  }
  const listed = (Array.isArray(facts?.paths) ? facts.paths : []).find((e) => e && pathKey(e.path) === key);
  if (listed) return Boolean(listed.exists);
  const tree = Array.isArray(facts?.tree) ? facts.tree.map(pathKey) : [];
  if (tree.length === 0) return null;
  const bare = key.replace(/\/+$/, "");
  if (tree.some((t) => t === key || t.replace(/\/+$/, "") === bare)) return true;
  const depth = bare.split("/").filter(Boolean).length;
  if (depth <= 2 && tree.length < TREE_CAP) return false;
  return null;
}

// The stems of a list / filter / permission card (JS `\b` and `\w` are ASCII, so the Russian stems are bounded by
// letters of any script - the dead-Cyrillic class of v3.141.0 / v3.173.0).
const NEGATIVE_HINT_RE = /(?<![\p{L}\p{N}_])(?:list|filter|board|search|query|permission|rights|visib|\u0440\u043e\u043b\u044c|\u0441\u043f\u0438\u0441\u043e\u043a|\u0444\u0438\u043b\u044c\u0442\u0440|\u0434\u043e\u0441\u043a\u0430|\u043f\u0440\u0430\u0432\u0430|\u0432\u0438\u0434\u0438\u043c)[\p{L}\p{N}_]*/iu;

const finding = (code, severity, subject, detail) => ({ code, severity, subject, detail });

/** The card checked against reality: coded findings, in the order of the checks. Nothing is executed. */
export function lintCard(card, text, facts, { env = process.env, platform = process.platform, exists = null, workspaceRoot = null } = {}) {
  const c = card || {};
  const f = facts || {};
  const opts = { env, platform, workspaceRoot, russian: /^(?:ru(?:-[a-z0-9]+)*|rus|russian)$|русск/i.test(c.output_language ?? "") };
  const rendered = typeof text === "string" ? text : renderCard(c);
  const acceptance = Array.isArray(c.acceptance) ? c.acceptance : [];
  const allowed = Array.isArray(c.allowed_paths) ? c.allowed_paths : [];
  const forbidden = Array.isArray(c.forbidden_paths) ? c.forbidden_paths : [];
  opts.futurePrograms = new Set(allowed.map(splitCreate).filter(row=>row.create&&!path.posix.isAbsolute(row.path)&&!row.path.split("/").includes("..")).map(row=>row.path.replace(/^(?:\.\/)+/,"")));
  const out = [];

  if (!Array.isArray(c.what_to_do) || c.what_to_do.length === 0) out.push(finding("missing-section", "blocking", "WHAT TO DO", "the card says nothing to do"));
  if (acceptance.length === 0) out.push(finding("missing-section", "blocking", "ACCEPTANCE CRITERIA", "the card has no acceptance criterion"));
  // task-result-contract round 2: a response-only card writes nothing, so it owes no write-path section (a write path
  // on it is a conflict, see task-refine authorityFindings); every other card still names its paths.
  if (allowed.length === 0 && forbidden.length === 0 && c.result_type !== "response") out.push(finding("missing-section", "blocking", "ALLOWED PATHS", "the card names neither allowed nor forbidden paths"));

  // task-result-contract: a command is demanded only of a criterion a command verifies - every criterion of a legacy
  // (untyped) card, a change/mixed criterion without its own method, and an explicit `verification: command`. A
  // response or artifact criterion needs the content it is checked for instead (expected text, sections or a file).
  acceptance.forEach((a, i) => {
    const method = effectiveVerification(c, a);
    if (method === "command" && !a.command) out.push(finding("ac-without-command", "blocking", `AC${i + 1}`, `AC${i + 1} has no command: "${a.text}"`));
    if ((method === "response" || method === "artifact") && a.command) out.push(finding("ac-command-mismatch", "blocking", `AC${i + 1}`, `AC${i + 1} is ${method}-verified but carries the command \`${a.command}\`: a command cannot prove ${method} content`));
    if (method === "response" && !a.expected && !(a.sections ?? []).length) out.push(finding("ac-without-evidence", "blocking", `AC${i + 1}`, `AC${i + 1} names neither the expected content nor required sections: "${a.text}"`));
    if (method === "artifact" && !a.artifact) out.push(finding("ac-without-evidence", "blocking", `AC${i + 1}`, `AC${i + 1} is artifact-verified and names no artifact path`));
    if (method === "manual") out.push(finding("ac-manual", "warning", `AC${i + 1}`, `AC${i + 1} is checked by a person and will be reported not-verified`));
  });

  acceptance.forEach((a, i) => {
    if (!a.command) return;
    const problem = commandProblem(a.command, f, opts);
    // A report-only diagnostic can report an unavailable tool. Keep the finding visible without inventing a
    // new clarification/installation requirement; actual attempts and the separate report are still checked.
    const reportDiagnostic = c.result_type === "response" && a.verification === "command" && a.deliverable === "response" && a.origin === "human" && a.command_outcome === "report" && acceptance.some(row => effectiveVerification(c, row) === "response" && (row.expected || row.sections?.length));
    if (problem) out.push(finding("command-not-runnable", reportDiagnostic ? "warning" : "blocking", `AC${i + 1}`, problem));
  });

  for (const entry of allowed) {
    const { path: p, create } = splitCreate(entry);
    // A containment limit is not evidence that a sandbox mount is missing.
    // Do not stat it or grant write authority by marking it (create).
    if(workspaceRoot) {
      const api=platform==="win32"?path.win32:path;
      const root=api.resolve(workspaceRoot),target=api.resolve(root,p),relative=api.relative(root,target);
      if(relative===".."||relative.startsWith(".."+api.sep)||api.isAbsolute(relative)||platform!=="win32"&&/^[a-z]:[\\/]/i.test(p)) {
        out.push(finding("path-outside-workspace","blocking",p,`\`${p}\` is outside the supported workspace scope; its existence was not checked`));
        continue;
      }
    }
    if (create) continue;
    if (knownExists(p, f, exists) === false) out.push(finding("start-file-missing", "blocking", p, `\`${p}\` does not exist and is not marked (create)`));
  }

  const forbiddenKeys = new Set(forbidden.map(pathKey));
  const contestedKeys = new Set();
  for (const entry of allowed) {
    const { path: p } = splitCreate(entry);
    const key = pathKey(p);
    if (!forbiddenKeys.has(key) || contestedKeys.has(key)) continue;
    contestedKeys.add(key);
    out.push(finding("contested-path", "blocking", p, `\`${p}\` is both allowed and forbidden`));
  }

  const parsed = parseBack(rendered);
  const parsedKeys = new Set(parsed.forbidden.map(pathKey));
  const extra = [...parsedKeys].filter((k) => !forbiddenKeys.has(k));
  const missing = [...forbiddenKeys].filter((k) => !parsedKeys.has(k));
  const contestedOpen = parsed.contested.filter((p) => !contestedKeys.has(pathKey(p)));
  const sides = [];
  if (extra.length) sides.push(`the rendered text forbids what the card does not: ${extra.join(", ")}`);
  if (missing.length) sides.push(`the card forbids what the rendered text does not: ${missing.join(", ")}`);
  if (contestedOpen.length) sides.push(`the rendered text both forbids and targets: ${contestedOpen.join(", ")}`);
  if (sides.length) out.push(finding("render-mismatch", "blocking", [...extra, ...missing, ...contestedOpen].join(", "), sides.join("; ")));

  if (!isContentCard(c) && acceptance.every((a) => !a.command) && !f.gate) out.push(finding("no-gate", "blocking", "ACCEPTANCE CRITERIA", "no acceptance criterion has a command and the workspace has no gate"));

  const prose = [...(Array.isArray(c.what_to_do) ? c.what_to_do : []), ...acceptance.map((a) => a.text || "")];
  if ((!Array.isArray(c.negative_cases) || c.negative_cases.length === 0) && prose.some((s) => NEGATIVE_HINT_RE.test(s))) {
    out.push(finding("no-negative-case", "warning", "NEGATIVE CASES", "the card names a list, filter or permission and has no negative case"));
  }
  return out;
}

const METHODS = { bugfix: "bugfix", tests: "tdd", optimize: "optimize", research: "research" };

/** How one criterion is verified: its own method, else `command` (legacy, change, mixed) or the card's content type. */
export function effectiveVerification(card, ac) {
  if (ac && typeof ac.verification === "string" && CARD_VERIFICATIONS.includes(ac.verification)) return ac.verification;
  const rt = card && card.result_type;
  if (rt === "response") return "response";
  if (rt === "artifact") return "artifact";
  return "command";
}

/** A typed card whose deliverable is content (a response or an artifact), not a change. */
const isContentCard = (c) => Boolean(c) && (c.result_type === "response" || c.result_type === "artifact");

/**
 * The run flags the card implies: `{ until, forbidden, method }`, plus `write` for a typed card.
 * task-result-contract (field report 2026-10-21): the workspace gate is a fallback for a CHANGE only - a description,
 * explanation, comparison or plan never inherits `npm test` because the repository happens to have one.
 */
export function deriveFlags(card, facts) {
  const c = card || {};
  const first = (Array.isArray(c.acceptance) ? c.acceptance : []).find((a) => a && a.command && effectiveVerification(c, a) === "command");
  const fallback = isContentCard(c) ? null : (facts && facts.gate && facts.gate.command) || null;
  const until = first ? first.command : fallback;
  const flags = {
    until,
    forbidden: Array.isArray(c.forbidden_paths) ? [...c.forbidden_paths] : [],
    method: METHODS[c.kind] ?? null,
  };
  if (typeof c.result_type === "string" && CARD_RESULT_TYPES.includes(c.result_type)) flags.write = c.result_type !== "response";
  return flags;
}
