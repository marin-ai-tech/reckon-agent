// A directive that NAMES a tool is a promise the tool list has to keep.
//
// On a FRESH run the engine derives both sides from the same conditions in the same breath, so they agree by
// construction. On a RESUME they come apart: the system prefix is REPLAYED verbatim — `compactResumeHistory`
// keeps every system message, and re-injecting the directives would duplicate and re-order the byte-stable
// prefix and bust its cache (EI2) — while the tool list is rebuilt from the NEW run's own conditions. So the
// promise outlives the tool.
//
// Field evidence (v3.139.0, the ECM Java→Go migration, iteration 30, verbatim): "the instructions mention
// BEFORE finish must call report_existing_check … I don't see report_existing_check tool in function list. So
// can't call it. Ignore." The prompt and the list agreed when they were written and disagreed when they were
// replayed — the v3.129.0 CodeGraph class with a TIME AXIS.
//
// The engine builds BOTH sides, so the disagreement is decidable here, at run start, in both directions. It
// must never be discovered by the model mid-run. Two answers, and which one applies is a property of the tool:
// a self-contained tool is MOUNTED (the prompt is the authority), and one that cannot be conjured — code_recall
// without a codegraph MCP would fail on every call — is NAMED as absent, once, after the prefix.

/**
 * Engine-authored text that names a tool, and what to do when the run does not carry it.
 *
 * `marker` is a VERBATIM substring of the directive it comes from. A marker that no longer matches its
 * directive is a check that cannot fire — the vacuous pass — so the suite pins every marker against the
 * directive file itself, and editing that sentence turns the suite red instead of silently disarming this.
 */
//
// THE MEMBERSHIP RULE (v3.143.0, after the harness audited every directive against every conditionally-mounted
// tool): a row is an OBLIGATION the engine made — "you MUST call", "use X to find", "confirm with X". Two other
// sentences name a conditional tool and are NOT rows: a HEDGE ("if X is available") keeps its own promise, and a
// PROHIBITION ("do NOT run X before the first edit", anchored-edit.md) is moot when X is absent. The audit in
// auditDirectiveClaims() enforces exactly that: every sentence obliging a conditional tool must carry a row, or
// hedge, or prohibit. It found the instance I had asserted did not exist — read-once.md obliged code_search on
// every read-only run, with markers written for another directive's wording — and that directive is hedged now.
export const DIRECTIVE_TOOL_CLAIMS = [
  {
    tool: "report_existing_check",
    marker: "you MUST call report_existing_check once",
    // v3.175.0 (R9): the paragraph moved out of no-anchor-write into its own directive, injected exactly when the
    // existing-equivalent check is armed — a brief with a start list gets no demand for a tool it does not carry.
    source: "existing-check",
    // Records a verdict into run state and depends on nothing outside the loop, so it can ALWAYS be mounted.
    // That is what makes "mount it because the prompt demands it" a safe answer for this one.
    selfContained: true
  },
  {
    tool: "code_recall",
    marker: "Use code_recall/code_search to find the symbol",
    source: "no-anchor-write",
    selfContained: false,
    instead: "code_search / search_text"
  },
  {
    tool: "code_search",
    marker: "Use code_recall/code_search to find the symbol",
    source: "no-anchor-write",
    selfContained: false,
    instead: "search_text"
  },
  {
    tool: "code_recall",
    marker: "using code_recall and/or code_search",
    source: "no-anchor-write",
    // Needs a codegraph MCP server. When there is none, the honest answer is to say so — not to mount a tool
    // that would fail on every call.
    selfContained: false,
    instead: "code_search / search_text"
  },
  {
    tool: "code_search",
    marker: "using code_recall and/or code_search",
    source: "no-anchor-write",
    // Needs a code index in the workspace.
    selfContained: false,
    instead: "search_text"
  }
];

const claimText = (messages) =>
  (Array.isArray(messages) ? messages : [])
    // Engine-authored channels only. An `assistant` turn quoting a directive back is the model's text, not a
    // promise the engine made, and a tool result is untrusted content that must never steer the tool list.
    .filter((m) => m && (m.role === "system" || m.role === "user") && typeof m.content === "string")
    .map((m) => m.content)
    .join("\n");

// The vocabulary, probed by the harness (13 prose shapes, 5 read wrongly before v3.144.0; the shipped
// directives audited clean throughout, so every one of these is about the NEXT directive):
//   * a hedge is "available" NOT behind a negation ("even if code_search is NOT available, confirm…" obliges),
//     or a phrase like "where the index permits";
//   * an always-mounted tool counts as an alternative only inside an ALTERNATION — "search_text / code_search",
//     "code_search, or search_text", "otherwise search_text" — never by mere presence: "use code_search …, then
//     search_text for its callers" is a sequence, and the difference is the `/`, not the token;
//   * a prohibition LOSES when an obligation verb follows the prohibited action before the tool — "do NOT read
//     the whole file, confirm with code_search instead" and "do not page through: use code_search" oblige — and
//     when "without" sits between them: "never claim absence without code_search" obliges too.
// The clause splitter is deliberately NOT widened to commas and colons: the position test ("use code_search
// first, do not page through") does real work, and anchored-edit's comma-separated list of prohibited tools
// must stay one prohibition.
// v3.152.0 (harness): when a structural rule replaces a phrasing list, RETIRE the list — v3.148.3 kept this one
// and tried it first, so its permissiveness survived the redesign intact. Two alternatives required no subject
// at all, which is the one property the new shape exists to require:
//
//   "Use code_search only when the caller is available for review."  -> hedged on 12 of 12 non-substrate subjects
//   "Use code_search if you have the time."                          -> hedged
//   …the same sentences with present / enabled / installed / mounted -> uncovered, correctly
//
// Bare `available` and `if/when (you) have` are gone. Measured across both corpora: 19 of 19 hedges still
// recognised — the structures already carried every one — and 4 of 4 false hedges removed. Pure loss.
const HEDGE_RE = /\b(?:when present|if present|where present|if it exists|when it exists|(?:where|if|when) (?:the |an? )?index (?:permits|exists|allows|is present|is available)|where possible|when possible|if possible|if you can|optionally)\b/i;

// v3.148.3 — the harness measured this vocabulary at 3 of 14 on ordinary English hedges ("assuming it is
// mounted", "provided the index exists", "it may not be mounted"). The cost they named is not the red build,
// which is loud and fixed in a minute: it is what a red build TEMPTS. An author whose build fails on a real
// hedge can reword it, or can add a claim row — and that converts a hedge, which keeps its own promise, into a
// covered obligation the correction machinery then has to reconcile. The audit would have taught a house
// dialect and the suite would be green.
//
// So the vocabulary is of STRUCTURES, not phrasings. A hedge is a conditional or restrictive statement whose
// SUBJECT is the tool or the substrate it needs, and whose PREDICATE is availability. That distinction is
// already pinned in the fixture from both sides: "Use code_search unless you already know the file" is
// `uncovered` — a condition about the task is not a hedge — while "if code_search is available" is `hedged`.
// The subject list is a closed set of substrates; the phrasing list it replaces was open.
//
// The error directions are not symmetric and the shape reflects it. A MISSED hedge fails the build loudly. A
// FALSE hedge lets an uncovered obligation through in silence, so the subject is required rather than merely
// nearby: "find where the symbol is present" carries a condition word and an availability word and is not a
// hedge, because a symbol is not a substrate.
const AVAILABILITY = String.raw`(?:available|present|mounted|offered|installed|enabled|configured|indexed|index(?:es)?|exists?|missing|absent|there)`;
const SUBSTRATE = String.raw`(?:it|one|they|them|this|index|indexes|workspace|workspaces|repo|repos|repository|repositories|project|projects|tool|tools|server|servers)`;
const CONDITION = String.raw`(?:if|when|whenever|where|wherever|unless|provided|providing|assuming|should|only|in case|as long as|so long as)`;
const COPULA = String.raw`(?:is|are|was|were|be|been|has|have|had|does|do)`;
// A concessive says "do it ANYWAY", so it is the opposite of a hedge however much availability language it
// carries. Measured: `even if` and `even when` are the two arms that decide a verdict today — "Even if the
// workspace is indexed, use code_search rather than assuming" hedges without this guard and is uncovered with
// it, and both rows are pinned. The other arms (`even though`, `regardless of`, `whether or not`, `no matter`)
// change no verdict on any probe I have: they are kept because they are the same construction, and named here
// as INERT so the next reader knows the silence was measured rather than assumed.
const CONCESSIVE_RE = /\b(?:even (?:if|when|though)|regardless of|whether or not|no matter)\b/i;

/** Structural hedges, built per tool so the tool's own name counts as a subject. */
function hedgeStructures(tool) {
  const b = String.raw`(?![\p{L}\p{N}_-])`;
  const nb = String.raw`(?<![\p{L}\p{N}_-])`;
  const one = `(?:${SUBSTRATE}|${String(tool ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`;
  // v3.152.0: the subject may be COORDINATED. Retiring bare `available` (proposal 2) turned the engine's own
  // `read-once` directive red — *"if code_search / code_recall is available, use it to fetch that symbol"* — a
  // real hedge whose subject is a slash-joined pair, which the harness's replica corpus did not contain and the
  // shipped directives did. One item of the list must still be a substrate or the tool; a list of non-substrates
  // ("if the caller / the reviewer is available") matches nothing, which is the property being defended.
  const other = String.raw`[\p{L}\p{N}_.$-]+`;
  const subject = `(?:${other}\\s*(?:/|,|\\bor\\b|\\band\\b)\\s*)*${one}${b}(?:\\s*(?:/|,|\\bor\\b|\\band\\b)\\s*${other})*`;
  return [
    // "if the workspace has an index", "assuming it is mounted", "should it be offered",
    // "provided the index exists", "unless the index is missing", "when the workspace is indexed"
    new RegExp(`${nb}${CONDITION}${b}\\s+(?:the\\s+|an?\\s+)?${subject}\\s+(?:${COPULA}\\s+)*(?:the\\s+|an?\\s+)?${AVAILABILITY}${b}`, "iu"),
    // v3.153.2 — the modal arms took no SUBJECT, which is the one property the structural shape exists to
    // require, and they were exempt from it. Measured: "the symbol may not be present", "the field might not be
    // there", "the caller may not be available", "the import will not be missing" all hedged — 4 of 4 on
    // non-substrate subjects, in the SILENT direction. They carry the same subject requirement as the
    // conditional arm now.
    //
    // And the harness's H6: a POSITIVE modal over a NEGATIVE availability word says exactly what a negated
    // modal over a positive one says — "it could be absent" is "it may not be present". So `not` is optional
    // for the uncertainty modals, whose meaning is doubt whichever way the word points. `will`/`would` are not
    // uncertainty: "it will be there" ASSERTS presence, so they still require the negation.
    new RegExp(`${nb}${subject}\\s+(?:\\w+\\s+){0,2}?(?:may|might|could|can)\\s+(?:not\\s+)?(?:always\\s+|sometimes\\s+)?(?:be\\s+)?${AVAILABILITY}${b}`, "iu"),
    new RegExp(`${nb}${subject}\\s+(?:\\w+\\s+){0,2}?(?:will|would|is|are|was|were)\\s+not\\s+(?:always\\s+)?(?:be\\s+)?${AVAILABILITY}${b}`, "iu"),
    // restrictive rather than conditional: "on an indexed workspace"
    new RegExp(`${nb}(?:on|in|for)\\s+(?:an?\\s+|the\\s+)?indexed\\s+${subject}`, "iu"),
    // restrictive relative: "in workspaces that have one"
    new RegExp(`${nb}(?:on|in|for)\\s+(?:the\\s+)?${subject}\\s+that\\s+(?:have|has|carry|carries|offer|offers|provide|provides|expose|exposes)\\s+(?:one|it|an?\\s+\\w+)`, "iu")
  ];
}

/** Does this sentence acknowledge that `tool` may not be there? */
function hedgesAvailability(sentence, tool) {
  if (CONCESSIVE_RE.test(sentence)) return false;
  if (HEDGE_RE.test(sentence)) return true;
  return hedgeStructures(tool).some((re) => re.test(sentence));
}
const ALTERNATIVE_RE = /(?:\/|\bor\b|\botherwise\b|\bor else\b|\bfailing that\b|\belse\b)\s*(?:search_text|read_file)\b|\b(?:search_text|read_file)\s*(?:\/|\bor\b)/i;
const PROHIBITION_RE = /\b(?:do not|don't|never)\b/i;
// v3.145.0 — the harness probed the verb list (11 of 17 realistic obligations missed: "lean on", "reach for",
// "rely on", "trace", "inspect", "examine", "jump to", "resolve through", "map", "pull up", "list") and found a
// boundary bug beside it: `\b` treats a hyphen as a boundary, so `check` inside "cross-check", `run` inside
// "re-run" and `search` inside "hand-search" each defeated a prohibition by accident — a SILENT false negative in
// exactly the careful prose this audit reads. The boundary is the one built for `robust_parser`, with the
// hyphen added to the class it must not cross. `let` is a verb too: "let code_search do it" obliges the tool.
const OBLIGATION_VERB_RE = new RegExp(
  String.raw`(?<![\p{L}\p{N}_-])(?:use|confirm|call|run|check|verify|search|locate|find|fetch|look ?up|pull up|jump to|reach for|lean on|rely on|resolve(?: through)?|trace|inspect|examine|map|list|enumerate|identify|consult|query|read|invoke|try|let|open|scan|walk|follow|prefer|without)(?![\p{L}\p{N}_-])`,
  "iu"
);

/** Does the prohibition in `clause` (if any) actually cover the tool at `toolAt`? */
function prohibitionCovers(clause, toolAt) {
  const m = PROHIBITION_RE.exec(clause);
  if (!m || m.index >= toolAt) return false;
  // The word right after the prohibition is the prohibited action ("do NOT read …"); an obligation verb after
  // it and before the tool means the clause turned into an instruction about the tool.
  const afterProhibited = clause.slice(m.index + m[0].length).replace(/^\s*\w+/, "");
  const start = clause.length - afterProhibited.length;
  const between = toolAt > start ? clause.slice(start, toolAt) : "";
  return !OBLIGATION_VERB_RE.test(between);
}

/**
 * The audit behind the membership rule. For every sentence of every directive that names one of `tools`, say
 * which exit it takes: `covered` (a claim row's marker is in the sentence), `hedged`, `prohibited`, or
 * `uncovered` — an obligation the engine made for a tool it may not carry, with no row to reconcile it. The
 * suite asserts `uncovered` is empty over every shipped directive; that is what keeps the next read-once.md out.
 */
export function auditDirectiveClaims(directives, tools) {
  const result = { covered: [], hedged: [], prohibited: [], uncovered: [] };
  for (const { name, text } of Array.isArray(directives) ? directives : []) {
    // CLAUSES, not sentences. Calibration caught the difference: "do NOT page through it …; use code_search to
    // locate the symbols" is one sentence whose first clause prohibits and whose second obliges, and read whole
    // it passed as a prohibition — as would the harness's own case, "NEVER report a feature as missing … —
    // confirm with code_search before claiming absence". A semicolon or a dash ends a clause here.
    const sentences = String(text ?? "").split(/(?<=[.!?;])\s+|\s+—\s+/);
    for (const sentence of sentences) {
      for (const tool of tools ?? []) {
        const at = sentence.search(new RegExp(`(?<!\\w)${tool}(?!\\w)`));
        if (at < 0) continue;
        const row = { directive: name, tool, sentence: sentence.slice(0, 160) };
        // A prohibition is decided before a hedge: "do NOT run search_text, code_recall …" names an always-mounted
        // tool too, and is a prohibition all the same.
        if (DIRECTIVE_TOOL_CLAIMS.some((c) => c.tool === tool && sentence.includes(c.marker))) result.covered.push(row);
        else if (prohibitionCovers(sentence, at)) result.prohibited.push(row);
        else if (hedgesAvailability(sentence, tool) || ALTERNATIVE_RE.test(sentence)) result.hedged.push(row);
        else result.uncovered.push(row);
      }
    }
  }
  return result;
}

/** Every tool the assembled prompt names — fresh or replayed, read the same way so the two cannot drift. */
export function promptClaimedTools(messages) {
  const text = claimText(messages);
  const named = new Set();
  for (const claim of DIRECTIVE_TOOL_CLAIMS) {
    if (text.includes(claim.marker)) named.add(claim.tool);
  }
  return named;
}

/** Does the prompt in front of the model demand this specific tool? */
export function promptDemandsTool(messages, tool) {
  return promptClaimedTools(messages).has(String(tool ?? ""));
}

/** Tools the prompt names that this run does not carry, sorted. Empty when the two agree. */
export function unmetToolClaims(messages, mountedNames = []) {
  const mounted = new Set([...(mountedNames ?? [])].filter(Boolean).map(String));
  return [...promptClaimedTools(messages)].filter((name) => !mounted.has(name)).sort();
}

/**
 * How a correction identifies itself. A correction is a fact with a LIFETIME — replayed into a later run
 * whose list does carry the tool, it would become the very defect it exists to prevent — so the caller strips
 * any earlier copy before appending this run's.
 */
export const UNMET_TOOL_NOTE_PREFIX = "Tool availability on THIS run:";

/** Is this message an earlier run's correction, replayed? */
export function isUnmetToolNote(message) {
  return (
    Boolean(message) &&
    message.role === "user" &&
    typeof message.content === "string" &&
    message.content.startsWith(UNMET_TOOL_NOTE_PREFIX)
  );
}

/**
 * The correction the model reads. Named tools and a substitute, because v3.136.0's rule holds here too: a
 * reason is actionable, a symptom is not. Returns null when there is nothing to correct — the caller must not
 * push an empty note.
 */
export function unmetToolNote(missing) {
  const names = [...new Set((missing ?? []).filter(Boolean).map(String))].sort();
  if (names.length === 0) return null;
  const one = names.length === 1;
  const list = names.map((n) => `\`${n}\``).join(", ");
  const substitutes = [
    ...new Set(
      DIRECTIVE_TOOL_CLAIMS.filter((c) => names.includes(c.tool) && c.instead).map((c) => c.instead)
    )
  ];
  return (
    `${UNMET_TOOL_NOTE_PREFIX} the instructions above mention ${list}, but ${one ? "it is" : "they are"} ` +
    `NOT in your function list — the instructions were written for an earlier run of this task. ` +
    `Do not look for ${one ? "it" : "them"} and do not treat ${one ? "its" : "their"} absence as a blocker` +
    (substitutes.length > 0 ? `; use ${substitutes.join(" / ")} instead.` : ".")
  );
}
