// SPDX-License-Identifier: AGPL-3.0-or-later
// serve-onboarding (D5): named agent clients with tokens of their own. The token is shown once and stored only as its
// SHA-256; it opens A2A and nothing else, and revoking it takes effect on the next request (the file is read on every
// check, so the CLI and the service never disagree). The owner token in `serve/token` is unchanged.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const CLIENTS_FILE = "clients.json";
export const CLIENT_TOKEN_PREFIX = "rkc_";
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,63}$/u;

const sha = (text) => createHash("sha256").update(String(text), "utf8").digest("hex");

export class ClientError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function createClientStore(serveDir, { now = () => new Date().toISOString() } = {}) {
  const file = path.join(serveDir, CLIENTS_FILE);
  const read = () => {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      return Array.isArray(parsed?.clients) ? parsed.clients : [];
    } catch {
      return [];
    }
  };
  const write = (clients) => {
    fs.mkdirSync(serveDir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ v: 1, clients }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch { /* not every OS honours modes */ }
  };
  const view = (c) => ({ id: c.id, name: c.name, createdAt: c.createdAt, lastUsedAt: c.lastUsedAt ?? null, revokedAt: c.revokedAt ?? null, active: !c.revokedAt });

  return {
    file,
    list() {
      return read().map(view);
    },
    /** A new client: returns its public view and the token, which is never stored or shown again. */
    add(name) {
      const clean = String(name ?? "").trim();
      if (!NAME_RE.test(clean)) throw new ClientError(400, "A client name is 1-64 letters, digits, spaces, dots, dashes or underscores, starting with a letter or digit");
      const clients = read();
      if (clients.some((c) => !c.revokedAt && c.name.toLowerCase() === clean.toLowerCase())) throw new ClientError(409, `An active client named "${clean}" exists; revoke it or pick another name`);
      const token = `${CLIENT_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
      const client = { id: `cl-${randomBytes(6).toString("hex")}`, name: clean, hash: sha(token), createdAt: now(), lastUsedAt: null, revokedAt: null };
      clients.push(client);
      write(clients);
      return { client: view(client), token };
    },
    revoke(id) {
      const clients = read();
      const c = clients.find((x) => x.id === id);
      if (!c) throw new ClientError(404, "No such client");
      if (!c.revokedAt) {
        c.revokedAt = now();
        write(clients);
      }
      return view(c);
    },
    /** The active client a presented token belongs to, or null. Compared as hashes, in constant time per entry. */
    match(token) {
      const presented = String(token ?? "");
      if (!presented.startsWith(CLIENT_TOKEN_PREFIX)) return null;
      const want = Buffer.from(sha(presented), "hex");
      let found = null;
      for (const c of read()) {
        if (typeof c.hash !== "string" || c.hash.length !== 64) continue;
        if (timingSafeEqual(Buffer.from(c.hash, "hex"), want) && !c.revokedAt) found = c;
      }
      return found ? { id: found.id, name: found.name } : null;
    },
    touch(id) {
      const clients = read();
      const c = clients.find((x) => x.id === id);
      if (!c) return;
      c.lastUsedAt = now();
      try { write(clients); } catch { /* last-used is a convenience */ }
    }
  };
}
