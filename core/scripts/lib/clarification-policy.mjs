// SPDX-License-Identifier: AGPL-3.0-or-later
// Conservative shortcuts for clear requests. Unrecognised or compound requests still use the reviewed card.
const overview = /^(?:(?:кратко\s+)?(?:расскажи\s+(?:мне\s+)?(?:(?:про|о)\s+(?:этот\s+)?проект(?:е)?|о\s+ч[её]м\s+(?:этот\s+)?проект)|опиши\s+(?:этот\s+)?проект|о\s+ч[её]м\s+(?:этот\s+)?проект|дай\s+(?:краткий\s+)?обзор\s+проекта)(?:\s+по-русски)?|(?:(?:briefly\s+)?(?:describe|summarize)\s+(?:this|the)\s+project|(?:tell me|what)\s+(?:about|is)\s+(?:this|the)\s+project(?:\s+about)?|give (?:me )?(?:a brief |an )?overview of (?:this|the) project))[.!?…\s]*$/iu;
const tests = /^(?:(?:запусти(?:ть)?|прогони|выполни|проверь)\s+(?:тест\p{L}*|`[^`\n]+`|(?:mvnw?|npm|pnpm|yarn|gradlew?|node|pytest)\b)|(?:please\s+)?(?:run|execute|check)\s+(?:(?:the |unit )?tests\b|`[^`\n]+`|(?:mvnw?|npm|pnpm|yarn|gradlew?|node|pytest)\b))/iu;
const noEdits = /(?:без\s+(?:правок|изменений(?:\s+файлов)?|исправлений)|не\s+(?:меняй|изменяй|правь)\s+(?:файлы|код)|\b(?:do not|don't)\s+(?:edit|change|modify|fix)(?:\s+(?:any\s+)?(?:files|code|anything))?|\bwithout\s+(?:edits|changes|modifications)|\bno (?:edits|(?:code |file )?changes))(?=\s*(?:[,.!?;]|$)|\s*\r?\n)/iu;
const successRequired = /(?:тесты\s+должны\s+(?:пройти|завершиться\s+успешно)|(?:убедись|проверь),?\s+что\s+(?:все\s+)?тесты\s+проходят|\b(?:ensure|make sure) (?:(?:all|the) )?tests pass\b|\b(?:the )?tests must pass\b)/iu;
const conflictingEdits = /(?:(?:^|[,.;]\s*|\b(?:and|then|but)\s+)(?:please\s+)?(?:fix|edit|modify|change|repair)\s|(?:^|[,.;]\s*|\s(?:и|затем|но)\s+)(?:исправь|измени|поправь|отредактируй)\s)/imu;
const commandAfterVerb = /^(?:запусти(?:ть)?|прогони|выполни|(?:please\s+)?(?:run|execute))\s+(.+)/iu;
// Unquoted recognition is intentionally limited to common, complete, simple invocations.
const simpleTestCommand = /^(?:(?:mvnw?|(?:\.\/)?gradlew?)\s+(?:-\w+\s+)*test|(?:npm|pnpm|yarn)\s+(?:run\s+)?test|node\s+--test(?:\s+[\w./-]+)?|pytest(?:\s+-\w+)?)(?=$|[,.!?;]|\s+(?:(?:и|без|and|without|then)\s))/iu;
const knownGateQuestion = /^(?:\s*(?:which|what)\s+(?:(?:test|build|gate)\s+)?(?:command|script)\b|\s*как(?:ой|ую|им)\s+(?:(?:тестов\p{L}*|сборочн\p{L}*)\s+)?(?:команд|скрипт))/iu;
const permission = /\b(?:should|may|can|shall|must)\s+(?:i|we)\b|\b(?:do you want|do i need|what should i do|how should i handle)\b|(?:нужно|надо|можно|следует|стоит|запускать|исправлять)\s+ли|что\s+делать/iu;
const modify = /\b(?:fix|edit|modify|change|repair|install)\b|исправ|(?:из)?меня|прав(?:ить|к)|редактир|установ/iu;
const run = /\b(?:run|execute|launch)\b|запус[кт]|прогон|выполн/iu;
const test = /\b(?:tests?|pytest)\b|тест/iu;
const report = /\b(?:report|summarize)\b|отч[её]т|отчит|сообщ/iu;
const alternative = /\s+(?:or|или|либо)\s+/iu;

export function clarificationScope(source) {
  const task = source.task.trim();
  if (!source.answers.length && overview.test(task)) return {kind: "overview"};
  const human = [task, ...source.answers.map(a => a.answer)].join("\n");
  if (tests.test(task) && test.test(task) && noEdits.test(human) && !conflictingEdits.test(human)) {
    const clause = task.match(commandAfterVerb)?.[1] ?? "";
    const quoted = [...task.matchAll(/`([^`\r\n]+)`/gu)];
    const command = quoted.length === 1 && clause.startsWith("`") ? quoted[0][1].trim() : quoted.length === 0 ? clause.match(simpleTestCommand)?.[0] : null;
    return {kind: "diagnostic", command: command || null, report: !successRequired.test(human)};
  }
  return null;
}

export function knownCommandQuestion(text) { return knownGateQuestion.test(text); }

export function changesWork(question, scope) {
  const text = question.question;
  if (question.impact === "minor" || (question.impact === "material" && !question.why.trim())) return false;
  if (scope?.kind === "overview") return false;
  if (scope?.kind === "diagnostic") {
    if (permission.test(text) && (modify.test(text) || report.test(text) || (run.test(text) && test.test(text)))) return false;
    if (alternative.test(text) && modify.test(text) && report.test(text)) return false;
    if (scope.command && knownCommandQuestion(text) && test.test(text)) return false;
  }
  return true;
}

export function clarificationScopeProblem(card, scope) {
  if (!scope) return null;
  if (card.result_type !== "response" || card.allowed_paths.length) return "The user's request needs a final response with no file changes.";
  const commands = card.acceptance.filter(c => c.verification === "command" || c.command);
  if (scope.kind === "overview") {
    return commands.length || card.checks.length ? "A plain project overview must not include execution checks; use source-grounded response criteria." : null;
  }
  if (!commands.length || (scope.command && (commands.length !== 1 || commands[0].command !== scope.command))) {
    return scope.command ? `Retain only the diagnostic command explicitly requested by the user: ${scope.command}` : "Keep a test command for the read-only diagnostic.";
  }
  if (scope.report && (commands.some(c => c.command_outcome !== "report" || c.origin !== "human" || c.deliverable !== "response") || !card.acceptance.some(c => c.verification === "response"))) {
    return "The user asks for a test attempt and report, so keep diagnostic report mode and a separate response criterion; do not require exit 0.";
  }
  if (!scope.report && commands.some(c => c.command_outcome === "report")) return "The user explicitly requires passing tests; report mode cannot replace success.";
  return null;
}
