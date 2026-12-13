// GENERATED from core/port-kit/mcp-session.mjs — do NOT edit here.
// Edit the canonical file, then run: node core/port-kit/sync.mjs
// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.195.0 (PORT-4): the prior engine sender lost token0 and sent objects as numeric progress.
// Receipts bind callbacks to one request generation; reusing an ID must never revive old work.
export const isProgressToken = value =>
  typeof value === "string" && value.length <= 128 || typeof value === "number" && Number.isSafeInteger(value);

export function progressEmitter({ token, isActive, send, sanitize, clock = () => performance.now(), intervalMs = 100, maxEvents = 1000000 }) {
  if (!isProgressToken(token)) throw new TypeError("Invalid progress token");
  if (![isActive, send, sanitize, clock].every(value => typeof value === "function")) throw new TypeError("Trusted progress callbacks required");
  if (!Number.isFinite(intervalMs) || intervalMs < 0 || intervalMs > 1000) throw new TypeError("Invalid progress rate bound");
  if (!Number.isSafeInteger(maxEvents) || maxEvents < 1 || maxEvents > 1000000) throw new TypeError("Invalid progress event bound");
  let count = 0, last = -Infinity;
  return value => {
    if (!isActive() || count >= maxEvents) return false;
    // A model's reasoning/answer and a file-only log body are not operational progress.
    if (value && typeof value === "object" && value.event?.type === "message") return false;
    const raw = typeof value === "string" ? value : value?.message;
    if (typeof raw !== "string" || !raw.trim()) return false;
    // Redact BEFORE truncating: cutting a credential first would retain an unrecognizable prefix.
    const message = sanitize(raw).slice(0, 256), now = clock();
    if (!message.trim() || !Number.isFinite(now)) return false;
    count += 1;
    if (now - last < intervalMs) return false;
    last = now;
    // This counts operational updates. There is no invented total in different units or null total.
    send({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: token, progress: count, message } });
    return true;
  };
}

export class ProgressRegistry {
  #active = new Map(); #tokens = new Map(); #options; #closed = false;
  constructor(options) {
    if (typeof options?.send !== "function" || typeof options?.sanitize !== "function") throw new TypeError("Trusted writer/redactor required");
    this.#options = Object.freeze({ ...options }); // A later connection must not replace this session's writer.
  }
  begin(id, token = undefined) {
    if (this.#closed) throw new Error("Session closed");
    if (!isProgressToken(id) || this.#active.has(id)) throw new Error("Invalid or active request ID");
    if (token !== undefined && (!isProgressToken(token) || this.#tokens.has(token))) throw new Error("Invalid or active progress token");
    if (this.#active.size >= 4) throw new Error("Active request limit exceeded");
    const owner = { id, token }, active = () => this.#active.get(id) === owner;
    const progress = token === undefined ? () => false : progressEmitter({ ...this.#options, token, isActive: active });
    this.#active.set(id, owner);
    if (token !== undefined) this.#tokens.set(token, owner);
    const end = () => {
      if (!active()) return false;
      this.#active.delete(id);
      if (token !== undefined && this.#tokens.get(token) === owner) this.#tokens.delete(token);
      return true;
    };
    return Object.freeze({ progress, complete: end, cancel: end });
  }
  get activeCount() { return this.#active.size; }
  close() { this.#closed = true; this.#active.clear(); this.#tokens.clear(); }
}
