// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (reviewer, ECM Java→Go port): "mTLS broken. `LoadX509KeyPair(path, path)` — the same file passed as
// both cert and key. In Java this is a keystore plus passwords."
//
// Unlike the other three defects that review found, this one needs NO oracle: it is visible from the target tree
// alone, in a single line, and no comparison with the source is required to see it. A call that hands the same
// expression to two different parameters is a copy-paste or a placeholder — and here it was the whole of mTLS,
// under a green `go build` and a green `go test`.
//
// IT REPORTS, IT NEVER HOLDS. `Point(n, n)` and `resize(size, size)` are legitimate, and a check that refused
// them would be arguing about style with a run that is probably right. Naming them costs one footer line and a
// reader decides in a second — which is the trade the fix-magnet advisory already makes.
//
// Precision, deliberately bought with under-collection:
//   * only argument lists with no nested parentheses and no newline — one line, unambiguous to split;
//   * only IDENTIFIER-shaped arguments (`certFile`, `cfg.Path`), never literals, so `max(0, 0)` is invisible;
//   * at least three characters, which is what keeps `Point(n, n)` and `rect(w, w)` out.
// Every one of those bounds hides some real defect. A quiet scanner that is believed beats a loud one that is
// muted, and the fix-magnet line already made that argument for this footer.
import { forEachMatch } from "./regex-count.mjs";

// A call whose argument list is flat: no nested call, no newline. `(?<![\w.$])` keeps `foo.bar(` from also
// matching as `bar(` — the callee is the whole dotted path.
const FLAT_CALL_RE = /(?<![\w.$])([A-Za-z_$][\w$.]*)[\t ]*\(([^()\n]*)\)/g;
const IDENTIFIER_ARG_RE = /^[A-Za-z_$][\w$.]*$/;

// Values that are the same by nature rather than by mistake, whatever their length.
const NEUTRAL = new Set(["nil", "null", "none", "true", "false", "undefined", "this", "self", "_"]);

// v3.143.0 — the harness measured the shape over 5.4M lines (one hit per 3 000–11 000 lines, so the muting
// failure mode is nowhere near) and found the dominant LEGITIMATE producer: a lookup whose default is its own
// key — `_ATTR2FIELD.get(name, name)`, "map it if known, else leave it alone". A standard idiom in Python with
// exact analogues in Java (`getOrDefault`), C# (`GetValueOrDefault`) and JS (`?? key`). Two arguments, a receiver
// that ends in one of those names: excluded by construction, which removes most of what the base rate is made of.
const LOOKUP_WITH_OWN_DEFAULT_RE = /(?:^|\.)(?:get|getOrDefault|GetValueOrDefault)$/;

/** `[{ call, arg, line }]` — one row per (call, repeated argument) pair found in `text`. */
export function repeatedArgCalls(text) {
  const src = String(text ?? "");
  const rows = [];
  const seen = new Set();
  forEachMatch(src, FLAT_CALL_RE, (m) => {
    const args = m[2].split(",").map((a) => a.trim());
    if (args.length < 2) return;
    if (args.length === 2 && LOOKUP_WITH_OWN_DEFAULT_RE.test(m[1])) return; // `.get(key, key)` — the key as its own default
    const counts = new Map();
    for (const a of args) {
      if (!IDENTIFIER_ARG_RE.test(a) || a.length < 3 || NEUTRAL.has(a.toLowerCase())) continue;
      counts.set(a, (counts.get(a) ?? 0) + 1);
    }
    for (const [arg, n] of counts) {
      if (n < 2) continue;
      const key = `${m[1]}|${arg}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ call: m[1], arg, line: src.slice(0, m.index).split("\n").length });
    }
  });
  return rows;
}

/**
 * The rows this run ADDED — a pre-existing `f(x, x)` is the repository's business, not the run's. Keyed by
 * call+argument rather than by line, so moving a line is not a new finding.
 */
export function detectAddedRepeatedArgs(before, after) {
  const had = new Set(repeatedArgCalls(before).map((r) => `${r.call}|${r.arg}`));
  return repeatedArgCalls(after).filter((r) => !had.has(`${r.call}|${r.arg}`));
}

/** One footer line, or null when there is nothing to say. */
export function repeatedArgNote(rows, { cap = 3 } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  if (list.length === 0) return null;
  const shown = list.slice(0, cap).map((r) => `\`${r.call}(… ${r.arg} … ${r.arg} …)\` (${r.file ?? "?"}:${r.line})`);
  const more = list.length > cap ? ` (+${list.length - cap} more)` : "";
  return (
    `ℹ️ Same argument passed twice in ${list.length} call(s) this run added: ${shown.join(", ")}${more}. ` +
    "Two parameters receiving one value is usually a copy-paste — the field case was " +
    "`LoadX509KeyPair(path, path)`, which built a TLS identity from one file and left mTLS broken under a green " +
    "build. Legitimate when the two really are the same value; check rather than assume."
  );
}
