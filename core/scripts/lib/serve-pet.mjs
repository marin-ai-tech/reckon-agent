// SPDX-License-Identifier: AGPL-3.0-or-later
// serve-pet: the service's side of the pet. The choice of pet, its size and whether it is shown are the service's
// (one pet per service, so the dashboard in any browser and the tray agree); they live in `<serve dir>/pet.json`.
// Custom pets come from the same folder the IntelliJ port reads (`~/.reckon/pets`, or RECKON_PETS_DIR) under the same
// rules: `idle.png` plus optional per-mood PNG strips of square frames and an optional `pet.json`. The service checks
// each file's place, size and PNG header and serves the bytes as they are; the browser decodes them. The tray's icons
// are drawn here from the shared sprites and sent as PNG.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

import { KINDS, MOODS, SIZES, FRAMES, POSES, compose, blocks, badge } from "./serve-ui/pet-art.js";
import { serviceMood, budgetDecision, normalizeLedger, unreadResults, markSeen, markAllSeen, synth, SOUNDS } from "./serve-ui/pet-brain.js";

export const PET_PREFS_FILE = "pet.json";
export const PETS_DIR_ENV = "RECKON_PETS_DIR";
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MIN_FRAME = 16;
export const MAX_FRAME = 256;
export const MAX_FRAMES = 16;
export const MAX_FOLDERS = 50;
const FOLDER_NAME = /^[A-Za-z0-9 _-]{1,40}$/;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const DEFAULT_PREFS = Object.freeze({ kind: "cat", size: 72, shown: true, desktop: false, budgetUsd: null, desktopSounds: false });
/** The tray's states and how each is drawn. */
export const TRAY_STATES = { down: ["idle", "crashed"], idle: ["idle", "mood"], paused: ["idle", "mood"], working: ["working", "mood"], waiting: ["waiting", "mood"], failed: ["failed", "mood"], done: ["done", "mood"] };

export class PetError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function petsRoot(env = process.env) {
  const set = String(env?.[PETS_DIR_ENV] ?? "").trim();
  return set ? path.resolve(set) : path.join(os.homedir(), ".reckon", "pets");
}

const isKind = (kind) => KINDS.includes(kind) || (typeof kind === "string" && kind.startsWith("custom:") && FOLDER_NAME.test(kind.slice(7)));

/** A stored or sent preference made safe: an unknown pet is the cat, a size other than 72 or 96 is 72. */
export function normalizePrefs(raw) {
  const v = raw && typeof raw === "object" ? raw : {};
  return {
    kind: isKind(v.kind) ? v.kind : DEFAULT_PREFS.kind,
    size: SIZES.includes(v.size) ? v.size : DEFAULT_PREFS.size,
    shown: v.shown !== false,
    desktop: v.desktop === true,
    desktopSounds: v.desktopSounds === true,
    budgetUsd: isThreshold(v.budgetUsd) ? v.budgetUsd : null
  };
}

const isThreshold = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1_000_000;

export function readPetPrefs(serveDir) {
  try {
    const file = path.join(serveDir, PET_PREFS_FILE);
    if (fs.statSync(file).size > 4096) return { ...DEFAULT_PREFS };
    return normalizePrefs(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

/** Applies a change sent by the dashboard: only `kind`, `size` and `shown`, each checked; anything else is refused. */
export function updatePetPrefs(serveDir, change, { env = process.env } = {}) {
  if (!change || typeof change !== "object" || Array.isArray(change)) throw new PetError(400, "The body must be a JSON object");
  const extra = Object.keys(change).filter((k) => !["kind", "size", "shown", "desktop", "budgetUsd", "desktopSounds"].includes(k));
  if (extra.length) throw new PetError(400, `Unknown field: ${extra[0]}`);
  const next = readPetPrefs(serveDir);
  if (change.kind !== undefined) {
    if (!isKind(change.kind)) throw new PetError(400, `Unknown pet: ${String(change.kind).slice(0, 60)}`);
    if (change.kind.startsWith("custom:")) {
      const found = discoverCustomPets(petsRoot(env)).find((p) => p.id === change.kind);
      if (!found) throw new PetError(400, `No custom pet ${change.kind.slice(7)}`);
      if (found.error) throw new PetError(400, `The custom pet ${change.kind.slice(7)} cannot be used: ${found.error}`);
    }
    next.kind = change.kind;
  }
  if (change.size !== undefined) {
    if (!SIZES.includes(change.size)) throw new PetError(400, "size is 72 or 96");
    next.size = change.size;
  }
  if (change.shown !== undefined) {
    if (typeof change.shown !== "boolean") throw new PetError(400, "shown is true or false");
    next.shown = change.shown;
  }
  if (change.desktop !== undefined) {
    if (typeof change.desktop !== "boolean") throw new PetError(400, "desktop is true or false");
    next.desktop = change.desktop;
  }
  if (change.desktopSounds !== undefined) {
    if (typeof change.desktopSounds !== "boolean") throw new PetError(400, "desktopSounds is true or false");
    next.desktopSounds = change.desktopSounds;
  }
  if (change.budgetUsd !== undefined) {
    if (change.budgetUsd !== null && !isThreshold(change.budgetUsd)) throw new PetError(400, "budgetUsd is null or a number of US dollars from 0 to 1000000");
    next.budgetUsd = change.budgetUsd;
  }
  const file = path.join(serveDir, PET_PREFS_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(next)}\n`, "utf8");
  fs.renameSync(tmp, file);
  return next;
}

/** Width and height from a PNG's signature and IHDR chunk, or an error string. Reads at most 33 bytes. */
export function pngSize(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 33 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE) || buffer.toString("latin1", 12, 16) !== "IHDR") return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function readHead(file, bytes) {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(bytes);
    const n = fs.readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
}

/** A regular file inside the real root, at most 2 MB; else the reason. */
function checkFile(file, realRoot) {
  const fn = path.basename(file);
  let st;
  try { st = fs.lstatSync(file); } catch { return `missing: ${fn}`; }
  if (st.isSymbolicLink()) {
    const real = fs.realpathSync(file);
    if (!real.startsWith(realRoot + path.sep)) return `outside the pets root: ${fn}`;
    st = fs.statSync(real);
  }
  if (!st.isFile()) return `not a file: ${fn}`;
  if (st.size > MAX_FILE_BYTES) return `file too large (${st.size} bytes, max 2 MB): ${fn}`;
  return null;
}

/** The tolerant pet.json: an object with an optional "name" (1..40 chars) and "frameSize" (16..256). */
export function parsePetJson(text) {
  let v;
  try {
    v = JSON.parse(String(text ?? "").replace(/^﻿/, ""));
  } catch {
    return { error: "malformed pet.json (not JSON)" };
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return { error: "malformed pet.json (not a JSON object)" };
  const out = {};
  if (v.name !== undefined) {
    if (typeof v.name !== "string") return { error: "malformed pet.json (name is not a string)" };
    if (!v.name.trim() || v.name.length > 40) return { error: "bad name in pet.json (1..40 chars)" };
    out.name = v.name;
  }
  if (v.frameSize !== undefined) {
    if (!Number.isInteger(v.frameSize)) return { error: "malformed pet.json (frameSize is not an int)" };
    if (v.frameSize < MIN_FRAME || v.frameSize > MAX_FRAME) return { error: `bad frameSize ${v.frameSize} in pet.json (16..256)` };
    out.frameSize = v.frameSize;
  }
  return out;
}

/** One folder of the pets root: { id, name, folder, frameSize, moods: { mood: frames } } or { id, name, error }. */
export function loadCustomPet(root, folderName) {
  const id = `custom:${folderName}`;
  const fail = (error) => ({ id, name: folderName, error: String(error).replace(/[\r\n\t]+/g, " ").slice(0, 200) });
  try {
    if (!FOLDER_NAME.test(folderName)) return fail(`bad folder name (letters, digits, space, _ or -, 1..40): ${folderName}`);
    const realRoot = fs.realpathSync(root);
    const folder = path.join(root, folderName);
    if (!fs.statSync(folder).isDirectory()) return fail(`not a folder: ${folderName}`);
    const realFolder = fs.realpathSync(folder);
    if (!realFolder.startsWith(realRoot + path.sep)) return fail(`outside the pets root: ${folderName}`);
    let name = folderName;
    let frameSize = 0;
    const json = path.join(folder, "pet.json");
    if (fs.existsSync(json)) {
      const bad = checkFile(json, realRoot);
      if (bad) return fail(bad);
      const parsed = parsePetJson(fs.readFileSync(json, "utf8"));
      if (parsed.error) return fail(parsed.error);
      if (parsed.name) name = parsed.name;
      if (parsed.frameSize) frameSize = parsed.frameSize;
    }
    if (!fs.existsSync(path.join(folder, "idle.png"))) return fail(`no idle.png in ${folderName}`);
    const moods = {};
    for (const mood of MOODS) {
      const png = path.join(folder, `${mood}.png`);
      if (mood !== "idle" && !fs.existsSync(png)) continue;
      const bad = checkFile(png, realRoot);
      if (bad) return fail(bad);
      const dims = pngSize(readHead(png, 33));
      const fn = `${mood}.png`;
      if (!dims) return fail(`not a PNG image: ${fn}`);
      const { width: w, height: h } = dims;
      if (w <= 0 || h <= 0 || w > MAX_FRAMES * MAX_FRAME || h > MAX_FRAME) return fail(`image too large (${w}x${h}, max ${MAX_FRAMES * MAX_FRAME}x${MAX_FRAME}): ${fn}`);
      const size = frameSize || h;
      if (size < MIN_FRAME || size > MAX_FRAME) return fail(`frame size ${size} not in ${MIN_FRAME}..${MAX_FRAME}: ${fn}`);
      if (h !== size) return fail(`height ${h} is not the frame size ${size}: ${fn}`);
      if (w % size !== 0) return fail(`width ${w} is not a multiple of the frame size ${size}: ${fn}`);
      if (w / size > MAX_FRAMES) return fail(`${w / size} frames, max ${MAX_FRAMES}: ${fn}`);
      moods[mood] = w / size;
    }
    return { id, name, folder: folderName, frameSize: frameSize || null, moods };
  } catch (error) {
    return fail(`unreadable pet ${folderName}: ${error?.code ?? error?.name ?? "error"}`);
  }
}

/** The pets root's subfolders, sorted by name, at most MAX_FOLDERS, each loaded. A missing root is no pets. */
export function discoverCustomPets(root) {
  let names;
  try {
    names = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() || d.isSymbolicLink()).map((d) => d.name).sort();
  } catch {
    return [];
  }
  return names.slice(0, MAX_FOLDERS).map((name) => loadCustomPet(root, name));
}

/** The bytes of a custom pet's strip for `mood` (idle's when the mood has none), after the checks above. */
export function customPetStrip(env, folder, mood) {
  if (!FOLDER_NAME.test(String(folder)) || !MOODS.includes(mood)) throw new PetError(404, "not-found");
  const root = petsRoot(env);
  const pet = loadCustomPet(root, folder);
  if (pet.error) throw new PetError(404, pet.error);
  const use = pet.moods[mood] ? mood : "idle";
  return fs.readFileSync(path.join(root, folder, `${use}.png`));
}

// ── PNG output (the tray's icons) ───────────────────────────────────────────────────────────────────────────────
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** RGBA bytes (row-major) as a PNG file: 8-bit RGBA, no interlace, filter 0 on every row. */
export function encodePng(rgba, width, height) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  return Buffer.concat([PNG_SIGNATURE, chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** The tray's icon for `state` with the service's pet (a custom pet's tray icon is the cat), `size` 16..256 px. */
export function trayIcon(prefs, state, size = 32) {
  const [mood, pose] = TRAY_STATES[state] ?? TRAY_STATES.idle;
  const kind = KINDS.includes(prefs?.kind) ? prefs.kind : "cat";
  const px = Math.min(256, Math.max(16, Math.floor(Number(size) || 32)));
  return encodePng(blocks(compose(kind, mood, 0, pose), px), px, px);
}

// ── the desktop pet (drawn by the tray outside the browser) ─────────────────────────────────────────────────────
const SAY = {
  "pet.say.idle": () => "Nothing to do",
  "pet.say.paused": () => "New tasks are paused",
  "pet.say.waiting": (v) => `Waiting for your answer: ${v.title}`,
  "pet.say.working": (v) => `${v.n} run(s) going`,
  "pet.say.queued": (v) => `${v.n} task(s) about to start`,
  "pet.say.done": (v) => `Done: ${v.title}`,
  "pet.say.failed": (v) => `Not done: ${v.title}`,
  "pet.say.cancelled": (v) => `Cancelled: ${v.title}`,
  "pet.say.doneResult": (v) => `Done: ${v.title} - ${v.result}`,
  "pet.say.failedResult": (v) => `Not done: ${v.title} - ${v.result}`,
  "pet.say.cancelledResult": (v) => `Cancelled: ${v.title} - ${v.result}`,
  "pet.say.setup": (v) => `${v.n} setup check(s) fail`
};
// ── results seen: one ledger for the service, shared by every browser and the desktop pet ─────────────────────
export const SEEN_FILE = "pet-seen.json";

/** The service's ledger of results looked at; the first read primes it (results that ended before never count). */
export function readSeen(serveDir, now = Date.now()) {
  const file = path.join(serveDir, SEEN_FILE);
  let raw = null;
  try {
    if (fs.statSync(file).size <= 256 * 1024) raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    raw = null;
  }
  const ledger = normalizeLedger(raw, now);
  if (!raw) writeSeen(serveDir, ledger);
  return ledger;
}

export function writeSeen(serveDir, ledger) {
  const file = path.join(serveDir, SEEN_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(ledger)}\n`, "utf8");
  fs.renameSync(tmp, file);
}

/** Marks one result (`{ jobId, completedAt }`) or every recent one (`{ all: true }`) as seen; returns the ledger. */
export function markResultsSeen(serveDir, change, recent) {
  if (!change || typeof change !== "object" || Array.isArray(change)) throw new PetError(400, "The body must be a JSON object");
  let ledger = readSeen(serveDir);
  if (change.all === true) ledger = markAllSeen(ledger, recent);
  else if (typeof change.jobId === "string" && typeof change.completedAt === "string" && change.jobId.length <= 200 && change.completedAt.length <= 40) ledger = markSeen(ledger, change.jobId, change.completedAt);
  else throw new PetError(400, "Send { jobId, completedAt } or { all: true }");
  writeSeen(serveDir, ledger);
  return ledger;
}

/**
 * The pet's state for the desktop window: the dashboard's mood order over the service's own seen ledger, the budget
 * guard, a short English label, the unread count and the job a click should open. Pure over the API's own views.
 */
export function desktopState({ status, attention, jobs = [], cost = null, prefs = DEFAULT_PREFS, ledger = null, now = Date.now() }) {
  const unread = unreadResults(attention?.recent ?? [], ledger ?? normalizeLedger(null, now));
  const m = serviceMood({ status, attention, jobs, unread });
  const text = (SAY[m.label.key] ?? (() => ""))(m.label.values ?? {});
  const budget = budgetDecision(cost, prefs.budgetUsd, new Date(now).toISOString().slice(0, 10));
  const jobId = attention?.questions?.[0]?.jobId ?? unread[0]?.jobId ?? jobs.find((j) => j.status === "running" || j.status === "queued")?.id ?? null;
  const label = String(budget.worried ? `${text} - budget: ${budget.text}` : text).slice(0, 200);
  return { mood: m.mood, worried: budget.worried, label, jobId, unread: unread.length, size: prefs.size, kind: KINDS.includes(prefs.kind) ? prefs.kind : "cat", desktop: prefs.desktop, sounds: prefs.desktopSounds, shown: prefs.shown };
}

/**
 * Every frame of one state side by side as a PNG strip (FRAMES frames of size x size), with the unread badge when
 * `unread` > 0. `flat` drops pixels under half opacity and makes the rest opaque, for a window that keys one colour
 * out (the soft shadow goes, the pet stays).
 */
export function petStrip(prefs, { mood = "idle", pose = "mood", worried = false, size = 72, flat = false, unread = 0 } = {}) {
  if (!MOODS.includes(mood)) throw new PetError(400, `mood is one of ${MOODS.join(", ")}`);
  if (!POSES.includes(pose)) throw new PetError(400, `pose is one of ${POSES.join(", ")}`);
  const px = Math.min(256, Math.max(16, Math.floor(Number(size) || 72)));
  const kind = KINDS.includes(prefs?.kind) ? prefs.kind : "cat";
  const n = Math.max(0, Math.min(99, Math.floor(Number(unread) || 0)));
  const w = px * FRAMES;
  const out = new Uint8ClampedArray(w * px * 4);
  for (let f = 0; f < FRAMES; f += 1) {
    const frame = blocks([compose(kind, mood, f, pose, worried), badge(n)], px);
    for (let y = 0; y < px; y += 1) out.set(frame.subarray(y * px * 4, (y + 1) * px * 4), (y * w + f * px) * 4);
  }
  if (flat) for (let i = 3; i < out.length; i += 4) out[i] = out[i] >= 128 ? 255 : 0;
  return encodePng(out, w, px);
}

/** One of the pet's three synthesised sounds as a 16-bit mono WAV at 22 050 Hz (the desktop pet plays it). */
export function petSound(name) {
  if (!Object.hasOwn(SOUNDS, name)) throw new PetError(400, `name is one of ${Object.keys(SOUNDS).join(", ")}`);
  const rate = 22050;
  const samples = synth(name, rate, 0.5);
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i += 1) data.writeInt16LE(Math.round(samples[i] * 32767), i * 2);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8, "latin1");
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36, "latin1");
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}
