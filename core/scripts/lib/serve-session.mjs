// SPDX-License-Identifier: AGPL-3.0-or-later
// serve-dashboard-tray (D2): how a browser signs in to `reckon serve` without ever holding the bearer token. A holder
// of the token mints a one-time code (60 s, single use); `/login?code=` swaps it for a random session id kept only in
// this process's memory and sent as an HttpOnly, SameSite=Strict cookie. Each session has its own CSRF value, which
// the page reads from /api/whoami and echoes in `X-Reckon-CSRF` on every state-changing request.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "reckon_session";
export const CSRF_HEADER = "x-reckon-csrf";
export const CODE_TTL_MS = 60_000;
export const SESSION_IDLE_MS = 12 * 60 * 60_000;
const MAX_CODES = 64;
const MAX_SESSIONS = 64;

const digest = (value) => createHash("sha256").update(String(value ?? ""), "utf8").digest();
export const sameSecret = (a, b) => typeof a === "string" && typeof b === "string" && a.length > 0 && timingSafeEqual(digest(a), digest(b));
const random = () => randomBytes(32).toString("base64url");

export function createSessionStore({ now = () => Date.now() } = {}) {
  const codes = new Map(); // code -> expiresAt
  const sessions = new Map(); // id -> { csrf, lastSeen }

  const sweep = () => {
    const t = now();
    for (const [code, expires] of codes) if (expires <= t) codes.delete(code);
    for (const [id, s] of sessions) if (t - s.lastSeen > SESSION_IDLE_MS) sessions.delete(id);
  };

  return {
    /** A fresh one-time code. */
    mintCode() {
      sweep();
      while (codes.size >= MAX_CODES) codes.delete(codes.keys().next().value);
      const code = random();
      codes.set(code, now() + CODE_TTL_MS);
      return { code, expiresAt: new Date(now() + CODE_TTL_MS).toISOString() };
    },
    /** Swap a code for a session; a code works once, and never after it expired. */
    redeem(code) {
      sweep();
      if (typeof code !== "string" || !codes.has(code)) return null;
      codes.delete(code);
      while (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
      const id = random();
      const session = { id, csrf: random(), lastSeen: now() };
      sessions.set(id, session);
      return session;
    },
    /** The live session a cookie names, or null; a hit refreshes its idle clock. */
    lookup(id) {
      sweep();
      if (typeof id !== "string" || !id) return null;
      for (const [key, session] of sessions) {
        if (sameSecret(key, id)) {
          session.lastSeen = now();
          return session;
        }
      }
      return null;
    },
    end(id) {
      for (const key of [...sessions.keys()]) if (sameSecret(key, id)) sessions.delete(key);
    }
  };
}

export function readCookie(header, name = SESSION_COOKIE) {
  for (const part of String(header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

export function sessionCookie(id) {
  return `${SESSION_COOKIE}=${id}; HttpOnly; SameSite=Strict; Path=/`;
}

export function clearedCookie() {
  return `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
}

/** Where /login may send the browser after sign-in: the dashboard root or one of its own hash routes. */
export function safeNext(value) {
  return typeof value === "string" && /^#\/[A-Za-z0-9/_.-]{0,200}$/.test(value) ? `/${value}` : "/";
}
