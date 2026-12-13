// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM opencode (`@opencode-ai/http-recorder`): record real HTTP traffic to a cassette, replay it in
// tests. Their package is cassette + matching + redaction + socket + websocket, with 815 lines of test.
//
// WHY THIS ENGINE NEEDS IT, measured: 324 uses of `installFetchMock` across 29 test files. Every one replaces
// `globalThis.fetch` with a function returning a Response whose SSE body the TEST wrote:
//
//     `data: ${JSON.stringify(event)}\n\n`
//
// So the stream parser has only ever been shown tidy frames — one event per chunk, LF endings, no comments, no
// split JSON, no multi-byte character straddling a chunk boundary. A real socket does all four. This project's
// whole thesis is that completion must be proven rather than claimed, and its own suite was asserting against a
// fiction of what the API returns. A cassette is the fix: bytes as they actually arrived, boundaries included.
//
// The chunk boundaries ARE the artifact. They are stored exactly as recorded and replayed exactly as stored;
// anything that re-frames them (joining, re-splitting, decoding to text) would recreate the fiction.
//
// Recording real DeepSeek traffic costs the operator money and needs their key, so this module ships the
// machinery and the offline proof: the test drives the real client against a real local server that frames its
// SSE awkwardly on purpose. `RECKON_CASSETTE_DIR=<dir>` records a real run when the operator wants one.
import fs from "node:fs";
import path from "node:path";

import { redactSecrets } from "./redact.mjs";

export const CASSETTE_VERSION = 1;
const REDACTED = "***REDACTED***";
// Never write these to disk. A cassette is a file an operator may paste into an issue.
const SECRET_HEADERS = new Set(["authorization", "api-key", "x-api-key", "cookie", "set-cookie", "proxy-authorization"]);

export function redactHeaders(headers) {
  const out = {};
  const entries = headers instanceof Headers ? [...headers.entries()] : Object.entries(headers ?? {});
  for (const [k, v] of entries) {
    out[k.toLowerCase()] = SECRET_HEADERS.has(k.toLowerCase()) ? REDACTED : String(v);
  }
  return out;
}

/** Body text with secrets removed — the engine's own scrubber, so a cassette can never carry what a report cannot. */
export function redactCassetteBody(text) {
  if (typeof text !== "string" || !text) return text ?? "";
  return redactSecrets(text);
}

const toBase64 = (u8) => Buffer.from(u8).toString("base64");
const fromBase64 = (s) => new Uint8Array(Buffer.from(s, "base64"));

/**
 * Wrap a fetch so every exchange is recorded, and the caller still gets a live streaming response. The body is
 * `tee`d: one branch goes to the caller untouched, the other is drained into the cassette. Draining must not
 * hold up the caller, so it runs detached.
 */
export function recordingFetch({ fetchImpl = globalThis.fetch, onExchange } = {}) {
  return async (url, init = {}) => {
    const request = {
      method: String(init.method ?? "GET").toUpperCase(),
      url: String(url),
      headers: redactHeaders(init.headers),
      body: typeof init.body === "string" ? redactCassetteBody(init.body) : undefined
    };
    const response = await fetchImpl(url, init);
    const base = { status: response.status, headers: redactHeaders(response.headers) };
    if (!response.body) {
      onExchange?.({ request, response: { ...base, chunks: [] } });
      return response;
    }
    const [toCaller, toCassette] = response.body.tee();
    const chunks = [];
    void (async () => {
      const reader = toCassette.getReader();
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value?.length) chunks.push(toBase64(value));
        }
      } catch {
        /* a cancelled or failed stream records what it got — never let recording throw into the run */
      } finally {
        onExchange?.({ request, response: { ...base, chunks } });
      }
    })();
    return new Response(toCaller, { status: response.status, headers: response.headers });
  };
}

/** Exchanges matched in order, preferring one whose method+url agree; falls back to positional. */
export function matchExchange(exchanges, url, init, index) {
  const method = String(init?.method ?? "GET").toUpperCase();
  const target = String(url);
  const exact = exchanges.findIndex((e, i) => i >= index && e.request?.url === target && e.request?.method === method);
  if (exact !== -1) return exchanges[exact];
  return exchanges[index] ?? null;
}

/**
 * A fetch that serves a cassette, replaying each response's chunks with the boundaries they were recorded at.
 * That fidelity is the point: a replay that re-frames the bytes tests a parser against a different stream than
 * the one that was recorded.
 */
export function replayFetch(cassette, { onMiss } = {}) {
  const exchanges = cassette?.exchanges ?? [];
  let index = 0;
  return async (url, init = {}) => {
    const exchange = matchExchange(exchanges, url, init, index);
    index += 1;
    if (!exchange) {
      if (onMiss) return onMiss(url, init);
      throw new Error(`cassette miss: no recorded exchange for ${String(init?.method ?? "GET").toUpperCase()} ${url}`);
    }
    const parts = (exchange.response?.chunks ?? []).map(fromBase64);
    const stream = new ReadableStream({
      start(controller) {
        for (const p of parts) controller.enqueue(p);
        controller.close();
      }
    });
    const headers = new Headers(exchange.response?.headers ?? {});
    // The recorded value describes the recorded body; the replayed one is re-framed by the runtime.
    headers.delete("content-length");
    return new Response(stream, { status: exchange.response?.status ?? 200, headers });
  };
}

export function writeCassette(file, exchanges, meta = {}) {
  const payload = { version: CASSETTE_VERSION, recordedAt: new Date().toISOString(), ...meta, exchanges };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return file;
}

export function readCassette(file) {
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  if (parsed?.version !== CASSETTE_VERSION) {
    throw new Error(`cassette ${file}: version ${parsed?.version} is not ${CASSETTE_VERSION}`);
  }
  return parsed;
}

/**
 * Install the recorder around `globalThis.fetch` for a real run, writing one cassette per process. Opt-in by
 * directory, because recording real traffic is the operator's decision and their money.
 */
export function installCassetteRecorder(dir, { env = process.env } = {}) {
  const target = dir || env.RECKON_CASSETTE_DIR;
  if (!target) return null;
  const exchanges = [];
  const previous = globalThis.fetch;
  globalThis.fetch = recordingFetch({ fetchImpl: previous, onExchange: (e) => exchanges.push(e) });
  const file = path.join(target, `cassette-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  return {
    exchanges,
    file,
    stop() {
      globalThis.fetch = previous;
      return writeCassette(file, exchanges);
    }
  };
}
