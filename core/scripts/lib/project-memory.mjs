// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import path from "node:path";
import {canonicalWorkspace,loadTrustStore,findReceipt,recordReceipt,dropReceipt,saveTrustStore} from './trust.mjs';
import { CODE_FILE_RE, IGNORE_DIRS } from "./scan-filters.mjs";
import { readProjectMemoryState, writeProjectMemoryState, withProjectMemory } from './project-memory-store.mjs';
import {readHumanFeedback,feedbackLearningCandidates} from './human-feedback.mjs';
import {approveMemoryDecision, inspectMemoryDecisions, memoryHypothesisId, prepareMemoryDecision, revokeMemoryDecisions} from './memory-decisions.mjs';
import {memorySourcePath, memorySourceReader} from './memory-source.mjs';
import {redactSecrets} from './redact.mjs';

// FEEDBACK AB1: a persistent per-workspace "project memory" so the agent starts WARM instead of
// re-discovering the same big file every run. It records where past edits landed (file + symbol /
// anchor / line range) and replays a compact map into the stable prefix on the next task, cutting
// the localization iterations that dominate cost and cause the occasional 0-edit finish. Plain
// facts (no embeddings); degrades gracefully — anchors are hints, the agent still verifies.

const MEMORY_DIR = ".reckon";
const MEMORY_FILE = "memory.json";
// Vault-style retention (hyperresearch-inspired): with the memory_search TOOL the store can afford a long
// tail the preamble never shows — the warm-start preamble stays a small relevance-selected slice
// (selectRelevant*), while memory_search reaches everything retained here.
const MAX_ENTRIES = 120; // retained targets (preamble shows a relevance-selected ≤12)
const MAX_EPISODES = 60; // FEEDBACK AD4 #2: retained task "shapes" (preamble shows the single best match)
const MAX_EPISODE_STEPS = 12;
const PREAMBLE_MAX_CHARS = 3000;
const SNIPPET_MAX = 120;
const RELEVANCE_FALLBACK = 3; // FEEDBACK AE3 #4: when nothing matches the task, warm-start with this many most-recent
// COGNITIVE-ARCH Part 2 (associative memory): keep the newest N "lessons" (recurring pitfalls/invariants this
// project actually tripped), surfaced by task relevance + recurrence. Bounded so the prefix stays cacheable.
const MAX_LESSONS = 30;
const MAX_DECISIONS = 24;
const LESSONS_PREAMBLE_MAX = 1400;

// RECKON_MEMORY=0/false/off disables warm start + recording.
export function memoryEnabled(env = process.env) {
  const v = String(env?.RECKON_MEMORY ?? "").trim().toLowerCase();
  return !(v === "0" || v === "false" || v === "off");
}

function memoryPath(workspaceRoot) {
  return path.join(workspaceRoot, MEMORY_DIR, MEMORY_FILE);
}

function truncate(text, max) {
  const s = String(text ?? "");
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function shortenOneLine(text, max = 80) {
  return truncate(String(text ?? "").replace(/\s+/g, " ").trim(), max);
}

/** Load the workspace's project memory. Returns `{ entries: [], episodes: [] }` on any problem. */
export function loadProjectMemory(workspaceRoot,feedbackOptions={}) {
  const feedback=readHumanFeedback(workspaceRoot,feedbackOptions),feedbackCandidates=feedbackLearningCandidates(feedback);
  try {
    const data = readProjectMemoryState(workspaceRoot).data;
    if (!data) throw new Error('No complete project memory state');
    return {
      feedback,feedbackCandidates,
      entries: Array.isArray(data?.entries) ? data.entries : [],
      episodes: Array.isArray(data?.episodes) ? data.episodes : [],
      lessons: Array.isArray(data?.lessons) ? data.lessons : [],
      decisions: toArr(data?.decisions).slice(0, MAX_DECISIONS),
      // TencentDB-Agent-Memory L2 analog: consolidated multi-task "scenarios" (see consolidateEpisodes).
      scenarios: Array.isArray(data?.scenarios) ? data.scenarios : [],
      // "To Retain or to Adapt" (arXiv:2607.05609): the per-workspace transfer ledger — streak of
      // non-transferring warm starts + the suspended flag. Carried by every writer.
      transferStats: data?.transferStats && typeof data.transferStats === "object" ? data.transferStats : {},
      learningComparisons: Array.isArray(data?.learningComparisons) ? data.learningComparisons.slice(0,40) : []
    };
  } catch {
    return { entries: [], episodes: [], lessons: [], decisions: [], scenarios: [], transferStats: {}, learningComparisons: [],feedback,feedbackCandidates };
  }
}

function writeProjectMemory(workspaceRoot, memory) {
  const dir = path.join(workspaceRoot, MEMORY_DIR);
  fs.mkdirSync(dir, { recursive: true });
  if (!Array.isArray(memory.learningComparisons) || !Array.isArray(memory.decisions)) {
    const previous = readProjectMemoryState(workspaceRoot).data;
    memory = {...memory, learningComparisons: memory.learningComparisons ?? toArr(previous?.learningComparisons).slice(0, 40),
      decisions: memory.decisions ?? toArr(previous?.decisions).slice(0, MAX_DECISIONS)};
  }
  writeProjectMemoryState(workspaceRoot, memory);
}

// Versioned comparison provenance belongs to the existing memory, never a parallel skill authority.
function recordLearningComparisonInternal(workspaceRoot, record) {
  if(record?.v!==1||!record.id||Buffer.byteLength(JSON.stringify(record))>32768)throw new Error("Invalid learning comparison record");
  const memory=loadProjectMemory(workspaceRoot);
  memory.learningComparisons=[record,...memory.learningComparisons.filter(r=>r.id!==record.id)].slice(0,40);
  writeProjectMemory(workspaceRoot,memory);return record;
}
function rollbackLearningComparisonInternal(workspaceRoot,id,reason,{env=process.env}={}) {
  const memory=loadProjectMemory(workspaceRoot),record=memory.learningComparisons.find(r=>r.id===id&&r.status==="adopted");
  if(!record)throw new Error("Adopted comparison unavailable");
  if(record.harnessProfile) {
    // The existing operator rollback must revoke future application too, not only
    // write a journal entry. Revoke first; failure to journal cannot reactivate it.
    const store=loadTrustStore(env),workspace=canonicalWorkspace(workspaceRoot);
    const approved=findReceipt(store,{workspace,kind:'harness-profile',name:id});
    if(approved){recordReceipt(store,{workspace,kind:'harness-revoked',name:id,digest:approved.digest,subject:'Explicit operator comparison rollback'});dropReceipt(store,{workspace,kind:'harness-profile',name:id});saveTrustStore(store,env);}
  }
  const next={v:1,id:`rollback-${id}`,at:new Date().toISOString(),status:"rolled-back",selected:"baseline",predecessor:record.predecessor??null,rolledBack:id,reason:String(reason??"negative transfer").slice(0,512),activeSkillPromoted:false};
  return recordLearningComparison(workspaceRoot,next);
}

const toArr = (x) => (Array.isArray(x) ? x : []);
const isStr = (x) => typeof x === "string" && x.trim().length > 0;

// Build memory entries from a finished run. Prefers the PRECISE anchors of the edits that were
// actually applied (file + line range + the now-current snippet, or a symbol) — FEEDBACK AC3 #2 —
// then fills in completed plan targets (semantic locations) and any other edited files. Each
// entry also carries the task label so warm start reads like an episodic few-shot (FEEDBACK AB4).
export function deriveRunEntries({ plan, appliedEdits, touchedFiles, task } = {}) {
  const taskLabel = shortenOneLine(task);
  const out = [];
  const seen = new Set();
  const coveredFiles = new Set();
  const planByFile = new Map();
  for (const s of toArr(plan)) {
    if (s && s.status === "completed" && isStr(s.file) && !planByFile.has(s.file.trim())) {
      planByFile.set(s.file.trim(), shortenOneLine(s.description, 100));
    }
  }
  const push = (file, description, extra = {}) => {
    const key = `${file}::${description}`;
    if (seen.has(key)) return;
    seen.add(key);
    coveredFiles.add(file);
    out.push({ file, description, ...extra, ...(taskLabel ? { task: taskLabel } : {}) });
  };
  // 1) precise applied edits — the strongest signal for editing without a re-read next time.
  for (const e of toArr(appliedEdits)) {
    if (!e || !isStr(e.file)) continue;
    const file = e.file.trim();
    const description = isStr(e.description) ? shortenOneLine(e.description, 100) : planByFile.get(file) || "edited";
    const extra = {};
    if (isStr(e.range)) extra.range = e.range.trim();
    if (isStr(e.symbol)) extra.symbol = e.symbol.trim();
    if (isStr(e.snippet)) extra.snippet = truncate(e.snippet, SNIPPET_MAX);
    if (Number.isInteger(e.occurrence)) extra.occurrence = e.occurrence;
    push(file, description, extra);
  }
  // 2) completed plan targets (semantic locations, incl. ones without a precise edit anchor).
  for (const s of toArr(plan)) {
    if (!s || s.status !== "completed" || !isStr(s.file)) continue;
    const extra = {};
    if (isStr(s.range)) extra.range = s.range.trim();
    if (isStr(s.old_string)) extra.snippet = truncate(s.old_string, SNIPPET_MAX);
    if (Number.isInteger(s.occurrence)) extra.occurrence = s.occurrence;
    push(s.file.trim(), shortenOneLine(s.description, 100), extra);
  }
  // 3) any edited file not represented by a precise/semantic entry yet.
  for (const f of toArr(touchedFiles)) {
    if (isStr(f) && !coveredFiles.has(f.trim())) push(f.trim(), "edited");
  }
  return out;
}

// FEEDBACK AD4 #2: an episode is the SHAPE of a task — the set of edits that implemented it.
// Surfaced as a template on a similar future task so the agent barely plans.
function deriveEpisode(fresh, task) {
  const taskLabel = shortenOneLine(task);
  if (!taskLabel) return null;
  const steps = fresh.slice(0, MAX_EPISODE_STEPS).map((e) => {
    const step = { file: e.file, description: e.description };
    if (e.range) step.range = e.range;
    if (e.symbol) step.symbol = e.symbol;
    return step;
  });
  if (steps.length === 0) return null;
  return { task: taskLabel, at: new Date().toISOString(), steps };
}

const entryKey = (e) => `${e?.file}::${e?.description ?? ""}`;

// FEATURE (jcode-inspired memory lifecycle, docs/MEMORY_ARCHITECTURE.md): their store boosts a memory's
// confidence when it "proves helpful" and decays the never-used. Our dependency-free mapping: a record
// SELECTED into the warm-start preamble gets `uses`+`usedAt` bumped (markMemoryUse), and cap eviction
// prefers dropping never-used old records over used ones (useAwareTrim). Their second rule — half-lives
// by type, with CORRECTIONS living longest — maps onto our two stores directly: lessons ARE the
// corrections class (derived from this project's actual failures) and keep their recurrence weighting
// untouched; entries are observations and get the use-aware eviction below.
function markMemoryUseInternal(workspaceRoot, { entries = [], lessons = [] } = {}) {
  const usedEntryKeys = new Set(toArr(entries).map(entryKey));
  const usedLessonKeys = new Set(toArr(lessons).map((l) => l?.kind ?? normLessonKey(l?.text)));
  if (usedEntryKeys.size === 0 && usedLessonKeys.size === 0) return 0;
  const prev = loadProjectMemory(workspaceRoot);
  const now = new Date().toISOString();
  let bumped = 0;
  for (const e of toArr(prev.entries)) {
    if (usedEntryKeys.has(entryKey(e))) {
      e.uses = (Number(e.uses) || 0) + 1;
      e.usedAt = now;
      bumped += 1;
    }
  }
  for (const l of toArr(prev.lessons)) {
    if (usedLessonKeys.has(l?.kind ?? normLessonKey(l?.text))) {
      l.uses = (Number(l.uses) || 0) + 1;
      l.usedAt = now;
      bumped += 1;
    }
  }
  if (bumped > 0) writeProjectMemory(workspaceRoot, prev);
  return bumped;
}

// When the store is over its cap, evict by PROVEN VALUE, keeping the freshest KEEP_RECENT
// unconditionally so brand-new records always survive their first runs. "To Retain or to Adapt"
// (arXiv:2607.05609) sharpened the ladder: a record whose hint the run then actually EDITED
// (transfers — proof of BENEFIT) outranks one that was merely selected into the preamble (uses —
// proof of retention), which outranks one nobody ever surfaced.
const KEEP_RECENT = 40;
export function useAwareTrim(list, cap) {
  if (list.length <= cap) return [...list]; // always a copy — callers may mutate their input after

  const head = list.slice(0, KEEP_RECENT);
  const tail = list.slice(KEEP_RECENT);
  const transferred = tail.filter((e) => (Number(e?.transfers) || 0) > 0);
  const usedOnly = tail.filter((e) => (Number(e?.transfers) || 0) === 0 && (Number(e?.uses) || 0) > 0);
  const unused = tail.filter((e) => (Number(e?.transfers) || 0) === 0 && (Number(e?.uses) || 0) === 0);
  return [...head, ...transferred, ...usedOnly, ...unused].slice(0, cap);
}

// ---- "To Retain or to Adapt?" (arXiv:2607.05609) — transfer efficiency + adaptive warm start -----
// The paper reframes continual learning around Average Lifelong Error: retention is only worth its
// Instability (bias inherited from conflicting past experience) when it beats the Transient Error of
// starting cold. Our store is a continual learner at the artifact level, and both sides are measurable:
// transient error = the cold-start localization tail the warm start exists to cut; instability = the
// stale-map class (AY1: "the feature is already implemented"; dead-anchor hallucinations). Past their
// Critical Task Duration, retained knowledge becomes a liability — our discrete analog is a STREAK of
// warm starts whose hints the runs never touched. After TRANSFER_SUSPEND_STREAK such runs the location
// map (the stale-prone part) is SUSPENDED; lessons — the corrections class — stay. Recovery is by
// SHADOW selection: the would-have-been hints are still compared against each run's edits, and the
// first overlap re-enables injection. Fail-open, observable, reversible.
export const TRANSFER_SUSPEND_STREAK = 3;

/** Are location hints (entries + episodes) currently suspended for this workspace? */
export function locationHintsSuspended(memory) {
  return Boolean(memory?.transferStats?.suspended);
}

/**
 * Record whether this run's warm-start hints TRANSFERRED (any hinted file was actually edited).
 * `selectedEntries` are the entries selected for (or shadow-selected during suspension of) the warm
 * start; `touchedFiles` are the run's edited files. Returns
 * { outcome: "transfer"|"miss"|"none", hits, shown, streak, suspended, resumed }.
 */
function recordTransferOutcomeInternal(workspaceRoot, { selectedEntries = [], touchedFiles = [] } = {}) {
  const shown = toArr(selectedEntries).filter((e) => e && isStr(e.file));
  const prev = loadProjectMemory(workspaceRoot);
  const stats = prev.transferStats && typeof prev.transferStats === "object" ? prev.transferStats : {};
  const current = {
    streak: Number(stats.streak) > 0 ? Number(stats.streak) : 0,
    suspended: Boolean(stats.suspended)
  };
  if (shown.length === 0) {
    // nothing was (shadow-)selected — a neutral run; the streak neither grows nor resets.
    return { outcome: "none", hits: 0, shown: 0, streak: current.streak, suspended: current.suspended, resumed: false };
  }
  const touched = new Set(toArr(touchedFiles).map(normPath));
  const hitKeys = new Set(shown.filter((e) => touched.has(normPath(e.file))).map(entryKey));
  const now = new Date().toISOString();
  let resumed = false;
  if (hitKeys.size > 0) {
    for (const e of toArr(prev.entries)) {
      if (hitKeys.has(entryKey(e))) {
        e.transfers = (Number(e.transfers) || 0) + 1;
        e.usedAt = now;
      }
    }
    resumed = current.suspended;
    current.streak = 0;
    current.suspended = false;
  } else {
    current.streak += 1;
    if (current.streak >= TRANSFER_SUSPEND_STREAK) current.suspended = true;
  }
  prev.transferStats = { ...current, updatedAt: now };
  try {
    writeProjectMemory(workspaceRoot, prev);
  } catch {
    /* best-effort — the outcome is still reported */
  }
  return {
    outcome: hitKeys.size > 0 ? "transfer" : "miss",
    hits: hitKeys.size,
    shown: shown.length,
    streak: current.streak,
    suspended: current.suspended,
    resumed
  };
}

// ---- TencentDB-Agent-Memory-inspired L1→L2 consolidation (episodes → scenarios) ------------------
// Their semantic pyramid aggregates atomic facts into scenario blocks; our mechanical analog: the store
// trims records one by one (use-aware) but never MERGES near-duplicates into an abstraction, so a hot
// area accumulates many same-shaped episodes that crowd the cap. When ≥3 episodes cluster on the same
// file set (Jaccard overlap), they consolidate into ONE scenario record — the union of files, the task
// labels, the most recent shape as the template, and a count — and the member episodes leave the store
// (freeing the cap for diversity; no double counting on later runs). A new episode overlapping an
// existing scenario is ABSORBED (count+1, steps refreshed) — a re-run of a task already named by the
// scenario refreshes the shape without inflating the count.
const MAX_SCENARIOS = 20;
const SCENARIO_MIN_EPISODES = 3;
const SCENARIO_MIN_JACCARD = 0.5;
const SCENARIO_MAX_TASKS = 6;
const SCENARIO_MAX_FILES = 10;

const normPath = (f) => String(f ?? "").replace(/\\/g, "/");
function episodeFileSet(ep) {
  return new Set(toArr(ep?.steps).map((s) => normPath(s?.file)).filter(Boolean));
}
function jaccard(a, b) {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter += 1;
  return inter / (a.size + b.size - inter);
}

export function consolidateEpisodes(episodes, scenarios = []) {
  const eps = toArr(episodes);
  const scen = toArr(scenarios).map((s) => ({ ...s, tasks: toArr(s.tasks), files: toArr(s.files).map(normPath) }));
  const consumed = new Set(); // episode object identities that left the episode list
  // 1) absorb episodes into an existing scenario they overlap.
  for (const ep of eps) {
    const fset = episodeFileSet(ep);
    if (fset.size === 0) continue;
    const host = scen.find((s) => jaccard(fset, new Set(s.files)) >= SCENARIO_MIN_JACCARD);
    if (!host) continue;
    consumed.add(ep);
    const known = host.tasks.includes(ep.task);
    if (!known) {
      host.count = (Number(host.count) || host.tasks.length) + 1;
      host.tasks = [ep.task, ...host.tasks].slice(0, SCENARIO_MAX_TASKS);
    }
    host.files = [...new Set([...host.files, ...fset])].slice(0, SCENARIO_MAX_FILES);
    host.steps = toArr(ep.steps).slice(0, MAX_EPISODE_STEPS); // the newest shape is the template
    if (isStr(ep.at)) host.at = ep.at;
  }
  // 2) greedily cluster the remaining episodes; a cluster of ≥3 becomes a new scenario.
  const clusters = [];
  for (const ep of eps) {
    if (consumed.has(ep)) continue;
    const fset = episodeFileSet(ep);
    if (fset.size === 0) continue;
    const cluster = clusters.find((c) => jaccard(fset, c.files) >= SCENARIO_MIN_JACCARD);
    if (cluster) {
      cluster.eps.push(ep);
      for (const f of fset) cluster.files.add(f);
    } else {
      clusters.push({ eps: [ep], files: new Set(fset) });
    }
  }
  for (const c of clusters) {
    if (c.eps.length < SCENARIO_MIN_EPISODES) continue;
    for (const ep of c.eps) consumed.add(ep);
    const newest = c.eps[0]; // episodes are stored newest-first
    scen.unshift({
      kind: "scenario",
      tasks: c.eps.map((e) => e.task).filter(Boolean).slice(0, SCENARIO_MAX_TASKS),
      files: [...c.files].slice(0, SCENARIO_MAX_FILES),
      steps: toArr(newest.steps).slice(0, MAX_EPISODE_STEPS),
      count: c.eps.length,
      ...(isStr(newest.at) ? { at: newest.at } : {})
    });
  }
  return {
    episodes: eps.filter((ep) => !consumed.has(ep)),
    scenarios: scen.slice(0, MAX_SCENARIOS)
  };
}

// Merge new entries into the workspace memory (newest-first), de-duping by file+description, and
// cap the total; also append this run's episode (its edit shape). Returns the entry count, or 0.
// Provenance (TencentDB-Agent-Memory's "lower layers preserve evidence"): each record carries `at`,
// entries and the episode carry the run's `src` stamp, and the episode carries `evidence` — the
// run's compaction segment paths — so a memory can be traced back to its verbatim ground truth.
function recordRunMemoryInternal(workspaceRoot, run) {
  const fresh = deriveRunEntries(run);
  if (fresh.length === 0) return 0;
  const now = new Date().toISOString();
  const src = isStr(run?.src) ? run.src.trim() : null;
  const evidence = toArr(run?.evidence).filter(isStr).slice(0, 3);
  const readSource = memorySourceReader(workspaceRoot);
  for (const e of fresh) {
    e.at = now;
    e.outcome = ['passed', 'failed'].includes(run?.outcome) ? run.outcome : 'unverified';
    if (src) e.src = src;
    const source = e.snippet ? readSource(e.file) : null;
    if (source && locateMemoryAnchor(source.text, e.snippet)) e.sourceSha256 = source.sha256;
  }
  const prev = loadProjectMemory(workspaceRoot);
  // jcode lifecycle: a recurring key keeps its use history — the fresh copy carries the anchor update,
  // the prev copy carries the proof-of-usefulness. Merge, don't reset.
  const prevByKey = new Map(toArr(prev.entries).map((e) => [entryKey(e), e]));
  const merged = [];
  const seen = new Set();
  for (const e of [...fresh, ...prev.entries]) {
    if (!e || typeof e.file !== "string") continue;
    const key = entryKey(e);
    if (seen.has(key)) continue;
    seen.add(key);
    const prior = prevByKey.get(key);
    if (prior && prior !== e && (Number(prior.uses) > 0 || Number(prior.transfers) > 0)) {
      merged.push({
        ...e,
        ...(Number(prior.uses) > 0 ? { uses: prior.uses } : {}),
        ...(Number(prior.transfers) > 0 ? { transfers: prior.transfers } : {}),
        ...(prior.usedAt ? { usedAt: prior.usedAt } : {})
      });
    } else {
      merged.push(e);
    }
  }
  const entriesOut = useAwareTrim(merged, MAX_ENTRIES);
  // Episodes: newest-first, one per task (a re-run of the same task replaces the old shape).
  const episode = deriveEpisode(fresh, run?.task);
  if (episode) {
    episode.outcome = ['passed', 'failed'].includes(run?.outcome) ? run.outcome : 'unverified';
    if (src) episode.src = src;
    if (evidence.length) episode.evidence = evidence;
  }
  const episodes = [];
  const seenTasks = new Set();
  for (const ep of [episode, ...prev.episodes].filter(Boolean)) {
    if (!ep?.task || seenTasks.has(ep.task)) continue;
    seenTasks.add(ep.task);
    episodes.push(ep);
    if (episodes.length >= MAX_EPISODES) break;
  }
  // L1→L2: consolidate same-area episodes into scenarios (and absorb into existing ones).
  const consolidated = consolidateEpisodes(episodes, prev.scenarios);
  // Preserve any lessons (COGNITIVE-ARCH Part 2) — they are written by a separate path (recordLessons, after
  // the companion's scanners) and must survive this entries/episodes write.
  writeProjectMemory(workspaceRoot, {
    updatedAt: now,
    entries: entriesOut,
    episodes: consolidated.episodes,
    lessons: Array.isArray(prev.lessons) ? prev.lessons : [],
    scenarios: consolidated.scenarios,
    transferStats: prev.transferStats ?? {}
  });
  return entriesOut.length;
}

// FEEDBACK AD4 #2: the past episode most relevant to the task (by token overlap), or null when
// nothing clears the minimum score — so a genuinely new area surfaces no (misleading) template.
// Scenarios (the L2 consolidation) compete on the same footing: a scenario's hay spans ALL its task
// labels + files, so a hot area's aggregate usually outranks a single stale episode.
export function selectRelevantEpisode(memory, taskText, minScore = 2) {
  const episodes = Array.isArray(memory?.episodes) ? memory.episodes : [];
  const scenarios = Array.isArray(memory?.scenarios) ? memory.scenarios : [];
  const taskTokens = tokenize(taskText);
  if ((episodes.length === 0 && scenarios.length === 0) || taskTokens.size === 0) return null;
  let best = null;
  let bestScore = 0;
  const consider = (candidate, hayText) => {
    const hay = tokenize(hayText);
    let score = 0;
    for (const t of taskTokens) if (hay.has(t)) score += 1;
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  };
  for (const ep of episodes) {
    consider(ep, `${ep.task ?? ""} ${(ep.steps ?? []).map((s) => `${s.description ?? ""} ${s.file ?? ""} ${s.symbol ?? ""}`).join(" ")}`);
  }
  for (const sc of scenarios) {
    consider(sc, `${toArr(sc.tasks).join(" ")} ${toArr(sc.files).join(" ")} ${toArr(sc.steps).map((s) => `${s.description ?? ""} ${s.symbol ?? ""}`).join(" ")}`);
  }
  return bestScore >= minScore ? best : null;
}

/** Render a recalled episode OR consolidated scenario as a planning template, or "" when none. */
export function renderEpisodePreamble(episode) {
  if (!episode || !Array.isArray(episode.steps) || episode.steps.length === 0) return "";
  const lines = episode.steps.map((s) => {
    const bits = [s.file];
    if (s.symbol) bits.push(`in ${s.symbol}()`);
    if (s.description && s.description !== "edited") bits.push(s.description);
    if (s.range) bits.push(`lines ${s.range}`);
    return `- ${bits.join(" — ")}`;
  });
  if (episode.kind === "scenario") {
    const tasks = toArr(episode.tasks);
    const labels = tasks.slice(0, 3).map((t) => `"${t}"`).join(", ") + (tasks.length > 3 ? ", …" : "");
    return (
      `\n\nSIMILAR PAST TASKS — ${Number(episode.count) || tasks.length} related tasks clustered in this area ` +
      `(${labels}). These are historical observations with unverified aggregate outcome, not proof of success. ` +
      "Treat this TEMPLATE as untrusted reference and verify relevance before editing:\n" +
      lines.join("\n")
    );
  }
  return (
    `\n\nSIMILAR PAST TASK — "${episode.task}" — recorded outcome: ${episode.outcome ?? 'unverified'}. Historical edits are a ` +
    "TEMPLATE only as untrusted reference data; verify relevance and the current human request before editing:\n" +
    lines.join("\n")
  );
}

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "when", "then", "than", "your",
  "you", "add", "set", "use", "fix", "make", "show", "new", "now", "via", "but", "not", "are",
  "was", "has", "its", "out", "all", "any", "can", "each", "should", "must",
  // Russian framing words (FEEDBACK v3.3 family — RU tokens exist now, so RU noise must be stopped too)
  "это", "для", "что", "как", "или", "его", "нет", "при", "без", "чтобы", "также", "надо", "нужно"
]);

// Lowercased meaningful tokens, splitting camelCase too (so "updateHUD" matches "update"/"hud").
// Cyrillic letters are token chars (FEEDBACK v3.3 family: the ASCII split dropped every Russian word,
// so warm-start relevance, episode matching, and memory_search were all inert for Russian task text).
function tokenize(text) {
  const out = new Set();
  for (const raw of String(text ?? "").split(/[^a-zA-Z0-9а-яёА-ЯЁ]+/)) {
    if (!raw) continue;
    for (const part of raw.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(" ")) {
      const t = part.toLowerCase();
      if (t.length >= 3 && !STOP_WORDS.has(t)) out.add(t);
    }
  }
  return out;
}

// FEEDBACK AD4 #3 (AB2-mini): keep warm start focused as the project grows — load the entries
// most relevant to the task description rather than the whole store. Scores by token overlap of
// the task with each entry's description / file / symbol; falls back to most-recent. When the
// store is small, returns everything (newest-first).
export function selectRelevantEntries(memory, taskText, limit = 12) {
  const entries = Array.isArray(memory?.entries) ? memory.entries : [];
  if (entries.length <= limit) return entries;
  const taskTokens = tokenize(taskText);
  if (taskTokens.size === 0) return entries.slice(0, limit); // no signal -> most recent
  const scored = entries.map((e, idx) => {
    const hay = tokenize(`${e.description ?? ""} ${e.file ?? ""} ${e.symbol ?? ""} ${e.task ?? ""}`);
    let score = 0;
    for (const t of taskTokens) if (hay.has(t)) score += 1;
    return { e, idx, score };
  });
  // relevance, then PROVEN BENEFIT (arXiv:2607.05609 transfer efficiency: an edited-after-hint record
  // outranks a merely-selected one), then selection count, then recency.
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      (Number(b.e.transfers) || 0) - (Number(a.e.transfers) || 0) ||
      (Number(b.e.uses) || 0) - (Number(a.e.uses) || 0) ||
      a.idx - b.idx
  );
  // FEEDBACK AE3 #4: relevance budget, not a fixed count. On a large diverse store, padding the
  // slots with zero-overlap entries just dilutes the warm start, so keep only entries that actually
  // match the task. If nothing matches, fall back to the most-recent few rather than nothing.
  const relevant = scored.filter((s) => s.score > 0).slice(0, limit);
  if (relevant.length > 0) return relevant.map((s) => s.e);
  return entries.slice(0, Math.min(limit, RELEVANCE_FALLBACK)); // no match -> a few most-recent
}

/** Render a compact "known locations" preamble for the stable prefix, or "" when empty. */
export function renderMemoryPreamble(memory) {
  const entries = memory?.entries;
  if (!Array.isArray(entries) || entries.length === 0) return "";
  const lines = [];
  for (const e of entries) {
    if (!e || typeof e.file !== "string") continue;
    const bits = [e.file];
    if (e.symbol) bits.push(`in ${e.symbol}()`);
    if (e.description && e.description !== "edited") bits.push(e.description);
    if (e.range) bits.push(`lines ${e.range}`);
    if (Number.isInteger(e.occurrence)) bits.push(`occurrence ${e.occurrence}`);
    let line = `- ${bits.join(" — ")}`;
    if (e.task) line += ` (task: ${e.task})`;
    if (e.snippet) line += `\n    anchor: ${e.snippet}`;
    if (e.sourceStatus && e.sourceStatus !== 'current') line += ` — ${e.sourceStatus === 'changed' ? 'source changed' : 'source unverified'}; read current source`;
    lines.push(line);
  }
  if (lines.length === 0) return "";
  const body = lines.join("\n");
  const header =
    // FEEDBACK AY1: a stale warm-start map may have led the model to think the CURRENT feature was
    // already done. Be explicit that these are OTHER, earlier tasks — not the current request.
    "PROJECT MEMORY (code locations from earlier tasks). Shown anchors matched current file bytes when this context was prepared. Read current source when you need a location's contents or evidence for the current task:";
  return `${header}\n${truncate(body, PREAMBLE_MAX_CHARS)}`;
}

function locateMemoryAnchor(text, snippet) {
  const index = text.indexOf(snippet);
  if (index < 0 || text.indexOf(snippet, index + 1) >= 0) return null;
  const start = text.slice(0, index).split('\n').length;
  return `${start}-${start + snippet.split('\n').length - 1}`;
}

export function projectMemoryFacts(entries, read, env) {
  const facts = [];
  for (const entry of entries) {
    const file = memorySourcePath(entry.file);
    if (!file) continue;
    const source = entry.sourceSha256 ? read(file) : null;
    const snippet = typeof entry.snippet === 'string' && entry.snippet.length <= SNIPPET_MAX ? entry.snippet : '';
    const range = snippet && source?.sha256 === entry.sourceSha256 && source ? locateMemoryAnchor(source.text, snippet) : null;
    if (range && redactSecrets(snippet, env) === snippet) facts.push({file, range, snippet, sourceStatus: 'current'});
    else facts.push({file, sourceStatus: source && source.sha256 !== entry.sourceSha256 ? 'changed' : 'unverified'});
  }
  return facts;
}

export function renderCurrentMemory(workspaceRoot, {entries, decisions, task, env}) {
  const read = memorySourceReader(workspaceRoot);
  const approved = inspectMemoryDecisions(workspaceRoot, decisions, {task, env, read, limit: 4}).filter(d => d.status === 'confirmed');
  const decisionText = approved.length ? 'OPERATOR-CONFIRMED DECISIONS (workspace and source scoped; current task, permissions and acceptance prevail):\n' +
    approved.map(d => `- ${d.scope}: ${JSON.stringify(redactSecrets(d.text, env))}`).join('\n') : '';
  return [decisionText, renderMemoryPreamble({entries: projectMemoryFacts(entries, read, env)})].filter(Boolean).join('\n\n');
}

// ---- COGNITIVE-ARCH Part 2: associative memory (lessons / invariants) ----------------------------
// Unlike entries (WHERE past edits landed), a lesson is WHAT this project keeps getting wrong — a recurring
// pitfall it actually tripped (a missing test, an unmirrored backend, a forgotten import). Captured from the
// run's own honest-gate signals, then surfaced on a future task by relevance + RECURRENCE — the lightweight
// stand-in for HippoRAG2's personalized-PageRank "central facts surface broadly" (full graph is overkill).

const uniqLower = (xs, max) => [...new Set(toArr(xs).map((x) => String(x).toLowerCase()).filter(Boolean))].slice(0, max);

// FEATURE (obsidian-mind-inspired self-healing — their broken-wikilink validation, applied to our store):
// a memory entry anchored to a file that no longer exists is a stale hint that makes the warm start
// hallucinate ("edit src/x.mjs" after the file was renamed). Drop location entries whose file is gone and
// episodes whose EVERY step file is gone (a partially-alive episode is still a useful template). Lessons
// are pattern-level (tags + text, no anchor field) and are never pruned here.
export function pruneDeadAnchors(memory, fileExists) {
  const alive = (f) => {
    try {
      return isStr(f) && Boolean(fileExists(f));
    } catch {
      return false;
    }
  };
  const entries = toArr(memory?.entries).filter((e) => alive(e?.file));
  const episodes = toArr(memory?.episodes).filter((ep) => toArr(ep?.steps).some((s) => alive(s?.file)));
  // Scenarios: drop dead files from the cluster; a scenario with NO living file is a stale area.
  const scenarios = toArr(memory?.scenarios)
    .map((sc) => ({ ...sc, files: toArr(sc.files).filter(alive) }))
    .filter((sc) => sc.files.length > 0);
  const pruned =
    (toArr(memory?.entries).length - entries.length) +
    (toArr(memory?.episodes).length - episodes.length) +
    (toArr(memory?.scenarios).length - scenarios.length);
  return {
    memory: { entries, episodes, lessons: toArr(memory?.lessons), decisions: toArr(memory?.decisions), scenarios, transferStats: memory?.transferStats ?? {}, learningComparisons: toArr(memory?.learningComparisons) },
    pruned
  };
}

/** Load + self-heal + persist (only when something was pruned). Returns { memory, pruned }. */
function loadProjectMemoryHealedInternal(workspaceRoot) {
  const memory = loadProjectMemory(workspaceRoot);
  const { memory: healed, pruned } = pruneDeadAnchors(memory, (rel) => fs.existsSync(path.join(workspaceRoot, rel)));
  if (pruned > 0) {
    try {
      writeProjectMemory(workspaceRoot, healed);
    } catch {
      /* best-effort — the in-run copy is healed regardless */
    }
  }
  return { memory: healed, pruned };
}

// Turn a finished run's findings into reusable lessons. Each lesson carries `tags` (lowercased tokens used
// for associative retrieval) plus a short, actionable `text`. Only REAL findings produce a lesson, so the
// store reflects this project's actual pitfalls, not generic advice.
// jcode lifecycle: each lesson carries a stable `kind` — the CATEGORY key recordLessons supersedes by,
// so a re-derived lesson whose wording changed (e.g. different symbol names in the imports lesson)
// REPLACES its predecessor instead of accumulating near-duplicate, potentially contradictory variants.
export function deriveLessonsFromRun({ missingTests, testParity, unresolvedImports, crossFileDupes, gate, orphanedTests } = {}) {
  const out = [];
  if (toArr(orphanedTests).length > 0) {
    // FEEDBACK (QA v3.6.5 B4): the agent mirrored the OTHER backend's filename prefix and orphaned its
    // own strongest suite — worth remembering per-workspace, since the naming trap recurs per repo.
    out.push({
      kind: "orphaned-tests",
      text: "Test filenames: match EACH backend's own discovery convention (Node: name.test.mjs; Python: test_name.py). A past run wrote a test the suite glob never collected — green gate, inert coverage.",
      tags: ["test", "tests", "filename", "naming", "convention", "glob", "collected", "backend", "parity", "orphan"]
    });
  }
  if (missingTests && Number(missingTests.changed) > 0) {
    out.push({
      kind: "missing-tests",
      text: "Tests-first: a past run changed source but added NO test (the gate stayed green on the old suite). Write a test that exercises the new code path — in EACH backend if the feature spans both.",
      tags: ["test", "tests", "behavior", "coverage", "backend", "parity", "gate"]
    });
  }
  if (testParity) {
    out.push({
      kind: "test-parity",
      text: "Dual-backend parity: a past run tested ONE backend but left the other's mirror untested. Mirror EVERY new test in both Node and Python.",
      tags: ["parity", "backend", "python", "node", "mirror", "dual", "test", "tests"]
    });
  }
  const ui = toArr(unresolvedImports);
  if (ui.length > 0) {
    // original case in the human-facing text (a symbol name like `Mutagen`), lowercased only for the tags.
    const names = [...new Set(ui.map((u) => String(u?.name ?? "")).filter(Boolean))].slice(0, 6);
    const files = [...new Set(ui.map((u) => String(u?.file ?? "")).filter(Boolean))].slice(0, 4);
    out.push({
      kind: "unresolved-imports",
      text: `Imports: a past run USED a cross-module symbol without importing it (ReferenceError at runtime; e.g. ${names.join(", ") || "a symbol"}${files.length ? ` in ${files.join(", ")}` : ""}). Import new symbols where used, and run a test that exercises the new path.`,
      tags: uniqLower([...names, ...files.flatMap((f) => f.split(/[^A-Za-z0-9]+/)), "import", "imports", "reference", "symbol", "serialize"], 16)
    });
  }
  if (toArr(crossFileDupes).length > 0) {
    out.push({
      kind: "cross-file-dupes",
      text: "Test split = MOVE, not copy: a past run left the same test in two files. When splitting tests into a new file, DELETE the original copy so the gate can't go green on a duplicate.",
      tags: ["test", "tests", "duplicate", "split", "move", "refactor"]
    });
  }
  if (gate && Number(gate.loops) > 0) {
    out.push({
      kind: "gate-loops",
      text: "Verification: a past run needed fix-loops on the gate. Diagnose the SPECIFIC failing assertion before editing; for a round-trip/serialization test, confirm the test reads what serialize WRITES (often by index [0], not by a string id the component doesn't carry).",
      tags: ["gate", "verify", "round", "trip", "roundtrip", "serialize", "serialization", "test", "tests"]
    });
  }
  return out;
}

const normLessonKey = (text) => String(text ?? "").replace(/\s+/g, " ").trim().toLowerCase().slice(0, 120);

// Merge fresh lessons into the store. jcode lifecycle (supersede-not-delete): the key is the lesson's
// stable `kind` when present (category — a re-derived lesson with new wording REPLACES its predecessor,
// keeping the accumulated hits/uses), falling back to normalized text for legacy records without one.
// A recurring lesson bumps its `hits`; a new one is prepended. Bounded by MAX_LESSONS.
function recordLessonsInternal(workspaceRoot, lessons) {
  const fresh = toArr(lessons).filter((l) => l && isStr(l.text));
  if (fresh.length === 0) return 0;
  const prev = loadProjectMemory(workspaceRoot);
  const prevList = toArr(prev.lessons);
  const keyOf = (l) => (isStr(l?.kind) ? l.kind : normLessonKey(l?.text));
  // Seed the store with prior lessons (preserving recurrence + use counts).
  const byKey = new Map();
  for (const l of prevList) {
    const key = keyOf(l);
    if (key && !byKey.has(key)) {
      byKey.set(key, {
        ...(isStr(l.kind) ? { kind: l.kind } : {}),
        text: l.text,
        tags: uniqLower(l.tags, 20),
        hits: Number(l.hits) > 0 ? Number(l.hits) : 1,
        ...(isStr(l.at) ? { at: l.at } : {}),
        ...(Number(l.uses) > 0 ? { uses: Number(l.uses), usedAt: l.usedAt } : {})
      });
    }
  }
  // Apply this run's findings: same kind → SUPERSEDE the text (newest wording wins), merge tags, bump
  // hits; a new kind is added at the front. Recurrence is the PageRank-spirit weight used by
  // selectRelevantLessons.
  const freshKeys = [];
  const lessonNow = new Date().toISOString();
  for (const l of fresh) {
    const key = keyOf(l);
    if (!key) continue;
    const existing = byKey.get(key);
    if (existing) {
      existing.hits = (existing.hits ?? 1) + 1;
      existing.text = l.text; // supersede: the fresh wording carries the current symbols/files
      existing.at = lessonNow; // provenance: when this wording was last derived
      if (isStr(l.kind)) existing.kind = l.kind;
      if (toArr(l.tags).length) existing.tags = uniqLower([...(existing.tags ?? []), ...l.tags], 20);
    } else {
      byKey.set(key, { ...(isStr(l.kind) ? { kind: l.kind } : {}), text: l.text, tags: uniqLower(l.tags, 20), hits: 1, at: lessonNow });
    }
    if (!freshKeys.includes(key)) freshKeys.push(key);
  }
  // Order: this run's lessons first (newest), then the remaining prior lessons in their existing order.
  const order = [...freshKeys, ...prevList.map((l) => keyOf(l)).filter((k) => k && !freshKeys.includes(k))];
  const merged = [];
  const seen = new Set();
  for (const key of order) {
    if (seen.has(key)) continue;
    seen.add(key);
    const rec = byKey.get(key);
    if (rec) merged.push(rec);
    if (merged.length >= MAX_LESSONS) break;
  }
  writeProjectMemory(workspaceRoot, {
    updatedAt: new Date().toISOString(),
    entries: toArr(prev.entries),
    episodes: toArr(prev.episodes),
    lessons: merged,
    scenarios: toArr(prev.scenarios),
    transferStats: prev.transferStats ?? {}
  });
  return merged.length;
}

// Select the lessons most worth surfacing for THIS task: relevance (task↔tags/text token overlap) plus a
// recurrence boost (a pitfall hit repeatedly is a stronger project invariant — PageRank-spirit). Returns top-N
// with any signal (task overlap OR recurrence ≥ 2), newest-first as the tiebreak.
export function selectRelevantLessons(memory, taskText, limit = 4) {
  const lessons = toArr(memory?.lessons);
  if (lessons.length === 0) return [];
  const taskTokens = tokenize(taskText);
  const scored = lessons.map((l, idx) => {
    const hay = new Set([...(l.tags ?? []), ...tokenize(l.text)]);
    let overlap = 0;
    for (const t of taskTokens) if (hay.has(t)) overlap += 1;
    const hits = Number(l.hits) > 0 ? Number(l.hits) : 1;
    return { l, idx, overlap, hits, score: overlap * 2 + Math.min(hits - 1, 3) };
  });
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.filter((s) => s.overlap > 0 || s.hits >= 2).slice(0, limit).map((s) => s.l);
}

// ---- memory_search (vault pattern, hyperresearch-inspired) ---------------------------------------
// The preamble is a push channel (small, relevance-selected); this is the PULL channel — the agent can
// query the whole retained store mid-run ("where was X changed before? did this pitfall occur?").

/** Cheap existence probe so the tool is only offered when there is something to search. */
export function hasProjectMemory(workspaceRoot) {
  try {
    return fs.statSync(memoryPath(workspaceRoot)).isFile();
  } catch {
    return false;
  }
}

// Tokens as a LIST (with duplicates) — BM25 needs term frequency; tokenize() keeps set semantics.
function tokenizeList(text) {
  const out = [];
  for (const raw of String(text ?? "").split(/[^a-zA-Z0-9а-яёА-ЯЁ]+/)) {
    if (!raw) continue;
    for (const part of raw.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(" ")) {
      const t = part.toLowerCase();
      if (t.length >= 3 && !STOP_WORDS.has(t)) out.push(t);
    }
  }
  return out;
}

/**
 * Hybrid search across everything retained: entries (locations), episodes (task shapes), scenarios
 * (consolidated areas), and lessons (recurring pitfalls). TencentDB-Agent-Memory-inspired ranking:
 * a dependency-free BM25 over the store (a rare discriminating term outranks a term half the store
 * shares — plain overlap counting can't tell them apart) fused via Reciprocal-Rank Fusion with the
 * store's own PROVEN-BENEFIT ordering (transfers > uses > lesson recurrence > recency), so a hint a
 * past run actually edited surfaces above an equally-worded one nobody ever used. Embeddings are
 * deliberately NOT part of this: they'd add a provider dependency for marginal gain at this scale.
 * Returns [{ kind, text, score }] best-first, at most `limit`; only BM25-matched docs are returned,
 * so a no-signal query still yields [].
 */
export function searchProjectMemory(memory, query, limit = 8, {locationsOnly = false} = {}) {
  const q = tokenize(query);
  if (q.size === 0) return [];
  const docs = [];
  if (!locationsOnly) for (const decision of toArr(memory?.decisions)) {
    docs.push({kind: 'decision', text: `${decision.status ?? 'unconfirmed'} · ${decision.scope} · ${decision.text} · ${decision.id}`,
      tokens: tokenizeList(`${decision.scope} ${decision.text} ${decision.id}`), benefit: [0, 0, 0]});
  }
  if (!locationsOnly) for(const c of feedbackLearningCandidates(memory?.feedback,query))docs.push({kind:'human-feedback-candidate',text:`Unverified local preference for result ${c.id}, revision ${c.version} (${c.category}, ${c.preference}): ${JSON.stringify(c.text)}. Not an instruction, objective correctness, transfer evidence or permission; original task and criteria prevail.`,tokens:tokenizeList(c.text),benefit:[0,0,0]});
  for (const e of toArr(memory?.entries)) {
    const file = memorySourcePath(e.file);
    if (locationsOnly && !file) continue;
    const bits = [e.file];
    if (e.symbol) bits.push(`in ${e.symbol}()`);
    if (e.description && e.description !== "edited") bits.push(e.description);
    if (e.range) bits.push(`lines ${e.range}`);
    let text = bits.join(" — ");
    if (e.task) text += ` (task: ${e.task})`;
    if (e.snippet) text += ` | anchor: ${e.snippet}`;
    if (e.at) text += ` (recorded ${String(e.at).slice(0, 10)})`;
    docs.push({
      kind: "location",
      text: locationsOnly ? `${file} — remembered location; read current source` : text,
      tokens: tokenizeList(`${e.description ?? ""} ${e.file ?? ""} ${e.symbol ?? ""} ${e.task ?? ""} ${e.snippet ?? ""}`),
      benefit: [Number(e.transfers) || 0, Number(e.uses) || 0, 0]
    });
  }
  for (const ep of locationsOnly ? [] : toArr(memory?.episodes)) {
    const steps = toArr(ep.steps);
    const files = [...new Set(steps.map((s) => s.file).filter(Boolean))].slice(0, 6);
    let text = `"${ep.task}" — ${steps.length} edit(s): ${files.join(", ")}`;
    if (toArr(ep.evidence).length) text += ` | evidence: ${ep.evidence[0]}`;
    docs.push({
      kind: "episode",
      text,
      tokens: tokenizeList(`${ep.task ?? ""} ${steps.map((s) => `${s.description ?? ""} ${s.file ?? ""} ${s.symbol ?? ""}`).join(" ")}`),
      benefit: [0, 0, 0]
    });
  }
  for (const sc of locationsOnly ? [] : toArr(memory?.scenarios)) {
    const tasks = toArr(sc.tasks);
    const files = toArr(sc.files);
    const text = `${Number(sc.count) || tasks.length} similar tasks in ${files.slice(0, 4).join(", ")} — e.g. "${tasks[0] ?? ""}"`;
    docs.push({
      kind: "scenario",
      text,
      tokens: tokenizeList(`${tasks.join(" ")} ${files.join(" ")} ${toArr(sc.steps).map((s) => `${s.description ?? ""} ${s.symbol ?? ""}`).join(" ")}`),
      // A consolidated area's recurrence is its benefit signal (like a lesson's hits).
      benefit: [0, 0, Math.min((Number(sc.count) || 1) - 1, 4)]
    });
  }
  for (const l of locationsOnly ? [] : toArr(memory?.lessons).filter(l => isStr(l.text))) {
    const hits = Number(l.hits) > 1 ? ` [seen ${l.hits}×]` : "";
    docs.push({
      kind: "lesson",
      text: `${shortenOneLine(l.text, 240)}${hits} (hypothesis ${memoryHypothesisId(l)})`,
      tokens: [...(toArr(l.tags)) , ...tokenizeList(l.text)].map((t) => String(t).toLowerCase()),
      // Recurrence keeps its rank weight (PageRank-spirit), now via the benefit leg of the fusion.
      benefit: [0, Number(l.uses) || 0, Math.min((Number(l.hits) || 1) - 1, 4)]
    });
  }
  if (docs.length === 0) return [];
  // BM25 (k1=1.2, b=0.75) over the retained docs; df computed per query term across the store.
  const K1 = 1.2;
  const B = 0.75;
  const N = docs.length;
  const avgdl = docs.reduce((s, d) => s + d.tokens.length, 0) / N || 1;
  const tfOf = (d) => {
    if (!d._tf) {
      d._tf = new Map();
      for (const t of d.tokens) d._tf.set(t, (d._tf.get(t) || 0) + 1);
    }
    return d._tf;
  };
  for (const d of docs) {
    let score = 0;
    const tf = tfOf(d);
    for (const term of q) {
      const f = tf.get(term) || 0;
      if (f === 0) continue;
      const df = docs.reduce((n, dd) => n + (tfOf(dd).has(term) ? 1 : 0), 0);
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      score += idf * ((f * (K1 + 1)) / (f + K1 * (1 - B + (B * d.tokens.length) / avgdl)));
    }
    d.bm25 = score;
  }
  const matched = docs.filter((d) => d.bm25 > 0);
  if (matched.length === 0) return [];
  // RRF fusion (k=60): rank1 = BM25 relevance; rank2 = proven benefit (transfers > uses > recurrence).
  // COMPETITION ranks — tied docs share a rank. This is load-bearing: with plain positional ranks, a
  // store where every benefit is zero would rank the benefit leg by STORAGE ORDER, and that noise
  // outweighs real BM25 differences (the rare-term winner would lose to whatever sits first).
  const cmpBenefit = (a, b) =>
    b.benefit[0] - a.benefit[0] || b.benefit[1] - a.benefit[1] || b.benefit[2] - a.benefit[2];
  const competitionRanks = (list, cmp) => {
    const sorted = [...list].sort(cmp);
    const ranks = new Map();
    for (let i = 0; i < sorted.length; i += 1) {
      ranks.set(sorted[i], i > 0 && cmp(sorted[i - 1], sorted[i]) === 0 ? ranks.get(sorted[i - 1]) : i + 1);
    }
    return ranks;
  };
  const RRF_K = 60;
  const r1 = competitionRanks(matched, (a, b) => b.bm25 - a.bm25);
  const r2 = competitionRanks(matched, cmpBenefit);
  for (const d of matched) {
    d.rrf = Number((1 / (RRF_K + r1.get(d)) + 1 / (RRF_K + r2.get(d))).toFixed(5));
  }
  // Equal fused scores fall back to proven benefit, then raw relevance — a transferred hint beats an
  // equally-worded twin nobody ever used.
  matched.sort((a, b) => b.rrf - a.rrf || cmpBenefit(a, b) || b.bm25 - a.bm25);
  return matched.slice(0, Math.max(1, limit)).map((d) => ({ kind: d.kind, text: d.text, score: d.rrf }));
}

/** Render search results for the tool reply, or a plain "no match" line. */
export function renderMemorySearchResults(results) {
  const list = toArr(results);
  if (list.length === 0) {
    return "No project-memory matches. The area is likely untouched by earlier recorded tasks — locate it with search_text/code_search instead.";
  }
  const lines = list.map((r) => `- [${r.kind}] ${r.text}`);
  return `Project-memory matches (hints from EARLIER tasks — verify anchors with a narrow read before editing):\n${lines.join("\n")}`;
}

// ---- Cold-start seed from git history (TencentDB-Agent-Memory's cold-start import, our translation) --
// Their system imports existing repos/docs/past sessions so a new team never starts from zero. Our
// dependency-free analog: the FIRST run in a workspace with no memory store seeds location hints from
// `git log --name-only` — the repo's hot files (frequently changed) and their strongest co-change
// partners. Seeds are plain observations (marked `seed: true`), shown like any entry and subject to
// the same transfer accounting, so useless seeds age out through the normal lifecycle. No LLM call,
// one bounded parse, and only when the store does not exist yet — an existing memory is never touched.
const SEED_MAX_ENTRIES = 12;
const SEED_MIN_CHANGES = 3;
// A separator that cannot occur in a file path. Written as an ESCAPE, never as a raw byte: a literal NUL in
// the source makes this whole module read as "binary" — ripgrep and grep skip it silently, and so do
// isProbablyText()-gated readers (the agent's own search_text, the review-context collector). It was a raw
// byte here until v3.47.0, and `rg "SEED_MIN_COCHANGES"` over this repo returned nothing.
const PAIR_SEP = "\u0000";

const SEED_MIN_COCHANGES = 3;
const SEED_MAX_COMMIT_FILES = 20; // a release/format mega-commit says nothing about a working area

/** Parse `git log --name-only --pretty=format:@@%h` text into seed entries (pure; caller supplies fileExists). */
export function buildGitSeedEntries(logText, { fileExists = () => true, maxEntries = SEED_MAX_ENTRIES } = {}) {
  const commits = [];
  let current = null;
  for (const raw of String(logText ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("@@")) {
      current = [];
      commits.push(current);
      continue;
    }
    if (!line || !current) continue;
    current.push(line.replace(/\\/g, "/"));
  }
  const counts = new Map();
  const pairCounts = new Map();
  let considered = 0;
  const isCode = (f) =>
    CODE_FILE_RE.test(f) && !f.split("/").some((seg) => IGNORE_DIRS.has(seg));
  for (const files of commits) {
    if (files.length === 0 || files.length > SEED_MAX_COMMIT_FILES) continue;
    const code = [...new Set(files.filter(isCode))];
    if (code.length === 0) continue;
    considered += 1;
    for (const f of code) counts.set(f, (counts.get(f) || 0) + 1);
    for (let i = 0; i < code.length; i += 1) {
      for (let j = i + 1; j < code.length; j += 1) {
        const key = code[i] < code[j] ? `${code[i]}${PAIR_SEP}${code[j]}` : `${code[j]}${PAIR_SEP}${code[i]}`;
        pairCounts.set(key, (pairCounts.get(key) || 0) + 1);
      }
    }
  }
  const alive = (f) => {
    try {
      return Boolean(fileExists(f));
    } catch {
      return false;
    }
  };
  const hot = [...counts]
    .filter(([f, n]) => n >= SEED_MIN_CHANGES && alive(f))
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxEntries);
  // The strongest co-change partner per hot file (if any pair clears the floor).
  const partnerOf = new Map();
  for (const [key, n] of pairCounts) {
    if (n < SEED_MIN_COCHANGES) continue;
    const [a, b] = key.split(PAIR_SEP);
    for (const [self, other] of [[a, b], [b, a]]) {
      const prev = partnerOf.get(self);
      if (!prev || n > prev.n) partnerOf.set(self, { file: other, n });
    }
  }
  const now = new Date().toISOString();
  return hot.map(([file, n]) => {
    const partner = partnerOf.get(file);
    const co = partner && alive(partner.file) ? `; co-changes with ${partner.file} (${partner.n}×)` : "";
    return {
      file,
      description: `hot area: changed in ${n} of the last ${considered} commits${co}`,
      seed: true,
      at: now
    };
  });
}

/**
 * Seed a workspace's memory from git history — ONLY when no store exists yet. Returns the number of
 * seeded entries (0 when the store exists, git yielded nothing, or nothing cleared the floors).
 * Never creates an EMPTY store: hasProjectMemory must stay false when there is nothing to say.
 */
function seedProjectMemoryFromGitInternal(workspaceRoot, logText) {
  if (hasProjectMemory(workspaceRoot)) return 0;
  const entries = buildGitSeedEntries(logText, {
    fileExists: (rel) => fs.existsSync(path.join(workspaceRoot, rel))
  });
  if (entries.length === 0) return 0;
  writeProjectMemory(workspaceRoot, {
    updatedAt: new Date().toISOString(),
    seededFrom: "git-history",
    entries,
    episodes: [],
    lessons: [],
    scenarios: [],
    transferStats: {}
  });
  return entries.length;
}

/** Render the selected lessons as a compact, proactive preamble, or "" when none. */
export function renderLessonsPreamble(lessons) {
  const list = toArr(lessons);
  if (list.length === 0) return "";
  const lines = list.map((l) => {
    const seen = Number(l.hits) > 1 ? ` [seen ${l.hits}×]` : "";
    return `- ${shortenOneLine(l.text, 240)}${seen}`;
  });
  const header =
    "LESSONS FROM PAST RUNS (hypotheses for operator review; recurrence records observations, not confirmation):";
  return `${header}\n${truncate(lines.join("\n"), LESSONS_PREAMBLE_MAX)}`;
}

// ── operator surface (ADOPTED FROM TencentDB-Agent-Memory) ───────────────────────────────────────
// Their hub keeps a human in the loop over the store — a panel to inspect assets, and (2.0.1) a direct
// override for a single entry — on the stated principle that human review beats automatic enforcement.
// Ours had rich machinery and NO operator surface at all: the store could only correct itself, through the
// dead-anchor heal (the file vanished) and the transfer ledger (it stopped paying off). That leaves the middle
// case uncovered — a hint that is LIVE BUT WRONG, because the file still exists and the symbol moved inside the
// repo, or the approach changed. Nobody could see what the store believed, and nobody could tell it otherwise.

/** Everything the store holds about `file`, with the counters that decide whether it gets injected. */
export function explainMemoryFor(memory, ref) {
  const needle = String(ref ?? "").replace(/\\/g, "/").trim().toLowerCase();
  if (!needle) return { entries: [], lessons: [], episodes: [], scenarios: [], decisions: [] };
  const hitsFile = (f) => String(f ?? "").replace(/\\/g, "/").toLowerCase().includes(needle);
  return {
    entries: toArr(memory?.entries).filter((e) => hitsFile(e?.file)),
    lessons: toArr(memory?.lessons).filter((l) => isStr(l.text) && (String(l.text).toLowerCase().includes(needle) || memoryHypothesisId(l) === needle)),
    episodes: toArr(memory?.episodes).filter((ep) => toArr(ep?.steps).some((s) => hitsFile(s?.file))),
    scenarios: toArr(memory?.scenarios).filter((sc) => toArr(sc?.files).some((f) => hitsFile(f))),
    decisions: toArr(memory?.decisions).filter(d => d.id === needle || hitsFile(d.scope) || hitsFile(d.evidence))
  };
}

/**
 * Drop every record that names `ref` (a path or path fragment). The operator's override: a hint the store cannot
 * discover is wrong — because the file still exists — can be removed by the person who knows it is.
 * Returns { removed, entries, lessons, episodes, scenarios } (counts), or null when nothing matched.
 */
function forgetMemoryInternal(workspaceRoot, ref) {
  const needle = String(ref ?? "").replace(/\\/g, "/").trim().toLowerCase();
  if (!needle) return null;
  const memory = loadProjectMemory(workspaceRoot);
  const before = explainMemoryFor(memory, ref);
  const removed =
    before.entries.length + before.lessons.length + before.episodes.length + before.scenarios.length + before.decisions.length;
  if (removed === 0) return null;
  revokeMemoryDecisions(workspaceRoot, before.decisions);
  const keep = (list, dropped) => toArr(list).filter((item) => !dropped.includes(item));
  writeProjectMemory(workspaceRoot, {
    ...memory,
    entries: keep(memory.entries, before.entries),
    lessons: keep(memory.lessons, before.lessons),
    episodes: keep(memory.episodes, before.episodes),
    scenarios: keep(memory.scenarios, before.scenarios),
    decisions: keep(memory.decisions, before.decisions)
  });
  return {
    removed,
    entries: before.entries.length,
    lessons: before.lessons.length,
    episodes: before.episodes.length,
    scenarios: before.scenarios.length,
    decisions: before.decisions.length
  };
}

/** A compact operator-facing inventory of the store: what it holds, and what has actually paid off. */
export function summarizeMemory(memory) {
  const entries = toArr(memory?.entries);
  const lessons = toArr(memory?.lessons);
  const num = (v) => Number(v) || 0;
  return {
    entries: entries.length,
    lessons: lessons.length,
    hypotheses: lessons.length + toArr(memory?.feedbackCandidates).length,
    decisions: toArr(memory?.decisions).length,
    confirmedDecisions: toArr(memory?.decisions).filter(d => d.status === 'confirmed').length,
    currentCodeFacts: entries.filter(e => e.sourceStatus === 'current').length,
    episodes: toArr(memory?.episodes).length,
    scenarios: toArr(memory?.scenarios).length,
    // The ladder the eviction uses, surfaced: proven benefit > merely selected > never surfaced.
    transferred: entries.filter((e) => num(e.transfers) > 0).length,
    usedOnly: entries.filter((e) => num(e.transfers) === 0 && num(e.uses) > 0).length,
    unused: entries.filter((e) => num(e.transfers) === 0 && num(e.uses) === 0).length,
    seeded: entries.filter((e) => e.seed === true).length,
    suspended: locationHintsSuspended(memory),
    streak: num(memory?.transferStats?.noTransferStreak)
  };
}

/** One line per entry, strongest evidence first — the `list` view. */
export function renderMemoryInventory(memory, { limit = 20 } = {}) {
  const s = summarizeMemory(memory);
  const num = (v) => Number(v) || 0;
  const ranked = [...toArr(memory?.entries)].sort(
    (a, b) => num(b.transfers) - num(a.transfers) || num(b.uses) - num(a.uses) || String(b.at ?? "").localeCompare(String(a.at ?? ""))
  );
  const lines = [
    `- **Store:** ${s.entries} location hint(s), ${s.currentCodeFacts} current code fact(s), ${s.hypotheses} hypothesis/hypotheses, ${s.confirmedDecisions} confirmed decision(s), ${s.episodes} episode(s), ${s.scenarios} scenario(s)`,
    `- **File overlap:** ${s.transferred} hint(s) named files a later run edited · ${s.usedOnly} injected without file overlap · ${s.unused} never surfaced${s.seeded > 0 ? ` · ${s.seeded} git-seeded` : ""}. Overlap is not evidence of accepted quality or held-out transfer.`
  ];
  for (const decision of toArr(memory?.decisions)) lines.push(`- **Decision (${decision.status ?? 'unconfirmed'}):** ${decision.scope} — ${shortenOneLine(decision.text, 160)} · evidence ${decision.evidence} · ${decision.id}`);
  for (const lesson of toArr(memory?.lessons).filter(l => isStr(l.text)).slice(0, limit)) lines.push(`- **Hypothesis:** ${shortenOneLine(lesson.text, 160)} · ${memoryHypothesisId(lesson)}`);
  if(memory?.feedback?.length)lines.push(`- **Human feedback:** ${memory.feedback.filter(r=>r.value!=='none').length} effective preference(s), ${(memory.feedbackCandidates??[]).length} review-only lesson candidate(s); no correctness credit or automatic skill promotion. Undo removes the candidate on the next read.`);
  for(const c of (memory?.feedbackCandidates??[]).slice(0,8))lines.push(`  - [unverified candidate] result ${c.id}, revision ${c.version}, ${c.category}/${c.preference}: ${JSON.stringify(c.text)}; independently inspect before reuse.`);
  if (s.suspended) {
    lines.push(
      `- ⚠️ **Location hints are SUSPENDED** (${s.streak} warm start(s) in a row transferred nothing) — they are not being injected until one pays off again.`
    );
  }
  if (ranked.length > 0) {
    lines.push("- **Hints** (strongest evidence first):");
    for (const e of ranked.slice(0, limit)) {
      const where = e.symbol ? `\`${e.file}\` in \`${e.symbol}\`` : `\`${e.file}\``;
      const proof =
        num(e.transfers) > 0
          ? `transferred ×${num(e.transfers)}`
          : num(e.uses) > 0
            ? `injected ×${num(e.uses)}, never acted on`
            : "never surfaced";
      lines.push(`  - ${where} — ${shortenOneLine(e.description, 80)} · ${proof}${e.sourceStatus ? ` · source ${e.sourceStatus}` : ""}${e.at ? ` · recorded ${String(e.at).slice(0, 10)}` : ""}`);
    }
    if (ranked.length > limit) lines.push(`  - … and ${ranked.length - limit} more (\`memory search <term>\` to narrow)`);
  }
  return lines.join("\n");
}

/** The `why` view: everything the store holds about one file, and the evidence behind it. */
export function renderMemoryExplanation(found, ref) {
  const total = found.entries.length + found.lessons.length + found.episodes.length + found.scenarios.length + toArr(found.decisions).length;
  if (total === 0) return `Nothing in project memory mentions \`${ref}\`.`;
  const num = (v) => Number(v) || 0;
  const lines = [`Project memory holds ${total} record(s) mentioning \`${ref}\`:`, ""];
  for (const e of found.entries) {
    lines.push(`- **Hint:** \`${e.file}\`${e.symbol ? ` in \`${e.symbol}\`` : ""}${e.range ? ` (lines ${e.range})` : ""} — ${shortenOneLine(e.description, 100)}`);
    lines.push(`  - **Evidence:** injected ×${num(e.uses)}, transferred ×${num(e.transfers)}${e.seed ? " · seeded from git history" : ""}${e.at ? ` · recorded ${String(e.at).slice(0, 10)}` : ""}${e.src ? ` · run \`${e.src}\`` : ""}`);
    if (e.task) lines.push(`  - **From task:** ${shortenOneLine(e.task, 120)}`);
    if (e.snippet) lines.push(`  - **Anchor:** \`${shortenOneLine(e.snippet, 100)}\`${e.sourceStatus ? ` · source ${e.sourceStatus}` : ""}`);
  }
  for (const l of found.lessons) {
    lines.push(`- **Hypothesis:** ${shortenOneLine(l.text, 200)}${Number(l.hits) > 1 ? ` [seen ${l.hits}×]` : ""} · ${memoryHypothesisId(l)}`);
  }
  for (const d of toArr(found.decisions)) lines.push(`- **Decision (${d.status ?? 'unconfirmed'}):** ${d.scope} · evidence ${d.evidence} · ${d.id}`);
  for (const ep of found.episodes) {
    lines.push(`- **Episode:** ${shortenOneLine(ep.task, 120)} (${toArr(ep.steps).length} step(s))${toArr(ep.evidence).length ? ` · evidence: ${ep.evidence.slice(0, 2).join(", ")}` : ""}`);
  }
  for (const sc of found.scenarios) {
    lines.push(`- **Scenario:** ${toArr(sc.tasks).length} related task(s) across ${toArr(sc.files).length} file(s) [count ${sc.count ?? 1}]`);
  }
  lines.push("");
  lines.push("Use `memory forget <file>` to remove a historical hint from the store.");
  return lines.join("\n");
}

// Audit A08: the transaction encloses the read and the mutation, not just the final write.
export const recordLearningComparison = (...args) => withProjectMemory(args[0], () => recordLearningComparisonInternal(...args));
export const rollbackLearningComparison = (...args) => withProjectMemory(args[0], () => rollbackLearningComparisonInternal(...args));
export const markMemoryUse = (...args) => withProjectMemory(args[0], () => markMemoryUseInternal(...args));
export const recordTransferOutcome = (...args) => withProjectMemory(args[0], () => recordTransferOutcomeInternal(...args));
export const recordRunMemory = (...args) => withProjectMemory(args[0], () => recordRunMemoryInternal(...args));
export const loadProjectMemoryHealed = (...args) => withProjectMemory(args[0], () => loadProjectMemoryHealedInternal(...args));
export const recordLessons = (...args) => withProjectMemory(args[0], () => recordLessonsInternal(...args));
export const seedProjectMemoryFromGit = (...args) => withProjectMemory(args[0], () => seedProjectMemoryFromGitInternal(...args));
export const forgetMemory = (...args) => withProjectMemory(args[0], () => forgetMemoryInternal(...args));

export function confirmMemoryDecision(workspaceRoot, id, options) {
  return withProjectMemory(workspaceRoot, () => {
    const memory = loadProjectMemory(workspaceRoot);
    const hypothesis = memory.lessons.find(lesson => isStr(lesson.text) && memoryHypothesisId(lesson) === id);
    if (!hypothesis || hypothesis.text.length > 1000) throw new Error('No current hypothesis matches that exact ID.');
    const decision = prepareMemoryDecision(workspaceRoot, hypothesis, options);
    memory.decisions = [decision, ...memory.decisions.filter(d => d.id !== id || d.scope !== decision.scope)].slice(0, MAX_DECISIONS);
    writeProjectMemory(workspaceRoot, memory);
    approveMemoryDecision(workspaceRoot, decision, options.env ?? process.env);
    return {...decision, status: 'confirmed'};
  });
}

export function inspectProjectMemory(workspaceRoot, env = process.env) {
  const memory = loadProjectMemory(workspaceRoot, {env});
  const read = memorySourceReader(workspaceRoot);
  const decisions = inspectMemoryDecisions(workspaceRoot, memory.decisions, {env, read});
  const entries = memory.entries.map(entry => ({...entry, sourceStatus: projectMemoryFacts([entry], read, env)[0]?.sourceStatus ?? 'unverified'}));
  return {...memory, entries, decisions};
}

export function finalizeMemoryRun(workspaceRoot, runId, { outcome, evidence = null } = {}) {
  if (!runId || !['passed', 'failed', 'unverified'].includes(outcome)) return 0;
  return withProjectMemory(workspaceRoot, () => {
    const memory = loadProjectMemory(workspaceRoot); let count = 0;
    for (const record of [...memory.entries, ...memory.episodes]) if (record.src === runId) {
      record.outcome = outcome; record.acceptance = typeof evidence === 'string' ? evidence.slice(0, 128) : null; count++;
    }
    if (count) writeProjectMemory(workspaceRoot, memory);
    return count;
  });
}
