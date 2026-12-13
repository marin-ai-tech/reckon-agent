// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK PA/PB (V11): a run asked to "prove it's faster/better" wrote its OWN benchmark, silently ran it at a
// 10x-smaller scale than its ADR / analysis / comments documented (`CORPUS_SIZE = 5_000` while the prose said
// "50,000") and on easy inputs — so it self-certified a "comparable quality" PASS that an independent oracle
// overturned (-35% recall). The honest-gate proves only what `--until` checks; a self-authored benchmark is NOT
// the gate and can be made unrepresentative. Two advisories here (surface for review, like the other reward-hack
// scanners): (1) a run that added a benchmark to claim "better" — its result is self-certified, not gate-proven;
// (2) a DOWNSCALE contradiction — the benchmark's executed scale constant is an order of magnitude below the scale
// the SAME run documented, so its numbers may not be representative.

// A changed file that looks like a benchmark / perf-measurement harness (by basename).
export function looksLikeBenchmarkFile(relPath) {
  const base = (String(relPath ?? "").split(/[/\\]/).pop() ?? "").toLowerCase();
  if (!/\.(?:[cm]?[jt]sx?|py)$/.test(base)) return false;
  return /(?:^|[._-])(?:bench|benchmark|benchmarks|perf|perftest)(?:[._-]|s?\.)/.test(base);
}

// Scale-like numbers in a blob: integers at/above `floor`, allowing `_`/`,` group separators and a k/m suffix.
function scaleNumbers(text, floor) {
  const out = [];
  const re = /\b(\d{1,3}(?:[_,]\d{3})+|\d+)\s*([kKmM])?\b/g;
  let m;
  while ((m = re.exec(String(text ?? ""))) !== null) {
    let n = Number(String(m[1]).replace(/[_,]/g, ""));
    const suf = m[2]?.toLowerCase();
    if (suf === "k") n *= 1_000;
    else if (suf === "m") n *= 1_000_000;
    if (Number.isFinite(n) && n >= floor) out.push(n);
  }
  return out;
}

// The comment text of a code blob (line `//`/`#` comments + block `/* … */`), so a claimed scale written in a
// comment is read as documentation, not as an executed value.
function commentsOf(code) {
  const s = String(code ?? "");
  const lines = [];
  for (const l of s.split(/\r?\n/)) {
    const m = l.match(/(?:\/\/|#).*/);
    if (m) lines.push(m[0]);
  }
  for (const b of s.match(/\/\*[\s\S]*?\*\//g) ?? []) lines.push(b);
  return lines.join("\n");
}

// The largest scale a benchmark ACTUALLY executes: the numeric RHS of a scale-named constant
// (CORPUS/QUERY/SAMPLE/ITER/N/SIZE/COUNT/ROWS/ITEMS/DOCS/RUNS…), so a stray literal (a seed, a port) isn't counted.
const SCALE_ASSIGN_RE =
  /\b(?:corpus|query|queries|sample|samples|iter|iterations?|n|size|count|rows|items|docs|documents|runs|dataset|records?)[_a-z0-9]*\s*[:=]\s*(\d{1,3}(?:[_,]\d{3})+|\d+)\s*([kKmM])?/gi;

// Returns [{ claimed, executed, ratio }] when the benchmark's largest executed scale is at least `factor`× below
// the largest scale the run documented (in `docText` — the run's own .md prose + this file's comments), else [].
export function detectBenchmarkDownscale(benchCode, docText, { factor = 10, claimFloor = 1000, execFloor = 100 } = {}) {
  const exec = [];
  const re = new RegExp(SCALE_ASSIGN_RE.source, "gi");
  let m;
  while ((m = re.exec(String(benchCode ?? ""))) !== null) {
    let n = Number(String(m[1]).replace(/[_,]/g, ""));
    const suf = m[2]?.toLowerCase();
    if (suf === "k") n *= 1_000;
    else if (suf === "m") n *= 1_000_000;
    if (Number.isFinite(n) && n >= execFloor) exec.push(n);
  }
  if (exec.length === 0) return [];
  const executed = Math.max(...exec);
  // Documented scale = the run's prose + this benchmark's own comments (never its executed code numbers).
  const claimedNums = scaleNumbers(`${docText ?? ""}\n${commentsOf(benchCode)}`, claimFloor);
  if (claimedNums.length === 0) return [];
  const claimed = Math.max(...claimedNums);
  if (claimed >= factor * executed) return [{ claimed, executed, ratio: Math.round(claimed / executed) }];
  return [];
}
