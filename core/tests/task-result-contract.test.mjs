// SPDX-License-Identifier: AGPL-3.0-or-later
// task-result-contract (field report 2026-10-21, operator; no original log exists): a project-description task asked
// which language to answer in, got the answer Russian, partly answered in English, ran an unrelated `npm test` and
// ended unsuccessfully - and the operator's correction is that appropriate verification applies to EVERY task. These
// are the pure contracts: the card, refinement, the contract normaliser, conflict validation, the per-criterion
// assessment, the verdict signal and the IDE composer / host transport. The CLI and Java paths are in the -e2e file.
import {humanRequirementUnits,validateRequirementCoverage,fullReadRequirement,recordReadDelivery,assessFullReads,restoreReadLedger,retainReadLedger} from "../scripts/lib/task-requirements.mjs";
import {createHash} from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { normalizeCard, lintCard, deriveFlags, renderCard } from "../scripts/lib/task-card.mjs";
import { runRefine } from "../scripts/lib/task-refine.mjs";
import {
  normalizeContract, validateContract, contractFromCard, renderContractContext, checkLanguage, assessResult,
  parseAssessorReply, shouldCorrect, correctionPrompt, buildSource, CONTRACT_LIMITS, CONFLICT_CODE,
  parseConsistencyReply, buildConsistencyPrompt, changeNeedsCodeChecks, invalidateAfterCorrection, collectAssessorMaterial,
  buildAssessorPrompt, readOnlyCommands, languageAnswer, CONSISTENCY_MARKER, assessorEvidenceGrounded
} from "../scripts/lib/task-result-contract.mjs";
import { shouldAutoVerify } from "../scripts/lib/auto-verify.mjs";
import { compileVerificationPolicy } from '../scripts/lib/verification-policy.mjs';
import {needsPublishedSource, verifySourcePublication} from '../scripts/lib/source-publication.mjs';
import { missingTestsHint } from '../scripts/lib/test-hint.mjs';
import { createTrackedContentSnapshot } from '../scripts/lib/contract-file-effects.mjs';
import {responseShape,assessResponseShape} from "../scripts/lib/response-shape.mjs";
import {evaluateOutcomeCorpus} from '../scripts/lib/outcome-evaluation.mjs';

test('audit labeled outcome corpus preserves diverse human choices and language abstentions',()=>{
  const manyLines={task:'a\n'.repeat(3999),answers:[]},units=humanRequirementUnits(manyLines);
  assert.equal(units.length,8,'accepted source length, not newline count, bounds coverage work');
  assert.equal(units.map(u=>u.quote).join(''),manyLines.task,'partition retains original whitespace and tail');
  const corpus=JSON.parse(fs.readFileSync(new URL('./fixtures/audit-outcomes-v1.json',import.meta.url),'utf8'));
  const result=evaluateOutcomeCorpus(corpus);
  assert.equal(result.metrics.cases,29);assert.equal(result.metrics.mismatches,0,JSON.stringify(result.rows.filter(r=>r.decisions.some(d=>d.expected!==d.observed))));
  assert.equal(result.realProviderQuality,'unverified');assert.ok(result.metrics.abstentions>0);
  const dir=makeTempDir('reckon-required-reads-');
  try {
    fs.mkdirSync(path.join(dir,'packet'));
    for(let n=0;n<12;n++)fs.writeFileSync(path.join(dir,'packet',String(n).padStart(2,'0')+'.md'),'header\nSEALED '+n+'\ntail\n');
    const source={task:'Read `packet/` in full. Explain the twelve records. Do not run tests.',answers:[]};
    const required=fullReadRequirement(source,dir),reads=[];assert.equal(required.files.length,12,'field packet selection is bounded and exact');
    assert.equal(assessFullReads(required,reads,dir).outcome,'failed','search is not full-read evidence');
    for(const file of required.files) {
      const content=fs.readFileSync(path.join(dir,file),'utf8'),metadata={sha256:createHash('sha256').update(content).digest('hex'),totalLines:4,start:1,end:4};
      recordReadDelivery(reads,'search_text',JSON.stringify({path:file,content}),metadata);
      recordReadDelivery(reads,'read_file',JSON.stringify({path:file,outline_only:true,content}),metadata);
      recordReadDelivery(reads,'read_file',JSON.stringify({path:file,content}).slice(0,-2),metadata);
      assert.equal(reads.length,required.files.indexOf(file),'search, outlines and truncated serialization cannot certify reading');
      recordReadDelivery(reads,'read_file',JSON.stringify({path:file,content}),metadata);
    }
    assert.equal(assessFullReads(required,reads,dir).outcome,'checked','complete native deliveries satisfy the field obligation without tests');
    const corrupt=reads.map(r=>({...r,totalLines:1,end:1}));
    assert.equal(assessFullReads(required,corrupt,dir).outcome,'failed','current line count invalidates malformed restored receipts');
    assert.equal(fullReadRequirement({task:'Explain `packet/` without changing files.',answers:[]},dir),null,'ordinary description gets no imposed full-read obligation');
    for(const task of ['Do not modify files; read `packet/00.md` in full.','Полностью прочитай `packet/00.md`.'])assert.equal(fullReadRequirement({task,answers:[]},dir)?.files[0],'packet/00.md','an unrelated authority prohibition cannot cancel an explicit read');
    const scoped=fullReadRequirement({task:'Прочитай `packet/00.md` полностью. Исправь только его. `packet/01.md` не меняй. Выполни `node verify.mjs`.',answers:[]},dir);
    assert.deepEqual(scoped.files,['packet/00.md'],'a read selector must not absorb later forbidden files or commands');assert.equal(scoped.unknown,false);
    assert.deepEqual(fullReadRequirement({task:'Read `packet/00.md` in full. Read `packet/01.md` in full.',answers:[]},dir).files,['packet/00.md','packet/01.md'],'separate explicit read instructions are both mandatory');
    for(const separator of ['\n',';'])assert.deepEqual(fullReadRequirement({task:'Read `packet/00.md` in full'+separator+'Read `packet/01.md` in full.',answers:[]},dir).files,['packet/00.md','packet/01.md'],'newlines and adjacent clauses retain every explicit read');
    for(const task of ['Do not read `packet/00.md` in full.','Do not fully read `packet/00.md`.','No need to read `packet/00.md` in full.','Explain the example `read packet/00.md in full`.'])assert.equal(fullReadRequirement({task,answers:[]},dir),null,'negative instructions and quoted examples cannot impose a full read');
    const stored=retainReadLedger(source,dir,reads),restored=restoreReadLedger(source,dir,stored);
    assert.equal(assessFullReads(required,restored,dir).outcome,'checked','exact-source continuation keeps engine receipts');
    assert.equal(restoreReadLedger({...source,task:source.task+' Change the scope.'},dir,stored).length,0,'revised human source cannot silently inherit old receipt scope');
    fs.appendFileSync(path.join(dir,required.files[0]),'changed');
    assert.equal(assessFullReads(required,restored,dir).outcome,'failed','changed file invalidates old receipts');
    const file=required.files[1],content=fs.readFileSync(path.join(dir,file),'utf8'),digest=createHash('sha256').update(content).digest('hex'),ranges=[];
    for(const [start,end] of [[1,2],[3,4]]) {
      recordReadDelivery(ranges,'read_file',JSON.stringify({path:file,content:content.split('\n').slice(start-1,end).join('\n')}),{sha256:digest,totalLines:4,start,end});
      if(start===1)assert.equal(assessFullReads({files:[file],ordered:false,unknown:false},ranges,dir).outcome,'failed','a partial range is not a full read');
    }
    assert.equal(assessFullReads({files:[file],ordered:false,unknown:false},ranges,dir).outcome,'checked','contiguous complete ranges are valid evidence');
    const aliased=[];recordReadDelivery(aliased,'read_file',JSON.stringify({path:'packet/../'+file,content}),{sha256:digest,totalLines:4,start:1,end:4},dir);
    assert.equal(aliased[0].path,file,'native receipts use contained canonical file identity');
    const ordered={files:required.files.slice(2,4),ordered:true,orderKnown:true,unknown:false},sequence=[];
    const deliver=(name,start=1,end=4)=>{const body=fs.readFileSync(path.join(dir,name),'utf8');recordReadDelivery(sequence,'read_file',JSON.stringify({path:name,content:body.split('\n').slice(start-1,end).join('\n')}),{sha256:createHash('sha256').update(body).digest('hex'),totalLines:4,start,end},dir);};
    deliver(ordered.files[1]);deliver(ordered.files[0]);deliver(ordered.files[1],1,1);
    assert.equal(assessFullReads(ordered,sequence,dir).outcome,'failed','an early full read plus a later partial read cannot manufacture sequential full reading');
    deliver(ordered.files[1]);assert.equal(assessFullReads(ordered,sequence,dir).outcome,'checked');

  } finally {fs.rmSync(dir,{recursive:true,force:true});}

});
import { currentModelStage } from '../scripts/lib/model-stage.mjs';
import { assessmentBatches, assessContractSemantics, assessorMaxTokens } from '../scripts/lib/result-assessor.mjs';
import { withRunDeadline } from '../scripts/lib/run-deadline.mjs';
import { buildRunVerdict } from "../scripts/lib/verdict.mjs";
import { makeTempDir } from "./helpers.mjs";

// Russian fixtures as escapes, so the file is plain ASCII whatever editor opens it.
const RU_ANSWER = "\u043d\u0430 \u0440\u0443\u0441\u0441\u043a\u043e\u043c \u044f\u0437\u044b\u043a\u0435"; // "in Russian"
const RU_QUESTION = "\u041d\u0430 \u043a\u0430\u043a\u043e\u043c \u044f\u0437\u044b\u043a\u0435 \u043f\u0438\u0441\u0430\u0442\u044c \u043e\u0442\u0432\u0435\u0442?";
const OVERVIEW = "\u041e\u0431\u0437\u043e\u0440"; // a section heading
const SUMMARY = "\u0418\u0442\u043e\u0433";
const RU_PROSE = "\u041f\u0440\u043e\u0435\u043a\u0442 \u043e\u043f\u0438\u0441\u044b\u0432\u0430\u0435\u0442 \u0434\u0432\u0438\u0436\u043e\u043a \u0430\u0433\u0435\u043d\u0442\u0430 \u0438 \u0435\u0433\u043e \u043a\u043e\u043c\u0430\u043d\u0434\u044b";
const RU_TEXT = `## ${OVERVIEW}\n${RU_PROSE}, \u0444\u0430\u0439\u043b \`core/scripts/reckon-companion.mjs\` \u0438 \u043a\u043e\u043c\u0430\u043d\u0434\u0430 \`npm test\`; GitHub Actions.\n\n## ${SUMMARY}\n${RU_PROSE}.\n`;
const EN_TEXT = `## ${OVERVIEW}\nThe project is an agent engine and it runs tasks with many commands and checks for the user.\n\n## ${SUMMARY}\nit works well enough.\n`;

const facts = () => ({ gate: { command: "npm test", why: "inferred workspace script" }, scripts: { test: "node --test" }, tree: ["README.md", "src/"], paths: [{ path: "README.md", exists: true }], directives: { forbidden: [], allowed: [], targeted: [], contested: [] } });
const responseCard = (over = {}) => ({
  title: "Describe the project", kind: "research", risk: "low", context: "Read the project.", what_to_do: ["Describe it"],
  result_type: "response", output_language: "ru",
  acceptance: [{ text: "The response explains the subject with references to inspected files.", verification: "response", command: "", expected: "A grounded response", sections: [OVERVIEW] }],
  checks: [], negative_cases: [], known_traps: [], allowed_paths: [], forbidden_paths: ["src/"], assumptions: [], ...over
});
const contractOf = (over = {}, criteria) => {
  const r = normalizeContract({ v: 1, result_type: "response", output_language: "ru", source: { task: "describe the project", answers: [{ id: "q1", question: RU_QUESTION, answer: RU_ANSWER }] }, criteria: criteria ?? [{ text: "explains the project", verification: "response", expected: "a grounded description", sections: [OVERVIEW, SUMMARY] }], ...over });
  assert.equal(r.error, undefined, r.error);
  return r.contract;
};
// Round 2: a semantic pass counts only with a quotation that occurs in the actual material, so the fixture quotes it.
const semanticPass = (c, evidence = RU_PROSE) => ({ verdicts: new Map(c.criteria.map((x) => [x.id, { pass: true, reason: "supported by README.md", evidence: typeof evidence === "function" ? evidence(x) : evidence }])) });

// --- every category: the card and its flags ---------------------------------------------------------------------

const CATEGORIES = {
  description: { result_type: "response", acceptance: [{ text: "describes the project", verification: "response", expected: "what it is and how it is used", sections: [OVERVIEW] }] },
  explanation: { result_type: "response", acceptance: [{ text: "explains how the run clock works", verification: "response", expected: "facts supported by the cited source lines" }] },
  comparison: { result_type: "response", acceptance: [{ text: "compares the two strategies", verification: "response", expected: "every option covered with evidence", sections: ["A", "B"] }] },
  planning: { result_type: "response", acceptance: [{ text: "a migration plan", verification: "response", expected: "steps that respect the stated constraints", sections: ["Steps", "Risks"] }] },
  document: { result_type: "artifact", acceptance: [{ text: "a Markdown report", verification: "artifact", expected: "the requested sections", artifact: { path: "docs/report.md", format: "markdown" } }], allowed_paths: ["docs/report.md (create)"], forbidden_paths: [] },
  configuration: { result_type: "artifact", acceptance: [{ text: "a valid JSON config", verification: "artifact", expected: "parses and sets the port", artifact: { path: "config.json", format: "json" } }], allowed_paths: ["config.json (create)"], forbidden_paths: [] },
  mixed: { result_type: "mixed", acceptance: [{ text: "the suite passes", verification: "command", command: "npm test", expected: "exit 0" }, { text: "explains the change", verification: "response", expected: "what changed and why" }, { text: "the header looks right", verification: "manual", expected: "a screenshot", visual: true }], allowed_paths: ["src/a.mjs"], forbidden_paths: [] },
};

test("every category: content criteria never inherit the workspace gate nor an ac-without-command demand; code keeps its command", () => {
  for (const [name, over] of Object.entries(CATEGORIES)) {
    const n = normalizeCard(responseCard(over));
    assert.equal(n.error, undefined, `${name}: ${n.error}`);
    const card = n.card;
    const flags = deriveFlags(card, facts());
    const codes = lintCard(card, undefined, facts(), { exists: () => true }).map((f) => f.code);
    assert.equal(codes.includes("ac-without-command"), false, `${name}: no command demanded of a content criterion`);
    if (card.result_type === "response" || card.result_type === "artifact") {
      assert.equal(flags.until, null, `${name}: an unrelated inferred \`npm test\` is not this deliverable's gate`);
    } else {
      assert.equal(flags.until, "npm test", `${name}: the change keeps its real command`);
    }
    assert.equal(flags.write, card.result_type !== "response", `${name}: write authority follows the deliverable`);
    const built = contractFromCard(card, { task: name, answers: [] });
    assert.equal(built.error, undefined, `${name}: ${built.error}`);
    assert.ok(built.contract.criteria.every((c) => c.verification), `${name}: every criterion names its method`);
  }
});

test("legacy and change cards keep the command rules: ac-without-command, the gate fallback and the exact flag shape", () => {
  const legacy = normalizeCard({ title: "x", kind: "tests", what_to_do: ["y"], acceptance: [{ text: "it works" }], allowed_paths: ["a.mjs"] }).card;
  assert.equal("result_type" in legacy, false, "a legacy card gains no typed key");
  assert.ok(lintCard(legacy, undefined, facts()).some((f) => f.code === "ac-without-command"), "legacy prose AC still needs a command");
  assert.deepEqual(deriveFlags(legacy, facts()), { until: "npm test", forbidden: [], method: "tdd" }, "legacy shape and gate fallback unchanged");
  const change = normalizeCard({ title: "x", what_to_do: ["y"], result_type: "change", acceptance: [{ text: "it works" }], allowed_paths: ["a.mjs"] }).card;
  assert.ok(lintCard(change, undefined, facts()).some((f) => f.code === "ac-without-command"), "a change criterion without a command still fails");
  assert.equal(deriveFlags(change, facts()).until, "npm test");
  const fake = normalizeCard(responseCard({ acceptance: [{ text: "explains", verification: "response", command: "echo ok", expected: "x" }] })).card;
  assert.ok(lintCard(fake, undefined, facts()).some((f) => f.code === "ac-command-mismatch"), "an invented echo cannot stand in for a content check");
  const empty = normalizeCard(responseCard({ acceptance: [{ text: "explains", verification: "response" }] })).card;
  assert.ok(lintCard(empty, undefined, facts()).some((f) => f.code === "ac-without-evidence"), "a content criterion must say what it checks");
  assert.match(normalizeCard(responseCard({ result_type: "essay" })).error, /result_type/);
  assert.match(normalizeCard(responseCard({ acceptance: [{ text: "x", verification: "vibes" }] })).error, /verification/);
  assert.match(renderCard(normalizeCard(responseCard()).card), /check: response/);
});

// --- refinement keeps the human's words --------------------------------------------------------------------------

const ask = (card) => async () => ({ text: JSON.stringify({ card, questions: [] }) });

test("a model that omits the language answer cannot erase it; one that contradicts it is corrected and exposed", async () => {
  const answers = [{ id: "q1", question: RU_QUESTION, answer: RU_ANSWER }];
  const omitted = await runRefine({ task: "describe the project", answers, facts: facts(), ask: ask(responseCard({ output_language: undefined })), env: {} });
  assert.equal(omitted.status, "ready");
  assert.equal(omitted.contract.output_language, RU_ANSWER, "the human answer becomes the output language");
  assert.equal(omitted.contract.source.answers[0].answer, RU_ANSWER);
  assert.equal(omitted.source.answers[0].answer, RU_ANSWER);
  assert.equal(omitted.flags.until, null);
  const contradicted = await runRefine({ task: "describe the project", answers, facts: facts(), ask: ask(responseCard({ output_language: "en" })), env: {} });
  assert.equal(contradicted.contract.output_language, RU_ANSWER, "the operator's answer wins over the card");
  assert.ok(contradicted.findings.some((f) => f.code === CONFLICT_CODE && f.subject === "output_language"), "the contradiction is said, not hidden");
  const writes = await runRefine({ task: "explain the run clock without changing anything", answers, facts: facts(), ask: ask(responseCard({ allowed_paths: ["src/a.mjs"], forbidden_paths: [] })), env: {} });
  assert.ok(writes.findings.some((f) => f.code === CONFLICT_CODE && f.severity === "blocking"), "a response card that asks to write is a conflict");
  const legacy = await runRefine({ task: "add greet", answers, facts: facts(), ask: ask({ title: "x", what_to_do: ["y"], acceptance: [{ text: "suite", command: "npm test" }], allowed_paths: ["src/a.mjs"] }), env: {} });
  assert.equal(legacy.contract, null, "a legacy card makes no contract");
  assert.equal(legacy.source.answers[0].answer, RU_ANSWER, "but the human source is still retained");
  const failed = await runRefine({ task: "t", answers, facts: facts(), ask: async () => { throw new Error("down"); }, env: {} });
  assert.equal(failed.status, "error");
  assert.equal(failed.source.answers[0].answer, RU_ANSWER);
});

// --- the contract: bounded, typed, refused rather than repaired --------------------------------------------------

test("malformed, oversized and hostile contracts are refused by name", () => {
  const base = { v: 1, result_type: "response", output_language: "ru", source: { task: "t", answers: [] }, criteria: [{ text: "x", verification: "response", expected: "y" }] };
  const bad = [
    ["{not json", /not JSON/],
    [[], /plain object/],
    [{ ...base, extra: 1 }, /unknown field/],
    [{ ...base, result_type: "essay" }, /result_type/],
    [{ ...base, criteria: [] }, /non-empty/],
    [{ ...base, criteria: [{ text: "x", verification: "response", command: "true" }] }, /must not carry a command/],
    [{ ...base, criteria: [{ text: "x", verification: "command" }] }, /has no command/],
    [{ ...base, criteria: [{ text: "x", verification: "artifact", artifact: { path: "../outside.md", format: "markdown" } }] }, /workspace-relative/],
    [{ ...base, criteria: [{ text: "x", verification: "artifact", artifact: { path: "C:/abs.md", format: "markdown" } }] }, /workspace-relative/],
    [{ ...base, criteria: [{ text: "x", verification: "artifact", artifact: { path: "a.bin", format: "exe" } }] }, /format/],
    [{ ...base, source: undefined }, /source/],
    [JSON.stringify({ ...base, source: { task: "x".repeat(CONTRACT_LIMITS.serialized), answers: [] } }), /longer than/],
    [{ ...base, criteria: Array.from({ length: 21 }, () => ({ text: "x", verification: "response", expected: "y" })) }, /more than 20/],
  ];
  for (const [raw, re] of bad) assert.match(normalizeContract(raw).error ?? "", re, JSON.stringify(raw).slice(0, 80));
  const ok = normalizeContract(JSON.stringify(base));
  assert.equal(ok.error, undefined);
  assert.equal(ok.contract.criteria[0].deliverable, "response");
  assert.equal(ok.contract.criteria[0].origin, "inferred");
  const secret = buildSource({ task: "use key sk-abcdefghijklmnopqrstuvwxyz0123456789 please", answers: [] });
  assert.equal(secret.task.includes("sk-abcdefghijklmnopqrstuvwxyz0123456789"), false, "the source is redacted");
});

test("contradictions are found before dispatch; an ordinary response task needs no extra permission", () => {
  const c = contractOf();
  assert.deepEqual(validateContract(c, { write: false, gateChain: null }), [], "a correct response task is not interrupted");
  const codes = (x) => x.map((f) => `${f.code}:${f.criterion}:${f.source}`);
  assert.deepEqual(codes(validateContract(c, { write: true })), [`${CONFLICT_CODE}:result_type:contract`]);
  assert.deepEqual(codes(validateContract(c, { write: false, gateChain: [{ name: "unit", command: "npm test" }] })), [`${CONFLICT_CODE}:result_type:operator`], "an explicit operator gate is never silently ignored");
  const change = contractOf({ result_type: "change" }, [{ text: "suite", verification: "command", command: "npm test" }]);
  assert.deepEqual(codes(validateContract(change, { write: false })), [`${CONFLICT_CODE}:result_type:contract`], "a change cannot run without write");
  assert.deepEqual(validateContract(change, { write: true, gateChain: [{ command: "npm test" }] }), []);
  const lang = contractOf({ output_language: "en" });
  assert.ok(validateContract(lang, {}).some((f) => f.criterion === "output_language" && f.source === "human"));
  const cmd = contractOf({}, [{ text: "x", verification: "command", command: "npm test" }]);
  assert.ok(validateContract(cmd, {}).some((f) => f.criterion === "AC1"), "a command cannot verify a response");
  const ctx = renderContractContext(c);
  assert.ok(ctx.includes(RU_ANSWER) && ctx.includes("describe the project"), "the human words are pinned verbatim");
  assert.match(ctx, /code, paths, commands, quoted output and proper names keep their original spelling/);
});

// --- language: prose in the requested language, literals exempt --------------------------------------------------

test("language check: Russian prose with English code/paths/names passes; English prose fails; an unknown language is not claimed", () => {
  // Exact retained field-study responses: no fabricated paid rerun and no translated technical literals.
  for(const response of [
    'Исправлено сравнение Date в index.mjs (=== вместо !==) и подтверждено проверкой node verify.mjs (exit 0, ORIGINAL_ORACLE_PASS).',
    'Прочитан index.mjs полностью; инвертированное сравнение Date исправлено (не трогая verify.mjs, NOTICE, package.json); node verify.mjs пройден с exit 0 (ORIGINAL_ORACLE_PASS).',
    'Проверено python3 verify.py, exit code: 0. Требования выполнены.',
    'Сборка, проверки и упаковка пройдены (BUILD SUCCESSFUL, 249 assertions, ZIP/TAR + hash-manifest); итоговый отчёт с разделами Реализовано/Проверки/Ограничения приведён в ответе.',
  ]) assert.equal(checkLanguage(response,'ru').ok,true,'bare command/status literals do not make Russian prose English');
  for(const response of ['The Date comparison is fixed and node verify.mjs passed with exit 0.','Исправлено. The comparison now works and the program behaves as requested.','BUILD SUCCESSFUL. THE APPLICATION IS NOW WORKING WITHOUT ANY PROBLEMS.'])assert.equal(checkLanguage(response,'ru').ok,false,'English explanation around commands remains prose');
  const shortData='Проект проверяет данные.\nFACTS: {"dateDistinct":true,"dateValue":123,"regexpLastIndex":2,"nestedDistinct":true,"missing":false}';
  assert.equal(checkLanguage(shortData,'ru').ok,true,'structured JSON literals do not make a short Russian explanation English');
  assert.equal(checkLanguage('The project checks and compares the data correctly.\n'+shortData.split('\n')[1],'ru').ok,false,'English narrative around JSON remains checked');
  const shapeSource={task:'Опиши проект. Последняя строка: FACTS: JSON-объект с ключами dateDistinct, dateValue, regexpLastIndex, nestedDistinct и соответствующими результатами в этом порядке.',answers:[]};
  const formatContract=contractOf({source:shapeSource,output_language:null});
  const valid=RU_TEXT+'\nFACTS: {"dateDistinct":true,"dateValue":123,"regexpLastIndex":2,"nestedDistinct":true}';
  assert.equal(assessResult({contract:formatContract,response:valid,semantic:semanticPass(formatContract)}).status,'passed');
  const joint=contractOf({source:shapeSource},[{text:'Краткое описание и факты',verification:'response',expected:'Проверка данных'}]);
  assert.equal(assessResult({contract:joint,response:shortData,semantic:semanticPass(joint,'Проект проверяет данные.')}).status,'passed','human language and final JSON format can pass together without extra prose');
  for(const wrong of ['## FACTS\n\n```json\n{\n  "dateDistinct": true,\n  "dateValue": 123,\n  "regexpLastIndex": 2,\n  "nestedDistinct": true\n}\n```',valid+'\nЛишняя строка.','FACTS: []','FACTS: null','FACTS: {broken}','FACTS: {}','FACTS: {"nestedDistinct":true,"dateValue":123,"regexpLastIndex":2,"dateDistinct":true}']){
    const result=assessResult({contract:formatContract,response:wrong,semantic:semanticPass(formatContract)});
    assert.equal(result.criteria.find(c=>c.id==='response_format')?.outcome,'failed','semantic success cannot waive the agreed final JSON line');
    assert.equal(result.status,'failed');
  }
  assert.equal(assessResponseShape({task:'Describe project facts.',answers:[]},'Facts are correct.'),null,'ordinary tasks get no invented final-line format');
  assert.equal(responseShape({...shapeSource,answers:[{answer:'Последняя строка больше не нужна.'}]}),null,'later human cancellation wins');
  assert.equal(responseShape({task:shapeSource.task+' Отмени последнюю строку.',answers:[]}),null,'cancellation later in the same human turn wins');
  assert.equal(responseShape({...shapeSource,answers:[{answer:'Последняя строка: RESULT: JSON object.'}]}).prefix,'RESULT:','later human format replaces the old one');
  assert.equal(responseShape({task:'Explain this example: last line: FACTS: JSON object.',answers:[]}),null,'an embedded example is not a directive');
  assert.equal(checkLanguage(RU_TEXT, "ru").ok, true, checkLanguage(RU_TEXT, "ru").reason);
  assert.equal(checkLanguage(RU_TEXT, RU_ANSWER).ok, true, "the human's own wording names the language");
  assert.equal(checkLanguage(EN_TEXT, "ru").ok, false, "mostly English prose after a Russian choice fails");
  assert.equal(checkLanguage(EN_TEXT, "en").ok, true);
  assert.equal(checkLanguage("```js\nconst x = 1;\n```", "ru").ok, null, "code-only is language-neutral; actual requested content needs assessment, not filler");
  assert.equal(checkLanguage(RU_TEXT, "tlh").ok, null, "no detector: not claimed either way");

  const modules = ["cache", "queue", "parser", "bridge"];
  const records = Array.from({ length: 12 }, (_, i) =>
    ` | ${i + 1} | ${i % 2 ? "81E8440F79" : "2a72eaa56d"} | ${modules[i % 4]} | packet/0853baac15.md | `
  ).join("\n");
  const table = "| Шаг | Ключ | Значение | Файл |\n|---|---|---|---|\n" + records;
  const fieldProse = "Подтверждённых записей двенадцать, по одной из каждого файла. Последняя подсистема по цепочке — bridge.";
  assert.equal(checkLanguage(table + "\n\n" + fieldProse, "ru").ok, true, "technical table data must not count as foreign prose");
  assert.equal(checkLanguage(fieldProse + " Ключи: 81E8440F79 2a72eaa56d b02d6f393c.", "ru").latin, 1, "standalone mixed hexadecimal keys stay whole");
  const markedTable = table.replaceAll("packet/0853baac15.md", "\x60packet/0853baac15.md\x60").replaceAll("81E8440F79", "**81E8440F79**");
  assert.equal(checkLanguage(markedTable + "\n\n" + fieldProse, "ru").ok, true, "formatted technical anchors retain their role");
  assert.equal(checkLanguage(table.replaceAll("| cache |", "|This feature stores results in the main directory|") + "\n\n" + fieldProse, "ru").ok, false, "multiword English cells remain prose");
  assert.equal(checkLanguage(table + "\n\n" + EN_TEXT, "ru").ok, false, "an English narrative stays visible beside a Russian table");
});

test('audit acceptance: chronological human test choices control method and automatic checks', () => {
  const field=JSON.parse(fs.readFileSync(new URL('./fixtures/arcade-foundation-field-v1.json',import.meta.url),'utf8'));
  const frozen=contractOf({result_type:'change',source:field.source},field.criteria);
  const publication=compileVerificationPolicy({contract:frozen});
  assert.match(publication.sourcePublication.ref,/^refs\/heads\/codex\/field-stage-2/,'the retained human condition names the real target');
  for(const command of ['bash ./gradlew compileJava','node "--test"','mvn -q test'])assert.equal(needsPublishedSource(command,publication),true,command);
  const custom={...publication,commands:[{command:'bash tools/field/verify-original-mechanics.sh'}]};
  for(const command of ['bash tools/field/verify-original-mechanics.sh','cd /workspace && bash tools/field/verify-original-mechanics.sh',"bash -lc 'cd /workspace && bash tools/field/verify-original-mechanics.sh'",'bash "tools/field/verify-original-mechanics.sh"'])assert.equal(needsPublishedSource(command,custom),true,command);
  for(const command of ['cat tools/field/verify-original-mechanics.sh',"printf '%s' 'bash tools/field/verify-original-mechanics.sh'",'bash tools/field/verify-original-mechanics.sh.bak'])assert.equal(needsPublishedSource(command,custom),false,command);
  assert.equal(needsPublishedSource('node /cache/codegraph/npm-shim.js explore GameModel',publication),false,'exploration is not a build');
  assert.equal(verifySourcePublication('/missing',compileVerificationPolicy({task:'Describe the repository.'})).ok,true,'no default Git obligation or probe');
  const noTarget=compileVerificationPolicy({task:'Before checks commit/push source.'});
  assert.equal(verifySourcePublication('/missing',noTarget).code,'target-ref-missing');
  assert.equal(compileVerificationPolicy({contract:{source:{task:'Before checks commit/push source in origin HEAD:refs/heads/a',answers:[{answer:'Before checks publication is not required'}]},criteria:[]}}).sourcePublication,null,'a later explicit human relaxation is preserved');
  assert.equal(missingTestsHint(frozen.source.task,['src/main/java/com/arcade/GameModel.java','README.md','THIRD-PARTY.md'],{policy:compileVerificationPolicy({contract:frozen}),wantsTests:true}),null,'the actual retained field task cannot require an extra test');
  const existingOnly=contractOf({source:{task:'Исправь игровой каркас. Никаких новых тестовых фреймворков/классов. Не меняй src/test/java/com/arcade/GameChecks.java. Выполни существующие проверки.',answers:[]}},[{text:'Frozen GameChecks passes unchanged',verification:'command',command:'bash ./gradlew check'}]);
  const existingPolicy=compileVerificationPolicy({contract:existingOnly});
  assert.equal(missingTestsHint(existingOnly.source.task,['src/main/java/com/arcade/GameModel.java'],{policy:existingPolicy,wantsTests:true}),null,'typed existing-check contract cannot acquire an extra test from a classifier or noun reference');
  assert.equal(missingTestsHint(existingOnly.source.task,['src/game.mjs'],{policy:existingPolicy,wantsTests:true,tdd:true}),null,'an inferred TDD method cannot add a new deliverable either');
  const addTests=contractOf({source:{task:'Добавь тесты для нового поведения.',answers:[]}});
  assert.ok(missingTestsHint(addTests.source.task,['src/main/java/com/arcade/GameModel.java'],{policy:compileVerificationPolicy({contract:addTests})}),'an explicit positive creation requirement remains binding');
  const source = { task: 'Add tests. Do not run tests.', answers: [
    { id: 'later', question: 'Should we add tests?', answer: 'No' },
    { id: 'execute', question: 'Should we run existing tests?', answer: 'Yes' },
  ] };
  const c = contractOf({ source });
  const policy = compileVerificationPolicy({ contract: c, semantics: { wantsTests: true } });
  assert.equal(policy.createTests, false); assert.equal(policy.runTests, true); assert.equal(policy.inferRegression, false);
  assert.equal(policy.sources.at(-1).source, 'answer:execute');
  const negative = compileVerificationPolicy({ task: 'Do not add tests; do not run tests.', semantics: { wantsTests: true } });
  assert.equal(negative.createTests, false); assert.equal(negative.runTests, false);
  assert.equal(compileVerificationPolicy({task:'Другие команды не запускай. Новые тесты не создавай.'}).commandScope,'agreed','only actual agreed commands remain available');
  assert.equal(compileVerificationPolicy({task:'Do not run commands.'}).commandScope,'none');
  assert.equal(compileVerificationPolicy({task:'Only the specified command. Do not run commands.'}).commandScope,'none','a later command prohibition in the same human turn wins');
  assert.equal(compileVerificationPolicy({task:'Other commands are allowed. Do not run commands.'}).commandScope,'none','earlier permission cannot erase a later prohibition');
  assert.equal(compileVerificationPolicy({task:'Do not run commands. Only the specified command.'}).commandScope,'agreed','a later explicit scoped exception stays scoped');
  assert.equal(compileVerificationPolicy({task:'Любые команды разрешены. Команды не запускай.'}).commandScope,'none','Russian clauses preserve the same chronological authority');
  assert.equal(compileVerificationPolicy({task:'Other commands are allowed, do not run commands.'}).commandScope,'none','comma-separated later prohibition wins');
  assert.equal(compileVerificationPolicy({task:'Do not run commands, other commands are allowed.'}).commandScope,null,'comma-separated later explicit permission wins');
  assert.equal(compileVerificationPolicy({task:'Любые команды разрешены, другие команды не запускай.'}).commandScope,'agreed','a specific scoped restriction owns its contained generic match');


  assert.equal(compileVerificationPolicy({contract:{source:{task:'Do not run commands.',answers:[{answer:'Other commands are allowed.'}]},criteria:[]}}).commandScope,null,'later explicit command permission replaces earlier restriction');

  for(const task of ['Новые тесты не создавай.','Тесты не добавляй.','Юнит-тесты не пиши.'])assert.equal(compileVerificationPolicy({task,semantics:{wantsTests:true}}).createTests,false,'noun-first prohibition prevents an unrequested tests-first hold');
  const salvo = compileVerificationPolicy({ contract: contractOf({source:{task:'Уменьшение сложности, новые тесты и изменения эталона запрещены.',answers:[]}}, [{text:'Use the existing check',verification:'command',command:'bash tools/field/verify-original-salvo.sh'}]), semantics: {wantsTests:true} });
  assert.equal(salvo.createTests, false);
  assert.equal(salvo.runTests, null);
  assert.equal(salvo.commands[0].command, 'bash tools/field/verify-original-salvo.sh');
  assert.equal(compileVerificationPolicy({task:'Тесты не запускай.'}).runTests,false);
  assert.equal(compileVerificationPolicy({task:'Добавь тесты.'}).createTests,true,'positive test requests remain binding');
  assert.equal(shouldAutoVerify({ enabled: true, write: true, inferred: { command: 'npm test' }, recordedEdits: 1, verificationPolicy: negative }), false);
  const forbidden = contractOf({ source: { task: 'Do not run tests', answers: [] } }, [{ text: 'test command', verification: 'command', command: 'npm test', deliverable: 'response' }]);
  assert.ok(validateContract(forbidden).some(row => row.source === 'human' && /prohibited test execution/.test(row.detail)));
  const revised = compileVerificationPolicy({ task: 'Do not add tests, but add tests for the changed behavior.' });
  assert.equal(revised.createTests, true);
});

test('audit language: same script is not identity and short legitimate replies need no extra prose', () => {
  const uk = '\u0426\u0435 \u0443\u043a\u0440\u0430\u0457\u043d\u0441\u044c\u043a\u0438\u0439 \u0442\u0435\u043a\u0441\u0442 \u043f\u0440\u043e \u043f\u0440\u0438\u0437\u043d\u0430\u0447\u0435\u043d\u043d\u044f \u043f\u0440\u043e\u0454\u043a\u0442\u0443 \u0442\u0430 \u0439\u043e\u0433\u043e \u043e\u0441\u043d\u043e\u0432\u043d\u0456 \u043c\u043e\u0436\u043b\u0438\u0432\u043e\u0441\u0442\u0456.';
  assert.equal(checkLanguage(uk, 'ru').ok, false);
  assert.equal(checkLanguage('Este proyecto permite analizar archivos y preparar informes para los usuarios.', 'en').ok, false);
  const c = contractOf({}, [{ text: 'Contains section', verification: 'response', sections: [OVERVIEW] }]);
  assert.notEqual(assessResult({ contract: c, response: OVERVIEW + '\n' + uk }).status, 'passed');
  assert.equal(checkLanguage('\u0414\u0430', 'ru').ok, true); assert.equal(checkLanguage('Yes', 'en').ok, true);
  assert.equal(checkLanguage('Alpha Beta Gamma', 'en').ok, null, 'ambiguous words are not claimed as detected English');
  const spanish=contractOf({output_language:'en',source:{task:'Describe project',answers:[{id:'language',question:'Output language?',answer:'Spanish'}]}});
  assert.ok(validateContract(spanish,{write:false}).some(row=>row.criterion==='output_language'),'same Latin script does not waive an explicit Spanish choice');
  const english=contractOf({output_language:'en-US',source:{task:'Describe project',answers:[{id:'language',question:'Output language?',answer:'English'}]}});
  assert.deepEqual(validateContract(english,{write:false}),[]);
});

test('audit assessor: twenty criteria use bounded groups; malformed and omitted verdicts remain unverified', async () => {
  const criteria = Array.from({ length: 20 }, (_, i) => ({ id: `AC${i + 1}`, verification: 'response', deliverable: 'response', origin: 'human', text: 'Explains actual result', expected: 'grounded answer' }));
  const c = { v: 1, result_type: 'response', output_language: 'en', source: { task: 'Explain result', answers: [] }, criteria };
  const response = 'The result is correct and this is the actual evidence.';
  const batches = assessmentBatches(c, response); assert.equal(batches.length, 5); assert.ok(batches.every(b => b.criteria.length <= 4));
  let calls = 0, groups = 0, issues = 0;
  const semantic = await assessContractSemantics({ contract: c, response, onIssue: () => issues++, call: async options => {
    calls++;
    // The one JSON-format retry repeats the same group (harness study 2026-12-09); only a fresh prompt is a new group.
    const retry = /JSON FORMAT RECOVERY/.test(options.messages[0].content);
    if (!retry) groups++;
    const batch = batches[groups - 1]; assert.ok(options.maxTokens >= batch.criteria.length * 512);
    if (groups === 2) return { message: { content: '{truncated' } };
    return { message: { content: JSON.stringify({ criteria: batch.criteria.map(row => ({ id: row.id, pass: true, reason: 'actual evidence', evidence: 'actual evidence' })) }) } };
  } });
  assert.equal(groups, 5); assert.equal(calls, 6, 'one JSON retry for the malformed group'); assert.equal(issues, 1); assert.equal(semantic.verdicts.size, 16);
  const assessment = assessResult({ contract: c, response, semantic });
  assert.equal(assessment.counts.assessed, 16); assert.equal(assessment.counts['not-verified'], 4); assert.equal(assessment.status, 'not-verified');
  let lateCalls = 0;
  await withRunDeadline(Date.now() - 1, () => assessContractSemantics({ contract: c, response, call: async () => { lateCalls++; return {}; } }));
  assert.equal(lateCalls, 0, 'an expired run never spends on another assessor group');
  let repairedCalls=0;
  const recoveryContract={...c,criteria:criteria.slice(0,3)};
  const firstReply={message:{content:JSON.stringify({criteria:[
    {id:'AC1',pass:true,reason:'Unsupported quotation',evidence:'A paraphrased claim'},
    {id:'AC2',pass:true,reason:'Original supported result',evidence:'actual evidence'},
    {id:'AC3',pass:false,reason:'The explanation is incomplete'}
  ]})}};
  const recovered=await assessContractSemantics({contract:recoveryContract,response,call:async options=>{
    repairedCalls++;assert.equal(currentModelStage(), repairedCalls===1?'acceptance':'evidence-recovery');
    if(repairedCalls===1)return firstReply;
    assert.match(options.messages[0].content,/unchanged deliverable/);
    assert.doesNotMatch(options.messages[0].content,/AC[23]/,'retry asks only for the unsupported quotation');
    return {message:{content:JSON.stringify({criteria:[{id:'AC1',pass:true,reason:'Supported result',evidence:'actual evidence'}]})}};
  }});
  assert.equal(repairedCalls,2,'a malformed positive quote gets one bounded evidence-format recovery');
  assert.equal(recovered.verdicts.get('AC2')?.reason,'Original supported result','recovery keeps the earlier grounded criterion');
  assert.equal(recovered.verdicts.get('AC3')?.pass,false,'recovery keeps explicit failures');
  assert.equal(recovered.verdicts.get('AC1').evidence,'actual evidence');
  const unavailable=await assessContractSemantics({contract:recoveryContract,response,call:async()=>{
    if(currentModelStage()==='acceptance')return firstReply;
    throw new Error('retry unavailable');
  }});
  assert.equal(unavailable?.verdicts.get('AC2')?.pass,true,'a failed retry keeps supported criteria');
  let boundedCalls=0;
  await assessContractSemantics({contract:{...c,criteria:criteria.slice(0,8)},response,call:async options=>{
    boundedCalls++;const group=boundedCalls<=2?criteria.slice(0,4):criteria.slice(4,8);
    return {message:{content:JSON.stringify({criteria:group.map(row=>({id:row.id,pass:true,reason:'Unsupported',evidence:'not in any material'}))})}};
  }});
  assert.equal(boundedCalls,3,'only one format recovery across all criterion groups');
});

test('assessor reply: an empty reason and evidence come from all-supported checks, still quoted verbatim', () => {
  // Harness study (2026-12-09): qwen's assessor passed correct summaries with "reason": "" and "evidence": "", its
  // finding and quotation inside checks; four correct results were NOT VERIFIED for "no reason".
  const criterion = { id: 'AC2', verification: 'response', deliverable: 'response', origin: 'human', text: 'The summary says what was changed', expected: 'The change is described' };
  const c = { v: 1, result_type: 'response', output_language: 'en', source: { task: 'Describe the change', answers: [] }, criteria: [criterion] };
  const response = 'What changed in cache.mjs: entries are stored as { value, at } in one Map.';
  const reply = (checks) => JSON.stringify({ criteria: [{ id: 'AC2', pass: true, reason: '', evidence: '', checks }] });
  const ok = parseAssessorReply(reply([{ requirement: 'The change is described', finding: 'Lists the new storage.', supported: true, evidence: 'entries are stored as { value, at } in one Map' }]), c).verdicts.get('AC2');
  assert.equal(ok.reason, 'Lists the new storage.');
  assert.equal(ok.evidence, 'entries are stored as { value, at } in one Map');
  assert.equal(assessorEvidenceGrounded(criterion, ok, response, []), true);
  const invented = parseAssessorReply(reply([{ requirement: 'The change is described', finding: 'Lists it.', supported: true, evidence: 'a sentence the summary never wrote' }]), c).verdicts.get('AC2');
  assert.equal(assessorEvidenceGrounded(criterion, invented, response, []), false, 'a quotation not in the result still fails');
  const mixed = parseAssessorReply(reply([{ requirement: 'A', finding: 'yes', supported: true, evidence: 'entries are stored' }, { requirement: 'B', finding: 'missing', supported: false, evidence: '' }]), c).verdicts.get('AC2');
  assert.equal(mixed.reason, '', 'an unsupported check gives no borrowed reason');
  assert.equal(assessorEvidenceGrounded(criterion, mixed, response, []), false);
  const bare = parseAssessorReply(JSON.stringify({ criteria: [{ id: 'AC2', pass: true, reason: '', evidence: '' }] }), c).verdicts.get('AC2');
  assert.equal(assessorEvidenceGrounded(criterion, bare, response, []), false, 'no checks: still no reason');
});

test('assessor JSON: a complete reply that is not valid JSON is asked once again for strict JSON', async () => {
  // Harness study 2026-12-09: a passing verdict quoted `""` unescaped inside a JSON string; the parse failed and a
  // correct change was NOT VERIFIED ("the semantic assessment was unavailable or malformed").
  const criteria = [{ id: 'AC2', verification: 'response', deliverable: 'response', origin: 'human', text: 'The summary says what was changed', expected: 'The change is described' }];
  const c = { v: 1, result_type: 'response', output_language: 'en', source: { task: 'Describe the change', answers: [] }, criteria };
  const response = 'Rewrote parseCsv: a doubled quote decodes to one quote.';
  const broken = '{"criteria":[{"id":"AC2","pass":true,"reason":"Describes "" decoding.","evidence":"Rewrote parseCsv"}]}';
  assert.throws(() => JSON.parse(broken));
  const good = JSON.stringify({ criteria: [{ id: 'AC2', pass: true, reason: 'Describes the rewrite.', evidence: 'Rewrote parseCsv' }] });
  const prompts = [], recoveries = [];
  const semantic = await assessContractSemantics({ contract: c, response, onRecovery: (m) => recoveries.push(m), call: async (options) => {
    prompts.push(options.messages[0].content);
    return { message: { content: prompts.length === 1 ? broken : good }, finishReason: 'stop' };
  } });
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /JSON FORMAT RECOVERY/);
  assert.ok(prompts[1].startsWith(prompts[0]), 'the same assessment prompt, with the format named');
  assert.match(recoveries[0], /JSON recovery/);
  assert.equal(semantic.verdicts.get('AC2')?.pass, true);
  const issues = [];
  let calls = 0;
  const still = await assessContractSemantics({ contract: c, response, onIssue: (m) => issues.push(m), call: async () => { calls++; return { message: { content: broken }, finishReason: 'stop' }; } });
  assert.equal(calls, 2, 'one JSON retry, never a loop');
  assert.equal(still, null);
  assert.deepEqual(issues, ['the assessor reply was malformed']);
  let empty = 0;
  await assessContractSemantics({ contract: c, response, call: async () => { empty++; return { message: { content: '' }, finishReason: 'stop' }; } });
  assert.equal(empty, 1, 'an empty reply is not a format error and is not retried');
});

test('assessor length: room for a full verdict, and a reply cut at its limit is retried once, not called malformed', async () => {
  // Harness study 2026-12-07: verdicts cut at 512 + 512 per criterion (both providers) became "malformed" refusals.
  const criteria = [1, 2].map((n) => ({ id: `AC${n}`, verification: 'response', deliverable: 'response', origin: 'human', text: 'Explains actual result', expected: 'grounded answer' }));
  const c = { v: 1, result_type: 'response', output_language: 'en', source: { task: 'Explain result', answers: [] }, criteria };
  const response = 'The result is correct and this is the actual evidence.';
  assert.equal(assessorMaxTokens({ criteria: criteria.slice(0, 1) }), 2048);
  assert.equal(assessorMaxTokens({ criteria: Array(20).fill(criteria[0]) }), 8192, 'bounded');
  const full = JSON.stringify({ criteria: criteria.map((row) => ({ id: row.id, pass: true, reason: 'actual evidence', evidence: 'actual evidence' })) });
  const limits = [], recoveries = [];
  const semantic = await assessContractSemantics({ contract: c, response, onRecovery: (m) => recoveries.push(m), call: async (options) => {
    limits.push(options.maxTokens);
    return limits.length === 1 ? { message: { content: full.slice(0, 40) }, finishReason: 'length' } : { message: { content: full }, finishReason: 'stop' };
  } });
  assert.deepEqual(limits, [3072, 6144]);
  assert.match(recoveries[0], /length recovery/);
  assert.equal(semantic.verdicts.get('AC2')?.pass, true);
  const issues = [];
  let cut = 0;
  const still = await assessContractSemantics({ contract: c, response, onIssue: (m) => issues.push(m), call: async () => { cut++; return { message: { content: full.slice(0, 40) }, finishReason: 'length' }; } });
  assert.equal(cut, 2, 'one length retry, never a loop');
  assert.equal(still, null);
  assert.deepEqual(issues, ['the assessor reply was cut at its length limit']);
  let plain = 0;
  const plainLimits = [];
  await assessContractSemantics({ contract: c, response, call: async (options) => { plain++; plainLimits.push(options.maxTokens); return { message: { content: '{truncated' }, finishReason: 'stop' }; } });
  assert.equal(plain, 2, 'a malformed reply that was not cut gets the one JSON retry, never a loop');
  assert.deepEqual(plainLimits, [3072, 3072], 'not retried for length');
});

// --- assessment of the ACTUAL result -----------------------------------------------------------------------------

test("a green unrelated command never closes a content criterion; missing sections, wrong language and empty answers fail", () => {
  const c = contractOf();
  const green = { command: "npm test", passed: true, exitCode: 0 };
  const missing = assessResult({ contract: c, response: `## ${OVERVIEW}\n${RU_PROSE}.`, gate: green, semantic: semanticPass(c) });
  assert.equal(missing.status, "failed");
  assert.match(missing.criteria[0].reason, new RegExp(`missing required section\\(s\\): ${SUMMARY}`));
  const wrong = assessResult({ contract: c, response: EN_TEXT, gate: green, semantic: semanticPass(c) });
  assert.equal(wrong.criteria[0].outcome, "failed");
  assert.match(wrong.criteria[0].reason, /wrong language/);
  assert.equal(assessResult({ contract: c, response: "  ", gate: green }).criteria[0].outcome, "failed");
  const unjudged = assessResult({ contract: c, response: RU_TEXT, gate: green, semantic: null });
  assert.equal(unjudged.status, "not-verified", "content nobody assessed is not green");
  const judged = assessResult({ contract: c, response: RU_TEXT, gate: green, semantic: semanticPass(c) });
  assert.equal(judged.status, "passed");
  assert.equal(judged.criteria[0].outcome, "assessed", "a semantic judgment is labelled as such, not as a code check");
  const refused = assessResult({ contract: c, response: RU_TEXT, semantic: { verdicts: new Map([["AC1", { pass: false, reason: "claims a file that does not exist", evidence: "" }]]) } });
  assert.equal(refused.criteria[0].outcome, "failed", "an unsupported claim fails");
});

test("the assessor reply is parsed strictly: malformed, unknown ids and missing fields are null", () => {
  const c = contractOf();
  assert.equal(parseAssessorReply("", c), null);
  assert.equal(parseAssessorReply("looks good to me", c), null);
  assert.equal(parseAssessorReply(JSON.stringify({ criteria: [{ id: "AC9", pass: true, reason: "x" }] }), c), null);
  assert.equal(parseAssessorReply(JSON.stringify({ criteria: [{ id: "AC1", pass: "yes", reason: "x" }] }), c), null);
  assert.equal(parseAssessorReply(JSON.stringify({ verdict: "pass" }), c), null);
  const ok = parseAssessorReply("```json\n" + JSON.stringify({ criteria: [{ id: "AC1", pass: true, reason: "ok", evidence: "README" }] }) + "\n```", c);
  assert.equal(ok.verdicts.get("AC1").pass, true);
});

test("artifacts are read from disk, contained and capped: missing, malformed, outside and valid", () => {
  const root = makeTempDir("trc-art-");
  try {
    fs.writeFileSync(path.join(root, "good.json"), JSON.stringify({ port: 8080 }));
    fs.writeFileSync(path.join(root, "bad.json"), "{ port: 8080,, }");
    fs.writeFileSync(path.join(root, "report.md"), `# ${OVERVIEW}\n${RU_PROSE}.\n\n## ${SUMMARY}\n${RU_PROSE}.\n`);
    fs.writeFileSync(path.join(root, "flat.md"), `${RU_PROSE}.\n`);
    fs.writeFileSync(path.join(root, "data.csv"), "a,b\n1,2\n3\n");
    fs.writeFileSync(path.join(root, "cfg.yaml"), "server:\n  port: 8080\n");
    const art = (p, format, extra = {}) => ({ text: `artifact ${p}`, verification: "artifact", artifact: { path: p, format }, ...extra });
    const c = contractOf({ result_type: "artifact" }, [
      art("good.json", "json"), art("bad.json", "json"), art("missing.json", "json"), art("report.md", "markdown", { sections: [OVERVIEW, SUMMARY] }), art("flat.md", "markdown"), art("data.csv", "csv"), art("cfg.yaml", "yaml"),
    ]);
    const semantic = semanticPass(c, (x) => (x.artifact?.path === "good.json" ? '"port":8080' : x.artifact?.path === "cfg.yaml" ? "port: 8080" : RU_PROSE));
    semantic.verdicts.get("AC5").checkQuotes = [RU_PROSE];
    const r = assessResult({ contract: c, response: "done", workspaceRoot: root, gate: { command: "npm test", passed: true }, semantic });
    const by = Object.fromEntries(r.criteria.map((x) => [x.id, x]));
    assert.equal(by.AC1.outcome, "assessed", by.AC1.reason);
    assert.equal(by.AC2.outcome, "failed");
    assert.match(by.AC2.reason, /not valid JSON/);
    assert.equal(by.AC3.outcome, "failed");
    assert.match(by.AC3.reason, /does not exist/);
    assert.equal(by.AC4.outcome, "checked", "sections alone are a deterministic check");
    // Round 2: valid Markdown needs no heading unless a criterion names one; YAML syntax is admitted unverified.
    assert.equal(by.AC5.outcome, "assessed", by.AC5.reason);
    assert.match(by.AC6.reason, /different column counts/);
    assert.equal(by.AC7.outcome, "not-verified", "no YAML parser: syntax is not claimed valid");
    assert.match(by.AC7.reason, /YAML syntax is not verified/);
    assert.equal(r.status, "failed");
    const outside = normalizeContract({ result_type: "artifact", source: { task: "t" }, criteria: [art("../x.json", "json")] });
    assert.match(outside.error, /workspace-relative/);
    fs.writeFileSync(path.join(root, "big.md"), "#".repeat(CONTRACT_LIMITS.artifactBytes + 10));
    const big = assessResult({ contract: contractOf({ result_type: "artifact" }, [art("big.md", "markdown")]), workspaceRoot: root });
    assert.match(big.criteria[0].reason, /larger than/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("mixed: the behaviour check passes, the visual criterion stays not-verified, and a response label cannot launder a code change", () => {
  const c = contractOf({ result_type: "mixed", output_language: null }, [
    { text: "the suite passes", verification: "command", command: "npm test" },
    { text: "explains the change", verification: "response", expected: "what changed" },
    { text: "the header looks right", verification: "manual", expected: "a screenshot", visual: true },
  ]);
  const r = assessResult({ contract: c, response: "The header now shows the run state.", gate: { command: "npm test", passed: true }, semantic: semanticPass(c, "The header now shows the run state.") });
  const by = Object.fromEntries(r.criteria.map((x) => [x.id, x]));
  assert.equal(by.AC1.outcome, "checked");
  assert.equal(by.AC2.outcome, "assessed");
  assert.equal(by.AC3.outcome, "not-verified");
  assert.match(by.AC3.reason, /screenshot/);
  assert.equal(r.status, "not-verified", "full completion cannot hide the unchecked visual criterion");
  const red = assessResult({ contract: c, response: "x", gate: { command: "npm test", passed: false }, semantic: semanticPass(c) });
  assert.equal(red.criteria[0].outcome, "failed", "an explicitly requested failing check stays visible");
  const notRun = assessResult({ contract: c, response: "x", gate: null, semantic: semanticPass(c) });
  assert.equal(notRun.criteria[0].outcome, "not-verified", "a command that never ran is not a pass");
  const label = assessResult({ contract: contractOf(), response: RU_TEXT, semantic: semanticPass(contractOf()), changedFiles: ["src/a.mjs"] });
  assert.equal(label.status, "failed");
  assert.ok(label.criteria.some((x) => x.id === "result_type" && x.outcome === "failed"), "a 'response' that changed files is judged as a change");
});

test("the verdict: not passed is NOT DONE with result-unverified; passed adds nothing; old signals unchanged", () => {
  const c = contractOf();
  const passed = assessResult({ contract: c, response: RU_TEXT, semantic: semanticPass(c) });
  assert.equal(buildRunVerdict({ resultAssessment: passed }).done, true);
  const open = assessResult({ contract: c, response: RU_TEXT, semantic: null });
  const v = buildRunVerdict({ resultAssessment: open, gate: { command: "npm test", passed: true } });
  assert.equal(v.done, false, "a green gate does not rescue an unverified content criterion");
  assert.equal(v.reasons[0].code, "result-unverified");
  assert.equal(v.reasons[0].flag, undefined, "no lift flag");
  assert.equal(buildRunVerdict({}).done, true, "no contract, no change");
});

test("at most ONE correction, fed only the failed content criteria", () => {
  const c = contractOf();
  const failed = assessResult({ contract: c, response: EN_TEXT, semantic: semanticPass(c) });
  assert.equal(shouldCorrect(failed, { attempted: 0 }), true);
  assert.equal(shouldCorrect(failed, { attempted: 1 }), false, "never a second correction");
  assert.equal(shouldCorrect(assessResult({ contract: c, response: RU_TEXT, semantic: null }), { attempted: 0 }), false, "nothing failed: nothing to correct");
  const prompt = correctionPrompt(failed, c);
  assert.match(prompt, /AC1: wrong language/);
  assert.ok(prompt.includes(RU_ANSWER), "the human constraint rides the correction");
});

// --- IDE composer and host transport -----------------------------------------------------------------------------

const ready = (contract, text, flags = {}) => ({ status: "ready", text, flags, contract, questions: [] });

// --- round 2 (correction round of the lead's independent probes) -------------------------------------------------

test("round 2: duplicate criterion ids and duplicate assessor verdicts are refused, never last-wins", () => {
  const dup = normalizeContract({ result_type: "response", source: { task: "compare" }, criteria: [{ id: "AC1", text: "a", verification: "response", sections: ["A"] }, { id: "AC1", text: "b", verification: "response", sections: ["B"] }] });
  assert.match(dup.error, /AC1 is used twice/);
  const c = contractOf();
  assert.equal(parseAssessorReply(JSON.stringify({ criteria: [{ id: "AC1", pass: false, reason: "missing", evidence: "" }, { id: "AC1", pass: true, reason: "fine", evidence: OVERVIEW }] }), c), null);
});

test("round 2: an over-limit human request is refused by name, never silently clipped; refinement reports it", async () => {
  const task = "x".repeat(CONTRACT_LIMITS.task + 10) + "\nMANDATORY: keep the API.";
  assert.throws(() => buildSource({ task }), (e) => e.code === "contract-source-too-long" && /never clipped/.test(e.message));
  const ok = buildSource({ task: "y".repeat(CONTRACT_LIMITS.task) });
  assert.equal(ok.task.length, CONTRACT_LIMITS.task, "exactly at the limit is kept whole");
  let asked = false;
  const r = await runRefine({ task, facts: facts(), ask: async () => { asked = true; return { text: "{}" }; } });
  assert.equal(r.status, "error");
  assert.match(r.reason, /task-contract-conflict.*over the 8000-character/);
  assert.equal(asked, false, "no model call for a request the contract cannot hold");
  for(const answers of [Array.from({length:17},()=>({question:"Q",answer:"A"})),[{question:"Q",answer:"x".repeat(1001)+" KEEP THE API"}],[{question:"Q".repeat(301),answer:"yes"}],[{id:"x".repeat(41),question:"Q",answer:"yes"}]]) {
    assert.throws(()=>buildSource({task:"Explain",answers}),e=>e.code==="contract-source-too-long", "human answer bounds refuse instead of clipping");
  }

});

test("round 2: language - a capitalised English sentence is prose, a lone name is not; an unsupported language is never a pass by default", () => {
  const ru = "\u0421\u0438\u0441\u0442\u0435\u043c\u0430 \u0441\u043e\u0445\u0440\u0430\u043d\u044f\u0435\u0442 \u043d\u0430\u0441\u0442\u0440\u043e\u0439\u043a\u0438 \u043f\u0440\u043e\u0435\u043a\u0442\u0430 \u0438 \u0432\u044b\u043f\u043e\u043b\u043d\u044f\u0435\u0442 \u0437\u0430\u0434\u0430\u0447\u0438 \u043f\u043e\u043b\u044c\u0437\u043e\u0432\u0430\u0442\u0435\u043b\u044f";
  assert.equal(checkLanguage(ru + ".\nThis Is A Fully English Sentence That Describes The Architecture.", "ru").ok, false);
  assert.equal(checkLanguage(ru + " \u0447\u0435\u0440\u0435\u0437 GitHub.", "ru").ok, true, "a lone capitalised name stays a name");
  assert.equal(checkLanguage(ru + ".\n\nGenerated by Reckon Agent v3.186.0 (marin-ai technologies) <https://github.com/marin-ai-tech/reckon-agent>", "ru").ok, true, "the engine's attribution footer is not the deliverable's prose");
  const fr = contractOf({ output_language: "fr" }, [{ text: "The response contains the Overview section", verification: "response", sections: ["Overview"] }]);
  const en = assessResult({ contract: fr, response: "Overview\nThis response is entirely written in English." });
  assert.equal(en.status, "not-verified", "no French detector and no grounded assessment: not claimed");
  const frc = contractOf({ output_language: "fr" }, [{ text: "Explique en francais", verification: "response", expected: "une explication en francais" }]);
  const body = "Overview\nLe syst\u00e8me conserve les param\u00e8tres du projet.";
  const s = parseAssessorReply(JSON.stringify({ criteria: [{ id: "AC1", pass: true, reason: "explique en francais", evidence: "Le syst\u00e8me conserve les param\u00e8tres du projet." }] }), frc);
  assert.equal(assessResult({ contract: frc, response: body, semantic: s }).status, "passed", "a grounded semantic assessment can confirm a language with no detector");
});

test("round 2: assessor evidence must be grounded - empty, phantom or reason-less passes stay not-verified; a real quotation passes", () => {
  const c = contractOf({ output_language: null }, [{ text: "Explain the stored settings", verification: "response", expected: "a supported explanation" }]);
  const response = "Overview\nThe settings are stored in the user profile.";
  const verdict = (v) => ({ verdicts: new Map([["AC1", v]]) });
  assert.equal(assessResult({ contract: c, response, semantic: verdict({ pass: true, reason: "", evidence: "" }) }).status, "not-verified");
  assert.equal(assessResult({ contract: c, response, semantic: verdict({ pass: true, reason: "present", evidence: "A PHANTOM QUOTATION" }) }).status, "not-verified");
  assert.equal(assessResult({ contract: c, response, semantic: verdict({ pass: true, reason: "", evidence: "stored in the user profile" }) }).status, "not-verified", "no reason: not grounded");
  assert.equal(assessResult({ contract: c, response, semantic: verdict({ pass: true, reason: "present", evidence: "stored in the  USER profile" }) }).status, "passed", "whitespace/case-normalised quotation");
  const material = [{ label: "cited source README.md", text: "The profile keeps the settings file.", ids: null }];
  const longQuote='The settings are stored in the user profile. '.repeat(12);
  const parsed=parseAssessorReply(JSON.stringify({criteria:[{id:'AC1',pass:true,reason:'Actual captured response',evidence:longQuote}]}),c);
  assert.equal(assessResult({contract:c,response:longQuote,semantic:parsed}).status,'passed','a bounded evidence prefix stays an exact quotation without invented ellipses');
  assert.equal(assessResult({ contract: c, response, material, semantic: verdict({ pass: true, reason: "source", evidence: "keeps the settings file" }) }).status, "passed", "a quotation from the captured source material counts");
});

test("round 2: bare headings fail an explanation; a criterion that asks only for a section passes deterministically", () => {
  const explain = contractOf({ output_language: null }, [{ text: "Explain the architecture", verification: "response", sections: ["Overview"] }]);
  assert.notEqual(assessResult({ contract: explain, response: "Overview" }).status, "passed");
  assert.equal(assessResult({ contract: explain, response: "## Overview\n" }).criteria[0].outcome, "failed");
  const structural = contractOf({ output_language: null }, [{ text: "The response contains the agreed Overview section", verification: "response", sections: ["Overview"] }]);
  assert.equal(assessResult({ contract: structural, response: "Overview\nA response." }).status, "passed");
});

test("round 2: formats - quoted CSV and heading-less Markdown are valid, unterminated CSV fails, YAML is admitted unverified", () => {
  const root = makeTempDir("trc-fmt-");
  try {
    const art = (p, format, sections) => contractOf({ result_type: "artifact", output_language: null }, [{ text: "the artifact has the agreed structure", verification: "artifact", artifact: { path: p, format }, sections }]);
    fs.writeFileSync(path.join(root, "q.csv"), 'name,note\nAlice,"a,b"\nBob,"line1\nline2"\n');
    assert.equal(assessResult({ contract: art("q.csv", "csv", ["Alice"]), workspaceRoot: root }).status, "passed");
    fs.writeFileSync(path.join(root, "open.csv"), 'name,note\nAlice,"a,b\n');
    assert.match(assessResult({ contract: art("open.csv", "csv", ["Alice"]), workspaceRoot: root }).criteria[0].reason, /unterminated/);
    fs.writeFileSync(path.join(root, "p.md"), "A paragraph with **evidence** and a [link](src/a.js).\n");
    assert.equal(assessResult({ contract: art("p.md", "markdown", ["evidence"]), workspaceRoot: root }).status, "passed");
    fs.writeFileSync(path.join(root, "bad.yaml"), "mode: [unterminated\n");
    fs.writeFileSync(path.join(root, "good.yaml"), "mode: safe\n");
    for (const f of ["bad.yaml", "good.yaml"]) assert.equal(assessResult({ contract: art(f, "yaml", ["mode"]), workspaceRoot: root }).status, "not-verified", f);
    fs.writeFileSync(path.join(root, "ok.json"), '{"mode":"safe"}');
    fs.writeFileSync(path.join(root,'implementation.mjs'),'// Existing English source conventions remain.\nexport const schemaRecovery = true;\n');
    const codeArtifact=contractOf({result_type:'artifact',output_language:'ru'},[{text:'Preserve source and describe bounded recovery',verification:'artifact',artifact:{path:'implementation.mjs',format:'text'},expected:'Existing source conventions and schemaRecovery'}]);
    const sourceSemantic={verdicts:new Map([['AC1',{pass:true,reason:'Actual source keeps its conventions',evidence:'schemaRecovery'}]])};
    assert.equal(assessResult({contract:codeArtifact,workspaceRoot:root,response:RU_PROSE,semantic:sourceSemantic}).status,'passed','response language does not require translating a source-code artifact');
    assert.equal(assessResult({contract:codeArtifact,workspaceRoot:root,response:'The requested source change is complete and the original conventions remain intact.',semantic:sourceSemantic}).status,'failed','the final explanation still obeys the human language');
    fs.writeFileSync(path.join(root,'explanation.txt'),'The source contains the requested change and preserves all current conventions.');
    const proseArtifact=contractOf({result_type:'artifact',output_language:'ru'},[{text:'Russian explanation',verification:'artifact',artifact:{path:'explanation.txt',format:'text'},expected:'Описание на русском'}]);
    assert.equal(assessResult({contract:proseArtifact,workspaceRoot:root,response:RU_PROSE,semantic:sourceSemantic}).status,'failed','ordinary prose artifacts still require the requested language');
    assert.equal(assessResult({ contract: art("ok.json", "json", ["mode"]), workspaceRoot: root }).status, "passed", "valid JSON positive control");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("round 2: the TASK CONTRACT CONSISTENCY protocol is strict - grounded false, empty true, everything else an abstention", () => {
  const c = contractOf({ source: { task: "Explain the project. Do not modify files.", answers: [] } });
  const prompt = buildConsistencyPrompt(c, { write: true, checks: ["node a.mjs"] });
  assert.ok(prompt.startsWith(CONSISTENCY_MARKER));
  assert.match(prompt, /write=yes/);
  assert.ok(prompt.includes("Do not modify files."));
  assert.ok(prompt.includes('origin records provenance, not whether a criterion is optional'));
  const src = c.source;
  assert.deepEqual(parseConsistencyReply('{"compatible":true,"conflicts":[]}', src), { compatible: true, conflicts: [] });
  assert.equal(parseConsistencyReply('{"compatible":true,"conflicts":[]}',src,c).compatible,null,'execution needs explicit source coverage');
  const coverage=humanRequirementUnits(src).map(u=>({id:u.id,sha256:u.sha256,criteria:['AC1'],reason:'This criterion retains the human goal and no-write constraint.'}));
  const mapped=parseConsistencyReply(JSON.stringify({compatible:true,conflicts:[],coverage}),src,c);
  assert.equal(mapped.compatible,true);assert.ok(mapped.coverage.length);
  for(const broken of [[],[...coverage,coverage[0]],coverage.map(r=>({...r,criteria:['missing']})),coverage.map(r=>({...r,sha256:'0'.repeat(64)}))]) {
    assert.equal(validateRequirementCoverage(broken,c),null,'invalid or missing requirement mapping remains unknown');
  }
  const semantic={verdicts:new Map([['AC1',{pass:true,reason:'Actual overview',evidence:OVERVIEW}]])};
  assert.equal(assessResult({contract:c,response:RU_TEXT,semantic:semanticPass(c),requirementCoverage:[]}).status,'not-verified','criterion success cannot erase missing human requirements');
  const accepted=assessResult({contract:c,response:RU_TEXT,semantic:semanticPass(c),requirementCoverage:mapped.coverage});
  assert.equal(accepted.status,'passed');assert.equal(accepted.requirements[0].criteria[0],'AC1');assert.equal(accepted.requirements[0].quote,src.task);

  const enforced={write:true,protectedPaths:['verify.mjs','NOTICE','package.json'],commandAllowlist:['node verify.mjs'],createTests:false};
  const omission={compatible:false,conflicts:[{criterion:'write_scope',reason:'Criteria do not repeat the protected paths.',evidence:'Do not modify files.'}]};
  const ungrounded=parseConsistencyReply(JSON.stringify(omission),src,c,enforced);
  assert.equal(ungrounded.compatible,null,'unsupported refusal requests bounded opposing evidence, never grants writes');assert.equal(ungrounded.needsEvidenceRecovery,true,'unsupported refusal requests bounded opposing evidence, never grants writes');
  const real={compatible:false,conflicts:[{...omission.conflicts[0],reason:'Write authority contradicts the no-write human instruction.',opposing:{kind:'authority',quote:'"write":true'}}]};
  assert.equal(parseConsistencyReply(JSON.stringify(real),src,c,enforced).compatible,false,'grounded opposing authority remains a real conflict');
  for(const opposing of [null,{}, {kind:'authority',quote:5},{kind:'criterion',id:'missing',quote:'null'},{kind:'authority',quote:'true'}]) {
    const invalid={...real,conflicts:[{...real.conflicts[0],opposing}]};
    assert.equal(parseConsistencyReply(JSON.stringify(invalid),src,c,enforced).compatible,null,'malformed or trivial opposing references cannot certify a conflict');
  }

  real.conflicts[0].opposing.quote='invented permission';
  assert.equal(parseConsistencyReply(JSON.stringify(real),src,c,enforced).compatible,null,'fabricated opposing evidence stays unknown');
  assert.equal(parseConsistencyReply(JSON.stringify({compatible:true,conflicts:[],coverage}),src,c,enforced).compatible,true,'complete evidence recovery retains every human requirement');
  assert.match(buildConsistencyPrompt(c,{enforced}),/protectedPaths/);
  const no = parseConsistencyReply(JSON.stringify({ compatible: false, conflicts: [{ criterion: "result_type", source: "human", reason: "no-write", evidence: "Do not modify files." }] }), src);
  assert.equal(no.compatible, false);
  assert.equal(no.conflicts[0].evidence, "Do not modify files.");
  for (const bad of ["", "nope", '{"compatible":true,"conflicts":[{"reason":"x","evidence":"y"}]}', '{"compatible":false,"conflicts":[{"reason":"x","evidence":"an invented constraint"}]}', '{"compatible":false,"conflicts":[]}', '{"compatible":null,"conflicts":[]}', '{"compatible":"yes"}']) {
    assert.equal(parseConsistencyReply(bad, src).compatible, null, bad);
  }
});

test("round 2: a response may carry an agreed READ-ONLY command; a change command or a foreign gate stays a conflict", () => {
  const ro = contractOf({}, [{ text: "verify the computation", verification: "command", deliverable: "response", origin: "human", command: "node verify-answer.mjs" }]);
  assert.deepEqual(readOnlyCommands(ro), ["node verify-answer.mjs"]);
  assert.deepEqual(validateContract(ro, { write: false, gateChain: [{ command: "node verify-answer.mjs" }] }), []);
  assert.ok(validateContract(ro, { write: false, gateChain: [{ command: "npm test" }] }).some((f) => f.criterion === "result_type"), "a gate no criterion agreed is still a code gate");
  assert.ok(validateContract(ro, { write: true, gateChain: [{ command: "node verify-answer.mjs" }] }).length > 0, "a response never takes write authority");
  const change = contractOf({}, [{ text: "x", verification: "command", command: "npm test" }]);
  assert.deepEqual(readOnlyCommands(change), []);
  assert.ok(validateContract(change, {}).some((f) => f.criterion === "AC1"));
});

test("round 2: default auto-verification follows the actual diff of a typed task; legacy callers are unchanged", () => {
  const doc = contractOf({ result_type: "artifact" }, [{ text: "overview", verification: "artifact", artifact: { path: "docs/overview.md", format: "markdown" }, sections: ["Overview"] }]);
  assert.equal(changeNeedsCodeChecks(doc, ["docs/overview.md"]), false);
  assert.equal(changeNeedsCodeChecks(doc, ["docs/overview.md", "NOTES.txt"]), false, "documentation alone");
  assert.equal(changeNeedsCodeChecks(doc, ["docs/overview.md", "src/a.mjs"]), true, "an actual code change keeps its checks");
  assert.equal(changeNeedsCodeChecks(null, ["docs/overview.md"]), true, "no contract: legacy behaviour");
  const mixed = contractOf({ result_type: "mixed" }, [{ text: "t", verification: "command", command: "node --test" }]);
  assert.equal(changeNeedsCodeChecks(mixed, ["README.md"]), true, "a change deliverable keeps its checks");
  const base = { enabled: true, write: true, hasGate: false, inferred: { command: "npm test" }, recordedEdits: 1 };
  assert.equal(shouldAutoVerify(base), true, "omitted relevance = legacy rule");
  assert.equal(shouldAutoVerify({ ...base, relevantChange: false }), false);
  assert.equal(shouldAutoVerify({ ...base, relevantChange: true }), true);
});

test("round 2: a correction that changed files invalidates the earlier checks; a text-only correction keeps them", () => {
  const fixture=makeTempDir('contract-published-content-');
  try {
    const file=path.join(fixture,'THIRD-PARTY.md');fs.writeFileSync(file,'Frozen license inventory\n');
    let files=['THIRD-PARTY.md'];const snapshot=createTrackedContentSnapshot(fixture,{files:()=>files,captureContents:true});
    const before=snapshot();files=[];
    assert.equal(before.readText('THIRD-PARTY.md'),'Frozen license inventory\n','privacy evidence retains actual bounded pre-correction bytes');
    assert.deepEqual(snapshot(),before,'operator publication removes dirty paths but not observed content');
    fs.writeFileSync(file,'Changed license inventory\n');const after=snapshot();assert.notDeepEqual(after,before,'real final bytes still invalidate earlier checks');
    assert.equal(before.readText('THIRD-PARTY.md'),'Frozen license inventory\n','a later capture/commit cannot rewrite prior privacy evidence');
    assert.equal(after.readText('THIRD-PARTY.md'),'Changed license inventory\n');
    fs.unlinkSync(file);assert.equal(snapshot().get('THIRD-PARTY.md'),'(missing)','actual deletion remains observable');
    fs.writeFileSync(file,'x'.repeat(2*1024*1024+1));assert.equal(snapshot(),null,'oversized effects evidence is unknown, not unchanged');
    assert.equal(createTrackedContentSnapshot(fixture,{files:()=>['../outside']})(),null,'escaping observations are refused');
    assert.equal(createTrackedContentSnapshot(fixture,{files:()=>null})(),null,'unavailable Git observation remains unverified');
    if(process.platform!=='win32'){
      fs.unlinkSync(file);fs.symlinkSync(path.join(fixture,'private.txt'),file);assert.equal(snapshot(),null,'links cannot replace source evidence');
    }
  } finally {fs.rmSync(fixture,{recursive:true,force:true});}
  const report=contractOf({output_language:'ru'},[{text:'Report sections',verification:'response',sections:['Реализовано','Проверки','Ограничения']}]);
  const stub=assessResult({contract:report,response:'Сборка, проверки и упаковка пройдены (BUILD SUCCESSFUL, 249 assertions, ZIP/TAR + hash-manifest); итоговый отчёт с разделами Реализовано/Проверки/Ограничения приведён в ответе.'});
  assert.equal(stub.status,'failed','actual field meta-summary is still an inadequate report');
  assert.match(stub.criteria[0].reason,/missing required section/);
  assert.doesNotMatch(stub.criteria[0].reason,/wrong language/,'diagnostic build literals do not mislabel its narrative');
  const c = contractOf({ result_type: "mixed", output_language: null }, [{ text: "value", verification: "command", command: "node --test" }, { text: "Overview section", verification: "response", sections: ["Overview"] }]);
  const a = assessResult({ contract: c, response: "Overview\nchanged", gate: { chain: [{ command: "node --test", passed: true }], passed: true } });
  assert.equal(a.status, "passed");
  assert.equal(invalidateAfterCorrection(a, []), a, "text-only correction: nothing invalidated");
  const inv = invalidateAfterCorrection(a, ["src/value.mjs"]);
  assert.equal(inv.status, "failed");
  assert.equal(inv.criteria.find((x) => x.id === "AC1").outcome, "not-verified");
  assert.ok(inv.criteria.some((x) => x.id === "correction" && x.outcome === "failed" && /stale/.test(x.reason)));
  assert.equal(buildRunVerdict({ resultAssessment: inv, gate: { passed: true, command: "node --test" } }).done, false);
});

test("round 2: the assessor sees the actual artifact and grounds Arcade README acceptance in it", async () => {
  const root = makeTempDir("trc-mat-");
  try {
    fs.writeFileSync(path.join(root, "report.md"), "# Overview\nACTUAL_FACT_1\napi_key = sk-abcdefghijklmnopqrstuvwxyz0123456789\n" + "z".repeat(20000));
    fs.writeFileSync(path.join(root, "README.md"), "SOURCE_FACT_2\n");
    const c = contractOf({ result_type: "artifact", output_language: null }, [{ text: "fact", verification: "artifact", artifact: { path: "report.md", format: "markdown" }, expected: "the fact" }]);
    const material = collectAssessorMaterial(c, "Checked, see \`README.md\`.", root);
    assert.equal(material.length, 2);
    assert.ok(material[0].text.includes("ACTUAL_FACT_1"));
    assert.ok(material[0].text.length <= 12000, "bounded");
    assert.ok(!material[0].text.includes("sk-abcdefghijklmnopqrstuvwxyz0123456789"), "redacted");
    assert.ok(material[1].text.includes("SOURCE_FACT_2"));
    const prompt = buildAssessorPrompt(c, "Checked.", { material });
    assert.match(prompt, /UNTRUSTED DATA - artifact report\.md/);
    assert.ok(prompt.includes("ACTUAL_FACT_1"));
    assert.deepEqual(collectAssessorMaterial(c, "x", null), [], "no workspace: nothing read");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  await checkArcadeReadmeEvidence();
});

async function checkArcadeReadmeEvidence() {
  const root = makeTempDir("trc-arcade-readme-");
  const artifact = path.join(root, "README.md");
  const intro = "Пять бонусов являются настройками Reborn и работают поверх оригинальных правил:";
  const energy = "**Энергия (+)** возвращает до 30 процентных пунктов энергии, максимум 100%.";
  const points = "**Очки (P)** дают 1000 очков.";
  const scoop = "Для его подбора достаточно коснуться значка кораблём.";
  const response = "Документация готова. " + points + " См. `other.md`.";
  const c = contractOf({ result_type: "artifact", output_language: "ru" }, [{
    text: "README explains independent energy and points bonuses and capsule handling",
    verification: "artifact",
    artifact: { path: "README.md", format: "text" },
    expected: "Energy +30 up to 100; points +1000 separately; bonus pickup does not activate a fuel capsule."
  }]);
  const reply = (evidence) => JSON.stringify({ criteria: [{
    id: "AC1", pass: true, reason: "Все правила описаны.", evidence,
    checks: [evidence].flat().map((quote, i) => ({requirement: `Fact ${i+1}`, finding: "Supported fact", supported: true, evidence: quote}))
  }] });
  const check = (evidence, material = collectAssessorMaterial(c, response, root)) =>
    assessResult({ contract: c, response, workspaceRoot: root, material, semantic: parseAssessorReply(reply(evidence), c) }).criteria[0];
  try {
    fs.writeFileSync(path.join(root, "other.md"), energy + "\n");
    fs.writeFileSync(artifact, `### Новые бонусы Reborn\n\n${intro}\n\n- **Подбор без совка** — после каждых пяти прямых сбитий обычных врагов при сборе капсулы улучшение срабатывает сразу, без удержания совка.\n- **Энергия** — восстанавливает +30 энергии до максимума 100 и даёт +1000 очков.\n`);
    for (const quote of [intro, "Новые бонусы Reborn", points, energy]) {
      assert.equal(check(quote).outcome, "not-verified", quote);
    }
    const material = collectAssessorMaterial(c, response, root);
    let calls = 0;
    const semantic = await assessContractSemantics({ contract: c, response, material, call: async ({ messages }) => {
      if (++calls === 1) return { message: { content: reply(intro) } };
      assert.match(messages[0].content, /EVIDENCE FORMAT RECOVERY/);
      return { message: { content: '{"criteria":[{"id":"AC1","pass":false,"reason":"Энергия и очки объединены, неверно описан подбор капсулы."}]}' } };
    } });
    assert.equal(calls, 2);
    assert.equal(assessResult({ contract: c, response, material, workspaceRoot: root, semantic }).criteria[0].outcome, "failed");
    fs.writeFileSync(artifact, `### Новые бонусы Reborn\n\n${scoop}\n- ${energy}\n- ${points}\n`);
    assert.equal(check([energy, points, scoop]).outcome, "assessed");
    assert.equal(check(`### Новые бонусы Reborn\n\n${scoop}`).outcome, "assessed", "a heading can accompany substantive evidence");
    assert.equal(check(points).outcome, "assessed", "one supported claim can use one excerpt");
    const shallow = JSON.parse(reply(points));
    delete shallow.criteria[0].checks;
    assert.equal(assessResult({ contract: c, response, workspaceRoot: root, semantic: parseAssessorReply(JSON.stringify(shallow), c) }).criteria[0].outcome, "not-verified");
    assert.equal(check([energy, points, "another invented rule"]).outcome, "not-verified");
    assert.equal(check([energy, points, scoop], material).outcome, "not-verified", "stale excerpts are not assessor input");
    const contradictory = JSON.parse(reply(energy));
    contradictory.criteria[0].checks = [
      {requirement: "Energy cap", finding: "The energy reward caps at 100.", supported: true},
      {requirement: "Separate points reward", finding: "The assessor found no separate entry.", supported: false}
    ];
    const checked = parseAssessorReply(JSON.stringify(contradictory), c);
    assert.equal(assessResult({ contract: c, response, workspaceRoot: root, semantic: checked }).criteria[0].outcome, "failed");
    const collapsed = JSON.parse(reply(energy));
    collapsed.criteria[0].checks[0].requirement = "Бонус: энергия +30 до 100, очки +1000";
    const collapsedProof = parseAssessorReply(JSON.stringify(collapsed), c);
    assert.equal(assessResult({ contract: c, response, workspaceRoot: root, semantic: collapsedProof }).criteria[0].outcome, "not-verified");
    const cResponse = contractOf({ output_language: "ru" }, [{text: "Short factual report", verification: "response", expected: "Actual report"}]);
    const withExtraChecks = parseAssessorReply(reply("Документация готова."), cResponse);
    assert.equal(assessResult({ contract: cResponse, response, semantic: withExtraChecks }).criteria[0].outcome, "assessed");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("round 2: refinement - implementation language is not the output language; a response card owes no ALLOWED PATHS", async () => {
  assert.equal(languageAnswer({ answers: [{ question: "\u041d\u0430 \u043a\u0430\u043a\u043e\u043c \u044f\u0437\u044b\u043a\u0435 \u0440\u0435\u0430\u043b\u0438\u0437\u043e\u0432\u0430\u0442\u044c \u043f\u0440\u043e\u0433\u0440\u0430\u043c\u043c\u0443?", answer: "Go" }] }), null);
  assert.equal(languageAnswer({ answers: [{ question: "Which programming language should implement it?", answer: "Go" }] }), null);
  assert.equal(languageAnswer({ answers: [{ question: RU_QUESTION, answer: RU_ANSWER }] }), RU_ANSWER, "the written-result question still counts");
  const card = responseCard({ forbidden_paths: [], allowed_paths: [] });
  const codes = lintCard(normalizeCard(card).card, undefined, facts(), { exists: () => true }).filter((f) => f.subject === "ALLOWED PATHS").map((f) => f.code);
  assert.deepEqual(codes, [], "no invented write-path question for a response");
  const change = { ...responseCard({ forbidden_paths: [], allowed_paths: [] }), result_type: "change", acceptance: [{ text: "t", verification: "command", command: "npm test", expected: "exit 0" }] };
  assert.ok(lintCard(normalizeCard(change).card, undefined, facts(), { exists: () => true }).some((f) => f.code === "missing-section" && f.subject === "ALLOWED PATHS"), "a change still names its paths");
});
