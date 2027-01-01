// SPDX-License-Identifier: AGPL-3.0-or-later
// ENG-19/20, v3.201.0: mined from dsh-superagent 6337fc8 effects/intake.
// A launch was spawned before its request existed. Persist intent first; a dead
// owner means unknown side effects, never permission to repeat the task.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { terminateOwnedWorker, cancelRegisteredRun, currentRunIdentity, ownerGone } from "./run-owner.mjs";
export { terminateOwnedWorker } from "./run-owner.mjs";
import { resolveStateDir } from "./state.mjs";

const MAX_BYTES = 1024 * 1024;
const MAX_RECEIPTS = 128;
const validId = id => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id);
const canonical = cwd => fs.realpathSync(cwd);
const digest = request => createHash("sha256").update(JSON.stringify(request)).digest("hex");
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code !== "ESRCH"; } };
const terminal = row => ["settled", "cancelled"].includes(row.status);

export class ActionQueue {
  constructor(cwd, { isAlive = alive, pid = process.pid } = {}) {
    this.workspace = canonical(cwd);
    this.dir = path.join(resolveStateDir(this.workspace), "actions");
    fs.mkdirSync(this.dir, { recursive: true });
    if (fs.lstatSync(this.dir).isSymbolicLink()) throw new Error("action-linked-state");
    this.isAlive = isAlive;
    this.pid = pid;
  }
  file(id) {
    if (!validId(id)) throw new Error("action-invalid-id");
    return path.join(this.dir, id + ".json");
  }
  read(id) {
    const file = this.file(id);
    if (!fs.existsSync(file)) return null;
    if (fs.lstatSync(file).isSymbolicLink() || fs.statSync(file).size > MAX_BYTES) throw new Error("action-invalid-record");
    const row = JSON.parse(fs.readFileSync(file, "utf8"));
    if (row.v !== 1 || row.id !== id || !["pending", "running", "recovery-required", "settled", "cancelled"].includes(row.status)) throw new Error("action-invalid-record");
    if (row.status === "running" && (!Number.isInteger(row.owner?.pid) || row.owner.pid <= 0 || typeof row.owner.token !== "string" || !/^[a-f0-9-]{36}$/.test(row.owner.token))) throw new Error("action-invalid-owner");
    return row;
  }
  write(row) {
    const body = JSON.stringify(row) + "\n";
    if (Buffer.byteLength(body) > MAX_BYTES) throw new Error("action-record-too-large");
    const file = this.file(row.id), tmp = file + "." + randomUUID() + ".tmp";
    try {
      const fd = fs.openSync(tmp, "wx", 0o600);
      try { fs.writeFileSync(fd, body); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, file);
    } finally { fs.rmSync(tmp, { force: true }); }
  }
  locked(id, fn) {
    const file = this.file(id) + ".lock";
    let fd;
    try { fd = fs.openSync(file, "wx", 0o600); }
    catch (e) { if (e.code === "EEXIST") throw new Error("action-busy-or-interrupted-lock"); throw e; }
    try { return fn(); } finally { fs.closeSync(fd); fs.unlinkSync(file); }
  }
  validate(row, request = row.request) {
    const m = row.mandate;
    if (m?.v !== 1 || m.source !== "local-operator" || m.kind !== "task-launch" ||
        m.workspace !== this.workspace || m.requestSha !== digest(request) || m.requestSha !== digest(row.request)) {
      throw new Error("action-authority-mismatch");
    }
  }
  enqueue(id, request, job = null) {
    // JSON normalization is the exact payload the detached process will read.
    const payload = JSON.parse(JSON.stringify(request));
    return this.locked(id, () => {
      const old = this.read(id);
      if (old) { this.validate(old, payload); return old; }
      if (fs.readdirSync(this.dir).filter(f => f.endsWith(".json")).length >= 256) {
        this.prune();
        if (fs.readdirSync(this.dir).filter(f => f.endsWith(".json")).length >= 256) throw new Error("action-queue-full");
      }
      const row = { v: 1, id, kind: "task-launch", status: "pending", createdAt: new Date().toISOString(),
        mandate: { v: 1, source: "local-operator", kind: "task-launch", workspace: this.workspace, requestSha: digest(payload) }, request: payload, job };
      this.write(row);
      this.prune();
      return row;
    });
  }
  claim(id, request) {
    return this.locked(id, () => {
      const row = this.read(id);
      if (!row) throw new Error("action-missing-authority: resubmit legacy work explicitly");
      this.validate(row, request);
      if (row.status !== "pending") {
        if (row.status === "running" && ownerGone(row.owner, { isAlive: this.isAlive })) {
          row.status = "recovery-required"; this.write(row);
        }
        return { status: row.status === "recovery-required" ? "recovery-required" : "action-already-claimed", row };
      }
      row.status = "running";
      // Seal before the worker can change its OS title; cancellation sees the
      // same identity as foreground tracking, not a stale argv-only approximation.
      row.owner = { ...currentRunIdentity(), pid: this.pid, token: randomUUID(), jobId:id };
      this.write(row);
      return { status: "claimed", row, token: row.owner.token };
    });
  }
  settle(id, token, outcome) {
    return this.locked(id, () => {
      const row = this.read(id);
      if (row?.status !== "running" || row.owner?.token !== token) return false;
      row.status = "settled";
      row.outcome = outcome === "completed" ? "completed" : "failed";
      row.settledAt = new Date().toISOString();
      delete row.owner;
      this.write(row);
      return true;
    });
  }
  cancel(id) {
    return this.locked(id, () => {
      const row = this.read(id);
      if (!row || terminal(row)) return;
      const owner = row.owner ?? null;
      row.status = "cancelled"; row.settledAt = new Date().toISOString(); delete row.owner; this.write(row);
      return owner;
    });
  }
  cancelWorker(id, { legacyOwner, owned = terminateOwnedWorker } = {}) {
    if (!this.read(id)) return cancelRegisteredRun(this.workspace,id,legacyOwner,{terminate:owned});
    // A queue record must never fall back to a possibly recycled job-file PID.
    const owner=this.cancel(id);
    if (!owner) return true;
    let verified=false;
    try {
      // A title hides argv. Use the private live registry to refuse a shared
      // process, exactly as foreground cancellation does. Never trust a PID or
      // a sole queue row as proof that no other run shares the process.
      verified=owner.cli===true?cancelRegisteredRun(this.workspace,id,null,{terminate:owned}):owned(owner,id);
    }catch{/* retain uncertain ownership below; a throwing probe is not a cancelled job */}
    if(verified)return true;
    this.locked(id,()=>{
      const row=this.read(id);
      row.status="recovery-required";row.owner=owner;row.recoveryReason="cancel-not-verified";
      this.write(row);
    });
    throw new Error("action-cancel-unverified: worker termination not verified; reconcile before continuing");
  }
  /** One action whose worker is gone becomes recovery-required; true when it is (never repeats anything). */
  interrupted(id, { probe = false } = {}) {
    const seen = this.read(id);
    if (!seen || terminal(seen) || seen.status === "pending") return false;
    if (seen.status === "recovery-required") return true;
    if (!ownerGone(seen.owner, { isAlive: this.isAlive, probe })) return false;
    return this.locked(id, () => {
      const row = this.read(id);
      // The worker may have settled between the two reads.
      if (row?.status !== "running" || row.owner?.token !== seen.owner.token) return row?.status === "recovery-required";
      row.status = "recovery-required"; this.write(row);
      return true;
    });
  }
  recover() {
    return fs.readdirSync(this.dir).filter(f => f.endsWith(".json")).sort().map(f => {
      const id = f.slice(0, -5);
      try {
        return this.locked(id, () => {
          const row = this.read(id); this.validate(row);
          if (row.status === "running" && ownerGone(row.owner, { isAlive: this.isAlive, probe: true })) { row.status = "recovery-required"; this.write(row); }
          // No request text, credentials, owner tokens or model output in status.
          return { id, status: row.status, outcome: row.outcome ?? null };
        });
      } catch { return { id, status: "recovery-required", reason: "action-record-unavailable" }; }
    });
  }
  prune() {
    const receipts = fs.readdirSync(this.dir).filter(f => f.endsWith(".json")).flatMap(f => {
      try { const row = this.read(f.slice(0, -5)); return terminal(row) ? [row] : []; } catch { return []; }
    }).sort((a, b) => String(b.settledAt).localeCompare(String(a.settledAt)));
    // Never prune pending/running/uncertain work. A claimed receipt remains an
    // idempotency tombstone until this bounded retention window evicts it.
    for (const row of receipts.slice(MAX_RECEIPTS)) {
      try { this.locked(row.id, () => { if (terminal(this.read(row.id))) fs.unlinkSync(this.file(row.id)); }); } catch { /* another owner */ }
    }
  }
}
