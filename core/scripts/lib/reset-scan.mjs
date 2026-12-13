// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK BE2: the AZ2 soft directive ("reset new state in EVERY init path") is the last regularly-
// recurring class that a nudge can't fix — the agent resets a per-level variable in resetGame but not
// startLevel AND confabulates the claim ("Reset in startLevel() and resetGame()"). Like AW2→BD1, the
// reliable answer is a programmatic check, not the model's self-report: after a write run, compare the
// pre-run (HEAD) file against the current one and flag a state variable the run NEWLY resets in one of
// the two parallel init functions (full-restart vs level-start) but not the other. Structural net,
// same family as BA3 (disk-vs-accounting) and BD1 (keybind collisions).

import { stripCommentsAndStrings } from "./code-text.mjs";
import { captureSet } from "./regex-count.mjs";

// The two parallel init-function roles. A game resets per-restart state in one and per-level state in
// the other; per the recurring bug they do NOT call each other, so per-level state belongs in BOTH.
const RESTART_NAMES = ["resetGame", "newGame", "restartGame", "resetBoard", "initGame", "resetState"];
const LEVELSTART_NAMES = ["startLevel", "nextLevel", "initLevel", "loadLevel", "beginLevel", "startRound", "nextRound"];

// Values that read as "clear this state": 0, -1, [], {}, false, true, null, "" / '', and — FEEDBACK
// CH6 — a NAMED constant / cap (UPPER_SNAKE, e.g. `shiftCharges = SHIFT_CHARGES`). A reset to a named
// default is a legitimate reset; only matching literals missed it and produced a false omission.
const RESET_ASSIGN_RE =
  /(?:\bthis\s*\.\s*)?\b([A-Za-z_$][\w$]*)\s*=\s*(?:0|-1|\[\s*\]|\{\s*\}|false|true|null|""|''|[A-Z][A-Z0-9_]+)\s*(?:;|$|\n)/gm;

// Find the balanced `{ … }` body of a named function (handles `function name(){}`, `name(){}`,
// `name = function(){}`, `name = (…) => {}`, optional async). Returns the body text or null.
export function findFunctionBody(text, fnName) {
  if (typeof text !== "string" || !text) return null;
  const re = new RegExp(
    `\\b${fnName}\\b\\s*(?:=\\s*(?:async\\s*)?function\\b[^(]*|=\\s*(?:async\\s*)?)?\\([^)]*\\)\\s*(?:=>\\s*)?\\{`,
    "g"
  );
  const m = re.exec(text);
  if (!m) return null;
  // Brace-match from the `{` at the end of the match, ignoring braces inside strings.
  let i = m.index + m[0].length - 1; // index of the opening `{`
  let depth = 0;
  let inString = false;
  let quote = "";
  let escaped = false;
  for (; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) inString = false;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      inString = true;
      quote = ch;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        const start = text.indexOf("{", m.index + m[0].length - 1) + 1;
        return text.slice(start, i);
      }
    }
  }
  return null;
}

// The set of variables assigned a reset-like value in a function body.
export function extractResetVars(bodyText) {
  if (typeof bodyText !== "string" || !bodyText) return new Set();
  return captureSet(bodyText, RESET_ASSIGN_RE);
}

function firstPresent(text, names) {
  for (const name of names) {
    const body = findFunctionBody(text, name);
    if (body != null) return { name, body };
  }
  return null;
}

// Detect a state variable the run NEWLY resets in one parallel init function but not the other.
// Returns a sorted array of { var, resetIn, missingFrom }. Best-effort: returns [] unless BOTH a
// restart-style and a level-start-style init function are present in the current file, and they do
// not call each other (if one delegates to the other, resetting in one is enough — no omission).
// FEEDBACK CK4: numeric per-run accumulators (e.g. `boonShiftBonus += 2`, reset `= 0` only in the
// full-restart) are structurally identical to a real per-level leak (a numeric counter reset in one
// init path), so auto-suppressing them by shape would risk false negatives on genuine leaks. Instead,
// honor an explicit opt-out marker the operator can put on the variable: a `// per-run` comment on its
// declaration or reset line excludes it from the omission flag, without weakening detection elsewhere.
function perRunMarkedVars(rawText) {
  const vars = new Set();
  if (typeof rawText !== "string") return vars;
  for (const line of rawText.split(/\r?\n/)) {
    const ci = line.indexOf("//");
    if (ci < 0 || !/\bper-run\b/i.test(line.slice(ci))) continue;
    const idRe = /[A-Za-z_$][\w$]*/g;
    let m;
    while ((m = idRe.exec(line.slice(0, ci))) !== null) vars.add(m[0]);
  }
  return vars;
}

export function detectResetOmissions(beforeRaw, afterRaw) {
  // FEEDBACK BV3: strip comments/strings so a name inside one can't be read as a reset/declaration.
  const beforeText = stripCommentsAndStrings(beforeRaw);
  const afterText = stripCommentsAndStrings(afterRaw);
  // FEEDBACK CK4: read the opt-out markers from the RAW (un-stripped) text.
  const perRun = perRunMarkedVars(afterRaw);
  const restart = firstPresent(afterText, RESTART_NAMES);
  const levelStart = firstPresent(afterText, LEVELSTART_NAMES);
  if (!restart || !levelStart) return [];

  // If either init function calls the other, they are not independent — skip (no leak).
  const callsRe = (name) => new RegExp(`\\b${name}\\s*\\(`);
  if (callsRe(levelStart.name).test(restart.body) || callsRe(restart.name).test(levelStart.body)) {
    return [];
  }

  const afterRestart = extractResetVars(restart.body);
  const afterLevel = extractResetVars(levelStart.body);
  const beforeRestart = extractResetVars(findFunctionBody(beforeText, restart.name) ?? "");
  const beforeLevel = extractResetVars(findFunctionBody(beforeText, levelStart.name) ?? "");

  const skip = (v) => isBooleanModeFlag(afterText, v) || perRun.has(v);
  const omissions = [];
  for (const v of afterRestart) {
    if (!beforeRestart.has(v) && !afterLevel.has(v) && !skip(v)) {
      omissions.push({ var: v, resetIn: restart.name, missingFrom: levelStart.name });
    }
  }
  for (const v of afterLevel) {
    if (!beforeLevel.has(v) && !afterRestart.has(v) && !skip(v)) {
      omissions.push({ var: v, resetIn: levelStart.name, missingFrom: restart.name });
    }
  }
  return omissions.sort((a, b) => a.var.localeCompare(b.var));
}

// FEEDBACK CI2: a per-RUN/mode flag (e.g. `endlessMode = true/false`) is reset only in the full-restart
// init by design — resetting it per level would turn the mode off every level. It is NOT a per-level
// leak, so its asymmetry must not be flagged. Distinguish it from real leaking state: a mode flag is
// assigned a boolean and is never cleared to a numeric/empty value and never accumulated (the leaking
// per-level cases — hintTicks/runPath/magnetTicks/nearMiss — are numeric/array and ++/--/push'd).
function isBooleanModeFlag(text, name) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const assignsBoolean = new RegExp(`\\b${esc}\\s*=\\s*(?:true|false)\\b`).test(text);
  if (!assignsBoolean) return false;
  const clearedToEmpty = new RegExp(`\\b${esc}\\s*=\\s*(?:0|-1|\\[|\\{)`).test(text);
  const accumulated = new RegExp(`\\b${esc}\\s*(?:\\+\\+|--|[+\\-*/]=)|\\b${esc}\\s*\\.\\s*push\\s*\\(`).test(text);
  return !clearedToEmpty && !accumulated;
}

// FEEDBACK BL2: reset-omission detection only caught ASYMMETRY (reset in one init path, not the other).
// A counter reset in NEITHER path slips through — `magnetTicks` was reset in neither resetGame nor
// startLevel, so it would leak across levels, and BE2 had nothing to compare. Catch the high-confidence
// case: a NEW per-tick TIMER/COUNTER (decremented each frame) that no init path resets.
// A timer signal: the var is decremented (`x--`, `x -= n`, `x = x - n`, or `if (x>0) x--`).
function decrementedVars(text) {
  const vars = new Set();
  if (typeof text !== "string") return vars;
  const re = /\b([A-Za-z_$][\w$]*)\s*(?:--|-=\s*\d|=\s*\1\s*-)/g;
  let m;
  while ((m = re.exec(text)) !== null) vars.add(m[1]);
  return vars;
}

// MODULE-SCOPE declared names (let/const/var at brace depth 0). FEEDBACK BV3: a block-local counter
// like `let cleared = 0` inside a handler is NOT game state and must not be treated as an unreset
// module timer. Brace-depth is an approximation (object literals can inflate it) but reliably
// distinguishes a top-level state var from one declared inside a function body.
function moduleScopeDeclaredNames(text) {
  const names = new Set();
  if (typeof text !== "string") return names;
  const re = /\b(?:let|const|var)\s+([A-Za-z_$][\w$]*)|[{}]/g;
  let depth = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m[0] === "{") depth += 1;
    else if (m[0] === "}") depth = Math.max(0, depth - 1);
    else if (m[1] && depth === 0) names.add(m[1]);
  }
  return names;
}

// A NEW per-tick timer/counter the run added that no init path resets at all. Returns { var,
// missingFrom: 'any init path' }. Conservative: requires an init function to exist, the var to be
// newly declared this run AT MODULE SCOPE, decremented like a timer, and reset in NEITHER init body.
export function detectUnresetTimers(beforeRaw, afterRaw) {
  const beforeText = stripCommentsAndStrings(beforeRaw);
  const afterText = stripCommentsAndStrings(afterRaw);
  const restart = firstPresent(afterText, RESTART_NAMES);
  const levelStart = firstPresent(afterText, LEVELSTART_NAMES);
  const initBodies = [restart, levelStart].filter(Boolean);
  if (initBodies.length === 0) return [];

  const newVars = moduleScopeDeclaredNames(afterText);
  for (const v of moduleScopeDeclaredNames(beforeText)) newVars.delete(v);
  const timers = decrementedVars(afterText);
  const resetAnywhere = new Set();
  for (const init of initBodies) for (const v of extractResetVars(init.body)) resetAnywhere.add(v);

  const out = [];
  for (const v of newVars) {
    if (timers.has(v) && !resetAnywhere.has(v)) {
      out.push({ var: v, missingFrom: "any init path" });
    }
  }
  return out.sort((a, b) => a.var.localeCompare(b.var));
}

// Combined reset issues: asymmetric omissions (reset in one init, not the other) + new timers reset in
// none. Both shapes carry { var, missingFrom }; asymmetric ones also carry { resetIn }.
export function detectResetIssues(beforeText, afterText) {
  return [...detectResetOmissions(beforeText, afterText), ...detectUnresetTimers(beforeText, afterText)];
}
