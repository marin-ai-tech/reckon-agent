// SPDX-License-Identifier: AGPL-3.0-or-later
// Offline A/B for the P2/P5 activation gate (feedback AM2). Replays ONE fixed broad-read autonomous
// workload through several compaction variants and computes net-effective (cache-adjusted) tokens,
// modeling DeepSeek prefix caching (cache matches the message PREFIX from index 0; a mutated/dropped
// earlier message busts the cache for everything after it). Holding the workload fixed isolates the
// gate's effect — something live runs cannot do (the model varies the workload every run).
//
// Token estimate: chars/4 (consistent across variants, so comparisons are valid). DeepSeek bills a
// cache hit ~10x cheaper than a miss, so net-effective = miss + 0.1*cached.
//
// Run: node scripts/analysis/token-gate-ab.mjs
import { _internals } from "../lib/agent.mjs";

const { compactInFlightHistory, summarizeAndCompactHistory } = _internals;
const TOK = (s) => Math.ceil((typeof s === "string" ? s.length : 0) / 4);
const HIT_COST = 0.1;

// ---- fixed workload: a 34-turn broad-read autonomous run on a large file ----
// Two files: game.js (becomes the edit target late) and index.html (never edited -> non-target).
// Read sizes are realistic: whole-file reads are truncated to ~12KB in history; range reads are
// ~the slice size. A few duplicates (same path+range) and several non-target reads model the
// no-anchor localization sink.
function bigText(chars) { return "x".repeat(chars); }
const READ_WHOLE = bigText(12000); // a whole-file read of a large file (history-truncated)
const READ_OUTLINE = bigText(3200); // P4 outline of the same file
const READ_RANGE = bigText(2400); // a ~60-line range read
const SEARCH_OUT = bigText(1500); // a search_text result
const EDIT_OUT = bigText(300); // an edit_file result

// Each step: { tool, path, range, size }. ASSISTANT prose per turn is small.
function makeWorkload({ p4 }) {
  const whole = p4 ? READ_OUTLINE : READ_WHOLE;
  const steps = [];
  // turns 1-12: localization — broad reads of game.js (whole + ranges) + index.html, 3 duplicates.
  steps.push({ tool: "search_text", q: "pause", size: SEARCH_OUT });
  steps.push({ tool: "read_file", path: "game.js", size: whole });
  steps.push({ tool: "read_file", path: "index.html", size: whole });
  steps.push({ tool: "read_file", path: "game.js", range: "100-160", size: READ_RANGE });
  steps.push({ tool: "search_text", q: "overlay", size: SEARCH_OUT });
  steps.push({ tool: "read_file", path: "game.js", range: "800-860", size: READ_RANGE });
  steps.push({ tool: "read_file", path: "game.js", size: whole }); // duplicate whole read
  steps.push({ tool: "read_file", path: "index.html", size: whole }); // duplicate
  steps.push({ tool: "read_file", path: "game.js", range: "1500-1560", size: READ_RANGE });
  steps.push({ tool: "read_file", path: "game.js", range: "100-160", size: READ_RANGE }); // duplicate range
  steps.push({ tool: "read_file", path: "game.js", range: "2000-2060", size: READ_RANGE });
  steps.push({ tool: "search_text", q: "render", size: SEARCH_OUT });
  // turns 13-20: editing game.js (now the target) + re-reads of its regions + verify.
  for (let i = 0; i < 8; i += 1) {
    if (i % 2 === 0) steps.push({ tool: "read_file", path: "game.js", range: `${1800 + i * 20}-${1860 + i * 20}`, size: READ_RANGE });
    else steps.push({ tool: "edit_file", path: "game.js", size: EDIT_OUT });
  }
  // turns 21-34: more localization tail (broad reads again) to push history up.
  for (let i = 0; i < 14; i += 1) {
    steps.push({ tool: "read_file", path: "game.js", range: `${i * 90}-${i * 90 + 60}`, size: READ_RANGE });
  }
  return steps;
}

// AQ3: a "scattered many-hook" feature — a LONG run (~60 turns) that reads ~all of one big file to
// find ~10 hook sites and edits each. game.js is edited early, so its old reads become reclaimable.
function makeManyHookWorkload({ p4 }) {
  const whole = p4 ? READ_OUTLINE : READ_WHOLE;
  const steps = [{ tool: "search_text", q: "events", size: SEARCH_OUT }, { tool: "read_file", path: "game.js", size: whole }];
  for (let i = 0; i < 26; i += 1) {
    // localize the next hook site (range read), then wire it in (edit). ~10 edits, ~16 reads.
    steps.push({ tool: "read_file", path: "game.js", range: `${i * 80}-${i * 80 + 60}`, size: READ_RANGE });
    if (i % 3 === 0) steps.push({ tool: "edit_file", path: "game.js", size: EDIT_OUT });
    if (i % 7 === 0) steps.push({ tool: "search_text", q: `hook${i}`, size: SEARCH_OUT });
  }
  // verify tail
  for (let i = 0; i < 6; i += 1) steps.push({ tool: "read_file", path: "game.js", range: `${1000 + i * 50}-${1060 + i * 50}`, size: READ_RANGE });
  return steps;
}

function toolCallMsg(id, step) {
  const args = { };
  if (step.path) args.path = step.path;
  if (step.range) { const [s, e] = step.range.split("-"); args.start_line = Number(s); args.end_line = Number(e); }
  if (step.q) args.query = step.q;
  return { role: "assistant", content: `step`, tool_calls: [{ id, type: "function", function: { name: step.tool, arguments: JSON.stringify(args) } }] };
}

// Faithful local copy of the (reverted) P2/P5 augmentation, so the A/B can test it without
// shipping it. Dedup identical (path,range) reads + reclaim old non-edited/non-pending reads and
// old search_text, on top of the edited-file logic. Mutates `messages`.
function compactP2P5(messages, { gate, editedPaths, pendingPaths, prefixBoundary = 0, keepRecent = 3 }) {
  const idToInfo = new Map();
  for (const m of messages) if (m.role === "assistant") for (const c of m.tool_calls || []) {
    let p = "", r = "";
    try { const a = JSON.parse(c.function.arguments || "{}"); if (a.path) p = a.path; if (a.start_line != null || a.end_line != null) r = `${a.start_line ?? ""}-${a.end_line ?? ""}`; } catch {}
    idToInfo.set(c.id, { name: c.function.name, path: p, range: r });
  }
  const toolIdx = []; let toolBytes = 0;
  messages.forEach((m, i) => { if (m.role === "tool") { toolIdx.push(i); if (typeof m.content === "string") toolBytes += m.content.length; } });
  if (toolBytes <= gate) return;
  const cutoff = toolIdx.length - keepRecent;
  const lastReadByKey = new Map();
  for (const idx of toolIdx) { const info = idToInfo.get(messages[idx].tool_call_id); if (info?.name === "read_file" && info.path) lastReadByKey.set(`${info.path}|${info.range}`, idx); }
  // recent-N per edited file
  const readsByPath = new Map();
  for (const idx of toolIdx) { const info = idToInfo.get(messages[idx].tool_call_id); if (info?.name === "read_file" && info.path && editedPaths.has(info.path)) { if (!readsByPath.has(info.path)) readsByPath.set(info.path, []); readsByPath.get(info.path).push(idx); } }
  const kept = new Set();
  for (const [p, idxs] of readsByPath) { const n = pendingPaths.has(p) ? idxs.length : 5; for (const idx of idxs.slice(-n)) kept.add(idx); }
  for (let k = 0; k < cutoff; k += 1) {
    const idx = toolIdx[k]; if (idx < prefixBoundary) continue;
    const m = messages[idx]; if (typeof m.content !== "string" || m.content.length <= 600) continue;
    const info = idToInfo.get(m.tool_call_id); const name = info?.name;
    if (name === "read_file" && info.path) {
      if (lastReadByKey.get(`${info.path}|${info.range}`) !== idx) { m.content = "[dup read omitted]"; continue; }
      if (editedPaths.has(info.path)) { if (!kept.has(idx)) m.content = "[old read omitted]"; continue; }
      if (pendingPaths.has(info.path)) continue;
      m.content = "[non-target read omitted]"; continue;
    }
    if (name === "search_text") { m.content = "[old search omitted]"; continue; }
  }
}

// cache-adjusted cost of sending `arr` given the previously-sent `prev` (prefix match by message).
function ser(m) { return `${m.role}|${m.content}|${(m.tool_calls || []).map((c) => c.id + c.function.name + c.function.arguments).join(",")}`; }
function turnCost(arr, prev) {
  let cached = 0, i = 0;
  while (i < arr.length && i < prev.length && ser(arr[i]) === ser(prev[i])) { cached += TOK(arr[i].content) + TOK((arr[i].tool_calls || []).map((c) => c.function.arguments).join("")); i += 1; }
  let total = 0; for (const m of arr) total += TOK(m.content) + TOK((m.tool_calls || []).map((c) => c.function.arguments).join(""));
  return { total, cached, miss: total - cached };
}

// Replay the workload under a variant, return totals.
function replay({ p4, gate, p6, p6Trigger = 300_000, workload = "default" }) {
  const steps = workload === "manyhook" ? makeManyHookWorkload({ p4 }) : makeWorkload({ p4 });
  const prefix = [
    { role: "system", content: bigText(4000) }, // system + directives (the cacheable prefix)
    { role: "user", content: "TASK: dim the playfield while paused (render-only)." }
  ];
  const prefixBoundary = 1;
  const messages = [...prefix];
  const editedPaths = new Set(), pendingPaths = new Set();
  let totalInput = 0, totalCached = 0, netEffective = 0;
  let prevSent = [];
  steps.forEach((step, t) => {
    const id = `c${t}`;
    messages.push(toolCallMsg(id, step));
    messages.push({ role: "tool", tool_call_id: id, content: step.size });
    // edit_file marks game.js edited/pending from then on (M2: its reads are preserved).
    if (step.tool === "edit_file" && step.path) { editedPaths.add(step.path); pendingPaths.add(step.path); }
    // apply compaction at the START of the NEXT request (i.e., now, before "sending").
    if (gate === "base") {
      compactInFlightHistory(messages, 3, { editedPaths, pendingPaths, prefixBoundary, minTotalBytes: 200_000 });
    } else if (gate !== "none") {
      compactP2P5(messages, { gate, editedPaths, pendingPaths, prefixBoundary });
    }
    if (p6) summarizeAndCompactHistory(messages, { prefixBoundary, plan: [], triggerBytes: p6Trigger });
    const c = turnCost(messages, prevSent);
    totalInput += c.total; totalCached += c.cached; netEffective += c.miss + HIT_COST * c.cached;
    prevSent = messages.map((m) => ({ ...m }));
  });
  return { totalInput, totalCached, netEffective: Math.round(netEffective), cachePct: Math.round((100 * totalCached) / totalInput) };
}

const variants = [
  { name: "none (no in-flight compaction)", gate: "none", p6: false },
  { name: "base: edited-only @200K (shipped 0.39)", gate: "base", p6: false },
  { name: "base + P6", gate: "base", p6: true },
  { name: "P2/P5 @200K", gate: 200_000, p6: false },
  { name: "P2/P5 @100K", gate: 100_000, p6: false },
  { name: "P2/P5 @50K", gate: 50_000, p6: false },
  { name: "P2/P5 @20K", gate: 20_000, p6: false },
  { name: "P2/P5 @50K + P6", gate: 50_000, p6: true }
];

for (const p4 of [false, true]) {
  console.log(`\n=== Workload: P4 outline reads ${p4 ? "ON" : "OFF"} ===`);
  console.log("variant".padEnd(42), "totalInput".padStart(11), "cache%".padStart(7), "netEffective".padStart(13));
  for (const v of variants) {
    const r = replay({ p4, gate: v.gate, p6: v.p6 });
    console.log(v.name.padEnd(42), String(r.totalInput).padStart(11), `${r.cachePct}%`.padStart(7), String(r.netEffective).padStart(13));
  }
}

// AQ3: long "scattered many-hook" workload — does any compaction trigger cut net-effective here
// without the cache cost outweighing it? (P4 ON, the shipped reality.)
console.log(`\n=== AQ3 long many-hook workload (P4 ON, ~60 turns) ===`);
console.log("variant".padEnd(42), "totalInput".padStart(11), "cache%".padStart(7), "netEffective".padStart(13));
const longVariants = [
  { name: "base: edited-only @200K (shipped)", gate: "base", p6: false },
  { name: "P2/P5 @200K (shipped 0.40)", gate: 200_000, p6: false },
  { name: "P2/P5 @200K + P6@300K (shipped)", gate: 200_000, p6: true, p6Trigger: 300_000 },
  { name: "P2/P5 @200K + P6@200K", gate: 200_000, p6: true, p6Trigger: 200_000 },
  { name: "P2/P5 @200K + P6@150K", gate: 200_000, p6: true, p6Trigger: 150_000 },
  { name: "P2/P5 @100K + P6@150K", gate: 100_000, p6: true, p6Trigger: 150_000 }
];
for (const v of longVariants) {
  const r = replay({ p4: true, gate: v.gate, p6: v.p6, p6Trigger: v.p6Trigger, workload: "manyhook" });
  console.log(v.name.padEnd(42), String(r.totalInput).padStart(11), `${r.cachePct}%`.padStart(7), String(r.netEffective).padStart(13));
}
