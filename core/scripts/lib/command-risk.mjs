// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM jcode (`crates/jcode-command-risk`): assess a shell command by asking "WHAT would this destroy, and
// can it be undone" — over a TOKENIZED command with wrappers unwrapped and `-c` payloads recursed into — instead of
// matching regexes against the whole line.
//
// Ours is a flat list of ~20 regexes over the raw string (BLOCKED_COMMAND_PATTERNS). It encodes real policy and
// stays, but it can only see the shapes someone thought to write down, and the field runs on WINDOWS, where none of
// the destructive verbs are spelled the way those patterns expect:
//
//   * `rd /s /q C:\Projects\thing` and `del /s /q src\*` — the native cmd.exe forms; not one pattern matches them.
//   * `Remove-Item -Recurse -Force $HOME` — PowerShell; `rm -Recurse` too, since `rm` is an alias there.
//   * `rm --recursive --force /` — the long-flag spelling slips past `\brm\s+-[a-z]*r`, which needs the letters in
//     one dash-cluster.
//   * `rm -rf ~/../..` — lexically the home's parent; the pattern sees a bounded-looking path.
//
// The tiers below are ours, not jcode's, because we are NON-INTERACTIVE: they can raise `Confirm` and ask a human,
// while a run of ours has nobody to ask mid-tool-call. So an undecidable target (a glob, a variable, a pipe-fed
// list) is REFUSED with a message asking for an explicit path — the model can always name what it means to delete.

const WRAPPERS = new Set(["sudo", "doas", "env", "nice", "ionice", "nohup", "command", "stdbuf", "setsid", "time"]);
const WRAPPERS_WITH_VALUE = new Set(["timeout", "xargs"]); // `timeout 30 rm …`, `xargs -n1 rm …`
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "cmd", "cmd.exe", "powershell", "powershell.exe", "pwsh"]);

// Destructive verbs, by family. The question each answers is "does this remove or overwrite something that was
// there", not "is this command scary".
const DESTRUCTIVE = new Set([
  // POSIX
  "rm", "rmdir", "shred", "unlink", "truncate", "mkfs", "fdisk", "parted",
  // Windows cmd.exe
  "del", "erase", "rd", "format", "diskpart",
  // PowerShell (incl. its aliases for the same cmdlets)
  "remove-item", "ri", "rimraf", "clear-content", "clc", "remove-itemproperty"
]);
// Conditionally destructive: only with the flag that makes them delete.
const CONDITIONAL = {
  find: /(?:^|\s)-(?:delete|exec\s+rm\b)/i,
  git: /^\s*(?:clean\b.*-[a-z]*f|worktree\s+remove\b)/i,
  dd: /(?:^|\s)of=/i
};

const DEVICE_ALLOW = new Set(["/dev/null", "/dev/stdout", "/dev/stderr", "nul", "nul:"]);

/** Split a command line into its component commands (quote-aware): `;` `&&` `||` `|` `&` and newlines. */
export function splitCommandChain(command) {
  const s = String(command ?? "");
  const out = [];
  let current = "";
  let quote = null;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    const two = s.slice(i, i + 2);
    if (two === "&&" || two === "||") {
      out.push(current);
      current = "";
      i += 1;
      continue;
    }
    if (ch === ";" || ch === "|" || ch === "&" || ch === "\n") {
      out.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  out.push(current);
  return out.map((c) => c.trim()).filter(Boolean);
}

/** Quote-aware tokenizer. Quotes are stripped from the token but remembered as `quoted` for glob decisions. */
export function tokenizeCommand(command) {
  const s = String(command ?? "");
  const tokens = [];
  let current = "";
  let quote = null;
  let quoted = false;
  const push = () => {
    if (current !== "" || quoted) tokens.push({ text: current, quoted });
    current = "";
    quoted = false;
  };
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      quoted = true;
      continue;
    }
    if (/\s/.test(ch)) {
      push();
      continue;
    }
    current += ch;
  }
  push();
  return tokens;
}

/** Strip leading wrappers so the destructive verb underneath is the one we classify (`sudo`, `timeout 30`, …). */
export function unwrapWrappers(tokens) {
  let i = 0;
  while (i < tokens.length) {
    const head = tokens[i]?.text?.toLowerCase();
    const base = String(head ?? "").split(/[\\/]/).pop();
    if (WRAPPERS.has(base)) {
      i += 1;
      continue;
    }
    if (WRAPPERS_WITH_VALUE.has(base)) {
      i += 1;
      // skip the wrapper's own flags/values until the next bare word (the wrapped command)
      while (i < tokens.length && /^[-\d]/.test(tokens[i].text)) i += 1;
      continue;
    }
    break;
  }
  return tokens.slice(i);
}

const UNDECIDABLE_RE = /[*?[\]$`]|%[A-Za-z_][\w()]*%|\$\(|\$\{/;

/**
 * Lexical expansion + normalization — NO filesystem access, so a path that does not exist is still classified and
 * `rm -rf ~/../..` cannot hide behind a bounded-looking spelling (jcode's traversal-bypass note).
 */
export function expandLexically(rawPath, { home = "", workspaceRoot = "" } = {}) {
  let p = String(rawPath ?? "").replace(/\\/g, "/");
  const h = String(home ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (h) {
    p = p.replace(/^~(?=\/|$)/, h);
    p = p.replace(/\$\{HOME\}/g, h).replace(/\$HOME\b/g, h);
    p = p.replace(/%USERPROFILE%/gi, h).replace(/\$env:USERPROFILE/gi, h);
  }
  const isAbsolute = /^([A-Za-z]:)?\//.test(p);
  const base = String(workspaceRoot ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (!isAbsolute && base) p = `${base}/${p}`;
  // Normalize `.` and `..` lexically.
  const drive = /^([A-Za-z]:)/.exec(p)?.[1] ?? "";
  const rooted = /^([A-Za-z]:)?\//.test(p);
  const parts = [];
  for (const seg of p.slice(drive.length).split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return `${drive}${rooted ? "/" : ""}${parts.join("/")}`;
}

// Absolute paths whose destruction is never recoverable and never justified from a coding run. Windows entries
// matter most for us: the field runs cmd.exe, where the POSIX list means nothing.
const CATASTROPHIC_EXACT = new Set(["/", "/bin", "/boot", "/dev", "/etc", "/lib", "/lib64", "/opt", "/proc", "/root", "/sbin", "/srv", "/sys", "/usr", "/var"]);
// v3.194.0 (ENG-3 source probe): `users(?:/|$)` classified every project under C:/Users as the whole machine.
// Keep the Users root and each profile ROOT catastrophic; descendants still require workspace containment,
// and the explicit home/credential checks below remain absolute refusals.
const CATASTROPHIC_WIN_RE = /^[A-Za-z]:\/(?:$|windows(?:\/|$)|program files(?: \(x86\))?(?:\/|$)|programdata(?:\/|$)|users(?:\/[^/]+)?$)/i;
// Deleting anything INSIDE these is as damaging as deleting the directory (jcode: credential stores are recursive).
const CREDENTIAL_DIRS = [".ssh", ".gnupg", ".aws", ".kube", ".docker", ".config/gcloud"];

/**
 * What kind of target is this, for a destructive verb?
 *   "undecidable" — a glob, variable or substitution: the affected set is unknown before it runs
 *   "catastrophic" — the machine, the home, or a credential store
 *   "outside"      — a real path outside the workspace (our file tools already refuse to leave it)
 *   "bounded"      — inside the workspace, where the run's own checkpoints and git make it recoverable
 */
export function classifyTarget(rawPath, { workspaceRoot = "", home = "" } = {}) {
  const raw = String(rawPath ?? "");
  if (!raw) return "undecidable";
  if (DEVICE_ALLOW.has(raw.toLowerCase())) return "bounded";
  // EXPAND FIRST, then ask whether anything undecidable is left. The order used to be the other way round, so
  // `$HOME` / `${HOME}` / `%USERPROFILE%` — which expandLexically resolves exactly — were called "undecidable"
  // and never reached the home-directory check. Inside our own engine that was invisible: both tiers are refused,
  // so the outcome was identical, and a corpus that asserts "blocked" could not see it. It stops being invisible
  // the moment a tier carries a different consequence — the host Bash guard denies ONLY the catastrophic tier, so
  // `rm -rf $HOME` would have gone through it while `rm -rf ~` was stopped.
  const p = expandLexically(raw, { home, workspaceRoot });
  if (UNDECIDABLE_RE.test(p)) return "undecidable"; // a glob, an UNKNOWN variable, or a substitution survives
  const h = String(home ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  const base = String(workspaceRoot ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  const lower = p.toLowerCase();

  if (p === "" || p === "/") return "catastrophic";
  if (CATASTROPHIC_EXACT.has(lower)) return "catastrophic";
  if (CATASTROPHIC_WIN_RE.test(p)) return "catastrophic";
  if (/^\/dev\//.test(lower) && !DEVICE_ALLOW.has(lower)) return "catastrophic";
  if (h) {
    if (lower === h.toLowerCase()) return "catastrophic";
    for (const dir of CREDENTIAL_DIRS) {
      const cred = `${h}/${dir}`.toLowerCase();
      if (lower === cred || lower.startsWith(`${cred}/`)) return "catastrophic";
    }
  }
  // /tmp is a scratch space by definition — jcode treats temp deletions as safe, and so do we.
  if (/^\/(?:tmp|var\/tmp)(?:\/|$)/.test(lower)) return "bounded";
  if (base && (lower === base.toLowerCase() || lower.startsWith(`${base.toLowerCase()}/`))) {
    return lower === base.toLowerCase() ? "catastrophic" : "bounded"; // the workspace ROOT itself is not a target
  }
  return "outside";
}

function verbOf(tokens) {
  const head = tokens[0]?.text ?? "";
  return String(head).split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, "");
}

/** The arguments of a command that are TARGETS (flags and their obvious values dropped). */
function targetsOf(tokens, verb) {
  // `dd` names its target with `of=` and its SOURCE with `if=`; treating every `k=v` as a path both misses the
  // real target and invents fake ones.
  if (verb === "dd") {
    return tokens
      .slice(1)
      .map((t) => /^of=(.+)$/i.exec(t.text)?.[1])
      .filter(Boolean);
  }
  const out = [];
  for (const t of tokens.slice(1)) {
    const text = t.text;
    if (!text || text.startsWith("-") || text.startsWith("/")) {
      // `/s`, `/q` are cmd.exe FLAGS, not absolute paths — but a real POSIX path also starts with `/`, so only
      // treat a short alphabetic `/x` as a flag.
      if (/^\/[A-Za-z]$|^\/[A-Za-z]:?$/.test(text) || text.startsWith("-")) continue;
    }
    out.push(text);
  }
  return out;
}

/**
 * Assess one command line. Returns { blocked, level, reason, verb, target } — `blocked: false` means THIS layer
 * has nothing to say (the existing policy patterns still apply on top).
 */
export function assessCommandRisk(command, { workspaceRoot = "", home = "", depth = 0 } = {}) {
  for (const part of splitCommandChain(command)) {
    let tokens = unwrapWrappers(tokenizeCommand(part));
    if (tokens.length === 0) continue;
    const verb = verbOf(tokens);

    // A shell invocation is opaque: recurse into the `-c` / `/c` payload rather than guessing at the string.
    if (SHELLS.has(verb) && depth < 3) {
      const idx = tokens.findIndex((t) => /^(?:-c|\/c|\/k|-command|-encodedcommand)$/i.test(t.text));
      const payload = idx >= 0 ? tokens[idx + 1]?.text : null;
      if (payload) {
        const inner = assessCommandRisk(payload, { workspaceRoot, home, depth: depth + 1 });
        if (inner.blocked) return inner;
      }
      continue;
    }

    const conditional = CONDITIONAL[verb];
    const isDestructive = DESTRUCTIVE.has(verb) || (conditional && conditional.test(part.slice(verb.length)));
    if (!isDestructive) continue;

    const targets = targetsOf(tokens, verb);
    if (targets.length === 0) {
      // A destructive verb whose targets come from a pipe or a variable: the affected set cannot be checked.
      return {
        blocked: true,
        level: "undecidable",
        verb,
        target: null,
        reason:
          `\`${verb}\` was given no explicit target (its file list comes from a pipe, a variable or a glob), so what ` +
          "it would delete cannot be checked before it runs. Name the exact path(s) you mean to remove."
      };
    }
    for (const target of targets) {
      const level = classifyTarget(target, { workspaceRoot, home });
      if (level === "bounded") continue;
      const reason =
        level === "catastrophic"
          ? `\`${verb} ${target}\` targets the machine, your home directory or a credential store. This is never ` +
            "recoverable and never part of a coding task — it is refused outright."
          : level === "outside"
            ? `\`${verb} ${target}\` targets a path OUTSIDE the workspace, where nothing this run does is ` +
              "checkpointed or revertible. Work inside the workspace, or ask the operator to do it."
            : `\`${verb} ${target}\` has a target that cannot be resolved before it runs (a glob, a variable or a ` +
              "substitution), so the set of files it would destroy is unknown. Name the exact path(s).";
      return { blocked: true, level, verb, target, reason };
    }
  }
  return { blocked: false, level: "safe", reason: null, verb: null, target: null };
}

/**
 * The views of a command a PATTERN policy should be tested against.
 *
 * Found by the execpolicy-adopted rule examples (v3.42.0): `grep -n 'rm -rf' docs.md` was REFUSED, because the
 * pattern list matches anywhere in the raw line and a quoted argument is part of that line. Searching a repository
 * for the string "rm -rf" is ordinary work — our own docs contain it — so the rule was over-reaching.
 *
 * Dropping quoted text outright would open the opposite hole (`bash -c "sudo rm -rf /"` would go quiet), so the
 * views are: the command WITHOUT its quoted arguments, plus the payload of any shell `-c` (recursively), which is
 * the only place a quoted string is itself a command.
 */
export function policyViews(command, depth = 0) {
  const raw = String(command ?? "");
  // Blank the quoted spans IN PLACE — operators (`|`, `&&`, `;`) must survive, because rules like
  // `curl … | sh` describe a PIPELINE and splitting the chain would hide them from every view.
  let masked = "";
  let quote = null;
  const payloads = [];
  let current = "";
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
        payloads.push(current);
        current = "";
        masked += " ";
      } else {
        current += ch;
        masked += " ";
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      masked += " ";
      continue;
    }
    masked += ch;
  }
  if (quote) payloads.push(current); // unterminated quote — still worth inspecting
  const views = [masked];
  // A quoted string is only a COMMAND when a shell was told to run it; otherwise it is data (a grep pattern, a
  // commit message) and must not be judged as an instruction.
  if (depth < 3 && /(?:^|\s)(?:sh|bash|zsh|dash|ksh|fish|cmd(?:\.exe)?|powershell(?:\.exe)?|pwsh)\b/i.test(masked) &&
      /(?:^|\s)(?:-c|\/c|\/k|-Command|-EncodedCommand)(?:\s|$)/i.test(masked)) {
    for (const payload of payloads) views.push(...policyViews(payload, depth + 1));
  }
  return views;
}
