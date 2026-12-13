// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM repowise (`repowise risk`, docs/layers/CHANGE_RISK.md) — and specifically from its NEGATIVE result,
// which is the most useful thing in that document. They built the full Kamei-style churn model (lines added/deleted,
// files touched, directory spread, churn entropy, author experience, logistic regression, 0–10 score) and then
// measured it honestly: on 47 "dangerous small change vs boring large change" pairs the score ranked correctly in
// ZERO pairs, while FIX DENSITY ALONE got 46 of 47. Their own words: the score "signals diff magnitude and spread,
// not danger", and lines-added alone reproduces the whole model within 0.12–0.16 points.
//
// So this module deliberately does NOT compute a risk score. It computes the one signal that measured well: which
// of the files this run touched are the files this repository keeps having to FIX — recency-weighted, ranked
// against the repository's own distribution. We already read `git log --name-only` for the memory cold start, so
// the data was in reach and the answer was not.
//
// The field case is exact: through the reckon-office campaign `ui_thread.py` broke in Z22, Z23, Z24 and Z25 in a
// row. Nothing in the run ever said "this file is where this project breaks — make sure your gate covers it".

const FIX_SUBJECT_RE =
  /(?:^|\s)(?:fix|fixes|fixed|hotfix|bugfix|patch)\b|\bbug\b|\bregression\b|\bcrash(?:es|ed)?\b|\bbroken\b|\bfaulty\b|(?:closes|fixes|resolves)\s+#\d+/i;
// The log is asked for these separators (see gitFixHistoryLog): a record and a field boundary that cannot
// appear inside a commit subject, so no subject can split a record.
export const RECORD_SEP = "\u0001";
export const FIELD_SEP = "\u0002";
const HALF_LIFE_DAYS = 180; // a fix from six months ago counts half as much as one from today
const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_RANKING_SAMPLE = 20; // files-with-fixes needed before a percentile means anything

/** Does this commit subject describe a FIX (as opposed to a feature, a refactor, docs, or a chore)? */
export function looksLikeFixCommit(subject) {
  const s = String(subject ?? "");
  // A conventional-commit type other than `fix` wins over a stray word in the description ("feat: fix the layout
  // gap" is a feature). Checked first so the broad word-match below cannot claim it.
  const conventional = /^\s*(\w+)(\([^)]*\))?!?:/.exec(s);
  if (conventional) return /^fix$/i.test(conventional[1]);
  return FIX_SUBJECT_RE.test(s);
}

/**
 * Parse `git log --name-only --pretty=format:%x01%ct%x02<subject>` output into per-file fix history.
 * Returns { files: Map<path, { fixes, weighted, lastAt }>, commits, fixCommits }.
 */
export function parseFixHistory(logText, { now = Date.now() } = {}) {
  const files = new Map();
  let commits = 0;
  let fixCommits = 0;
  for (const block of String(logText ?? "").split(RECORD_SEP)) {
    if (!block.trim()) continue;
    const [header, ...rest] = block.split("\n");
    const [tsRaw, subject] = header.split(FIELD_SEP);
    const ts = Number.parseInt(tsRaw, 10);
    if (!Number.isFinite(ts)) continue;
    commits += 1;
    const isFix = looksLikeFixCommit(subject);
    if (isFix) fixCommits += 1;
    const ageDays = Math.max(0, (now - ts * 1000) / DAY_MS);
    const weight = 0.5 ** (ageDays / HALF_LIFE_DAYS);
    for (const line of rest) {
      const file = line.trim().replace(/\\/g, "/");
      if (!file) continue;
      const prev = files.get(file) ?? { fixes: 0, weighted: 0, lastAt: 0, commits: 0 };
      // EVERY commit counts toward `commits`. That denominator is what separates a file this project keeps
      // FIXING from one that merely rides along with every commit — see the lift test in fixMagnets.
      files.set(file, {
        fixes: prev.fixes + (isFix ? 1 : 0),
        weighted: prev.weighted + (isFix ? weight : 0),
        lastAt: isFix ? Math.max(prev.lastAt, ts * 1000) : prev.lastAt,
        commits: prev.commits + 1
      });
    }
  }
  return { files, commits, fixCommits };
}

/**
 * The touched files that are this repository's own bug magnets: ranked against every file WITH a fix history, not
 * against an absolute threshold — "a lot of fixes" only means something relative to the repo it is in.
 * Returns [{ file, fixes, weighted, percentile, share }], strongest first, capped.
 */
export function fixMagnets(history, changedFiles, { minFixes = 2, minPercentile = 0.9, minLift = 1.5, max = 3 } = {}) {
  const files = history?.files;
  if (!(files instanceof Map) || files.size === 0) return [];
  const ranked = [...files.values()].filter((v) => v.fixes > 0).map((v) => v.weighted).sort((a, b) => a - b);
  const percentileOf = (weighted) => {
    let below = 0;
    for (const w of ranked) {
      if (w < weighted) below += 1;
      else break;
    }
    return ranked.length <= 1 ? 1 : below / (ranked.length - 1);
  };
  const out = [];
  for (const raw of Array.isArray(changedFiles) ? changedFiles : []) {
    const file = String(raw ?? "").replace(/\\/g, "/");
    const record = files.get(file);
    if (!record || record.fixes < minFixes) continue;
    const percentile = percentileOf(record.weighted);
    // A percentile over a handful of files is noise, not a ranking: in a young repository "the top 10% of the four
    // files that ever had a fix" is one arbitrary file. Below that sample size, minFixes + lift carry the decision.
    if (ranked.length >= MIN_RANKING_SAMPLE && percentile < minPercentile) continue;
    // LIFT: does this file appear in fix commits DISPROPORTIONATELY, or does it simply appear in every commit?
    // Our own repository makes the case: package.json, CHANGELOG.md and the plugin manifests are touched by every
    // release commit, so they top the raw fix count while carrying no signal at all — the same "a term in every
    // document discriminates nothing" intuition that BM25 encodes one layer down in the memory store.
    const fixShare = history.fixCommits > 0 ? record.fixes / history.fixCommits : 0;
    const allShare = history.commits > 0 ? (record.commits ?? record.fixes) / history.commits : 1;
    const lift = allShare > 0 ? fixShare / allShare : 0;
    if (lift < minLift) continue;
    out.push({
      file,
      fixes: record.fixes,
      commits: record.commits ?? record.fixes,
      weighted: Number(record.weighted.toFixed(2)),
      percentile: Number(percentile.toFixed(3)),
      lift: Number(lift.toFixed(2)),
      share: Number(fixShare.toFixed(3))
    });
  }
  return out.sort((a, b) => b.weighted - a.weighted).slice(0, max);
}

/** The advisory line. Says what the history is, and what to do about it — never a "risk score". */
export function renderFixMagnets(magnets, history) {
  const list = Array.isArray(magnets) ? magnets : [];
  if (list.length === 0) return null;
  const parts = list.map(
    (m) =>
      `\`${m.file}\` (${m.fixes} of the last ${history?.fixCommits ?? "?"} fix commits — ${m.lift}× more often than ` +
      `it appears in commits generally, top ${Math.round((1 - m.percentile) * 100) || 1}% of this repo)`
  );
  return (
    `⚠️ Bug magnet: this change touches ${parts.join(", ")}. These are the files this project keeps having to FIX, ` +
    "so make sure the exit gate actually exercises the behaviour you changed there — a green gate that never runs " +
    "this code is the cheapest way to add the next entry to that history. (History only; not a prediction, and not " +
    "a reason to avoid the file.)"
  );
}
