// SPDX-License-Identifier: AGPL-3.0-or-later
// The prompt that connects another coding agent (Claude Code, Codex, Qwen Code, Cursor, OpenCode and others) to this
// service over A2A. One builder for the Agents page (filled with the real addresses and a fresh token) and the help
// topic (with placeholders). Importable by the browser and by Node; no DOM at load.

export const PROMPT_PLACEHOLDERS = {
  en: { card: "<card-url>", a2a: "<a2a-url>", token: "<token>", workspace: "<absolute path of an allowed workspace>" },
  ru: { card: "<card-url>", a2a: "<a2a-url>", token: "<token>", workspace: "<абсолютный путь к разрешённому рабочему каталогу>" }
};

const TEXT = {
  en: {
    intro: "You can hand coding tasks to Reckon, a local agent service on this computer, over A2A 1.0 (JSON-RPC over HTTP). Reckon works in the background and ends with an honest verdict: DONE only when the checks pass, NOT DONE with the reasons otherwise.",
    connection: "Connection",
    card: "Agent Card (public, lists the skills rescue, review and adversarial-review)",
    endpoint: "Endpoint",
    headers: "Headers on every call",
    secret: "The token is a secret: use it only in these calls; never print it, log it, commit it or write it into the project.",
    workspaces: "Allowed workspaces (pass one as cwd)",
    how: "How to work with it",
    steps: [
      "Hand Reckon substantial tasks (a fix, a feature, a refactor, a review); finish trivial edits yourself. Name real file paths: Reckon sees the files on disk, not this conversation.",
      "Send the task with SendMessage and \"configuration\": {\"returnImmediately\": true}. The task goes in the text part, with a new messageId for every message. Options go in message.metadata.reckon: cwd (an allowed workspace), until (a check command such as \"npm test\"; the run keeps going until it passes), skill (\"rescue\" by default, \"review\" or \"adversarial-review\"), readOnly (true for a rescue that changes nothing), base and focus (for a review).",
      "The answer is result.task: remember its id and contextId. Every 15 to 30 seconds call GetTask with {\"id\": \"<task id>\"} (its result is the task itself) until the state is final or a question comes.",
      "TASK_STATE_INPUT_REQUIRED: the status message holds a question, the options and a suggested answer. Answer with SendMessage whose message carries the same taskId and contextId. If the answer is your user's to give, ask them first.",
      "TASK_STATE_COMPLETED is DONE: the checks passed. TASK_STATE_FAILED is NOT DONE: report the reasons from the verdict and do not present the work as finished. TASK_STATE_CANCELED: cancelled.",
      "A finished task has two artifacts: report (what was done) and verdict (done, reasons, gate, changedFiles, costUsdEst). Look at the changed files before you build on them.",
      "CancelTask with {\"id\": \"<task id>\"} stops a task. A SendMessage to a running task that is not waiting for an answer steers it."
    ],
    example: "Example (bash; on Windows use curl.exe or PowerShell Invoke-RestMethod with the same headers and body)",
    task: "Fix the failing test in src/date.js"
  },
  ru: {
    intro: "Ты можешь передавать задачи по коду Reckon, локальному сервису-агенту на этом компьютере, по A2A 1.0 (JSON-RPC поверх HTTP). Reckon работает в фоне и заканчивает честным вердиктом: DONE, только когда проверки прошли, иначе NOT DONE с причинами.",
    connection: "Подключение",
    card: "Agent Card (открыта, в ней навыки rescue, review и adversarial-review)",
    endpoint: "Адрес",
    headers: "Заголовки каждого вызова",
    secret: "Токен секретный: используй его только в этих вызовах; не выводи, не пиши в логи, не коммить и не сохраняй в проекте.",
    workspaces: "Разрешённые рабочие каталоги (один из них передавай как cwd)",
    how: "Как работать",
    steps: [
      "Передавай Reckon существенные задачи (исправление, функцию, рефакторинг, ревью); мелкие правки делай сам. Называй реальные пути к файлам: Reckon видит файлы на диске, а не этот разговор.",
      "Отправляй задачу через SendMessage с \"configuration\": {\"returnImmediately\": true}. Задача — в текстовой части, у каждого сообщения новый messageId. Параметры — в message.metadata.reckon: cwd (разрешённый рабочий каталог), until (команда проверки, например \"npm test\"; запуск продолжается, пока она не пройдёт), skill (по умолчанию \"rescue\", или \"review\", \"adversarial-review\"), readOnly (true для rescue без изменений), base и focus (для ревью).",
      "Ответ — result.task: запомни его id и contextId. Каждые 15–30 секунд вызывай GetTask с {\"id\": \"<task id>\"} (результат — сама задача), пока состояние не станет конечным или не придёт вопрос.",
      "TASK_STATE_INPUT_REQUIRED: в сообщении статуса вопрос, варианты и предлагаемый ответ. Отвечай через SendMessage, в сообщении те же taskId и contextId. Если отвечать должен пользователь, сначала спроси его.",
      "TASK_STATE_COMPLETED — это DONE: проверки прошли. TASK_STATE_FAILED — это NOT DONE: сообщи причины из вердикта и не выдавай работу за законченную. TASK_STATE_CANCELED: отменена.",
      "У законченной задачи два артефакта: report (что сделано) и verdict (done, reasons, gate, changedFiles, costUsdEst). Посмотри изменённые файлы, прежде чем на них опираться.",
      "CancelTask с {\"id\": \"<task id>\"} останавливает задачу. SendMessage в работающую задачу, которая не ждёт ответа, её направляет."
    ],
    example: "Пример (bash; в Windows — curl.exe или PowerShell Invoke-RestMethod с теми же заголовками и телом)",
    task: "Исправь падающий тест в src/date.js"
  }
};

/**
 * The connection prompt in `lang` ("en" or "ru"). Missing values become placeholders, so the help topic and a page
 * without a fresh token show the same text with <token> in it.
 */
export function agentPrompt(lang, { card, a2a, token, workspaces } = {}) {
  const key = lang === "ru" ? "ru" : "en";
  const x = TEXT[key];
  const ph = PROMPT_PLACEHOLDERS[key];
  const c = card || ph.card;
  const url = a2a || ph.a2a;
  const tok = token || ph.token;
  const list = (workspaces ?? []).filter(Boolean);
  const cwd = list.length === 1 ? list[0] : ph.workspace;
  const headers = `-H "Authorization: Bearer ${tok}" -H "A2A-Version: 1.0" -H "Content-Type: application/json"`;
  const send = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "SendMessage", params: { message: { messageId: "m1", role: "ROLE_USER", parts: [{ text: x.task }], metadata: { reckon: { cwd, until: "npm test" } } }, configuration: { returnImmediately: true } } });
  const get = JSON.stringify({ jsonrpc: "2.0", id: 2, method: "GetTask", params: { id: "<task id>" } });
  return [
    x.intro,
    "",
    `${x.connection}:`,
    `- ${x.card}: ${c}`,
    `- ${x.endpoint}: POST ${url}`,
    `- ${x.headers}: Authorization: Bearer ${tok}; A2A-Version: 1.0; Content-Type: application/json`,
    `- ${x.workspaces}: ${list.length ? list.join("; ") : ph.workspace}`,
    `- ${x.secret}`,
    "",
    `${x.how}:`,
    ...x.steps.map((s, i) => `${i + 1}. ${s}`),
    "",
    `${x.example}:`,
    `curl -s ${url} ${headers} -d '${send}'`,
    `curl -s ${url} ${headers} -d '${get}'`
  ].join("\n");
}
