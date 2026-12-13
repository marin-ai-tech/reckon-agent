// SPDX-License-Identifier: AGPL-3.0-or-later
// serve-bind: which extra addresses `reckon serve` may listen on beside 127.0.0.1. Only private IP literals: a name can
// resolve elsewhere, an unspecified address listens on every interface, and a public one puts the token on the
// internet. Checked before anything listens.
import net from "node:net";

export const SERVE_BIND_ENV = "RECKON_SERVE_BIND";
export const BIND_RANGES = "127.0.0.0/8, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, ::1, fc00::/7";

export class BindRefused extends Error {
  constructor(message) {
    super(message);
    this.code = "serve-bind-refused";
  }
}

const v4Parts = (ip) => ip.split(".").map((n) => Number.parseInt(n, 10));

function classifyV4(ip) {
  const [a, b] = v4Parts(ip);
  if (a === 0) return { ok: false, reason: "0.0.0.0/8 is not a listening address (0.0.0.0 listens on every interface)" };
  if (a === 127) return { ok: true };
  if (a === 10) return { ok: true };
  if (a === 172 && b >= 16 && b <= 31) return { ok: true };
  if (a === 192 && b === 168) return { ok: true };
  if (a === 169 && b === 254) return { ok: false, reason: "a link-local address" };
  if (a >= 224) return { ok: false, reason: "a multicast or reserved address" };
  return { ok: false, reason: "a public address" };
}

/** Expand an IPv6 literal (already accepted by net.isIP; no zone, no brackets) to its eight 16-bit groups. */
function v6Groups(ip) {
  let text = ip;
  let tail = [];
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (v4) {
    const [a, b, c, d] = v4Parts(v4[1]);
    tail = [(a << 8) | b, (c << 8) | d];
    text = text.slice(0, -v4[1].length);
    if (text.endsWith(":") && !text.endsWith("::")) text = text.slice(0, -1);
  }
  const halves = text.split("::");
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const need = 8 - tail.length;
  const groups = halves.length === 1 ? left : [...left, ...new Array(Math.max(0, need - left.length - right.length)).fill("0"), ...right];
  return [...groups.map((h) => Number.parseInt(h, 16)), ...tail];
}

function classifyV6(ip) {
  const g = v6Groups(ip);
  if (g.length !== 8 || g.some((n) => !Number.isInteger(n))) return { ok: false, reason: "not a valid IPv6 literal" };
  if (g.every((n) => n === 0)) return { ok: false, reason: ":: is not a listening address (it listens on every interface)" };
  if (g.slice(0, 7).every((n) => n === 0) && g[7] === 1) return { ok: true };
  // IPv4-mapped ::ffff:a.b.c.d is judged by its IPv4 part.
  if (g.slice(0, 5).every((n) => n === 0) && g[5] === 0xffff) {
    const v4 = `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
    return classifyV4(v4);
  }
  if ((g[0] & 0xfe00) === 0xfc00) return { ok: true };
  if ((g[0] & 0xffc0) === 0xfe80) return { ok: false, reason: "a link-local address" };
  if ((g[0] & 0xff00) === 0xff00) return { ok: false, reason: "a multicast address" };
  return { ok: false, reason: "a public address" };
}

/** `{ ok: true, ip, family }` for an accepted literal, `{ ok: false, ip, reason }` otherwise. */
export function classifyBindAddress(value) {
  const raw = String(value ?? "").trim();
  const ip = raw.startsWith("[") && raw.endsWith("]") ? raw.slice(1, -1) : raw;
  if (!ip) return { ok: false, ip: raw, reason: "empty" };
  if (ip.includes("%")) return { ok: false, ip: raw, reason: "a zoned (link-local) address" };
  const family = net.isIP(ip);
  if (family === 0) return { ok: false, ip: raw, reason: "an IP literal is required (a host name can resolve elsewhere)" };
  const verdict = family === 4 ? classifyV4(ip) : classifyV6(ip.toLowerCase());
  return verdict.ok ? { ok: true, ip: family === 6 ? ip.toLowerCase() : ip, family } : { ok: false, ip: raw, reason: verdict.reason };
}

/**
 * The extra listen addresses: `--bind` values when given, else `RECKON_SERVE_BIND` (comma or space separated).
 * Refuses the first address that is not a private literal; drops 127.0.0.1 (the loopback listener already serves it)
 * and duplicates.
 */
export function resolveBindList(flags = [], env = process.env) {
  const given = (flags ?? []).filter((v) => String(v ?? "").trim());
  const values = given.length ? given : String(env?.[SERVE_BIND_ENV] ?? "").split(/[\s,]+/).filter(Boolean);
  const out = [];
  for (const value of values) {
    const c = classifyBindAddress(value);
    if (!c.ok) {
      throw new BindRefused(`serve-bind-refused: ${c.ip || "(empty)"} is ${c.reason}. --bind (or ${SERVE_BIND_ENV}) takes private IP literals only: ${BIND_RANGES}.`);
    }
    if (c.ip === "127.0.0.1" || out.includes(c.ip)) continue;
    out.push(c.ip);
  }
  return out;
}

/** `host:port` as a client spells it for this address: brackets around IPv6. */
export function hostPort(ip, port) {
  return net.isIP(ip) === 6 ? `[${ip}]:${port}` : `${ip}:${port}`;
}
