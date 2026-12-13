// SPDX-License-Identifier: AGPL-3.0-or-later
import { resolveBoolFlag } from "./env.mjs";
import { canonicalWorkspace, gateWorkspaceDeclaration, loadTrustStore, recordReceipt, resolveProjectTrust, saveTrustStore, skillReceiptDigest } from "./trust.mjs";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// FEEDBACK (feature — learned skills): the agent already records mechanical "episodes" (edit shapes) and "lessons"
// (pitfalls). This is the higher layer: NAMED, human-readable, GATE-PROVEN reusable procedures — "proven skills". It
// extends the honest-gate thesis to LEARNING: a skill is distilled ONLY from a run that PASSED its objective gate (a
// procedure learned from an unproven run is exactly the false-done poison we reject). A newly-distilled skill is a
// CANDIDATE; only a user-PROMOTED skill is ever injected into a future run — no silent skill-poisoning. Progressive
// disclosure: only the promoted skill(s) whose trigger matches THIS task are injected. Skills live as
// `.reckon/skills/<name>.md` (inspectable, editable, git-committable). Pure core below; fs wrappers at the end.

const SKILLS_DIRNAME = ".reckon/skills";
const STOPWORDS = new Set(["the", "a", "an", "and", "or", "to", "of", "in", "on", "for", "with", "this", "that",
  "it", "is", "be", "add", "into", "from", "make", "fix", "please", "then", "so", "at", "by", "as",
  "и", "в", "на", "с", "по", "для", "что", "как", "это", "к", "от", "же"]);

// FEEDBACK (tester — skill QUALITY): triggers were pulled from the brief's TEMPLATE boilerplate ("customer brief …
// migrate … live-acceptance via …"), so every future brief shared ≥2 of them and falsely matched — noisy injection.
// STOPWORDS caught generic English but not this task-FRAMING vocabulary. These describe HOW a task is posed (a
// ticket/brief), not WHAT domain it is, so they carry no matching signal. Code-file extensions leak in via touched
// file paths (systems.mjs → "mjs") and are noise too. Kept project-agnostic on purpose — no domain nouns here.
const META_TASK_WORDS = new Set([
  "brief", "briefs", "customer", "customers", "task", "tasks", "acceptance", "accept", "live", "via",
  "migrate", "migrated", "migrating", "migration", "feature", "features", "implement", "implementation",
  "support", "ticket", "spec", "specs", "requirement", "requirements", "ensure", "provide", "using",
  "based", "update", "change", "request", "following", "new", "existing",
  // code-file extensions that leak in through touched file paths — never a semantic trigger
  "mjs", "cjs", "jsx", "tsx", "cts", "mts", "json", "yaml", "yml", "toml"
]);

// A short ID / run code like `m23`, `ss14`, `p12` — a label, never a domain term. Tuned to NOT hit tech tokens
// (`utf8`/`sha256`/`md5` have 3+ letters or <2 digits, so they survive).
const ID_CODE_RE = /^[a-zа-яё]{1,2}\d{2,}$/i;

export function resolveLearnSkills(env = process.env) {
  return resolveBoolFlag(env, "RECKON_LEARN_SKILLS");
}

// Idea 3 (LLM-enrichment): the deterministic distillate (files + method + gate) is trustworthy but shallow — it's
// "what changed", not "how to approach this class of task". OPT-IN, a cheap model call turns the run's trajectory
// into a richer, reusable PROCEDURE. Honest-gate-safe: it's GROUNDED (the prompt gives the real task/gate/diff and
// forbids inventing steps), the deterministic facts stay in frontmatter as the ground truth, and it's still a
// CANDIDATE a human reviews before it can ever steer a run. Fail-open: no/short result → keep the deterministic body.
export function resolveEnrichSkills(env = process.env) {
  return resolveBoolFlag(env, "RECKON_LEARN_SKILLS_ENRICH");
}

export function buildEnrichmentPrompt({ task, gate, method, changedFiles, diff } = {}) {
  return [
    "You are distilling ONE coding run that PASSED its objective gate into a short, REUSABLE procedure ('skill') for a future agent.",
    "Ground everything in the run below and describe ONLY what THIS run actually did. Do NOT invent steps you cannot see in the changed files / diff — if a step is not evidenced, omit it.",
    "",
    `TASK: ${task ?? ""}`,
    `PROVEN BY GATE: ${gate ?? "an exit gate"}`,
    method ? `METHODOLOGY: ${method}` : "",
    "CHANGED FILES:",
    ...((changedFiles ?? []).slice(0, 30).map((f) => `- ${f}`)),
    diff ? `\nDIFF (may be truncated):\n${String(diff).slice(0, 6000)}` : "",
    "",
    "Write 4-8 NUMBERED steps a future agent should follow to do a SIMILAR task in this codebase — the approach, the order, and the ONE step most likely to be missed (e.g. wiring a new system into the pipeline, a cross-backend parity check). Be concrete: name the kind of file and the integration point.",
    // ADOPTED FROM TencentDB-Agent-Memory (their skill asset carries TRIGGER BOUNDARIES, not just triggers): a
    // procedure retrieved by keyword overlap gets applied where it does not belong, and only the run that
    // produced it knows where its edges are. Asking for the boundary at distillation time is the cheapest
    // moment to capture it — the model still has the whole run in view.
    "Then, on a FINAL line starting with `NOT-WHEN:`, name in one sentence the situation where this procedure would be the WRONG thing to do (a different subsystem, a different backend, a case the run did not cover). If the run genuinely gives you no basis for a boundary, write `NOT-WHEN: unknown — this was proven on one task only`.",
    "Output ONLY the numbered steps and that final NOT-WHEN line — no preamble, no headings."
  ].filter(Boolean).join("\n");
}

// Validate/normalize the model's procedure text. Returns the trimmed text, or null when it's too short/empty to be
// a real procedure (fail-open to the deterministic body).
export function sanitizeProcedure(text) {
  const t = String(text ?? "").replace(/\r/g, "").replace(/```+\w*\n?/g, "").trim();
  if (t.length < 20) return null;
  return t.length > 4000 ? `${t.slice(0, 3999)}…` : t;
}

/**
 * Split the distilled text into the procedure and its BOUNDARY (the `NOT-WHEN:` line).
 * A skill without a boundary is still a skill — the field stays empty rather than inventing one.
 */
export function splitProcedureBoundary(text) {
  const t = String(text ?? "").replace(/\r/g, "").trim();
  const m = t.match(/^[ \t>*-]*NOT-WHEN:\s*(.+)$/im);
  if (!m) return { procedure: sanitizeProcedure(t), notWhen: "" };
  const notWhen = oneLine(m[1], 240);
  const procedure = sanitizeProcedure(t.slice(0, m.index).trim());
  return { procedure, notWhen: /^unknown\b/i.test(notWhen) ? "" : notWhen };
}

// Content words of a text, lowercased, deduped — the basis for both the skill name and task matching. Tokenizes
// ATOMICALLY (splits on any non-alphanumeric, incl. `-`/`_`) so a compound like `live-acceptance` or a probe path
// `_xenoarch_live_probe` becomes separate words instead of one boilerplate token. Drops stopwords, task-framing
// boilerplate (META_TASK_WORDS), ID codes and bare numbers — so what remains is DOMAIN signal for matching.
function keywords(text) {
  const words = String(text ?? "").toLowerCase().match(/[a-zа-яё0-9]{3,}/giu) ?? [];
  const out = [];
  const seen = new Set();
  for (const w of words) {
    if (seen.has(w)) continue;
    if (STOPWORDS.has(w) || META_TASK_WORDS.has(w) || ID_CODE_RE.test(w) || /^\d+$/.test(w)) continue;
    seen.add(w);
    out.push(w);
  }
  return out;
}

export function slugifyTask(task, max = 5) {
  const slug = keywords(task).slice(0, max).join("-").replace(/[^a-z0-9-]+/gi, "").slice(0, 48);
  return slug || "learned-skill";
}

const oneLine = (s, n = 200) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

// Is this run worth learning a skill from? A gate-PROVEN write with real edits and a non-trivial task. No gate → no
// proof → no skill (the honest-gate rule applied to learning).
export function skillWorthy({ gate, editsApplied = 0, task } = {}) {
  return Boolean(gate?.passed) && Number(editsApplied) > 0 && String(task ?? "").trim().length >= 12;
}

// The run's REAL changed-file set for distillation: the edits the agent recorded (touched / edited) UNION any
// disk-only changes reconciled from the tree. BUG GUARD: the companion previously fed `distillSkill` only the
// accounting-mismatch `diskChangedFiles`, which is empty on a normal gate-passing run (recordedEdits > 0) — so
// `editsApplied` was always 0, `skillWorthy` was always false, and a candidate skill was NEVER written. This is
// the single source of truth both the scanners and distillation must use so they can't diverge again.
export function runChangedFiles(agentResult, diskChangedFiles = [], opts = {}) {
  // ARRAY-SAFE (regression: the first cut spread `...(x ?? [])` directly, so any truthy NON-array field threw
  // "is not iterable" — the crash was swallowed by distillation's best-effort try/catch, so the skill still
  // never wrote). Coerce every source like distillSkill already does, so a stray non-array can never throw.
  const arr = (x) => (Array.isArray(x) ? x : []);
  const out = [
    ...new Set([
      ...arr(agentResult?.touchedFiles),
      ...arr(agentResult?.editedFiles),
      ...arr(diskChangedFiles)
    ])
  ].filter(Boolean).map(String);
  // FEEDBACK (QA C3/C6 — one category, two sides: the journal must be reconciled with DISK). C6: a
  // created-then-DELETED test survived in the journal, so the footer overcounted and the mutation
  // check ran against a nonexistent test. When the caller passes existsImpl, ghosts are dropped.
  // (C3's other side — the journal UNDERCOUNTING an edit — is fixed by the callers always passing the
  // snapshot-based disk diff; probe-tamper deliberately does NOT filter: deleting a protected file is
  // itself the tamper signal.)
  if (typeof opts.existsImpl === "function") {
    return out.filter((f) => {
      try {
        return Boolean(opts.existsImpl(f));
      } catch {
        return true; // fail-open — never hide a change because the check crashed
      }
    });
  }
  return out;
}

// Deterministically distill a CANDIDATE skill from a proven run. Returns the skill object, or null if not worthy.
export function distillSkill({ task, gate, methodId, changedFiles, steps, at } = {}) {
  const files = (Array.isArray(changedFiles) ? changedFiles : []).filter(Boolean).map(String);
  const stepList = (Array.isArray(steps) ? steps : []).filter((s) => s && s.file);
  const editsApplied = stepList.length || files.length;
  if (!skillWorthy({ gate, editsApplied, task })) return null;
  return {
    name: slugifyTask(task),
    status: "candidate",
    description: oneLine(task),
    whenToUse: oneLine(`A future task like: ${task}`, 200),
    // TencentDB-Agent-Memory-adopted trigger BOUNDARY: filled by the enrichment pass, which saw the run and can
    // say where the procedure stops applying. Empty is honest — better than an invented edge.
    notWhen: "",
    gate: oneLine(gate?.command ?? gate?.failedStep ?? "an exit gate", 120),
    method: methodId ?? null,
    task: oneLine(task, 400),
    at: at ?? null,
    triggers: keywords(`${task} ${files.join(" ")}`).slice(0, 12),
    files: [...new Set(files)].slice(0, 20),
    steps: stepList.slice(0, 12).map((s) => ({ file: String(s.file), description: oneLine(s.description ?? "edited", 120) }))
  };
}

// ── promotion integrity ─────────────────────────────────────────────────────────────────────────────────────────
// ADOPTED from coddy-agent (MIT), whose subagent Definition carries a `Digest` alongside the role markdown.
//
// A promoted skill's body is injected into the prompt of every future matching run, and a run holds write tools
// over its own workspace — which is where `.reckon/skills/*.md` lives. Without a record of WHAT was approved,
// one run can rewrite the instructions for all the runs after it and nothing in the output says so. That is the
// honest-gate thesis pointed at our own learning loop: a procedure reaches a prompt because a human promoted
// it, so the text that reaches the prompt must be the text they promoted.
//
// Honest about what this is: a 64-bit content fingerprint, not a signature. Whoever can rewrite the body can
// rewrite the digest line beside it. What it closes is the SILENT path — a body that changed after approval
// never reaches a prompt unnoticed.
export function skillDigest(body) {
  return crypto.createHash("sha256").update(String(body ?? "").trim(), "utf8").digest("hex").slice(0, 16);
}

// "verified"   — the body still hashes to what was approved.
// "unverified" — no digest recorded (promoted before this existed). An ABSENT record is not evidence of a
//                change, so this abstains rather than accuses; the next promote records one.
// "changed"    — a digest IS recorded and the body no longer matches it.
//
// Editing a promoted skill by hand is a supported workflow (setSkillStatus preserves the body verbatim), so
// "changed" is not an accusation either. It means: approve this again.
export function skillIntegrity(skill) {
  if (!skill?.digest) return "unverified";
  return skill.digest === skillDigest(skill.body) ? "verified" : "changed";
}

// Promoted skills whose body no longer matches what was approved — held back from injection, and named so the
// operator can look at the diff and decide, instead of wondering why a skill stopped firing.
export function changedSkills(skills) {
  return (skills ?? []).filter((s) => s.status === "active" && skillIntegrity(s) === "changed").map((s) => s.name);
}

// ── markdown round-trip (frontmatter + body) ────────────────────────────────────────────────────────────────────
export function renderSkillMarkdown(skill) {
  const fm = [
    "---",
    `name: ${skill.name}`,
    `status: ${skill.status ?? "candidate"}`,
    skill.digest ? `digest: ${skill.digest}` : null,
    `description: ${skill.description ?? ""}`,
    `when_to_use: ${skill.whenToUse ?? ""}`,
    skill.notWhen ? `does_not_apply_when: ${skill.notWhen}` : null,
    `proven_by_gate: ${skill.gate ?? ""}`,
    skill.method ? `method: ${skill.method}` : null,
    skill.at ? `learned_at: ${skill.at}` : null,
    `triggers: ${(skill.triggers ?? []).join(", ")}`,
    "---"
  ].filter((l) => l != null).join("\n");
  const body = [
    "",
    `# ${skill.name}`,
    "",
    `Proven procedure distilled from a run that PASSED its objective gate (\`${skill.gate}\`). Follow the same shape.`,
    "",
    // The gate was stored as past-tense provenance; a future run needs it as an INSTRUCTION — their skill asset
    // carries validation RULES, not just proof of origin. Same string, stated as the check to run.
    skill.gate ? `**Verify with:** \`${skill.gate}\` — if this procedure applies here, that check should pass once you have followed it.` : null,
    skill.notWhen ? `**Does NOT apply when:** ${skill.notWhen}` : null,
    "",
    skill.method ? `**Methodology:** ${skill.method}` : null,
    "",
    "**Original task**",
    skill.task ?? "",
    "",
    (skill.procedure
      ? ["**Procedure** (a model summary of the run that PASSED — a candidate; verify before relying on it):", "", skill.procedure, "", "**Files touched**", ...((skill.files ?? []).map((f) => `- \`${f}\``))]
      : skill.steps?.length ? ["**Steps that worked** (files touched, in order):", ...skill.steps.map((s) => `- \`${s.file}\` — ${s.description}`)]
        : skill.files?.length ? ["**Files touched**", ...skill.files.map((f) => `- \`${f}\``)] : ["(no file-level detail recorded)"]).join("\n")
  ].filter((l) => l != null).join("\n");
  return `${fm}\n${body}\n`;
}

export function parseSkillMarkdown(text, fallbackName = "skill") {
  const src = String(text ?? "");
  const m = src.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  const meta = {};
  let body = src;
  if (m) {
    body = m[2] ?? "";
    for (const line of m[1].split("\n")) {
      const kv = line.match(/^([a-z_]+):\s*(.*)$/i);
      if (kv) meta[kv[1].toLowerCase()] = kv[2].trim();
    }
  }
  return {
    name: meta.name || fallbackName,
    status: (meta.status || "candidate").toLowerCase(),
    digest: meta.digest || null,              // the body this skill was PROMOTED with (see skillIntegrity)
    description: meta.description || "",
    whenToUse: meta.when_to_use || "",
    notWhen: meta.does_not_apply_when || "",
    gate: meta.proven_by_gate || "",
    method: meta.method || null,
    triggers: (meta.triggers || "").split(",").map((t) => t.trim()).filter(Boolean),
    learnedAt: meta.learned_at || null,       // when distilled
    usedAt: meta.used_at || null,             // last injected into a run (decay signal)
    useCount: Number(meta.use_count) || 0,
    helpedAt: meta.helped_at || null,         // last injected into a run that then PASSED its gate
    helpCount: Number(meta.help_count) || 0,
    body: body.trim()
  };
}

// FEEDBACK (tester — skill QUALITY, follow-up): the stop-list can't catch words that recur across a SPECIFIC
// project's briefs but are meaningful in general (e.g. "station", "system" in an SS14 codebase) — every learned
// skill shares them, so a 2-word overlap on them alone would falsely inject. The library-relative fix (IDF): a
// trigger present in a large FRACTION of the stored skills is project-boilerplate and its matching weight fades to
// zero; a trigger unique to one skill keeps full weight. Self-tunes per project, no domain nouns hard-coded.
// Guarded: only engages with a big-enough library (a handful of common words in 2 skills isn't evidence).
const MIN_IDF_CORPUS = 4;
export function buildTriggerWeight(skills) {
  const df = new Map();
  const list = skills ?? [];
  for (const s of list) {
    const terms = new Set([...(s.triggers ?? []), ...keywords(s.description)]);
    for (const t of terms) df.set(t, (df.get(t) ?? 0) + 1);
  }
  const N = list.length;
  return (word) => {
    if (N < MIN_IDF_CORPUS) return 1; // too few skills to tell recurrence from coincidence → plain count
    const frac = (df.get(word) ?? 1) / N;
    if (frac <= 0.5) return 1; // in ≤half the library → still discriminating → full weight
    return Math.max(0, 2 * (1 - frac)); // fades linearly: 50% of skills → 1.0, 100% → 0
  };
}

// Score a skill against a task by trigger/keyword overlap. Returns the summed WEIGHT of shared content words —
// `weight` (default 1 per word = plain count) lets the caller down-weight project-boilerplate triggers (see
// buildTriggerWeight). With the default weight this is the classic shared-word count.
export function scoreSkillMatch(skill, taskText, weight = () => 1) {
  const want = new Set(keywords(taskText));
  if (want.size === 0) return 0;
  const have = new Set([...(skill.triggers ?? []), ...keywords(skill.description)]);
  let score = 0;
  for (const t of have) if (want.has(t)) score += weight(t);
  return score;
}

// Pick the most relevant ACTIVE (promoted) skills for this task. Conservative: needs ≥2 shared content words (by
// IDF-weight, so project-boilerplate can't reach the bar on its own), so an unrelated skill is never injected.
// activeOnly defends against a candidate leaking into a run. The IDF weight is learned over the WHOLE library
// (candidates included — a boilerplate word recurs regardless of promotion).
export function selectRelevantSkills(skills, taskText, { limit = 2, minScore = 2, activeOnly = true, requireIntegrity = true } = {}) {
  const weight = buildTriggerWeight(skills ?? []);
  return (skills ?? [])
    .filter((s) => (activeOnly ? s.status === "active" : true))
    // A body that changed since it was approved is held back — the promotion vouched for different text.
    // "unverified" (no digest recorded) still passes: an absent record is not evidence of a change.
    .filter((s) => (requireIntegrity ? skillIntegrity(s) !== "changed" : true))
    .map((s) => ({ s, score: scoreSkillMatch(s, taskText, weight) }))
    .filter((x) => x.score >= minScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.s);
}

export function renderSkillsPreamble(skills) {
  if (!skills?.length) return "";
  const blocks = skills.map((s) => {
    const head = `## Learned skill: ${s.name}${s.gate ? ` (proven by \`${s.gate}\`)` : ""}`;
    // The boundary rides WITH the skill. Skills are retrieved by keyword overlap, so the run reading one has to be
    // told where it stops applying at the same moment it is told what to do — otherwise the only signal it gets is
    // "this matched your task", which is exactly how a procedure lands in the subsystem it was never proven on.
    const when = s.whenToUse ? `_When: ${s.whenToUse}_\n` : "";
    const notWhen = s.notWhen ? `_Does NOT apply when: ${s.notWhen} — if that is your situation, ignore this skill._\n` : "";
    return `${head}\n${when}${notWhen}\n${s.body}`;
  });
  return `Proven procedures from earlier gate-passing runs on this project — reuse the shape where it fits (they are guides, not gospel; the gate is still the judge):\n\n${blocks.join("\n\n---\n\n")}`;
}

// ── fs wrappers ─────────────────────────────────────────────────────────────────────────────────────────────────
function skillsDir(workspaceRoot) {
  return path.join(workspaceRoot, SKILLS_DIRNAME);
}

export function listSkills(workspaceRoot) {
  const dir = skillsDir(workspaceRoot);
  let files;
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".md"));
  } catch {
    return [];
  }
  const out = [];
  for (const f of files) {
    try {
      out.push({ ...parseSkillMarkdown(fs.readFileSync(path.join(dir, f), "utf8"), f.replace(/\.md$/, "")), file: f });
    } catch {
      /* skip an unreadable skill */
    }
  }
  return out;
}

// Write a distilled candidate (best-effort). Won't overwrite a PROMOTED skill of the same name (don't clobber a
// human-curated one); a same-name candidate is refreshed. Returns the relative path written, or null.
export function saveCandidateSkill(workspaceRoot, skill) {
  if (!skill?.name) return null;
  const dir = skillsDir(workspaceRoot);
  const rel = path.join(SKILLS_DIRNAME, `${skill.name}.md`);
  const abs = path.join(workspaceRoot, `${SKILLS_DIRNAME}/${skill.name}.md`);
  try {
    if (fs.existsSync(abs)) {
      const existing = parseSkillMarkdown(fs.readFileSync(abs, "utf8"));
      if (existing.status === "active") return null; // never overwrite a promoted skill
    }
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(abs, renderSkillMarkdown(skill), "utf8");
    return rel;
  } catch {
    return null;
  }
}

// Flip a skill's status (candidate ⇄ active) by rewriting only the frontmatter `status:` line — the body (which a
// human may have edited) is preserved verbatim. Returns false if the skill or its status line is missing.
// v3.161.0 (adopted from coddy-agent): promotion ALSO records a receipt outside the workspace (see trust.mjs) —
// the in-file digest makes a changed body visible; the receipt is what says a human on THIS machine approved it.
// A `.reckon/skills/*.md` that arrives with a checkout saying `status: active` is held until someone here does.
export function setSkillStatus(workspaceRoot, name, status, { env = process.env } = {}) {
  const abs = path.join(workspaceRoot, `${SKILLS_DIRNAME}/${name}.md`);
  try {
    const src = fs.readFileSync(abs, "utf8");
    if (!/^status:\s*.*$/m.test(src)) return false;
    let next = src.replace(/^status:\s*.*$/m, `status: ${status}`);
    // Promotion IS the approval, so it is the moment to record what was approved. Re-promoting an edited skill
    // re-blesses the new body — that is the whole recovery path for a "changed" skill.
    if (status === "active") {
      const body = parseSkillMarkdown(src, name).body;
      const digest = skillDigest(body);
      next = /^digest:\s*.*$/m.test(next)
        ? next.replace(/^digest:\s*.*$/m, `digest: ${digest}`)
        : next.replace(/^status:\s*.*$/m, `status: ${status}\ndigest: ${digest}`);
      const store = loadTrustStore(env);
      recordReceipt(store, { workspace: canonicalWorkspace(workspaceRoot), kind: "skill", name, digest: skillReceiptDigest(body), subject: `${SKILLS_DIRNAME}/${name}.md` });
      saveTrustStore(store, env);
    }
    fs.writeFileSync(abs, next, "utf8");
    return true;
  } catch {
    return false;
  }
}

/** The promoted skills of a workspace with their receipt digests — what `trust list` and `trust add` read. */
export function workspaceSkillDeclarations(workspaceRoot) {
  return listSkills(workspaceRoot)
    .filter((s) => s.status === "active")
    .map((s) => ({ name: s.name, digest: skillReceiptDigest(s.body), subject: `${SKILLS_DIRNAME}/${s.file}` }));
}

/**
 * The promoted skills this machine may inject: each needs a receipt for its current body (RECKON_PROJECT_TRUST=ask).
 * Held ones are NAMED through `emit` — a skill that silently stops firing is worse than one that never fired —
 * and returned separately. Candidates pass through untouched: they are never injected anyway.
 */
export function receiptedSkills(library, { workspaceRoot, env = process.env, emit = null } = {}) {
  const store = resolveProjectTrust(env) === "ask" ? loadTrustStore(env) : null;
  const skills = [];
  const held = [];
  for (const s of library ?? []) {
    if (s.status !== "active") {
      skills.push(s);
      continue;
    }
    const gate = gateWorkspaceDeclaration({ env, store, workspaceRoot, kind: "skill", name: s.name, digest: skillReceiptDigest(s.body), subject: `${SKILLS_DIRNAME}/${s.file ?? `${s.name}.md`}`, emit });
    if (gate.load) skills.push(s);
    else held.push({ name: s.name, state: gate.state });
  }
  return { skills, held };
}

export function removeSkill(workspaceRoot, name) {
  try {
    fs.rmSync(path.join(workspaceRoot, `${SKILLS_DIRNAME}/${name}.md`), { force: true });
    return true;
  } catch {
    return false;
  }
}

// ── decay (idea 1): keep the skill library trustworthy over time ────────────────────────────────────────────────
// A learned-skill library rots: a stale procedure that no longer matches / no longer helps degrades the matcher's
// precision (it may inject an outdated procedure) and costs context. Decay is use-driven and CONSERVATIVE: an
// UNPROMOTED candidate that was never used and is older than the TTL is removed (pure noise); a PROMOTED (active)
// skill unused for a longer window is DEMOTED back to candidate (never deleted — a human promoted it deliberately;
// we only stop injecting it). `used_at` is bumped whenever a skill is injected into a run.
export function resolveSkillTtlDays(env = process.env) {
  const raw = String(env?.RECKON_SKILL_TTL_DAYS ?? "").trim();
  if (raw === "") return 30; // default: candidates expire after 30d unused; active demote after 2× that
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) return 30;
  return n; // 0 disables decay entirely
}

const DAY_MS = 86400000;
const isoStamp = (iso) => { const t = Date.parse(iso || ""); return Number.isFinite(t) ? t : null; };
const daysStr = (ms) => `${Math.round(ms / DAY_MS)}d`;

// Pure: decide what to prune. `candidateTtlMs`/`activeStaleMs` of 0 disable that half. A skill with NO datable
// timestamp is never touched (we can't age it). Returns [{ name, action: 'remove'|'demote', reason }].
export function decayDecisions(skills, { now = Date.now(), candidateTtlMs = 0, activeStaleMs = 0 } = {}) {
  const out = [];
  for (const s of skills ?? []) {
    if (s.status === "candidate" && candidateTtlMs > 0 && (s.useCount ?? 0) === 0) {
      const born = isoStamp(s.learnedAt);
      if (born != null && now - born >= candidateTtlMs) out.push({ name: s.name, action: "remove", reason: `unpromoted candidate, unused for ${daysStr(now - born)}` });
    } else if (s.status === "active" && activeStaleMs > 0) {
      const last = isoStamp(s.usedAt) ?? isoStamp(s.learnedAt);
      if (last != null && now - last >= activeStaleMs) out.push({ name: s.name, action: "demote", reason: `active skill unused for ${daysStr(now - last)}` });
    }
  }
  return out;
}

// Add-or-replace `key: value` lines inside the frontmatter block, preserving the body verbatim.
function upsertFrontmatter(src, updates) {
  const m = String(src).match(/^(---\n)([\s\S]*?)(\n---\n?[\s\S]*)$/);
  if (!m) return src;
  let fm = m[2];
  for (const [k, v] of Object.entries(updates)) {
    const re = new RegExp(`^${k}:\\s*.*$`, "m");
    if (re.test(fm)) fm = fm.replace(re, `${k}: ${v}`);
    else fm = `${fm}\n${k}: ${v}`;
  }
  return `${m[1]}${fm}${m[3]}`;
}

// Bump the use signal on each named skill: `used_at`/`use_count` on injection, or `helped_at`/`help_count` (only)
// when `helped` (the injected skill's run then PASSED its gate). Best-effort per file.
export function touchSkillsUsed(workspaceRoot, names, { now = Date.now(), helped = false } = {}) {
  const iso = new Date(now).toISOString();
  for (const name of names ?? []) {
    const abs = path.join(workspaceRoot, `${SKILLS_DIRNAME}/${name}.md`);
    try {
      const src = fs.readFileSync(abs, "utf8");
      const parsed = parseSkillMarkdown(src, name);
      const updates = helped
        ? { helped_at: iso, help_count: (parsed.helpCount ?? 0) + 1 }
        : { used_at: iso, use_count: (parsed.useCount ?? 0) + 1 };
      fs.writeFileSync(abs, upsertFrontmatter(src, updates), "utf8");
    } catch {
      /* best-effort */
    }
  }
}

// Run decay against the on-disk library: remove stale unpromoted candidates, demote stale active skills. Returns the
// executed decisions (for a progress note). Active-stale window = 2× the candidate TTL.
export function applyDecay(workspaceRoot, { now = Date.now(), ttlDays = 30 } = {}) {
  if (!(ttlDays > 0)) return [];
  const decisions = decayDecisions(listSkills(workspaceRoot), {
    now,
    candidateTtlMs: ttlDays * DAY_MS,
    activeStaleMs: ttlDays * 2 * DAY_MS
  });
  for (const d of decisions) {
    if (d.action === "remove") removeSkill(workspaceRoot, d.name);
    else if (d.action === "demote") setSkillStatus(workspaceRoot, d.name, "candidate");
  }
  return decisions;
}
