// SPDX-License-Identifier: AGPL-3.0-or-later
// Existing page/echo fixtures now complete the real typed preparation step before injecting a running stream.
// This is a scripted engine reply, not a bypass or a replacement for the actual CLI/host contract tests.
export function typedPageReady(page, text, flags = {}) {
  const request = page.posted.map((s) => JSON.parse(s)).filter((i) => i.type === "refine").at(-1);
  const source = { task: request?.prompt ?? text, answers: request?.answers ? JSON.parse(request.answers) : [] };
  const command = typeof flags.until === "string" && flags.until ? flags.until : null;
  const contract = { v: 1, result_type: command ? "change" : "response", source, criteria: command
    ? [{ id: "AC1", text: "The requested change passes its agreed check", verification: "command", command, deliverable: "change", origin: "human" }]
    : [{ id: "AC1", text: "Deliver the requested result", verification: "response", expected: "An answer that follows the human request" }] };
  return { status: "ready", text, flags, source, contract };
}

export function finishNoQuestions(page, since = 0) {
  const request = page.posted.slice(since).map((s) => JSON.parse(s)).find((i) => i.type === "refine" && i.assume === true);
  if (!request) return false;
  page.window.ReckonView.refineResult(typedPageReady(page, request.prompt));
  page.window.ReckonView.processEnded(0);
  return true;
}
