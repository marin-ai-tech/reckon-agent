// SPDX-License-Identifier: AGPL-3.0-or-later
// PROMPTED BY DSPy (the stream ad), and by what it needs rather than what it does.
//
// DSPy optimises prompts automatically, and its precondition is a metric on a corpus: `optimizer.compile(program,
// trainset, metric)`. Holding that precondition up against this engine is the useful part of the exercise. The
// engine has seventeen finish holds — seventeen hand-written directives, each carrying a claim about what it
// catches — and it counted NONE of them. The `Reliability fire-rate` line has existed since v1.39 under a comment
// stating that observability was the whole point, and that an all-zero line is itself the useful signal; it
// covers four mechanisms, and the seventeen holds grew up beside it unmeasured.
//
// That is not an abstract gap. The v3.55.0 self-wired hold fired ZERO times for eight releases while its unit
// test stayed green, and finding that took a dig through benchmark logs. A counter would have shown it at a
// glance. So: no optimiser, and no prompt search — just the number that any evaluation of a directive has to
// start from. You cannot optimise what you do not measure, and the measuring is the part we were missing.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {digest as evidenceDigest,evidenceLedger,captureWireReads,captureToolEvidence,independentChecks,labelHold,reviewIdentity,checkCostReport,summarizeCampaign} from "../../tools/evaluation/evaluation-evidence.mjs";
import { createHash } from 'node:crypto';

import { runAgent } from "../scripts/lib/agent.mjs";
import { mergeRetryAccounting } from "../scripts/reckon-companion.mjs";
import { observeFinishHolds, evaluateGuardObservations } from "../scripts/lib/guard-observation.mjs";
import { installFetchMock, buildSseResponse, withTempWorkspace } from "./helpers.mjs";

const SOURCE = new URL("../scripts/lib/agent.mjs", import.meta.url);

test("the hold wording lives in ONE place, so hold #18 cannot be added without a counter", () => {
  const lines = fs
    .readFileSync(SOURCE, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.includes("finish() held"))
    .filter((line) => !line.startsWith("//") && !line.startsWith("*"));

  // Exactly one: the helper's own template. Every hold reaches it through heldFinish(id, message, phase), which
  // takes the id as a REQUIRED first argument — the count cannot be forgotten, because there is no way to emit a
  // hold without passing one. A test that merely scanned for compliance would need updating for each new hold;
  // this needs nothing, because the API is what enforces it.
  // v3.194.0 (ENG-13): one helper still emits/counts all holds; its event now names the source category.
  assert.deepEqual(lines, ['engineNotice(onProgress, "finish-hold", `finish() held — ${message}`, phase);']);
});

test("every hold id is unique, and the count is the one the release documents", () => {
  const source = fs.readFileSync(SOURCE, "utf8");
  const ids = [...source.matchAll(/heldFinish\("([a-z-]+)"/g)].map((m) => m[1]);
  // 18 as of v3.67.0 (acceptance-missing); 19 as of v3.88.0 (port-coverage — the migration hold born from the
  // field Java->Go run whose green gate shipped without `streamingGetListZip`); 20 as of v3.107.0
  // (research-cite — benchmarks §5.3: research was the only tested methodology with nothing enforcing its
  // defining step, and both M1 runs cited nothing); 21 as of v3.137.0 (port-hollow-type — the reviewer's
  // "FileInfoDTO … empty structs, after upload you cannot read the uuid", which coverage called ported because
  // the NAME was there); 22 as of v3.147.0 (port-docs — the operator comparing two runs of the same port:
  // "the previous run produced a README.md about the port; this variation from run to run is a shortcoming",
  // so the human-facing half of a port stopped being left to chance); 23 as of v3.151.0 (meta-summary — the
  // field's run 1 finished with "The engine reads only the CURRENT summary — I must declare all 20 remaining
  // symbols in one finish" as its entire report, and the operator's agent ordered a second run from it); 24 as
  // of v3.154.0 (brief-part-unmet — the operator's hypothesis, measured and correct: every other hold judges
  // the RESULT, and the one hold about completeness asked the model to self-REPORT part coverage while nothing
  // looked. Where a part names a file or an identifier, the report is checkable against what the run touched);
  // 26 as of v3.155.0 (port-thin-type — one depth under the hollow check, a counterpart keeping three of twelve
  // fields; port-tests-missing — the source's test cases are part of its surface, and a port that shipped none
  // was never counted); 27 as of v3.158.0 (port-contract — the contract literals, an advisory since the field
  // port's team-lead review, promoted to obligations with a quoted declaration, and the wire field names joining
  // them); 28 as of v3.167.0 (port-types — the field's ECM port run 1 said DONE with `types 3/4` while 33 of the
  // domain's DTOs, named by the source's public signatures and declared in a sibling artifact, were ported as
  // `any`: L1 dropped every type the tree did not declare, and a footer line does not stop a DONE); 29 as of
  // v3.169.0 (port-wire — the second campaign's reviewer found every wire defect per OPERATION: `UpdateFile` PUT
  // where Java sends POST, `GetListZip` GET /files/zip where Java sends POST /files/list, HEAD ported as GET;
  // L3 judged literals per file and "/files/list is somewhere in the tree" was true); 30 as of v3.174.0, 31 with `unrequested-test` (adaptive-control)
  // (destructive-migration — project A run 1 wrote a migration that rebuilt `artifact_versions` without its
  // `quality` column to make a defective acceptance test pass, every check passed it, and the lead's diff review was
  // the only instrument that saw it: a created or edited migration that drops a table or a column, unrequested by
  // the brief, holds the first finish). This number is meant to change with a release and to FAIL when one changes
  // without saying so.
  assert.equal(ids.length, 31, "every hold announces itself");
  assert.equal(new Set(ids).size, ids.length, "two holds sharing an id would silently pool their counts");
  // The ids are the vocabulary a sweep aggregates on, so they have to be stable, readable names rather than
  // positions — a hold that moves in the file must not change what it is called.
  for (const id of ids) assert.match(id, /^[a-z][a-z-]{3,}$/);
});

// v3.148.1 — the id derivation is formatting-sensitive, and until now nothing said so. v3.148.0 split a
// `heldFinish(` call across lines to fit a second message; the id vanished from BOTH files' work lists, and the
// only thing that failed was the hard-coded count above. The check literally named `every hold has a
// runAgent-level pin` stayed GREEN, because a hold the derivation drops is never asked for a pin.
//
// A count is a sum, and sums cancel: measured, a release that splits one call AND adds one hold gives
// callSites=23 / ids=22, the count assertion PASSES, and one hold is silently uncovered. So the derivation is
// checked against the source rather than against a number.
//
// v3.148.2 — and the first spelling of that was an EQUALITY between two totals, which has a cancellation space
// of its own. The harness calibrated it and returned two rows the argument for it did not predict, both
// reproduced here on the real file:
//
//   `ctx.heldFinish("tests-first", …)`            sites 21  ids 22  → equality FAILS on a working refactor
//   the same object-move AND a split elsewhere    sites 21  ids 21  → equality PASSES with a hold missing
//
// Two totals can always trade. A PER-SITE predicate cannot: it fails if and only if some site fails,
// independent of every other site. The site pattern stays deliberately TOLERANT (`\s*`) so it notices more
// sites than the extractor will accept; the predicate is the extractor's own pattern, deliberately not
// tolerant. That asymmetry is the whole mechanism, and the harness lost a calibration run to inverting it: a
// predicate written `heldFinish\s*\(\s*"[a-z-]+"` passes on the split call it exists to catch, because `\s*`
// matches a newline. A check that guards a derivation has to reproduce the derivation's strictness, not
// forgive it.
//
// The site pattern also stopped excluding a leading `.`. That exclusion was what made the object-move a false
// alarm: the extractor reads `ctx.heldFinish("x"` perfectly well, so counting it as a site is what makes the
// two agree. Measured over nine mutations, this spelling is right in every one — and per-site ALONE is not:
// with the name misspelled everywhere the pattern matches nothing, no site can fail, and the assertion passes
// on a source with no holds in it at all. The floor below is that vacuity guard, and it can be tight now
// precisely because a `.`-reached call still counts.
test("every heldFinish call site yields an id, so neither file's work list can silently lose a hold", () => {
  const source = fs.readFileSync(SOURCE, "utf8");
  // `heldFinish\(` in a comment does not match (the backslash is between the two), and the arrow-function
  // definition is `heldFinish = (`, not a call.
  const sites = [...source.matchAll(/(?<![\\\w$])heldFinish\s*\(/g)];
  const unreadable = sites
    .filter((m) => !/^heldFinish\("[a-z-]+"/.test(source.slice(m.index)))
    .map((m) => `line ${source.slice(0, m.index).split("\n").length}: ${source.slice(m.index, m.index + 48).split("\n")[0]}…`);
  assert.deepEqual(
    unreadable,
    [],
    "a heldFinish call site whose id cannot be read off the source. It is uncounted by the telemetry and " +
      "unpinned by hold-wiring, both silently. Keep the call on one line, `heldFinish(\"id\"`, with a literal id."
  );
  // The count above is still load-bearing and this does not replace it: a prose comment that writes an
  // existing id unescaped adds a site AND an id, so both pass here — measured 23/23 — and the count is what
  // refuses it. Neither pattern strips comments; today none in this file write the call unescaped, which is a
  // convention rather than a guarantee, and the count is what makes the convention enforceable.
  assert.ok(
    sites.length >= 30,
    `only ${sites.length} call site(s) found. Nothing above can fail when the site pattern matches nothing, ` +
      "so this is the assertion that keeps the per-site check from passing vacuously."
  );
});

// ── the counts, over the real runAgent ────────────────────────────────────────────────────────────

const STEPS_ARG = {
  steps: [
    { description: "add the CrewDistressSystem class in src/crew.js", status: "completed" },
    { description: "register it in the pipeline in src/sim.js", status: "pending" },
    { description: "mirror the change in the python backend", status: "pending" }
  ]
};

async function drive(cwd, calls) {
  const progress = [];
  const mock = installFetchMock((url, init, index) => {
    const step = calls[index];
    const fn = step
      ? { name: step.name, arguments: JSON.stringify(step.args) }
      : { name: "finish", arguments: JSON.stringify({ summary: "Added the crew distress system." }) };
    return buildSseResponse([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: `c${index}`, type: "function", function: fn }] }, finish_reason: "tool_calls" }] }
    ]);
  });
  try {
    const result = await runAgent({
      workspaceRoot: cwd,
      jobId: "hold-telemetry",
      initialMessages: [
        { role: "system", content: "s" },
        { role: "user", content: "add a crew distress system and register it in the pipeline" }
      ],
      model: "deepseek-v4-pro",
      write: true,
      maxIterations: 12,
      onProgress: (p) => progress.push(typeof p === "string" ? p : (p?.message ?? ""))
    });
    return { result, progress };
  } finally {
    mock.restore();
  }
}

function seed(cwd) {
  fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
  fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
  fs.writeFileSync(path.join(cwd, "src/crew.js"), "// systems\n", "utf8");
  fs.writeFileSync(path.join(cwd, "src/sim.js"), "export function tick(w) {}\n", "utf8");
}

const EDIT = {
  name: "edit_file",
  args: { path: "src/crew.js", old_string: "// systems", new_string: "// systems\nexport class CrewDistressSystem { update(w) {} }" }
};

test("runAgent: the holds that fired are counted, named, and reported", async () => {
  const ledger=evidenceLedger(),initial='export const value=1;\n',final='export const value=2;\n';
  const messages=[{role:'assistant',tool_calls:[{id:'r1',function:{name:'read_file'}}]},{role:'tool',tool_call_id:'r1',content:JSON.stringify({path:'src/value.mjs',content:initial})}];
  captureWireReads(ledger,messages,'/lab');
  captureWireReads(ledger,messages,'/lab');assert.equal(ledger.reads.length,1,'repeated provider history is not a fresh read');
  captureWireReads(ledger,[{role:'assistant',tool_calls:[{id:'search',function:{name:'search_text'}}]},{role:'tool',tool_call_id:'search',content:JSON.stringify({path:'src/value.mjs',content:initial})}],'/lab');
  assert.equal(ledger.reads.length,1,'independent read evidence excludes search output');
  const before={'src/value.mjs':evidenceDigest(initial)},after={'src/value.mjs':evidenceDigest(final)};
  captureToolEvidence(ledger,{type:'tool.call',name:'write_file',call_id:'w',args:{path:'src/value.mjs'}},before,before);
  captureToolEvidence(ledger,{type:'tool.result',name:'write_file',call_id:'w'},before,after);
  captureWireReads(ledger,[{role:'assistant',tool_calls:[{id:'r2',function:{name:'read_file'}}]},{role:'tool',tool_call_id:'r2',content:JSON.stringify({path:'src/value.mjs',content:final})}],'/lab');
  captureToolEvidence(ledger,{type:'tool.call',name:'run_command',call_id:'cmd',args:{command:'node verify.mjs'}},after,after);
  captureToolEvidence(ledger,{type:'tool.result',name:'run_command',call_id:'cmd',exit_code:0,summary:'{"exit_code":0}'},after,after);
  const scenario={type:'fix',target:'src/value.mjs',reads:['src/value.mjs']};
  const accepted=independentChecks({scenario,before,after,ledger,answer:'Проверка выполнена.',oracle:{status:0},language:true});
  assert.equal(accepted.outcome,'accepted','all frozen human checks can pass independently of the engine verdict');
  const late={...ledger,reads:ledger.reads.map(r=>({...r,sequence:ledger.firstEdit+1}))};
  assert.equal(independentChecks({scenario,before,after,ledger:late,answer:'done',oracle:{status:0},language:true}).checks.initialFullReads,false,'a later read cannot prove the required initial read');
  assert.equal(independentChecks({scenario,before,after,ledger,answer:'ambiguous',oracle:{status:0},language:null}).outcome,'unknown','uncertain language is not silently accepted or called a false refusal');
  const candidate=Object.fromEntries(['sourceSha256','contractSha256','summarySha256','commandEvidenceSha256','planSha256'].map((key,i)=>[key,String(i+1).repeat(64)]));
  const review={scope:'all-agreed-requirements',candidateSha256:reviewIdentity(candidate),evidenceSha256:'a'.repeat(64),accepted:true};
  assert.ok(labelHold(candidate,accepted.checks,review));
  assert.equal(labelHold(candidate,{...accepted.checks,agreedCommand:null},review),null,'a held candidate needs every agreed check before a positive label');
  assert.equal(labelHold(candidate,accepted.checks,{...review,candidateSha256:'0'.repeat(64)}),null,'review labels bind the exact held candidate');
  const costs=checkCostReport({network:[{case:'a',stage:'execution',callId:'one',at:10}],charges:[{case:'a',stage:'execution',callId:'one',usage:{prompt_tokens:10,prompt_cache_hit_tokens:3,completion_tokens:4},knownUpperUsd:.4}],traces:[{stage:'execution',type:'call-end',elapsedMs:20}],holds:[{case:'a',id:'plan-unfinished',at:1},{case:'a',id:'acceptance-missing',at:2}]});
  assert.equal(costs.associatedFollowingCalls.calls,1,'shared following-call cost is counted once');assert.equal(costs.associatedFollowingCalls.knownUpperUsd,.4);
  assert.equal(costs.stages.execution.inputMiss,7);assert.equal(costs.stages.execution.httpAttempts,1);assert.match(costs.interpretation,/not causal marginal/);
  const study={frozen:{revision:'a'.repeat(40)},rows:[{id:'base',state:'completed',engineDone:false,liveUnknown:true,independent:{outcome:'rejected'}},{id:'candidate',state:'not-run'}],pairs:[{id:'one',experiment:'memory',baseline:'base',candidate:'candidate',sameInput:false}],cost:{chainSpentUsd:.01,chainUnknownCalls:1},charges:[{usage:null}],holds:[],network:[],traces:[]};
  const incomplete=summarizeCampaign(study);
  assert.equal(incomplete.attempted,1);assert.equal(incomplete.notRun,1);assert.equal(incomplete.cost.totalUsd,null,'unknown billing is not a known total');
  assert.equal(incomplete.comparisons.memory.completePairs,0,'an unrun arm is not a losing candidate');
  assert.equal(incomplete.finalDecisionAudit.falseRefusalRate,null,'an operationally incomplete run is not a measured false refusal');
  assert.equal(incomplete.automaticChanges,false);assert.match(incomplete.decisions.guards,/retain all/);
  const acceptedRow={id:'base',state:'completed',engineDone:false,liveUnknown:false,sourceSha256:'b'.repeat(64),after:{},answer:'Готово.',evidence:{},protocol:{valid:true},independent:{outcome:'accepted'}};
  const evaluated={...study,rows:[acceptedRow],pairs:[],cost:{chainSpentUsd:.01,chainUnknownCalls:0},charges:[]};
  assert.equal(summarizeCampaign(evaluated).finalDecisionAudit.assessable,0,'a finite oracle alone is not an all-requirements review');
  acceptedRow.finalReview={scope:'all-agreed-requirements',candidateSha256:evidenceDigest({sourceSha256:acceptedRow.sourceSha256,after:acceptedRow.after,answer:acceptedRow.answer,evidence:acceptedRow.evidence}),evidenceSha256:'c'.repeat(64),accepted:true};
  assert.equal(summarizeCampaign(evaluated).finalDecisionAudit.falseRefusals,1);
  acceptedRow.answer='Новый ответ.';
  assert.equal(summarizeCampaign(evaluated).finalDecisionAudit.assessable,0,'a review of another final candidate cannot label a refusal');
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    const observations=[];
    const { result, progress } = await observeFinishHolds(event => { observations.push(event); throw Error('broken optional observer'); },
      () => drive(cwd, [{ name: "update_plan", args: STEPS_ARG }, EDIT]));
    assert.equal(observations.length,Object.values(result.reliability.holdCounts).reduce((a,b)=>a+b,0),'actual finish holds produce optional observations');
    assert.deepEqual([...new Set(observations.map(e=>e.id))].sort(),Object.keys(result.reliability.holdCounts).sort());
    for(const event of observations){assert.match(event.summarySha256,/^[a-f0-9]{64}$/);assert.match(event.commandEvidenceSha256,/^[a-f0-9]{64}$/);assert.ok(event.iteration>0);}
    const audit=evaluateGuardObservations(observations.map(e=>({...e,independent:{accepted:true,laterTaskDone:true}})));
    assert.ok(Object.values(audit.guards).every(g=>g.acceptedCandidateHeld===0&&g.unknown===g.observed),'later success cannot label a held candidate');
    assert.equal(audit.automaticChanges,false);
    const same={...observations[0],sourceSha256:'a'.repeat(64),contractSha256:'b'.repeat(64)};
    const other=same.id==='acceptance-missing'?'plan-unfinished':'acceptance-missing';
    const overlap=evaluateGuardObservations([same,{...same,id:other}]);
    assert.equal(overlap.overlappingCandidates.length,1,JSON.stringify({same,other,overlap}));
    assert.match(overlap.overlappingCandidates[0].decision,/review-only/);
    assert.equal(evaluateGuardObservations([same,{...same,id:other,commandEvidenceSha256:'c'.repeat(64)}]).overlappingCandidates.length,0,'new command evidence is a different candidate');
    assert.ok(!fs.readFileSync(path.join(cwd,'src/sim.js'),'utf8').includes('CrewDistressSystem'),'the requested pipeline registration is actually absent');
    const identity=createHash('sha256').update(JSON.stringify(Object.fromEntries(['sourceSha256','contractSha256','summarySha256','commandEvidenceSha256','planSha256'].map(k=>[k,same[k]])))).digest('hex');
    const labelled={...same,independent:{scope:'all-agreed-requirements',candidateSha256:identity,evidenceSha256:createHash('sha256').update(fs.readFileSync(path.join(cwd,'src/sim.js'))).digest('hex'),accepted:false}};
    assert.equal(evaluateGuardObservations([labelled]).guards[same.id].rejectedCandidateHeld,1);
    assert.equal(evaluateGuardObservations([{...labelled,independent:{...labelled.independent,candidateSha256:'0'.repeat(64),accepted:true}}]).guards[same.id].acceptedCandidateHeld,0,'a label from another candidate grants no conclusion');

    // The counts exist and match what actually happened: the plan hold fired, and it fired ONCE (every hold in
    // this engine is one-shot, so a count above 1 would mean a one-shot guard had come loose).
    assert.equal(result.reliability.holdCounts["plan-unfinished"], 1);
    for (const [id, n] of Object.entries(result.reliability.holdCounts)) {
      assert.equal(n, 1, `${id} fired ${n} times — the holds are one-shot by construction`);
    }
    // Every counted hold really was emitted, so the number is a record of the run and not a tally of intentions.
    const emitted = progress.filter((m) => /^finish\(\) held — /.test(m));
    assert.equal(emitted.length, Object.values(result.reliability.holdCounts).reduce((a, b) => a + b, 0));

    const line = progress.find((m) => m.startsWith("Hold fire-rate"));
    assert.ok(line, "a write run always reports its hold fire-rate");
    assert.match(line, /plan-unfinished: 1/);
  });
});

test("runAgent: a run where nothing fired SAYS so — silence and absence must not look alike", async () => {
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    // A read-only run does no holding; the point here is the write run below it. Drive a clean write instead:
    // a fully-ticked plan and an edit, which trips no finish hold on this tree.
    const allDone = { steps: STEPS_ARG.steps.map((s) => ({ ...s, status: "completed" })) };
    const { result, progress } = await drive(cwd, [{ name: "update_plan", args: allDone }, EDIT]);

    const line = progress.find((m) => m.startsWith("Hold fire-rate"));
    assert.ok(line, "the line is emitted even when the count is empty");
    // This is the v1.39 rule the reliability line already followed and the holds did not: an ABSENT line reads as
    // "not implemented", which is exactly how a hold that never fires hides. A run that held nothing says it.
    if (Object.keys(result.reliability.holdCounts).length === 0) {
      assert.match(line, /no finish hold fired this run/);
    } else {
      assert.match(line, /: \d+/);
    }
  });
});

test("hold counts SUM across a continuation, because a long run is where holds fire", () => {
  const merged = mergeRetryAccounting(
    { reliability: { fuzzyEdits: 2, holdCounts: { "tests-first": 1, "broad-regression": 1 } }, touchedFiles: ["a.js"] },
    { reliability: { fuzzyEdits: 3, holdCounts: { "broad-regression": 1, "self-wired-test": 1 } }, touchedFiles: ["b.js"] }
  );
  assert.deepEqual(merged.reliability.holdCounts, {
    "tests-first": 1,
    "broad-regression": 2,
    "self-wired-test": 1
  });
  // Keeping only the last segment's tally would under-report exactly the runs that hold the most — the same
  // per-segment blindness v3.64.0 closed for the file sets, one field over.
  assert.equal(merged.reliability.fuzzyEdits, 5, "the rest of the block was being dropped the same way");
  assert.deepEqual(
    mergeRetryAccounting({ reliability: { holdCounts: { "tests-first": 3 } } }, { touchedFiles: [] }).reliability.holdCounts,
    { "tests-first": 3 }
  );
  assert.deepEqual(mergeRetryAccounting({ touchedFiles: [] }, { touchedFiles: [] }).reliability.holdCounts, {});
});
