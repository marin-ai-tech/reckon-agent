// Trusted preload for a networkless, read-only Reckon refine run.
import { createInterface } from "node:readline";
import { BudgetStopError } from "/engine/scripts/lib/run-cost-budget.mjs";

let dispatched = 0;
let lines, iterator;
const maximumRequests = Number(process.env.PROBE_MAX_REQUESTS ?? 1);
globalThis.fetch = async (url, options) => {
  if (dispatched >= maximumRequests || String(url) !== "https://api.deepseek.com/chat/completions"
      || options?.method !== "POST" || typeof options.body !== "string") {
    throw new BudgetStopError({ reason: "cost-limit", message: "Local refine dispatch allowance exhausted" });
  }
  options.signal?.throwIfAborted();
  dispatched++;
  if (!lines) {
    lines = createInterface({ input: process.stdin, terminal: false });
    iterator = lines[Symbol.asyncIterator]();
  }
  const reply = iterator.next();
  process.stdout.write(JSON.stringify({ kind: "provider-request", body: JSON.parse(options.body) }) + "\n");
  const { value, done } = await reply;
  if (done) throw new Error("Provider response missing");
  const response = JSON.parse(value);
  if (response.refusal || dispatched === maximumRequests) {
    lines.close();
    process.stdin.pause();
  }
  if (response.refusal) {
    throw new BudgetStopError({ reason: "cost-limit", message: response.refusal });
  }
  return new Response(Buffer.from(response.body, "base64"), {
    status: response.status, headers: { "content-type": response.contentType },
  });
};
