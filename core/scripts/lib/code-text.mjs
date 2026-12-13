// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK BR3/BV3: every code scanner that runs a regex over raw source can be fooled by identifiers
// that appear only in a COMMENT or STRING — e.g. `decrementedVars` read `cleared` in the comment
// `// ---- Lifetime levels cleared ----` (the `----` tail looked like `cleared--`). The fix was first
// applied only to occupancy-scan; pulling it into a shared util and using it in EVERY scanner stops the
// same class from resurfacing one scanner at a time.
//
// A tokenizing scrub (not a regex) so a `//` or `/*` INSIDE a string isn't mistaken for a comment, and
// a quote inside a comment isn't mistaken for a string. Comments are always removed; strings are kept
// or removed per `dropStrings` — keybind-scan needs the string literals (key chars live in them), the
// others don't and are safer without them.
function scrub(code, dropStrings) {
  if (typeof code !== "string" || !code) return typeof code === "string" ? code : "";
  let out = "";
  let i = 0;
  const n = code.length;
  while (i < n) {
    const ch = code[i];
    const nx = code[i + 1];
    if (ch === "/" && nx === "/") {
      while (i < n && code[i] !== "\n") i += 1;
      out += " ";
      continue;
    }
    if (ch === "/" && nx === "*") {
      i += 2;
      while (i < n && !(code[i] === "*" && code[i + 1] === "/")) i += 1;
      i += 2;
      out += " ";
      continue;
    }
    // FEEDBACK DK3: a bare `/` here is either DIVISION or a REGEX LITERAL. scrub used to ignore regex
    // literals, so a quote inside one (`.replace(/"/g, …)`) was mistaken for a string start and swallowed
    // the rest of the file — every var/fn then looked unused (mass false positive across ALL scanners).
    // Recognise a regex literal by position (a `/` where a value is expected — after an operator/`(`/`,` or
    // a keyword) and skip over it so its inner quotes/`/` are never re-parsed.
    if (ch === "/") {
      const prevTrimmed = out.replace(/\s+$/, "");
      const prev = prevTrimmed.slice(-1);
      // A regex literal can only START where a value is expected: at the beginning, right after one of
      // these operators/openers, or after a keyword. Crucially `<` is NOT here, so an HTML close tag
      // (`</script>`) is treated as division (a literal slash), not a regex — else it would swallow the tag.
      const afterRegexPrev = prev === "" || "(,=:;!&|?{[".includes(prev);
      const afterKeyword = /\b(?:return|typeof|instanceof|in|of|new|delete|void|do|else|yield|await|throw|case)$/.test(prevTrimmed);
      if (afterRegexPrev || afterKeyword) {
        let j = i + 1;
        let inClass = false;
        let ok = false;
        while (j < n) {
          const c = code[j];
          if (c === "\\") { j += 2; continue; }
          if (c === "\n") break; // unterminated on this line → not a regex
          if (c === "[") inClass = true;
          else if (c === "]") inClass = false;
          else if (c === "/" && !inClass) { ok = true; break; }
          j += 1;
        }
        if (ok) {
          let k = j + 1;
          while (k < n && /[a-z]/i.test(code[k])) k += 1; // flags
          out += dropStrings ? " " : code.slice(i, k);
          i = k;
          continue;
        }
      }
      // division (or not a valid regex) — emit the slash literally
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < n) {
        if (code[j] === "\\") {
          j += 2;
          continue;
        }
        if (code[j] === ch) break;
        j += 1;
      }
      out += dropStrings ? " " : code.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (ch === "`") {
      // FEEDBACK DH (FP #3): a template literal's `${...}` interpolation is real CODE (a read/call), not
      // string text — `res.write(`data: ${payload}`)` USES `payload`. When dropping strings, blank the
      // literal text but KEEP the interpolation expressions, so a use inside `${...}` is still seen.
      let j = i + 1;
      let kept = "";
      while (j < n) {
        if (code[j] === "\\") {
          j += 2;
          continue;
        }
        if (code[j] === "`") break;
        if (code[j] === "$" && code[j + 1] === "{") {
          let depth = 1;
          let k = j + 2;
          while (k < n && depth > 0) {
            if (code[k] === "{") depth += 1;
            else if (code[k] === "}") depth -= 1;
            k += 1;
          }
          kept += ` ${code.slice(j + 2, k - 1)} `; // the expression inside ${...}
          j = k;
          continue;
        }
        j += 1;
      }
      out += dropStrings ? kept : code.slice(i, Math.min(j, n - 1) + 1);
      i = j + 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

// Remove comments only (string literals are preserved). For scanners that depend on string contents.
export function stripComments(code) {
  return scrub(code, false);
}

// Remove comments AND string/template literals. For scanners that only look at code structure.
export function stripCommentsAndStrings(code) {
  return scrub(code, true);
}
