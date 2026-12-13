// SPDX-License-Identifier: AGPL-3.0-or-later
// Audit A04/A14: human choices outrank methods. Test creation and execution are separate decisions.
import {sourcePublicationDirective} from './source-publication.mjs';
import {stripMarkdownEmphasis} from './md-text.mjs';
const TEST = '(?:tests?\\b|тест[\\p{L}]*|юнит[ -]?тест[\\p{L}]*)';
const CREATE = '(?:add(?:ing)?|writ(?:e|ing)|creat(?:e|ing)|добав[\\p{L}]*|созда[\\p{L}]*|писать|пиши[\\p{L}]*|напис[\\p{L}]*)';
const RUN = '(?:run(?:ning)?|execut[\\p{L}]*|launch[\\p{L}]*|запус[\\p{L}]*|запущ[\\p{L}]*|выполн[\\p{L}]*)';
const NEG = "(?:do\\s+not|don['’]t|never|without|avoid|no\\s+need\\s+to|не(?:\\s+(?:надо|нужно|следует))?)";
const rx = text => new RegExp(text, 'iu');
const near = '(?:\\s+[\\p{L}-]+){0,4}\\s+';
const createNo = rx(`${NEG}\\s+${CREATE}${near}${TEST}|${TEST}\\s+${NEG}\\s+${CREATE}|(?:no|without)\\s+(?:new|additional|extra)\\s+${TEST}|без\\s+(?:(?:новых|дополнительных)\\s+)?${TEST}|${TEST}\\s+(?:must|should)\\s+not\\s+be\\s+(?:added|written|created)`);
const newTestsForbidden = rx(`(?<![\\p{L}])(?:новые|дополнительные)\\s+${TEST}(?:\\s+и\\s+[^,]{1,80}?)?\\s+запрещены(?![\\p{L}])`);
const runNo = rx(`${NEG}\\s+${RUN}${near}${TEST}|${TEST}\\s+${NEG}\\s+${RUN}|без\\s+запуска\\s+${TEST}|${TEST}\\s+(?:must|should)\\s+not\\s+be\\s+(?:run|executed)`);
const createYes = rx(`${CREATE}${near}${TEST}|with\\s+${TEST}|(?:test\\s+coverage|покры[\\p{L}]*\\s+тест)`);
const runYes = rx(`${RUN}${near}${TEST}`);
const testQuestion = rx(TEST);

function decisions(text) {
  const out = {};
  if (/(?:\b(?:without|no)\s+tests?\b|без\s+тест[\p{L}]*)/iu.test(text)) {out.createTests=false;out.runTests=false;}
  if (/(?:\btests?\s+(?:are\s+)?not\s+(?:needed|required)\b|\bdo\s+not\s+test\b|тест[\p{L}]*\s+не\s+(?:нужн[\p{L}]*|треб[\p{L}]*)|не\s+(?:надо|нужно)\s+тест[\p{L}]*)/iu.test(text)) {out.createTests=false;out.runTests=false;}
  if (/\bno\s+need\s+to\s+(?:run|execute|launch)\s+(?:\w+\s+){0,3}tests?\b/iu.test(text)) out.runTests=false;
  const describingTests = /(?:report|summary|description|documentation|отч[её]т|описани[\p{L}]*|документ[\p{L}]*)[^;\n.!?]{0,60}(?:\btests?\b|тест[\p{L}]*)/iu.test(text) && !rx(`(?:add(?:ing)?|creat(?:e|ing)|добав[\\p{L}]*|созда[\\p{L}]*)${near}${TEST}`).test(text);
  if (out.createTests===false || createNo.test(text) || newTestsForbidden.test(text)) out.createTests = false;
  else if (describingTests) out.createTests = false;
  else if (createYes.test(text)) out.createTests = true;
  if (out.runTests===false || runNo.test(text)) out.runTests = false;
  else if (runYes.test(text)) out.runTests = true;
  return out;
}

// Only recognized directives change authority. Preserve their order even across commas,
// and let the specific other-commands restriction own a contained generic noun-first match.
function commandScopeEvents(text) {
  const rules=[
    [/(?:\b(?:do not|don't|never)\s+(?:run|execute)\s+(?:any\s+)?commands?\b|команд[\p{L}]*\s+(?:и\s+тест[\p{L}]*\s+)?не\s+запуска[\p{L}]*|не\s+(?:выполня[\p{L}]*|запуска[\p{L}]*)\s+(?:никаких\s+)?команд[\p{L}]*)/giu,'none'],
    [/(?:\bother commands? (?:are )?not allowed\b|\bonly\s+(?:the\s+)?(?:agreed|specified)\s+(?:check|command)\b|только\s+(?:согласованн[\p{L}]*|указанн[\p{L}]*)\s+команд[\p{L}]*|другие\s+команд[\p{L}]*\s+не\s+запуска[\p{L}]*)/giu,'agreed'],
    [/(?:\bother commands? (?:are )?allowed\b|любые\s+команд[\p{L}]*\s+(?:можно|разрешены))/giu,null],
  ];
  const events=rules.flatMap(([pattern,value])=>[...text.matchAll(pattern)].map(m=>({start:m.index,end:m.index+m[0].length,value})));
  return events.filter(e=>e.value!=='none'||!events.some(s=>s.value==='agreed'&&s.start<=e.start&&s.end>=e.end)).sort((a,b)=>a.start-b.start||a.end-b.end);
}

export function compileVerificationPolicy({ contract = null, task = '', semantics = null } = {}) {
  const source = contract?.source ?? { task, answers: [] }, records = [];
  let createTests = null, runTests = null;
  let commandScope=null;
  let sourcePublication = null;
  const apply = (text, sourceId, question = '') => {
    const publication = sourcePublicationDirective(text);
    if (publication !== undefined) sourcePublication = publication;
    for (const clause of String(text ?? '').split(/[;\n.!?]+|\bbut\b|\bhowever\b|(?<![\p{L}])(?:но|однако)(?![\p{L}])/iu).filter(Boolean)) {
      for(const event of commandScopeEvents(clause))commandScope=event.value;
      const change = decisions(stripMarkdownEmphasis(clause));
      if (testQuestion.test(question) && /^(?:no|нет|не надо|не нужно)$/iu.test(clause.trim())) {
        if (rx(CREATE).test(question)) change.createTests = false;
        if (rx(RUN).test(question)) change.runTests = false;
      }
      if (testQuestion.test(question) && /^(?:yes|да|нужно)$/iu.test(clause.trim())) {
        if (rx(CREATE).test(question)) change.createTests = true;
        if (rx(RUN).test(question)) change.runTests = true;
      }
      for (const key of ['createTests', 'runTests']) if (Object.hasOwn(change, key)) {
        if (key === 'createTests') createTests = change[key]; else runTests = change[key];
        records.push({ key, value: change[key], source: sourceId, evidence: clause.trim().slice(0, 300) });
      }
    }
  };
  apply(source.task, 'task');
  for (const [i, answer] of (source.answers ?? []).entries()) apply(answer.answer, `answer:${answer.id ?? i}`, answer.question);
  if (!contract && createTests === null && typeof semantics?.wantsTests === 'boolean') createTests = semantics.wantsTests;
  const commands = (contract?.criteria ?? []).filter(c => c.verification === 'command').map(c => ({ id: c.id, command: c.command, outcome: c.command_outcome ?? 'success' }));
  return Object.freeze({ typed: Boolean(contract), resultType: contract?.result_type ?? null, createTests, runTests,commandScope, sourcePublication,
    commands: Object.freeze(commands), sources: Object.freeze(records), inferRegression: !contract && runTests !== false });
}

export function testCreationRequested(task, { wantsTests = null, policy = null } = {}) {
  const decision = policy ?? compileVerificationPolicy({ task });
  if (decision.createTests !== null) return decision.createTests;
  if (decision.runTests !== null) return false;
  // A typed contract already enumerates acceptance. A test path, frozen oracle or classifier hint
  // cannot add a new deliverable; explicit creation requests above remain binding.
  if (decision.typed) return false;
  return wantsTests === true ? true : wantsTests === false ? false : null;
}
