// SPDX-License-Identifier: AGPL-3.0-or-later
// ENG-4 audit: a setup shared the agent's clock, but later judges could still dispatch. One async scope reaches the
// actual transport, including retries; children may shorten it and cannot grant a new allowance to the same chain.
import { AsyncLocalStorage } from "node:async_hooks";

const scopes = new AsyncLocalStorage();
const valid = value => typeof value === "number" && Number.isFinite(value) && value > 0;

export function withRunDeadline(deadline, fn) {
  const previous = scopes.getStore();
  if (previous) { armRunDeadline(deadline); return fn(); }
  return scopes.run({ deadline: valid(deadline) ? deadline : null }, fn);
}

export function armRunDeadline(deadline) {
  const scope = scopes.getStore();
  if (scope && valid(deadline)) scope.deadline = scope.deadline == null ? deadline : Math.min(scope.deadline, deadline);
}

export function remainingRunTime() {
  const deadline = scopes.getStore()?.deadline;
  return deadline == null ? Infinity : Math.max(0, deadline - Date.now());
}

export function assertRunDeadline() {
  if (remainingRunTime() <= 0) throw new DOMException("Whole-run time limit reached; no further model request was sent.", "AbortError");
}
